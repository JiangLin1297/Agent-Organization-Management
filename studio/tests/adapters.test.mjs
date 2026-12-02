import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexConnection, createCodexAdapter, isCodexAuthorizationUrl } from '../dist/main/codex.js';

const fixture = fileURLToPath(new URL('./fixture-codex.mjs', import.meta.url));
const adapter = createCodexAdapter(process.execPath, [fixture]);

test('Codex protocol fixture discovers native-reported model values', async () => {
  const result = await adapter.discover();
  assert.equal(result.ready, true);
  assert.deepEqual(result.models, [{ id: 'fixture-model', name: 'Fixture model', efforts: ['medium'] }]);
});

test('Codex protocol fixture handles scoped tools, approval callback, streaming and completion', async () => {
  const events = [];
  const usage = [];
  const vision = createCodexAdapter(process.execPath, [fixture, 'image-turn']);
  const result = await vision.run({
    member: { model: '', effort: '' }, project: { root: process.cwd() }, prompt: 'start',
    attachments: [{ artifact: { name: 'fixture.png', image: 'png' }, imagePath: 'scoped-fixture.png' }],
    signal: new AbortController().signal,
    usage: value => usage.push(value), delta: text => events.push(text), reference: id => events.push(id),
    tool: async name => { events.push(name); return []; },
    approval: async (description, allowed) => { assert.equal(allowed, false); events.push(description); return false; },
  });
  assert.equal(result, 'fixture output');
  assert.deepEqual(usage, [{ input: 110, output: 20, cachedInput: 40 }]);
  assert.deepEqual(events, ['fixture-thread', 'list_members', 'fixture command', 'fixture output']);
});

test('Codex protocol fixture interrupts an active native turn', async () => {
  const controller = new AbortController();
  const turn = adapter.run({
    member: {}, project: { root: process.cwd() }, prompt: 'hold', attachments: [],
    signal: controller.signal, reference: () => void delay(100).then(() => controller.abort()),
    delta: () => assert.fail('Interrupted turn emitted text'),
  });
  await assert.rejects(turn, /did not complete|closed/);
});

test('Codex uses ChatGPT HTTPS streaming without overriding a configured custom provider', async () => {
  const modes = process.env.AOM_CODEX_TRANSPORT === 'native' ? ['custom-provider'] : ['verify-https', 'custom-provider'];
  for (const mode of modes) {
    const adapter = createCodexAdapter(process.execPath, [fixture, mode]);
    assert.equal(await adapter.run({
      member: {}, project: { root: process.cwd() }, prompt: 'start', attachments: [],
      signal: new AbortController().signal, reference() {}, delta() {}, tool: async () => [],
      approval: async () => false,
    }), 'fixture output');
  }
});

test('Codex refuses a provider policy that allows network access', async () => {
  const unsafe = createCodexAdapter(process.execPath, [fixture, 'loose-policy']);
  await assert.rejects(unsafe.run({
    member: {}, project: { root: process.cwd() }, prompt: 'start', attachments: [],
    signal: new AbortController().signal,
    reference: () => assert.fail('Policy should be checked before a turn starts'),
  }), /required read-only policy/);
});

test('Codex refuses an inherited MCP server still enabled after applying thread restrictions', async () => {
  const unsafe = createCodexAdapter(process.execPath, [fixture, 'active-mcp']);
  await assert.rejects(unsafe.run({
    member: {}, project: { root: process.cwd() }, prompt: 'start', attachments: [],
    signal: new AbortController().signal,
    reference: () => assert.fail('MCP status must be checked before starting inference'),
  }), /extra MCP servers/);
});

test('ChatGPT browser login accepts only an authorized origin and observes matching completion', async () => {
  const opened = [];
  const connection = new CodexConnection(async url => { opened.push(url); }, process.execPath, [fixture]);
  assert.equal((await connection.start()).state, 'waiting');
  for (let i = 0; i < 100 && connection.state.state === 'waiting'; i++) await delay(15);
  assert.equal(connection.state.state, 'connected');
  assert.deepEqual(opened, ['https://auth.openai.com/authorize?state=fixture']);
  assert.equal(isCodexAuthorizationUrl('https://username@auth.openai.com/authorize'), false);
  assert.equal(isCodexAuthorizationUrl('http://auth.openai.com/authorize'), false);
});

test('ChatGPT login ignores a competing request and supports cancellation', async () => {
  let calls = 0;
  const connection = new CodexConnection(async () => { calls++; }, process.execPath, [fixture, 'hold-auth']);
  try {
    await Promise.all([connection.start(), connection.start()]);
    assert.equal(calls, 1);
    assert.equal(connection.state.state, 'waiting');
    connection.cancel();
    assert.equal(connection.state.state, 'idle');
  } finally { connection.cancel(); }
});

test('ChatGPT login does not open an untrusted URL', async () => {
  const connection = new CodexConnection(async () => assert.fail('Unexpected URL passed to browser'),
    process.execPath, [fixture, 'untrusted-auth']);
  assert.equal((await connection.start()).state, 'failed');
});
