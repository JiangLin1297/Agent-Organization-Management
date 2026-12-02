import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, shell } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { command, type Result } from '../shared/domain.js';
import { fetchSweRanking } from './hr-ranking.js';
import { hrSources } from '../shared/hr-catalog.js';
import { startTranscription, requireTranscriber } from './transcription.js';
import { Runtime } from './runtime.js';
import { Store } from './store.js';
import { codexAdapter, CodexConnection } from './codex.js';
import { claudeAdapter, createClaudeAdapter } from './claude.js';
import { Credentials } from './credentials.js';
import { createA2AAdapter } from './a2a.js';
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
    const manufacturerAdapters = Object.fromEntries(providers.map(provider => [provider, provider === 'a2a' ? createA2AAdapter(get) : createProviderAdapter(provider, get)]));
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
  const contents = window.webContents;
  contents.session.setPermissionCheckHandler((sender, permission, _origin, details) => (
    sender === contents && details.isMainFrame && details.requestingUrl === expectedUrl &&
    permission === 'media' && details.mediaType === 'audio'
  ));
  contents.session.setPermissionRequestHandler((sender, permission, answer, details) => {
    answer(sender === contents && details.isMainFrame && details.requestingUrl === expectedUrl &&
      permission === 'media' && 'mediaTypes' in details && details.mediaTypes?.length === 1 &&
      details.mediaTypes[0] === 'audio');
  });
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
      case 'project-evidence': result = runtime.projectEvidence(data.project); break;
      case 'snapshot': result = runtime.snapshot(data.conversation); break;
      case 'storage-info': result = { storagePath: app.getPath('userData') }; break;
      case 'hr-ranking': result = await fetchSweRanking(); break;
      case 'hr-source': await shell.openExternal(hrSources[data.source]); break;
      case 'open-storage': {
        const error = await shell.openPath(app.getPath('userData'));
        if (error) throw new Error('AOM could not open the data folder.');
        break;
      }
      case 'organization': result = runtime.organization(data.name); break;
      case 'conversation': result = runtime.conversation(data.project, data.name); break;
      case 'update-project': result = runtime.updateProject(data.project, data.changes); break;
      case 'update-conversation': result = runtime.updateConversation(data.conversation, data.changes); break;
      case 'chat-model-options': result = await runtime.chatModelOptions(data.conversation); break;
      case 'chat-model': result = await runtime.setChatModel(data.conversation, data.selection); break;
      case 'member-conversation': result = runtime.memberConversation(data.project, data.member); break;
      case 'member': result = runtime.saveMember(data.data, data.onlyIfEmpty); break;
      case 'remove': runtime.removeMember(data.id); break;
      case 'discover': result = await runtime.discover(data.client); break;
      case 'test-connection': result = await runtime.testConnection(data.client); break;
      case 'codex-connect': result = await codexConnection.start(); break;
      case 'codex-connect-status': result = codexConnection.state; break;
      case 'codex-cancel-connect': codexConnection.cancel(); result = codexConnection.state; break;
      case 'save-provider': {
        const persisted = credentials.save(data.provider, { key: data.key, model: data.model, additionalModels: data.additionalModels, endpoint: data.endpoint });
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
        result = runtime.project(data.organization, data.name, resolve(root), data.demo, data.emptyRoster, data.locale);
        break;
      }
      case 'project-options': result = await runtime.projectOptions(data.conversation); break;
      case 'plan-project': await runtime.planProject(data.conversation, data.goal, data.client, data.model, data.locale, data.candidates); break;
      case 'template-project': await runtime.templateProject(data.conversation, data.goal, data.template, data.locale, data.candidates); break;
      case 'repeat-project': await runtime.repeatProject(data.conversation, data.run); break;
      case 'approve-project': await runtime.approveProject(data.conversation, data.run, data.plan, data.budget, data.localHandoff, data.staffing, data.goal, data.parallel); break;
      case 'retry-project-stage': runtime.retryProjectStage(data.conversation, data.run, data.task); break;
      case 'cancel-project': runtime.cancelProject(data.conversation, data.run); break;
      case 'record-delivery-decision': runtime.recordDeliveryDecision(data.conversation, data.run, data.data); break;
      case 'attachment': {
        const picked = await dialog.showOpenDialog(window, { title: 'Attach a text file or image', properties: ['openFile'],
          filters: [{ name: 'Supported files', extensions: ['md', 'txt', 'csv', 'json', 'ts', 'js', 'py', 'log', 'yaml', 'yml', 'png', 'jpg', 'jpeg'] },
            { name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }] });
        if (!picked.canceled) result = runtime.attach(data.conversation, picked.filePaths[0], bytes => !nativeImage.createFromBuffer(bytes).isEmpty());
        break;
      }
      case 'save-reply': {
        const { text, root } = runtime.replyForExport(data.conversation, data.message);
        const save = await dialog.showSaveDialog(window, { defaultPath: join(root, 'reply.md'),
          filters: [{ name: 'Markdown', extensions: ['md'] }] });
        if (!save.canceled && save.filePath) writeFileSync(save.filePath, text, 'utf8');
        break;
      }
      case 'artifact': {
        const { artifact, text, imagePath } = runtime.artifact(data.conversation, data.id);
        const save = await dialog.showSaveDialog(window, { defaultPath: artifact.name });
        if (!save.canceled && save.filePath) writeFileSync(save.filePath, imagePath ? runtime.imageBytes(imagePath) : text ?? '');
        break;
      }
      case 'image-preview': {
        const file = runtime.artifact(data.conversation, data.id);
        if (!file.imagePath) break;
        const image = nativeImage.createFromBuffer(runtime.imageBytes(file.imagePath));
        if (image.isEmpty()) throw new Error('Choose a valid PNG or JPEG image.');
        const { width, height } = image.getSize();
        result = { dataUrl: (width > 320 || height > 320 ? image.resize(width >= height ? { width: 320 } : { height: 320 }) : image).toDataURL() };
        break;
      }
      case 'transcription-ready': requireTranscriber(); break;
      case 'transcribe': result = { transcript: await startTranscription(data.wav) }; break;
      case 'send': runtime.send(data.conversation, data.text, data.attachments, data.private, data.member); break;
      case 'copy': clipboard.writeText(data.text); break;
      case 'stop': runtime.stop(); break;
      case 'resume': runtime.resume(); break;
      case 'cancel': runtime.cancel(data.id); break;
      case 'cancel-conversation': runtime.cancelConversation(data.conversation); break;
      case 'retry': runtime.retry(data.id); break;
      case 'approve': runtime.approve(data.id, data.allow); break;
    }
    return { ok: true, value: result };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The operation failed.';
    return { ok: false, error: /^(EACCES|EPERM|ENOENT|SQLITE_|UV_)/.test(message) ? 'Studio could not access the selected file or local storage.' : message };
  }
});
