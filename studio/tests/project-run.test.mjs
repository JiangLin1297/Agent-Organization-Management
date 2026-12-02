import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { validateProjectPlan } from '../dist/shared/project-run.js';
import { DatabaseSync } from 'node:sqlite';
import { Runtime } from '../dist/main/runtime.js';
import { Store } from '../dist/main/store.js';
import { mockAdapter } from '../dist/main/mock.js';
import { fullBudget, minimumRuns } from '../dist/shared/project-budget.js';
import { projectEvidence, summarizeEvidence } from '../dist/shared/project-evidence.js';

test('project evidence separates observed starts, valid review verdicts and latest human decisions', () => {
  const original = { id: 'source', template: 'standard', conversation: 'team', status: 'delivered', created: 1, used: 1 };
  const repeat = {
    id: 'repeat', repeatedFrom: 'source', conversation: 'team', status: 'delivered', created: 2, used: 5,
    plan: { steps: [{ key: 'work', reviewer: 'manager' }, { key: 'other', reviewer: null }] },
    deliveryActions: [{ decision: 'changes-requested', feedback: 'Correct the date.' }, { decision: 'accepted' }],
  };
  const abandoned = { id: 'draft', conversation: 'team', status: 'approval', created: 3, used: 0 };
  const review = (id, result, revision) => ({
    id, result, status: 'done', conversation: 'team', adapterStarted: true,
    flow: { run: 'repeat', step: 'work', stage: 'review', revision },
  });
  const tasks = [
    review('return', '```json\n{"decision":"revise","feedback":"Missing date."}\n```', 0),
    review('pass', '{"decision":"pass","feedback":"Verified."}', 1),
    review('invalid', 'invalid verdict', 1),
    { id: 'revision', conversation: 'team', status: 'done', flow: { run: 'repeat', stage: 'execute', revision: 1 }, usage: { input: 50, output: 20 } },
    { id: 'cancelled', conversation: 'team', status: 'cancelled', flow: { run: 'repeat', stage: 'deliver' }, adapterStarted: false },
    { ...review('outside', '{"decision":"revise","feedback":"Outside conversation."}', 0), conversation: 'outside' },
  ];
  const cases = projectEvidence([original, repeat, abandoned], tasks);
  assert.deepEqual(cases.map(item => [item.run.id, item.origin, item.starts, item.unknownStarts]), [
    ['repeat', 'standard', 4, 0], ['source', 'standard', 0, 1],
  ]);
  assert.deepEqual(summarizeEvidence(cases), {
    delivered: 2, accepted: 1, returned: 0, starts: 4, unknownStarts: 1, metered: 1, input: 50, output: 20,
    reviewedSteps: 1, plannedReviews: 1, steps: 2, reviewReturns: 1, revisions: 1,
  });
  assert.equal(projectEvidence([repeat], tasks)[0].origin, 'unknown');
});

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

test('a real planner may use descriptive snake_case identifiers', () => {
  const candidates = [{ key: 'model-0', client: 'mock', model: '', label: 'Simulation' }];
  const member = { name: 'Manager', role: 'Manager', candidate: 'model-0', reportsTo: null,
    instructions: 'Coordinate the project.', rationale: 'Own the result.' };
  const plan = validateProjectPlan({
    manager: 'project_manager', members: [{ ...member, key: 'project_manager' }],
    steps: [{ key: 'draft_release_acceptance_document', title: 'Draft release acceptance', assignee: 'project_manager',
      reviewer: null, dependsOn: [], brief: 'Write a checklist.', acceptance: 'Include an explicit pass condition.' }],
  }, candidates);
  assert.equal(plan.steps[0].key, 'draft_release_acceptance_document');
});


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
  const approved = state.projectRuns[0];
  for (const person of approved.plan.members) {
    const member = state.members.find(member => member.id === approved.members[person.key]);
    assert.equal(member.reportsTo, person.reportsTo ? approved.members[person.reportsTo] : null);
    const legacy = { ...member };
    delete legacy.reportsTo;
    restored.db.put('members', legacy, member.project);
  }
  const legacyRestored = fixture.restart();
  assert.deepEqual(legacyRestored.snapshot(conversation).members, state.members);
  assert.deepEqual(state.tasks.map(({ flow }) => [flow.stage, flow.step, flow.revision]), [
    ['plan', undefined, undefined], ['execute', 'draft', 0], ['review', 'draft', 0],
    ['execute', 'draft', 1], ['review', 'draft', 1], ['execute', 'handover', 0], ['deliver', undefined, undefined],
  ]);
  assert.equal(state.artifacts.length, 2);
  const text = legacyRestored.artifact(conversation, state.artifacts[0].id).text;
  assert.match(text, /Reviewed checklist/);
  assert.match(text, /Verify using a smoke test/);
  assert.ok(state.messages.some(message => message.kind === 'result' && message.attachments.length === 2));
});

