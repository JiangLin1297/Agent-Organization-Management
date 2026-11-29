import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { codexAdapter } from '../dist/main/codex.js';
import { createClaudeAdapter } from '../dist/main/claude.js';
import { Runtime } from '../dist/main/runtime.js';
import { Store } from '../dist/main/store.js';
import { modelId } from '../dist/shared/domain.js';

const provider = process.env.AOM_TEAM_PROVIDER || 'deepseek';
if (provider !== 'deepseek' && provider !== 'glm') throw new Error('AOM_TEAM_PROVIDER accepts deepseek or glm.');
const key = process.env.AOM_TEAM_API_KEY;
const model = modelId.safeParse(process.env.AOM_TEAM_MODEL || (provider === 'deepseek' ? 'deepseek-flash' : ''));
const codex = await codexAdapter.discover();
console.log(`Codex: ${codex.ready ? 'ready' : 'blocked'}. ${codex.detail}`);
if (!codex.ready || !key || !model.success) {
  console.log('Blocked before inference. Requires a working native Codex connection and a supported backend key and model from the local environment.');
  process.exitCode = 2;
} else if (process.env.AOM_LIVE !== '1') {
  console.log('Metadata only. Set AOM_LIVE=1 to authorize provider inference.');
} else {
  const root = mkdtempSync(join(tmpdir(), 'aom-live-team-'));
  const workerClient = `claude-${provider}`;
  const assistant = createClaudeAdapter(provider, () => ({ key, model: model.data }), join(root, 'client-settings'));
  const runtime = new Runtime(new Store(join(root, 'studio.sqlite')),
    { codex: codexAdapter, [workerClient]: assistant }, join(root, 'artifacts'));
  async function until(check, label) {
    const deadline = Date.now() + 190_000;
    while (Date.now() < deadline) {
      const snapshot = runtime.snapshot(conversation);
      const failure = snapshot.tasks.find(task => task.status === 'failed');
      if (failure) throw new Error(`${failure.reason} failed: ${failure.error}`);
      const result = check(snapshot);
      if (result) return result;
      await delay(200);
    }
    throw new Error(`Timed out: ${label}`);
  }
  const org = runtime.organization('Disposable acceptance');
  const project = runtime.project(org.id, 'Text-only test', root, false);
  const conversation = runtime.snapshot().conversations[0].id;
  try {
    const chief = runtime.saveMember({ project: project.id, name: 'Briefing assistant', role: 'Chief assistant',
      instructions: '', client: workerClient, model: '', effort: '', canDelegate: false, lead: false });
    const worker = runtime.saveMember({ project: project.id, name: 'Codex reviewer', role: 'Reviewer',
      instructions: '', client: 'codex', model: '', effort: '', canDelegate: false, lead: true });
    runtime.setChief(project.id, chief.id);
    const draft = runtime.draftBriefs(conversation, 'Draft a task for the reviewer to return a two-point checklist for organizing a bookshelf. Text only.');
    const ready = await until(s => s.tasks.find(task => task.id === draft.id && task.status === 'done'), 'brief');
    assert.ok(ready.providerRef);
    assert.deepEqual(ready.briefs.map(brief => brief.member), [worker.id]);
    assert.equal(runtime.snapshot(conversation).tasks.length, 1);
    runtime.dispatchBriefs(conversation, draft.id, ready.briefs, false);
    await until(s => {
      const summary = s.tasks.find(task => task.reason === 'result' && task.status === 'done');
      if (!summary) return;
      assert.ok(summary.providerRef && summary.result);
      const child = s.tasks.find(task => task.reason === 'briefed' && task.member === worker.id);
      assert.ok(child?.providerRef && child.result);
      assert.ok(s.artifacts.length);
      return summary;
    }, 'worker result and chief summary');
    console.log(`Live acceptance passed: Claude Code + ${provider} drafted briefs, Codex executed after confirmation, and the chief returned a summary.`);
  } finally {
    runtime.stop();
    for (let index = 0; index < 25 && runtime.snapshot().activity.length; index++) await delay(120);
    runtime.shutdown();
    if (!runtime.snapshot().activity.length) {
      runtime.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
}
