import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Runtime } from '../dist/main/runtime.js';
import { Store } from '../dist/main/store.js';
import { mockAdapter } from '../dist/main/mock.js';
import { command } from '../dist/shared/domain.js';

const discovery = { ready: true, detail: 'Fixture', models: [{ id: 'actual-option', name: 'Actual option', efforts: ['medium'] }] };
const adapter = run => ({ discover: async () => discovery, run });

function setup(t, run, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aom-suite-'));
  const path = join(root, 'studio.sqlite');
  const artifacts = join(root, 'artifacts');
  const adapters = {
    codex: adapter(run), claude: adapter(options.worker ?? run), mock: mockAdapter,
  };
  let runtime = new Runtime(new Store(path), adapters, artifacts, undefined, options.timeout ?? 4_000);
  const org = runtime.organization('Test organization');
  const project = runtime.project(org.id, 'Scratch project', root, false);
  const conversation = runtime.snapshot().conversations[0].id;
  const lead = runtime.saveMember({ project: project.id, name: 'Lead', role: 'Coordinator', instructions: '',
    client: 'codex', model: '', effort: '', canDelegate: true, lead: true });
  const worker = runtime.saveMember({ ...lead, id: undefined, name: 'Worker', role: 'Editor', client: 'claude', lead: false, canDelegate: false });
  t.after(() => { runtime.shutdown(); runtime.db.close(); rmSync(root, { recursive: true, force: true }); });
  return {
    runtime, root, org, project, conversation, lead, worker,
    restart() {
      runtime.shutdown(); runtime.db.close();
      runtime = new Runtime(new Store(path), adapters, artifacts);
      return runtime;
    },
  };
}

async function until(check, timeout = 2_000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for expected state');
    await delay(12);
  }
}

test('delegates across two adapter implementations and wakes the lead on worker completion', async t => {
  const calls = [];
  const fixture = setup(t, async run => {
    calls.push(`lead:${run.task.reason}`);
    if (run.task.reason === 'result') {
      assert.match(run.task.text, /worker-output/);
      return 'lead-summary';
    }
    const members = await run.tool('list_members', {}, 'list');
    await run.tool('assign_task', { member: members.find(member => member.name === 'Worker').id, text: 'Write checklist' }, 'assign');
    run.reference('lead-thread');
    return 'handed off';
  }, { worker: async run => {
    calls.push(`worker:${run.task.reason}`);
    run.reference('worker-session');
    run.delta('working');
    await run.tool('report_progress', { text: 'Drafting' }, 'progress');
    await run.tool('submit_result', { text: 'worker-output' }, 'result');
    return 'turn completed';
  } });
  const { runtime, conversation } = fixture;
  runtime.send(conversation, 'Delegate the checklist', [], false);
  await until(() => runtime.snapshot(conversation).messages.some(message => message.text === 'lead-summary'));
  const state = runtime.snapshot(conversation);
  assert.deepEqual(calls, ['lead:user', 'worker:assignment', 'lead:result']);
  assert.deepEqual(state.tasks.map(task => task.status), ['done', 'done', 'done']);
  assert.equal(state.tasks[1].providerRef, 'worker-session');
  assert.equal(runtime.artifact(conversation, state.artifacts[0].id).text, 'worker-output');
  assert.match(state.conversations[0].name, /Delegate/);
  const restored = fixture.restart().snapshot(conversation);
  assert.equal(restored.messages.length, state.messages.length);
  assert.equal(restored.members.length, 2);
  assert.deepEqual(restored.tasks, state.tasks);
});

test('deduplicates provider calls and duplicate assignments with distinct call IDs', async t => {
  const { runtime, conversation } = setup(t, async run => {
    if (run.task.reason !== 'user') return 'finished';
    const members = await run.tool('list_members', {}, 'list');
    const input = { member: members[1].id, text: 'one task' };
    const first = await run.tool('assign_task', input, 'a');
    assert.deepEqual(await run.tool('assign_task', input, 'a'), first);
    await assert.rejects(run.tool('assign_task', input, 'b'), /already queued/);
    return 'queued once';
  });
  runtime.send(conversation, 'Go', [], false);
  await until(() => runtime.snapshot(conversation).tasks.length === 3 && runtime.snapshot(conversation).activity.length === 0);
  assert.equal(runtime.snapshot(conversation).tasks.filter(item => item.reason === 'assignment').length, 1);
});

