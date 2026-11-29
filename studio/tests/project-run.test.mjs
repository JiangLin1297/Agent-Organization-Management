import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Runtime } from '../dist/main/runtime.js';
import { Store } from '../dist/main/store.js';
import { mockAdapter } from '../dist/main/mock.js';
import { fullBudget, minimumRuns } from '../dist/shared/project-budget.js';

const discover = async () => ({ ready: true, models: [{ id: 'fixture', name: 'Fixture model', efforts: [] }], detail: '' });

function setup(t, adapters = { mock: mockAdapter }) {
  const root = mkdtempSync(join(tmpdir(), 'aom-project-test-'));
  const database = join(root, 'studio.sqlite');
  const create = () => new Runtime(new Store(database), adapters, join(root, 'files'), undefined, 4_000);
  let runtime = create();
  const org = runtime.organization('Test');
  const project = runtime.project(org.id, 'Empty workspace', root, Boolean(adapters.mock), true);
  const conversation = runtime.snapshot().conversations[0].id;
  t.after(() => { runtime.shutdown(); runtime.db.close(); rmSync(root, { recursive: true, force: true }); });
  return {
    runtime, conversation, project,
    restart() {
      runtime.shutdown();
      runtime.db.close();
      runtime = create();
      return runtime;
    },
  };
}

async function snapshotWhen(runtime, conv, test) {
  const end = Date.now() + 2_000;
  while (Date.now() < end) {
    const state = runtime.snapshot(conv);
    if (test(state)) return state;
    await delay(12);
  }
  assert.fail('Timed out waiting for project state');
}

async function proposal(runtime, conv) {
  await runtime.planProject(conv, 'Ship an acceptance checklist', 'mock', '');
  const state = await snapshotWhen(runtime, conv, item => item.projectRuns[0]?.status === 'approval');
  return state.projectRuns[0];
}

test('empty project persists proposed team, executes one revision, honors dependencies and delivers files after approval', async t => {
  const fixture = setup(t);
  const { runtime, conversation } = fixture;
  const draft = await proposal(runtime, conversation);
  assert.equal(runtime.snapshot(conversation).members.length, 0);
  assert.deepEqual(runtime.snapshot(conversation).tasks.map(task => task.flow.stage), ['plan']);
  const restored = fixture.restart();
  assert.equal(restored.snapshot(conversation).projectRuns[0].status, 'approval');
  const budget = fullBudget(draft.plan);
  await restored.approveProject(conversation, draft.id, draft.plan, budget);
  await assert.rejects(restored.approveProject(conversation, draft.id, draft.plan, budget), /no longer awaits approval/);
  const state = await snapshotWhen(restored, conversation, item => item.projectRuns[0].status === 'delivered');
  assert.equal(state.projectRuns[0].used, budget);
  assert.equal(state.members.filter(member => member.lead).length, 1);
  assert.equal(state.members.length, 3);
  assert.deepEqual(state.tasks.map(({ flow }) => [flow.stage, flow.step, flow.revision]), [
    ['plan', undefined, undefined], ['execute', 'draft', 0], ['review', 'draft', 0],
    ['execute', 'draft', 1], ['review', 'draft', 1], ['execute', 'handover', 0], ['deliver', undefined, undefined],
  ]);
  assert.equal(state.artifacts.length, 2);
  const text = restored.artifact(conversation, state.artifacts[0].id).text;
  assert.match(text, /Reviewed checklist/);
  assert.match(text, /Verify using a smoke test/);
  assert.ok(state.messages.some(message => message.kind === 'result' && message.attachments.length === 2));
});

test('approval rejects unlisted models, dependency cycles, self review, bad reporting, cross-conversation and undersized budgets', async t => {
  const { runtime, conversation, project } = setup(t);
  const draft = await proposal(runtime, conversation);
  const other = runtime.conversation(project.id, 'Other chat');
  await assert.rejects(runtime.approveProject(other.id, draft.id, draft.plan, fullBudget(draft.plan)), /outside/);
  for (const [change, message] of [
    [plan => { plan.members[0].candidate = 'outside'; }, /available roster/],
    [plan => { plan.steps[0].dependsOn = ['handover']; }, /dependency loop/],
    [plan => { plan.steps[0].reviewer = plan.steps[0].assignee; }, /separate reviewer/],
    [plan => { plan.members[1].reportsTo = plan.members[1].key; }, /acyclic organization/],
  ]) {
    const plan = structuredClone(draft.plan);
    change(plan);
    await assert.rejects(runtime.approveProject(conversation, draft.id, plan, fullBudget(draft.plan)), message);
  }
  await assert.rejects(runtime.approveProject(conversation, draft.id, draft.plan, 3), /Increase the run budget/);
  assert.equal(runtime.snapshot(conversation).members.length, 0);
  assert.equal(runtime.snapshot(conversation).tasks.length, 1);
});

test('project budget is enforced when review introduces extra work', async t => {
  const { runtime, conversation } = setup(t);
  const draft = await proposal(runtime, conversation);
  const budget = minimumRuns(draft.plan);
  await runtime.approveProject(conversation, draft.id, draft.plan, budget);
  const state = await snapshotWhen(runtime, conversation, item => item.projectRuns[0].status === 'blocked');
  assert.equal(state.projectRuns[0].used, budget);
  assert.match(state.projectRuns[0].error, /budget is exhausted/);
  assert.equal(state.tasks.length, budget);
  assert.equal(state.artifacts.length, 0);
  assert.equal(state.tasks.filter(task => task.flow.stage === 'deliver').length, 0);
});

