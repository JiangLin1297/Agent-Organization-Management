import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexAdapter } from '../dist/main/codex.js';

const fixture = fileURLToPath(new URL('./fixture-codex.mjs', import.meta.url));
const adapter = createCodexAdapter(process.execPath, [fixture]);

test('Codex protocol fixture discovers native-reported model values', async () => {
  const result = await adapter.discover();
  assert.equal(result.ready, true);
  assert.deepEqual(result.models, [{ id: 'fixture-model', name: 'Fixture model', efforts: ['medium'] }]);
});

test('Codex protocol fixture handles scoped tools, approval callback, streaming and completion', async () => {
  const events = [];
  const result = await adapter.run({
    member: { model: '', effort: '' }, project: { root: process.cwd() }, prompt: 'start', attachments: [],
    signal: new AbortController().signal,
    delta: text => events.push(text), reference: id => events.push(id),
    tool: async name => { events.push(name); return []; },
    approval: async (description, allowed) => { assert.equal(allowed, false); events.push(description); return false; },
  });
  assert.equal(result, 'fixture output');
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

test('Codex refuses a provider policy that allows network access', async () => {
  const unsafe = createCodexAdapter(process.execPath, [fixture, 'loose-policy']);
  await assert.rejects(unsafe.run({
    member: {}, project: { root: process.cwd() }, prompt: 'start', attachments: [],
    signal: new AbortController().signal,
    reference: () => assert.fail('Policy should be checked before a turn starts'),
  }), /required read-only policy/);
});