test('rejects spoofed sender, cross-project recipient, self-loop and non-lead assignment', async t => {
  const checks = [];
  const { runtime, conversation, worker, org, root, lead } = setup(t, async run => {
    const input = { member: lead.id, text: 'do work' };
    await assert.rejects(run.tool('send_message', { ...input, sender: lead.id }, 'spoof'));
    await assert.rejects(run.tool('assign_task', input, 'role'), /cannot delegate/);
    await assert.rejects(run.tool('send_message', { ...input, member: worker.id }, 'loop'), /cycle/);
    await assert.rejects(run.tool('send_message', { ...input, member: foreign.id }, 'foreign'), /outside/);
    checks.push('done');
    return 'checked';
  });
  const other = runtime.project(org.id, 'Other project', root, false);
  const foreign = runtime.saveMember({ ...worker, id: undefined, project: other.id, name: 'Other' });
  runtime.send(conversation, 'Check policy', [], false, worker.id);
  await until(() => checks.length === 1);
  assert.equal(runtime.snapshot(conversation).tasks.length, 1);
});

test('private turns block dispatch and do not enter another turn context', async t => {
  const prompts = [];
  const { runtime, conversation, worker, lead } = setup(t, async run => {
    prompts.push(run.prompt);
    if (run.task.private) await assert.rejects(run.tool('send_message', { member: worker.id, text: 'leak' }, 'forward'), /Private/);
    return run.task.private ? 'private response' : 'public response';
  });
  runtime.send(conversation, 'private-sample', [], true, lead.id);
  await until(() => runtime.snapshot(conversation).tasks[0].status === 'done');
  runtime.send(conversation, 'visible prompt', [], false, lead.id);
  await until(() => runtime.snapshot(conversation).tasks[1].status === 'done');
  assert.doesNotMatch(prompts[1], /private-sample|private response/);
});

test('team stop aborts active work, cancels queued work and blocks new sends', async t => {
  const { runtime, conversation } = setup(t, async run => { await delay(1_000, undefined, { signal: run.signal }); return 'late'; });
  runtime.send(conversation, 'First', [], false);
  runtime.send(conversation, 'Second', [], false);
  await until(() => runtime.snapshot(conversation).activity.length === 1);
  runtime.stop();
  assert.throws(() => runtime.send(conversation, 'Blocked', [], false), /stopped/);
  await until(() => runtime.snapshot(conversation).activity.length === 0);
  assert.deepEqual(runtime.snapshot(conversation).tasks.map(task => task.status), ['cancelled', 'cancelled']);
  runtime.resume();
  assert.equal(runtime.snapshot(conversation).stopped, false);
});

test('timeout interrupts an active adapter and explicit retry is bounded', async t => {
  const { runtime, conversation } = setup(t, async run => {
    await delay(1_000, undefined, { signal: run.signal });
    return 'unexpected';
  }, { timeout: 90 });
  const task = runtime.send(conversation, 'Deadline', [], false);
  for (let attempt = 1; attempt <= 3; attempt++) {
    await until(() => runtime.snapshot(conversation).activity.length === 0 &&
      runtime.snapshot(conversation).tasks[0].status === 'failed');
    assert.equal(runtime.snapshot(conversation).tasks[0].attempt, attempt);
    if (attempt < 3) runtime.retry(task.id);
  }
  assert.throws(() => runtime.retry(task.id), /cannot be retried/);
});

test('restart parks queued and running work for review', t => {
  const fixture = setup(t, async () => assert.fail('Recovered work must never auto-run'));
  const task = fixture.runtime.send(fixture.conversation, 'queued', [], false);
  const restored = fixture.restart().snapshot(fixture.conversation);
  assert.equal(restored.tasks[0].id, task.id);
  assert.equal(restored.tasks[0].status, 'interrupted');
});

test('approval gates result and denies escalation under project restrictions', async t => {
  const { runtime, conversation } = setup(t, async run => {
    const verdict = await run.tool('request_approval', { text: 'Publish this draft?' }, 'first');
    assert.deepEqual(verdict, { approved: true });
    assert.equal(await run.approval('Restricted write', false), false);
    return 'approval path checked';
  });
  runtime.send(conversation, 'Review this', [], false);
  await until(() => runtime.snapshot(conversation).approvals.length === 1);
  runtime.approve(runtime.snapshot(conversation).approvals[0].id, true);
  await until(() => runtime.snapshot(conversation).approvals.length === 2);
  const second = runtime.snapshot(conversation).approvals[1];
  assert.throws(() => runtime.approve(second.id, true), /exceed/);
  runtime.approve(second.id, false);
  await until(() => runtime.snapshot(conversation).tasks[0].status === 'done');
  assert.deepEqual(runtime.snapshot(conversation).approvals.map(item => item.status), ['allowed', 'denied']);
});

