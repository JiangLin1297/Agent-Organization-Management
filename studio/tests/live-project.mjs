import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { codexAdapter } from '../dist/main/codex.js';
import { createProviderAdapter } from '../dist/main/provider.js';
import { Runtime } from '../dist/main/runtime.js';
import { Store } from '../dist/main/store.js';
import { fullBudget } from '../dist/shared/project-budget.js';

const codex = await codexAdapter.discover();
const key = process.env.AOM_TEAM_API_KEY;
if (!codex.ready || !key) {
  console.log('Live project blocked before execution. Codex: ' + codex.detail + ' DeepSeek credential: ' + (key ? 'available' : 'unavailable') + '.');
  process.exitCode = 2;
} else if (process.env.AOM_LIVE !== '1') {
  console.log('Preflight complete. Set AOM_LIVE=1 to authorize this disposable inference test.');
} else {
  const root = mkdtempSync(join(tmpdir(), 'aom-live-project-'));
  const runtime = new Runtime(new Store(join(root, 'studio.sqlite')), {
    codex: codexAdapter, deepseek: createProviderAdapter('deepseek', () => ({
      key, model: process.env.AOM_TEAM_MODEL || 'deepseek-flash',
    })),
  }, join(root, 'artifacts'));
  const org = runtime.organization('Disposable verification');
  const project = runtime.project(org.id, 'Text project', root, false, true);
  const conversation = runtime.snapshot().conversations.find(item => item.project === project.id).id;
  async function waitFor(status) {
    const end = Date.now() + 480_000;
    while (Date.now() < end) {
      const state = runtime.snapshot(conversation);
      const current = state.projectRuns[0];
      if (current.status === status) return state;
      if (['blocked', 'cancelled'].includes(current.status)) throw new Error(current.error || current.status);
      await delay(100);
    }
    throw new Error('Timed out waiting for ' + status);
  }
  try {
    await runtime.planProject(conversation,
      'Draft a one-page software release checklist in Markdown. Propose a team with Codex as manager/reviewer and DeepSeek as executor. Include one task, an independent review, and measurable acceptance criteria. Use only text.',
      'codex', '');
    const proposal = await waitFor('approval');
    assert.equal(proposal.members.length, 0);
    const { plan, candidates, id } = proposal.projectRuns[0];
    assert.ok(plan.steps.some(step => step.reviewer));
    assert.ok(plan.members.some(member => candidates.find(option => option.key === member.candidate)?.client === 'deepseek'));
    await runtime.approveProject(conversation, id, plan, fullBudget(plan));
    const delivered = await waitFor('delivered');
    assert.ok(delivered.artifacts.length);
    console.log('Live project passed: approved team, scoped work, independent review and deliverables.');
  } finally {
    runtime.stop();
    for (let i = 0; i < 25 && runtime.snapshot(conversation).activity.length; i++) await delay(120);
    runtime.shutdown();
    if (!runtime.snapshot(conversation).activity.length) {
      runtime.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
}