test('a second rejected review blocks downstream work and preserves both decisions', async t => {
  const adapter = {
    ...mockAdapter,
    async run(run) {
      return run.task.flow.stage === 'review' ? '{"decision":"revise","feedback":"Missing required evidence."}' : mockAdapter.run(run);
    },
  };
  const { runtime, conversation } = setup(t, { mock: adapter });
  const draft = await proposal(runtime, conversation);
  await runtime.approveProject(conversation, draft.id, draft.plan, fullBudget(draft.plan));
  const state = await snapshotWhen(runtime, conversation, item => item.projectRuns[0].status === 'blocked');
  assert.match(state.projectRuns[0].error, /after one revision/);
  assert.equal(state.tasks.filter(task => task.flow.stage === 'review').length, 2);
  assert.ok(!state.tasks.some(task => task.flow.step === 'handover'));
});

test('a stopped or restarted project never replays the scheduled work', async t => {
  const adapter = {
    ...mockAdapter,
    async run(run) {
      if (run.task.flow.stage === 'execute') await delay(5_000, undefined, { signal: run.signal });
      return mockAdapter.run(run);
    },
  };
  const fixture = setup(t, { mock: adapter });
  const { runtime, conversation } = fixture;
  const draft = await proposal(runtime, conversation);
  await runtime.approveProject(conversation, draft.id, draft.plan, fullBudget(draft.plan));
  const active = await snapshotWhen(runtime, conversation, item => item.tasks.some(task => task.status === 'running'));
  const reviewer = active.projectRuns[0].members.reviewer;
  assert.throws(() => runtime.removeMember(reviewer), /before removing/);
  const restarted = fixture.restart();
  const state = restarted.snapshot(conversation);
  assert.equal(state.projectRuns[0].status, 'blocked');
  assert.equal(state.tasks.at(-1).status, 'interrupted');
  assert.throws(() => restarted.retry(state.tasks.at(-1).id), /cannot be retried/);
  assert.equal(state.tasks.length, 2);
});

test('cancellation closes pending proposals and releases the project for another plan', async t => {
  const { runtime, conversation } = setup(t);
  const draft = await proposal(runtime, conversation);
  runtime.cancelProject(conversation, draft.id);
  await assert.rejects(runtime.approveProject(conversation, draft.id, draft.plan, fullBudget(draft.plan)), /no longer awaits approval/);
  await runtime.planProject(conversation, 'New objective', 'mock', '');
  const state = await snapshotWhen(runtime, conversation, item => item.projectRuns[1]?.status === 'approval');
  assert.equal(state.projectRuns[0].status, 'cancelled');
  assert.equal(state.members.length, 0);
});

test('a connected planner may choose a different provider; review sees full deliverable and cannot delegate', async t => {
  const observed = [];
  const whole = 'a'.repeat(5000) + ' full result';
  let planStage;
  const manager = {
    discover,
    async run(run) {
      observed.push([run.member.client, run.task.flow.stage]);
      if (run.task.flow.stage === 'plan') {
        planStage = JSON.parse(run.prompt);
        const manager = planStage.connectedCandidates.find(candidate => candidate.client === 'codex');
        const executor = planStage.connectedCandidates.find(candidate => candidate.client === 'deepseek' && candidate.model === 'fixture');
        return JSON.stringify({
          manager: 'manager',
          members: [
            { key: 'manager', name: 'Manager', role: 'Reviewer', candidate: manager.key, reportsTo: null, instructions: 'Review.', rationale: 'Compare against criteria.' },
            { key: 'worker', name: 'Writer', role: 'Writer', candidate: executor.key, reportsTo: 'manager', instructions: 'Write.', rationale: 'Focused text task.' },
          ],
          steps: [{ key: 'draft', title: 'Draft checklist', assignee: 'worker', reviewer: 'manager', dependsOn: [],
            brief: 'Make checklist.', acceptance: 'Return full result.' }],
        });
      }
      if (run.task.flow.stage === 'review') {
        assert.equal(JSON.parse(run.prompt).output, whole);
        await assert.rejects(run.tool('list_members', {}, 'forbidden'), /only expose progress/);
        return '{"decision":"pass","feedback":"Criteria met."}';
      }
      return 'Final summary.';
    },
  };
  const worker = { discover, async run(run) {
    observed.push([run.member.client, run.task.flow.stage]);
    assert.equal(run.member.model, 'fixture');
    assert.equal(JSON.parse(run.prompt).brief, 'Make checklist.');
    run.usage({ input: 15, output: 12 });
    return whole;
  } };
  const { runtime, conversation } = setup(t, { codex: manager, deepseek: worker });
  await runtime.planProject(conversation, 'A short text project', 'codex', '');
  const draft = (await snapshotWhen(runtime, conversation, item => item.projectRuns[0]?.status === 'approval')).projectRuns[0];
  await runtime.approveProject(conversation, draft.id, draft.plan, minimumRuns(draft.plan));
  const state = await snapshotWhen(runtime, conversation, item => item.projectRuns[0].status === 'delivered');
  assert.deepEqual(observed, [['codex', 'plan'], ['deepseek', 'execute'], ['codex', 'review'], ['codex', 'deliver']]);
  assert.deepEqual(state.tasks.find(task => task.flow.stage === 'execute').usage, { input: 15, output: 12 });
});

test('SQLite schema v1 migrates without removing existing projects', t => {
  const root = mkdtempSync(join(tmpdir(), 'aom-migration-'));
  const path = join(root, 'studio.sqlite');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE conversations(id TEXT PRIMARY KEY); CREATE TABLE projects (id TEXT PRIMARY KEY, payload TEXT); PRAGMA user_version=1;');
  db.prepare('INSERT INTO projects VALUES (?, ?)').run('project', '{"id":"project","name":"Old project"}');
  db.close();
  const after = new Store(path);
  try {
    assert.equal(after.get('projects', 'project').name, 'Old project');
    assert.deepEqual(after.all('runs'), []);
  } finally { after.close(); }
});