test('attachments are copied and scoped, and symlinks and oversized files are rejected', t => {
  const { runtime, root, project, conversation } = setup(t, async () => '');
  const source = join(root, 'draft.md');
  writeFileSync(source, 'approved document');
  const artifact = runtime.attach(conversation, source);
  writeFileSync(source, 'changed after attachment');
  assert.equal(runtime.artifact(conversation, artifact.id).text, 'approved document');
  const other = runtime.conversation(project.id, 'Private');
  assert.throws(() => runtime.artifact(other.id, artifact.id), /outside/);
  assert.throws(() => runtime.send(other.id, 'leak', [artifact.id], false), /outside/);
  const oversized = join(root, 'large.txt');
  writeFileSync(oversized, 'x'.repeat(65_537));
  assert.throws(() => runtime.attach(conversation, oversized), /64 KiB/);
  if (process.platform !== 'win32') {
    const link = join(root, 'linked.txt');
    symlinkSync(source, link);
    assert.throws(() => runtime.attach(conversation, link), /regular/);
  }
  const invalid = join(root, 'directory.txt');
  mkdirSync(invalid);
  assert.throws(() => runtime.attach(conversation, invalid), /regular/);
});

test('a selected model and reasoning must come from the adapter catalog', async t => {
  const { runtime, lead } = setup(t, async () => '');
  await runtime.discover('codex');
  assert.throws(() => runtime.saveMember({ ...lead, model: 'invented' }), /supported model/);
  assert.throws(() => runtime.saveMember({ ...lead, model: 'actual-option', effort: 'max' }), /supported model/);
  assert.equal(runtime.saveMember({ ...lead, model: 'actual-option', effort: 'medium' }).effort, 'medium');
});

test('simulation cannot be added to a real project and renderer IPC enforces input types', t => {
  const { runtime, lead } = setup(t, async () => '');
  assert.throws(() => runtime.saveMember({ ...lead, client: 'mock' }), /incompatible/);
  assert.equal(command.safeParse({ op: 'send', conversation: 'unknown' }).success, false);
  assert.equal(command.safeParse({ op: 'approve', id: randomUUID(), allow: 'yes' }).success, false);
});

test('chief drafts prompts, waits for confirmation, dispatches edited work and summarizes result once', async t => {
  const executions = [];
  const fixture = setup(t, async run => {
    executions.push(run.task.reason);
    if (run.task.reason === 'briefing') {
      await assert.rejects(run.tool('send_message', { member: fixture.worker.id, text: 'Premature' }, 'invalid'), /only draft/);
      return JSON.stringify([{ member: fixture.worker.id, rolePrompt: 'Original role', taskPrompt: 'Original task' }]);
    }
    assert.match(run.task.text, /worker-result/);
    return 'chief-summary';
  }, { worker: async run => {
    executions.push(run.task.reason);
    assert.match(run.prompt, /Edited task/);
    assert.match(run.prompt, /Edited role/);
    return 'worker-result';
  } });
  const { runtime, conversation, project, lead, worker } = fixture;
  runtime.setChief(project.id, lead.id);
  const draft = runtime.draftBriefs(conversation, 'Draft a plan');
  await until(() => runtime.snapshot(conversation).tasks[0].status === 'done');
  assert.deepEqual(executions, ['briefing']);
  const resumed = fixture.restart();
  assert.equal(resumed.snapshot().projects[0].chief, lead.id);
  assert.equal(resumed.snapshot(conversation).tasks[0].briefs[0].taskPrompt, 'Original task');
  const edited = [{ member: worker.id, rolePrompt: 'Edited role', taskPrompt: 'Edited task' }];
  resumed.dispatchBriefs(conversation, draft.id, edited, true);
  assert.throws(() => resumed.dispatchBriefs(conversation, draft.id, edited, true), /already dispatched/);
  await until(() => resumed.snapshot(conversation).messages.some(message => message.text === 'chief-summary'));
  assert.deepEqual(executions, ['briefing', 'briefed', 'result']);
  assert.equal(resumed.snapshot().members.find(member => member.id === worker.id).instructions, 'Edited role');
  assert.equal(resumed.snapshot(conversation).artifacts.length, 1);
});

test('chief rejects cross-conversation approval and model-invented foreign recipients', async t => {
  const fixture = setup(t, async () => JSON.stringify([{ member: randomUUID(), rolePrompt: '', taskPrompt: 'Do it' }]));
  const { runtime, conversation, project, lead, worker } = fixture;
  runtime.setChief(project.id, lead.id);
  const draft = runtime.draftBriefs(conversation, 'Bad draft');
  await until(() => runtime.snapshot(conversation).tasks[0].status === 'failed');
  assert.match(runtime.snapshot(conversation).tasks[0].error, /out-of-project/);
  const other = runtime.conversation(project.id, 'Other conversation');
  assert.throws(() => runtime.dispatchBriefs(other.id, draft.id, [{
    member: worker.id, rolePrompt: '', taskPrompt: 'Do it',
  }], false), /unavailable/);
});
