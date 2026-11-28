import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { codexAdapter } from '../dist/main/codex.js';
import { claudeAdapter } from '../dist/main/claude.js';
import { mockAdapter } from '../dist/main/mock.js';
import { Runtime } from '../dist/main/runtime.js';
import { Store } from '../dist/main/store.js';

const [codex, claude] = await Promise.all([codexAdapter.discover(), claudeAdapter.discover()]);
for (const [name, state] of Object.entries({ Codex: codex, Claude: claude })) {
  console.log(`${name}: ${state.ready ? 'metadata ready' : 'blocked'}, catalog options=${state.models.length}. ${state.detail}`);
}
if (!codex.ready || !claude.ready) {
  console.log('LIVE EXCHANGE BLOCKED: both clients must report supported authentication.');
  process.exitCode = 2;
} else if (process.env.AOM_LIVE !== '1') {
  console.log('DISCOVERY ONLY: set AOM_LIVE=1 to send the disposable live collaboration prompt.');
} else {
  const root = mkdtempSync(join(tmpdir(), 'aom-live-'));
  const runtime = new Runtime(new Store(join(root, 'studio.sqlite')),
    { codex: codexAdapter, claude: claudeAdapter, mock: mockAdapter }, join(root, 'artifacts'), undefined, 150_000);
  try {
    const org = runtime.organization('Disposable test organization');
    const project = runtime.project(org.id, 'Disposable text-only test', root, false);
    const conversation = runtime.snapshot().conversations[0].id;
    const lead = runtime.saveMember({ project: project.id, name: 'Codex lead', role: 'Coordinator',
      instructions: 'Use organization tools for handoffs and summarize the delivered results.',
      client: 'codex', model: '', effort: '', lead: true, canDelegate: true });
    const worker = runtime.saveMember({ project: project.id, name: 'Claude worker', role: 'Writer',
      instructions: 'Write only the requested text and submit the result via the organization tool.',
      client: 'claude', model: '', effort: '', lead: false, canDelegate: false });
    runtime.send(conversation, 'Call list_members and assign_task to ask the Claude worker for a two-item Markdown checklist for organizing a bookshelf. Do not write files. End the turn when delegated. On the automatic return turn, summarize its checklist.', [], false);
    const deadline = Date.now() + 155_000;
    let finished = false;
    while (Date.now() < deadline) {
      const state = runtime.snapshot(conversation);
      const failed = state.tasks.find(task => task.status === 'failed');
      if (failed) throw new Error(`${failed.reason} failed for ${failed.member === lead.id ? 'Codex' : 'Claude'}: ${failed.error}`);
      const returned = state.tasks.find(task => task.reason === 'result' && task.member === lead.id && task.status === 'done');
      if (returned) {
        const child = state.tasks.find(task => task.id === returned.parent && task.member === worker.id);
        assert.ok(child?.providerRef && child.result && returned.providerRef && returned.result);
        assert.ok(state.artifacts.length > 0);
        console.log('LIVE EXCHANGE PASSED: native Codex lead, native Claude worker, durable assignment, result artifact, automatically woken Codex summary.');
        finished = true;
        break;
      }
      if (state.approvals.some(item => item.status === 'pending')) throw new Error('A client requested approval during the text-only live test.');
      if (state.tasks.every(task => task.status === 'done') && state.tasks.length === 1) throw new Error('The lead completed without calling the delegation tool.');
      await delay(200);
    }
    assert.ok(finished, 'Live collaboration did not finish before its deadline.');
  } finally {
    runtime.stop();
    for (let i = 0; i < 20 && runtime.snapshot().activity.length; i++) await delay(150);
    runtime.shutdown();
    if (!runtime.snapshot().activity.length) {
      runtime.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
}