test('reporting edits stay in the project, prevent cycles and preserve direct reports after removal', t => {
  const fixture = setup(t);
  const { runtime, project } = fixture;
  const member = { project: project.id, client: 'mock', model: '', effort: '', instructions: '', canDelegate: false, lead: false };
  const lead = runtime.saveMember({ ...member, name: 'Lead', role: 'Lead', lead: true });
  const supervisor = runtime.saveMember({ ...member, name: 'Supervisor', role: 'Supervisor', reportsTo: lead.id });
  const worker = runtime.saveMember({ ...member, name: 'Worker', role: 'Worker', reportsTo: supervisor.id });
  const outside = runtime.project(project.organization, 'Another project', project.root, true, true);
  const outsider = runtime.saveMember({ ...member, project: outside.id, name: 'Outsider', role: 'Outsider' });
  for (const invalid of [lead.id, worker.id, outsider.id]) {
    assert.throws(() => runtime.saveMember({ ...lead, reportsTo: invalid }), /reporting cycle/);
  }
  const { reportsTo: prior, ...oldInput } = worker;
  assert.equal(runtime.saveMember({ ...oldInput, name: 'Renamed' }).reportsTo, prior);
  runtime.setChief(project.id, supervisor.id);
  runtime.removeMember(supervisor.id);
  const restarted = fixture.restart();
  assert.equal(restarted.db.get('projects', project.id).chief, undefined);
  assert.equal(restarted.db.get('members', worker.id).reportsTo, lead.id);
  restarted.removeMember(lead.id);
  assert.equal(restarted.db.get('members', worker.id).reportsTo, null);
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
        assert.equal(JSON.parse(run.prompt).reviewerInstructions, 'Review.');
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
  await runtime.planProject(conversation, 'A short text project', 'codex', '', 'zh-CN');
  const draft = (await snapshotWhen(runtime, conversation, item => item.projectRuns[0]?.status === 'approval')).projectRuns[0];
  assert.equal(draft.plan.members.find(member => member.key === 'worker').name, 'Writer · DeepSeek / fixture');
  assert.match(planStage.language, /Simplified Chinese/);
  await runtime.approveProject(conversation, draft.id, draft.plan, minimumRuns(draft.plan));
  const state = await snapshotWhen(runtime, conversation, item => item.projectRuns[0].status === 'delivered');
  assert.equal(state.members.find(member => member.client === 'deepseek').autoNameLocale, 'zh-CN');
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

test('local handoff preserves reviewed artifacts and skips exactly one model run', async t => {
  const { runtime, conversation } = setup(t);
  const draft = await proposal(runtime, conversation);
  const budget = fullBudget(draft.plan, true);
  await runtime.approveProject(conversation, draft.id, draft.plan, budget, true);
  const state = await snapshotWhen(runtime, conversation, item => item.projectRuns[0].status === 'delivered');
  assert.equal(state.projectRuns[0].used, budget);
  assert.equal(budget, fullBudget(draft.plan) - 1);
  assert.ok(!state.tasks.some(task => task.flow.stage === 'deliver'));
  assert.equal(state.tasks.filter(task => task.flow.stage === 'review').length, 2);
  const receipt = state.messages.find(message => message.sender === 'Studio' && message.attachments?.length === 2);
  assert.match(receipt.text, /Delivered files/);
  assert.match(runtime.artifact(conversation, receipt.attachments[0]).text, /Reviewed checklist/);
});

test('repeat projects can staff approved seats with existing employees without modifying their profiles', async t => {
  const { runtime, conversation } = setup(t);
  const first = await proposal(runtime, conversation);
  await runtime.approveProject(conversation, first.id, first.plan, fullBudget(first.plan), false);
  const before = await snapshotWhen(runtime, conversation, state => state.projectRuns[0].status === 'delivered');
  const staffing = before.projectRuns[0].members;
  await runtime.planProject(conversation, 'Second release', 'mock', '');
  const pending = await snapshotWhen(runtime, conversation, state => state.projectRuns[1]?.status === 'approval');
  const draft = pending.projectRuns[1];
  const budget = fullBudget(draft.plan, true);
  await assert.rejects(runtime.approveProject(conversation, draft.id, draft.plan, budget, true,
    { ...staffing, reviewer: staffing.maker }), /different employee/);
  await assert.rejects(runtime.approveProject(conversation, draft.id, draft.plan, budget, true,
    { ...staffing, maker: draft.id }), /employee in this project/);
  await runtime.approveProject(conversation, draft.id, draft.plan, budget, true, staffing);
  const after = await snapshotWhen(runtime, conversation, state => state.projectRuns[1].status === 'delivered');
  assert.deepEqual(after.members, before.members);
  assert.deepEqual(after.projectRuns[1].members, staffing);
});

test('revision protocol preserves original text beyond the old excerpt in review and delivery', async t => {
  const draft = 'Verifiable procedure.\n'.repeat(210) + 'Owner: TBD\n';
  const fixed = draft.replace('Owner: TBD', 'Owner: Sam');
  const adapter = { ...mockAdapter, async run(run) {
    const flow = run.task.flow;
    if (flow.step === 'draft' && flow.stage === 'execute') {
      if (!flow.revision) return draft;
      const packet = JSON.parse(run.prompt);
      assert.equal(packet.previous, draft);
      assert.match(packet.revisionFormat, /AOM-EDIT/);
      return 'AOM-EDIT/1\n[{"old":"Owner: TBD","new":"Owner: Sam"}]';
    }
    if (flow.step === 'draft' && flow.stage === 'review' && flow.revision) {
      assert.equal(JSON.parse(run.prompt).output, fixed);
    }
    return mockAdapter.run(run);
  } };
  const {runtime, conversation} = setup(t, {mock:adapter});
  const proposed = await proposal(runtime, conversation);
  await runtime.approveProject(conversation, proposed.id, proposed.plan, fullBudget(proposed.plan));
  const state = await snapshotWhen(runtime, conversation, s => s.projectRuns[0].status === 'delivered');
  const file = runtime.artifact(conversation, state.artifacts[0].id).text;
  assert.ok(file.endsWith(fixed));
});

test('revision packets reject ambiguous, missing and overlapping anchors; Markdown remains compatible', async () => {
  const { applyRevision } = await import('../dist/main/revision.js');
  const patch = edits => 'AOM-EDIT/1\n' + JSON.stringify(edits);
  assert.equal(applyRevision('old', 'new document'), 'new document');
  assert.throws(() => applyRevision('aaa', patch([{old:'aa',new:'b'}])), /exactly once/);
  assert.throws(() => applyRevision('abc', patch([{old:'x',new:'b'}])), /exactly once/);
  assert.throws(() => applyRevision('abc', patch([{old:'ab',new:'x'},{old:'bc',new:'y'}])), /overlap/);
  assert.equal(applyRevision('abc', patch([{old:'c',new:'b'},{old:'b',new:'c'}])), 'acb');
});

test('scoped review transfers only the cited line, rechecks and delivers the complete CRLF document', async t => {
  const target = 'Check 37 | owner: TBD';
  const draft = 'Stable evidence.\r\n'.repeat(300) + target + '\r\nEnd.';
  const updated = target.replace('TBD', 'Sam');
  const fixed = draft.replace(target, updated);
  const adapter = { ...mockAdapter, async run(run) {
    const flow = run.task.flow;
    if (flow.step === 'draft') {
      const payload = JSON.parse(run.prompt);
      if (flow.stage === 'execute' && !flow.revision) return draft;
      if (flow.stage === 'execute') {
        assert.equal(payload.previous, target);
        assert.ok(!run.prompt.includes('Stable evidence.'));
        return updated;
      }
      assert.equal(payload.output, flow.revision ? fixed : draft);
      return JSON.stringify(flow.revision ? {decision:'pass',feedback:'Correct owner.'} :
        {decision:'revise',feedback:'Assign Sam.',editLine:target});
    }
    return mockAdapter.run(run);
  } };
  const {runtime, conversation} = setup(t, {mock:adapter});
  const proposed = await proposal(runtime, conversation);
  await runtime.approveProject(conversation, proposed.id, proposed.plan, fullBudget(proposed.plan));
  const state = await snapshotWhen(runtime, conversation, s => s.projectRuns[0].status === 'delivered');
  assert.ok(runtime.artifact(conversation, state.artifacts[0].id).text.endsWith(fixed));
});


test('team model shortlist is revalidated and limits planning and approval', async t => {
  let prompt;
  const adapter = { discover: async () => ({ ready: true, models: [
    { id: 'luna', name: 'Luna', efforts: [] }, { id: 'other', name: 'Other', efforts: [] },
  ], detail: '' }), async run(run) {
    prompt = JSON.parse(run.prompt);
    const chosen = prompt.connectedCandidates[0];
    return JSON.stringify({ manager: 'manager', members: [{ key: 'manager', name: 'Manager', role: 'Manager',
      candidate: chosen.key, reportsTo: null, instructions: 'Coordinate.', rationale: 'Own delivery.' }],
    steps: [{ key: 'task', title: 'Task', assignee: 'manager', reviewer: null, dependsOn: [], brief: 'Write.', acceptance: 'Complete.' }] });
  } };
  const deepseek = { ...adapter, discover };
  const { runtime, conversation } = setup(t, { codex: adapter, deepseek });
  const options = (await runtime.projectOptions(conversation)).candidates;
  const shortlist = [{ client: 'codex', model: 'luna' }, { client: 'deepseek', model: 'fixture' }];
  await assert.rejects(runtime.planProject(conversation, 'Goal', 'codex', 'luna', 'en', []), /at least one/);
  await assert.rejects(runtime.planProject(conversation, 'Goal', 'codex', 'luna', 'en', [{ client: 'codex', model: 'missing' }]), /unavailable/);
  await assert.rejects(runtime.planProject(conversation, 'Goal', 'codex', 'luna', 'en', [shortlist[0], shortlist[0]]), /only once/);
  await runtime.planProject(conversation, 'Goal', 'codex', 'luna', 'en', shortlist);
  const state = await snapshotWhen(runtime, conversation, item => item.projectRuns[0]?.status === 'approval');
  const draft = state.projectRuns[0];
  assert.deepEqual(draft.candidates.map(({ client, model }) => ({ client, model })), shortlist);
  assert.deepEqual(prompt.connectedCandidates, draft.candidates);
  const excluded = options.find(item => item.client === 'codex' && item.model === 'other');
  const altered = structuredClone(draft.plan);
  altered.members[0].candidate = excluded.key;
  await assert.rejects(runtime.approveProject(conversation, draft.id, altered, minimumRuns(altered)), /outside the available roster/);
});

test('an explicitly retried failed review keeps the approved execution and adds just one authorized run', async t => {
  let reviewed = false;
  const adapter = {...mockAdapter, async run(run) {
    if (run.task.flow.stage === 'review' && !reviewed) { reviewed = true; throw Error('Temporary provider outage'); }
    return mockAdapter.run(run);
  }};
  const {runtime, conversation} = setup(t,{mock:adapter});
  const run = await proposal(runtime,conversation);
  await runtime.approveProject(conversation,run.id,run.plan,fullBudget(run.plan,true),true);
  const blocked = await snapshotWhen(runtime,conversation,s=>s.projectRuns[0].status==='blocked');
  const failed = blocked.tasks.at(-1);
  runtime.retryProjectStage(conversation,run.id,failed.id);
  assert.throws(()=>runtime.retryProjectStage(conversation,run.id,failed.id), /no longer eligible/);
  const done = await snapshotWhen(runtime,conversation,s=>s.projectRuns[0].status==='delivered');
  assert.equal(done.projectRuns[0].budget,blocked.projectRuns[0].budget+1);
  assert.equal(done.tasks.filter(t=>t.flow.stage==='execute'&&t.flow.step==='draft'&&!t.flow.revision).length,1);
  assert.equal(done.tasks.filter(t=>t.status==='failed').length,1);
});

test('human delivery assessments persist separately and never dispatch work', async t => {
  const fixture = setup(t);
  const { runtime, conversation } = fixture;
  const draft = await proposal(runtime, conversation);
  assert.throws(() => runtime.recordDeliveryDecision(conversation, draft.id, { decision: 'accepted', feedback: '' }), /Only delivered/);
  await runtime.approveProject(conversation, draft.id, draft.plan, fullBudget(draft.plan));
  const before = await snapshotWhen(runtime, conversation, state => state.projectRuns[0].status === 'delivered');
  const run = before.projectRuns[0];
  assert.equal(run.deliveryActions, undefined); // Existing runs have no assessment yet.
  assert.throws(() => runtime.recordDeliveryDecision('wrong conversation', run.id, { decision: 'accepted', feedback: '' }), /outside this conversation/);
  assert.throws(() => runtime.recordDeliveryDecision(conversation, run.id, { decision: 'invalid', feedback: '' }));
  assert.throws(() => runtime.recordDeliveryDecision(conversation, run.id, { decision: 'accepted', feedback: 'x'.repeat(2001) }));
  runtime.recordDeliveryDecision(conversation, run.id, { decision: 'changes-requested', feedback: '  Clarify section 2  ' });
  runtime.recordDeliveryDecision(conversation, run.id, { decision: 'accepted', feedback: '' });
  const after = fixture.restart().snapshot(conversation);
  assert.deepEqual(after.projectRuns[0].deliveryActions.map(({ decision, feedback }) => ({ decision, feedback })), [
    { decision: 'changes-requested', feedback: 'Clarify section 2' }, { decision: 'accepted', feedback: '' },
  ]);
  assert.equal(after.projectRuns[0].used, run.used);
  assert.deepEqual(after.tasks, before.tasks);
});

test('repeat creates a zero-run editable proposal and reuses the original team only after approval', async t => {
  const calls = [];
  const adapter = { ...mockAdapter, async run(request) { calls.push(request); return mockAdapter.run(request); } };
  const fixture = setup(t, { mock: adapter });
  const { runtime, conversation } = fixture;
  const original = await proposal(runtime, conversation);
  await runtime.approveProject(conversation, original.id, original.plan, fullBudget(original.plan, true), true);
  const delivered = await snapshotWhen(runtime, conversation, state => state.projectRuns[0].status === 'delivered');
  const previous = delivered.projectRuns[0];
  const callCount = calls.length;
  await runtime.repeatProject(conversation, previous.id);
  const pending = runtime.snapshot(conversation);
  const repeat = pending.projectRuns[1];
  assert.equal(repeat.status, 'approval');
  assert.equal(repeat.used, 0);
  assert.equal(repeat.repeatedFrom, previous.id);
  assert.deepEqual(repeat.suggestedStaffing, previous.members);
  assert.equal(pending.tasks.length, delivered.tasks.length);
  assert.equal(calls.length, callCount);
  await assert.rejects(runtime.repeatProject(conversation, previous.id), /active proposal/);
  const plan = structuredClone(repeat.plan);
  plan.steps[0].brief = 'Period two fixture: owner Qinghe; window 09:30.';
  plan.steps[0].acceptance = 'Include Qinghe and 09:30; do not use placeholders.';
  const goal = 'Deliver the period two fixture handoff with current values.';
  await runtime.approveProject(conversation, repeat.id, plan, fullBudget(plan, true, 0), true, repeat.suggestedStaffing, goal);
  const result = await snapshotWhen(runtime, conversation, state => state.projectRuns[1].status === 'delivered');
  const completed = result.projectRuns[1];
  assert.equal(completed.goal, goal);
  assert.deepEqual(completed.members, previous.members);
  assert.equal(completed.plan.steps[0].brief, plan.steps[0].brief);
  assert.equal(completed.plan.steps[0].acceptance, plan.steps[0].acceptance);
  assert.equal(result.members.length, delivered.members.length);
  const request = calls.slice(callCount).find(call => call.task.flow?.stage === 'execute');
  const prompt = JSON.parse(request.prompt);
  assert.equal(prompt.request, goal);
  assert.match(request.prompt, /Qinghe/);
  assert.match(request.prompt, /09:30/);
  assert.equal(completed.used, fullBudget(plan, true, 0));
});

for (const template of ['simple', 'standard', 'complex']) {
  test(`local ${template} template is editable, survives restart and delivers after approval`, async t => {
    const fixture = setup(t);
    const { conversation } = fixture;
    await fixture.runtime.templateProject(conversation, 'Prepare the release notes', template, 'en', [{ client: 'mock', model: '' }]);
    const runtime = fixture.restart();
    const before = runtime.snapshot(conversation);
    const run = before.projectRuns[0];
    assert.equal(run.template, template);
    assert.equal(run.status, 'approval');
    assert.equal(run.used, 0);
    assert.equal(before.tasks.length, 0);
    assert.equal(before.members.length, 0);
    await assert.rejects(runtime.templateProject(conversation, 'Duplicate', template), /active proposal/);
    const plan = structuredClone(run.plan);
    plan.steps[0].acceptance = 'Include the release identifier.';
    const budget = fullBudget(plan, true, 0);
    await runtime.approveProject(conversation, run.id, plan, budget, true, {}, 'Prepare the release notes for R7');
    const done = await snapshotWhen(runtime, conversation, s => s.projectRuns[0].status === 'delivered');
    assert.equal(done.projectRuns[0].goal, 'Prepare the release notes for R7');
    assert.equal(done.projectRuns[0].plan.steps[0].acceptance, plan.steps[0].acceptance);
    assert.ok(done.projectRuns[0].used <= budget);
    assert.ok(done.artifacts.length > 0);
    assert.ok(done.tasks.every(task => !['plan','deliver'].includes(task.flow?.stage)));
    assert.ok(done.tasks.every(task => task.adapterStarted === true));
  });
}

test('approved dependency handoffs and final synthesis retain evidence at the end of long results', async t => {
  const evidence = 'Evidence at the end of the handoff.';
  const longResult = 'Recorded findings. '.repeat(400) + evidence;
  const goal = 'Release validation. '.repeat(300) + 'Check the final constraint.';
  const adapter = { discover, async run(run) {
    const payload = JSON.parse(run.prompt);
    const { stage, step } = run.task.flow;
    if (stage === 'review') return '{"decision":"pass","feedback":"Verified."}';
    if (stage === 'execute' && step === 'integrate') {
      assert.equal(payload.inputs.length, 2);
      assert.ok(payload.inputs.every(item => item.output === longResult));
    }
    if (stage === 'deliver') {
      assert.equal(payload.goal, goal);
      assert.ok(payload.deliverables.every(item => item.result.endsWith(evidence)));
      return 'Delivery complete.';
    }
    return longResult;
  } };
  const { runtime, conversation } = setup(t, { codex: adapter });
  await runtime.templateProject(conversation, goal, 'complex', 'en', [{ client: 'codex', model: 'fixture' }]);
  const proposal = runtime.snapshot(conversation).projectRuns[0];
  await runtime.approveProject(conversation, proposal.id, proposal.plan, fullBudget(proposal.plan, false, 0), false);
  const complete = await snapshotWhen(runtime, conversation, state => ['blocked', 'delivered'].includes(state.projectRuns[0].status));
  assert.equal(complete.projectRuns[0].status, 'delivered', complete.projectRuns[0].error);
  assert.equal(complete.projectRuns[0].used, minimumRuns(proposal.plan, false, 0));
});

test('opt-in branch concurrency waits for the cohort, retries the failed branch and keeps completed work', async t => {
  const started = [];
  let failed = false;
  let releaseSupport;
  const support = new Promise(resolve => { releaseSupport = resolve; });
  t.after(releaseSupport);
  const adapter = { discover, async run(run) {
    const { step, stage } = run.task.flow;
    if (stage === 'review') return '{"decision":"pass","feedback":"Verified"}';
    started.push(step);
    if (step === 'support') {
      await support;
      return 'Support completed.';
    }
    if (step === 'primary' && !failed) {
      failed = true;
      throw new Error('Transient branch failure');
    }
    return 'Work completed.';
  } };
  const { runtime, conversation } = setup(t, { codex: adapter });
  await runtime.templateProject(conversation, 'Deliver two workstreams', 'complex', 'en', [{ client: 'codex', model: 'fixture' }]);
  const run = runtime.snapshot(conversation).projectRuns[0];
  const budget = minimumRuns(run.plan, true, 0);
  await runtime.approveProject(conversation, run.id, run.plan, budget, true, {}, undefined, true);
  const parallel = await snapshotWhen(runtime, conversation, state => state.tasks.some(task => task.flow.step === 'primary' && task.status === 'failed') &&
    state.tasks.some(task => task.flow.step === 'support' && task.status === 'running'));
  assert.equal(parallel.projectRuns[0].status, 'running');
  assert.ok(!started.includes('integrate'));
  releaseSupport();
  const blocked = await snapshotWhen(runtime, conversation, state => state.projectRuns[0].status === 'blocked');
  assert.equal(blocked.tasks.find(task => task.id === blocked.projectRuns[0].failedTask).flow.step, 'primary');
  runtime.retryProjectStage(conversation, run.id, blocked.projectRuns[0].failedTask);
  const completed = await snapshotWhen(runtime, conversation, state => state.projectRuns[0].status === 'delivered');
  assert.deepEqual(started, ['scope', 'primary', 'support', 'primary', 'integrate']);
  assert.equal(completed.projectRuns[0].used, budget + 1);
});

test('cancelling a parallel workflow aborts both active branches without integrating', async t => {
  const adapter = { discover, async run(run) {
    if (run.task.flow.step === 'scope') return 'Scope completed.';
    await new Promise(resolve => run.signal.addEventListener('abort', resolve, { once: true }));
    return 'Cancelled output';
  } };
  const { runtime, conversation } = setup(t, { codex: adapter });
  await runtime.templateProject(conversation, 'Deliver two workstreams', 'complex', 'en', [{ client: 'codex', model: 'fixture' }]);
  const run = runtime.snapshot(conversation).projectRuns[0];
  await runtime.approveProject(conversation, run.id, run.plan, minimumRuns(run.plan, true, 0), true, {}, undefined, true);
  await snapshotWhen(runtime, conversation, state => state.tasks.filter(task => task.status === 'running').length === 2);
  runtime.cancelProject(conversation, run.id);
  const state = runtime.snapshot(conversation);
  assert.equal(state.projectRuns[0].status, 'cancelled');
  assert.equal(state.tasks.filter(task => task.status === 'cancelled').length, 2);
  assert.ok(!state.tasks.some(task => task.flow.step === 'integrate'));
});

test('only an unambiguous Markdown heading narrows approved dependency evidence', async () => {
  const { projectEvidence } = await import('../dist/main/project-evidence.js');
  const step = { handoffHeadings: { draft: 'Evidence' } };
  const full = [
    '# Long report', 'Long context. '.repeat(400), '```md', '## Evidence', 'Example', '```',
    '## Evidence', 'Use facts F1 and F2.', '### Source', 'Ledger 7', '## Appendix', 'Other details.',
  ].join('\n');
  const selected = projectEvidence(step, 'draft', full);
  assert.deepEqual(selected, { task: 'draft', section: 'Evidence', output: '## Evidence\nUse facts F1 and F2.\n### Source\nLedger 7' });
  const ambiguous = full + '\n## Evidence\nAn alternate section.';
  assert.equal(projectEvidence(step, 'draft', ambiguous).output, ambiguous);
  assert.equal(projectEvidence(step, 'draft', 'No heading').output, 'No heading');
});

test('the evidence feed only returns matching project workflow records without execution text', async t => {
  const { runtime, conversation, project } = setup(t);
  async function deliver(thread) {
    await runtime.templateProject(thread, 'Create a verification report', 'standard');
    const proposal = runtime.snapshot(thread).projectRuns.find(run => run.conversation === thread && run.status === 'approval');
    await runtime.approveProject(thread, proposal.id, proposal.plan, fullBudget(proposal.plan, true, 0), true);
    await snapshotWhen(runtime, thread, state => state.projectRuns.some(run => run.id === proposal.id && run.status === 'delivered'));
    return proposal.id;
  }

  const matched = await deliver(conversation);
  const other = runtime.project(project.organization, 'Other', project.root, true, true);
  const otherThread = runtime.snapshot().conversations.find(thread => thread.project === other.id).id;
  await deliver(otherThread);
  const { evidenceTasks } = runtime.projectEvidence(project.id);
  assert.ok(evidenceTasks.length);
  assert.ok(evidenceTasks.every(task => task.flow.run === matched && task.conversation === conversation));
  assert.ok(evidenceTasks.some(task => task.flow.stage === 'review' && JSON.parse(task.result).decision === 'pass'));
  assert.ok(evidenceTasks.filter(task => task.flow.stage === 'execute').every(task => task.result === undefined));
});
