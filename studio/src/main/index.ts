import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { command, type Result } from '../shared/domain.js';
import { Runtime } from './runtime.js';
import { Store } from './store.js';
import { codexAdapter, CodexConnection } from './codex.js';
import { claudeAdapter, createClaudeAdapter } from './claude.js';
import { Credentials } from './credentials.js';
import { createProviderAdapter } from './provider.js';
import { providers, providerNames, type Provider } from '../shared/connections.js';
import { mockAdapter } from './mock.js';

const renderer = fileURLToPath(new URL('../renderer/index.html', import.meta.url));
const expectedUrl = pathToFileURL(renderer).href;
let window: BrowserWindow | undefined;
let runtime: Runtime;
let credentials: Credentials;
const codexConnection = new CodexConnection(url => shell.openExternal(url));
let changeTimer: NodeJS.Timeout | undefined;

const isolatedTestProfile = !app.isPackaged && process.argv.includes('--aom-ui-test') &&
  app.commandLine.hasSwitch('user-data-dir');

if (!isolatedTestProfile && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => window?.focus());
  app.whenReady().then(() => {
    const data = app.getPath('userData');
    mkdirSync(data, { recursive: true, mode: 0o700 });
    credentials = new Credentials(join(data, 'credentials'));
    const get = (provider: Provider) => credentials.get(provider);
    const claudeSettings = join(data, 'client-settings');
    const manufacturerAdapters = Object.fromEntries(providers.map(provider => [provider, createProviderAdapter(provider, get)]));
    runtime = new Runtime(new Store(join(data, 'studio.sqlite')),
      { ...manufacturerAdapters, codex: codexAdapter, claude: claudeAdapter, mock: mockAdapter,
        'claude-deepseek': createClaudeAdapter('deepseek', get, claudeSettings),
        'claude-glm': createClaudeAdapter('glm', get, claudeSettings) },
      join(data, 'artifacts'), () => {
        if (changeTimer) return;
        changeTimer = setTimeout(() => {
          changeTimer = undefined;
          if (window && !window.isDestroyed()) window.webContents.send('aom:changed');
        }, 50);
      });
    Menu.setApplicationMenu(null);
    openWindow();
    app.on('activate', () => { if (!window) openWindow(); });
  }).catch(() => {
    dialog.showErrorBox('AOM Studio could not start', 'Check the local application data folder and restart Studio.');
    app.quit();
  });
  app.on('before-quit', () => { codexConnection.cancel(); runtime?.shutdown(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}

function openWindow() {
  window = new BrowserWindow({
    width: 1400, height: 940, minWidth: 440, minHeight: 530, title: 'AOM Studio',
    backgroundColor: '#f8f8f7', autoHideMenuBar: true,
    webPreferences: { preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  window.on('closed', () => { window = undefined; });
  void window.loadFile(renderer);
}

ipcMain.handle('aom:command', async (event, value: unknown) => {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame?.url !== expectedUrl) return { ok: false, error: 'Untrusted application frame.' };
  const input = command.safeParse(value);
  if (!input.success) return { ok: false, error: 'Check the required fields and input limits.' };
  const data = input.data;
  try {
    let result: Result = null;
    switch (data.op) {
      case 'snapshot': result = runtime.snapshot(data.conversation); break;
      case 'organization': result = runtime.organization(data.name); break;
      case 'conversation': result = runtime.conversation(data.project, data.name); break;
      case 'member': result = runtime.saveMember(data.data); break;
      case 'remove': runtime.removeMember(data.id); break;
      case 'discover': result = await runtime.discover(data.client); break;
      case 'test-connection': result = await runtime.testConnection(data.client); break;
      case 'codex-connect': result = await codexConnection.start(); break;
      case 'codex-connect-status': result = codexConnection.state; break;
      case 'codex-cancel-connect': codexConnection.cancel(); result = codexConnection.state; break;
      case 'save-provider': {
        const persisted = credentials.save(data.provider, { key: data.key, model: data.model, additionalModels: data.additionalModels });
        runtime.invalidate(data.provider);
        if (data.provider === 'deepseek' || data.provider === 'glm') runtime.invalidate(`claude-${data.provider}`);
        result = { state: 'idle', detail: persisted
          ? `${providerNames[data.provider]} settings saved to encrypted storage. Run a test to verify access.`
          : `${providerNames[data.provider]} settings available for this session. Secure storage is unavailable.` };
        break;
      }
      case 'forget-provider':
        credentials.forget(data.provider);
        runtime.invalidate(data.provider);
        if (data.provider === 'deepseek' || data.provider === 'glm') runtime.invalidate(`claude-${data.provider}`);
        break;
      case 'chief': runtime.setChief(data.project, data.member); break;
      case 'draft-briefs': runtime.draftBriefs(data.conversation, data.goal); break;
      case 'dispatch-briefs': runtime.dispatchBriefs(data.conversation, data.task, data.briefs, data.saveRoles); break;
      case 'project': {
        let root: string;
        if (data.demo) {
          root = join(app.getPath('userData'), 'samples', randomUUID());
          mkdirSync(root, { recursive: true, mode: 0o700 });
        } else {
          const picked = await dialog.showOpenDialog(window, { title: 'Choose an approved project folder', properties: ['openDirectory'] });
          if (picked.canceled) break;
          root = picked.filePaths[0];
        }
        result = runtime.project(data.organization, data.name, resolve(root), data.demo, data.emptyRoster);
        break;
      }
      case 'project-options': result = await runtime.projectOptions(data.conversation); break;
      case 'plan-project': await runtime.planProject(data.conversation, data.goal, data.client, data.model); break;
      case 'approve-project': await runtime.approveProject(data.conversation, data.run, data.plan, data.budget); break;
      case 'cancel-project': runtime.cancelProject(data.conversation, data.run); break;
      case 'attachment': {
        const picked = await dialog.showOpenDialog(window, { title: 'Attach a UTF-8 text file', properties: ['openFile'],
          filters: [{ name: 'Text and code', extensions: ['md', 'txt', 'csv', 'json', 'ts', 'js', 'py', 'log', 'yaml', 'yml'] }] });
        if (!picked.canceled) result = runtime.attach(data.conversation, picked.filePaths[0]);
        break;
      }
      case 'artifact': {
        const { artifact, text } = runtime.artifact(data.conversation, data.id);
        const save = await dialog.showSaveDialog(window, { defaultPath: artifact.name });
        if (!save.canceled && save.filePath) writeFileSync(save.filePath, text);
        break;
      }
      case 'send': runtime.send(data.conversation, data.text, data.attachments, data.private, data.member); break;
      case 'copy': clipboard.writeText(data.text); break;
      case 'stop': runtime.stop(); break;
      case 'resume': runtime.resume(); break;
      case 'cancel': runtime.cancel(data.id); break;
      case 'retry': runtime.retry(data.id); break;
      case 'approve': runtime.approve(data.id, data.allow); break;
    }
    return { ok: true, value: result };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The operation failed.';
    return { ok: false, error: /^(EACCES|EPERM|ENOENT|SQLITE_|UV_)/.test(message) ? 'Studio could not access the selected file or local storage.' : message };
  }
});
