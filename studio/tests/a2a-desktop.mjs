import { _electron as electron, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
const profile = mkdtempSync(join(tmpdir(), 'aom-a2a-ui-'));
const calls = [];
const server = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const call = JSON.parse(raw); calls.push({ call, authorization: req.headers.authorization });
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: { kind: 'message', role: 'agent', messageId: 'fixture', parts: [{ kind: 'text', text: 'OK' }] } }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const app = await electron.launch({ args: [`--user-data-dir=${profile}`, '.', '--aom-ui-test'], cwd: process.cwd(), timeout: 20000 });
try {
  const page = await app.firstWindow();
  await page.locator('#root .app-shell').waitFor();
  await page.evaluate(() => localStorage.setItem('locale', 'en'));
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Choose a provider').selectOption('a2a');
  const agent = page.getByRole('region', { name: 'Local A2A agent' });
  await agent.getByLabel('Local A2A JSON-RPC endpoint').fill(`http://127.0.0.1:${server.address().port}`);
  await agent.getByLabel('Local A2A agent API key').fill('fixture-ui-secret');
  await agent.getByRole('button', { name: 'Save connection' }).click();
  await expect(agent.getByRole('status')).toContainText('settings');
  await agent.getByRole('button', { name: 'Test agent' }).click();
  await expect.poll(() => calls.length).toBe(1);
  await expect(agent.getByText(/Live test message succeeded/)).toBeVisible();
  if (calls[0].authorization !== 'Bearer fixture-ui-secret' || calls[0].call.method !== 'message/send' ||
    calls[0].call.params.configuration.historyLength !== 1) throw new Error('Unexpected request');
  await agent.getByRole('button', { name: 'Forget saved connection' }).click();
  await expect(agent.getByRole('status')).toHaveText('Local credential removed.');
  console.log('A2A settings save, test, and forget passed');
} finally { await app.close(); server.closeAllConnections(); server.close(); rmSync(profile, { recursive: true, force: true }); }
