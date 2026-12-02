import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { createA2AAdapter } from '../dist/main/a2a.js';
import { Runtime } from '../dist/main/runtime.js';
import { Store } from '../dist/main/store.js';
import { mockAdapter } from '../dist/main/mock.js';
import { offeredTools } from '../dist/main/tools.js';
import { command } from '../dist/shared/domain.js';

const discovery = { ready: true, detail: 'Fixture', models: [{ id: 'actual-option', name: 'Actual option', efforts: ['medium'] }] };
const adapter = run => ({ discover: async () => discovery, run });

function setup(t, run, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aom-suite-'));
  const path = join(root, 'studio.sqlite');
  const artifacts = join(root, 'artifacts');
  const adapters = {
    codex: adapter(run), claude: options.workerAdapter ?? adapter(options.worker ?? run), mock: mockAdapter,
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
      assert.equal(run.task.text, 'Summarize delivered result');
      assert.deepEqual(JSON.parse(run.prompt).request, {
        kind: 'delegation', status: 'done', worker: fixture.worker.id, result: 'worker-output',
      });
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

test('result retry keeps the original handoff and originating history after restart', async t => {
  const returns = [];
  const fixture = setup(t, async run => {
    if (run.task.reason === 'result') {
      returns.push(JSON.parse(run.prompt));
      if (run.task.attempt === 1) throw new Error('summary unavailable');
      return 'summary recovered';
    }
    if (run.task.text === 'Originating request') {
      await run.tool('assign_task', { member: fixture.worker.id, text: 'Original worker assignment' }, 'assign');
    }
    return 'lead response';
  }, { worker: async run => {
    if (run.task.attempt === 1) throw new Error('original worker failure');
    return 'retried worker output';
  } });
  const { runtime, conversation, lead, worker } = fixture;
  runtime.send(conversation, 'Originating request', [], false);
  await until(() => runtime.snapshot(conversation).tasks.some(task => task.reason === 'result' && task.status === 'failed'));
  const restored = fixture.restart();
  const state = restored.snapshot(conversation);
  const assignment = state.tasks.find(task => task.reason === 'assignment');
  const summary = state.tasks.find(task => task.reason === 'result');
  restored.retry(assignment.id);
  await until(() => restored.db.get('tasks', assignment.id).result === 'retried worker output');
  for (let i = 0; i < 4; i++) restored.send(conversation, `Unrelated work ${i}`, [], false, lead.id);
  await until(() => restored.snapshot(conversation).tasks.filter(task => task.reason === 'user' && task.status === 'done').length === 5);
  restored.retry(summary.id);
  await until(() => restored.db.get('tasks', summary.id).result === 'summary recovered');

  assert.equal(restored.snapshot(conversation).tasks.filter(task => task.reason === 'result').length, 1);
  assert.deepEqual(returns[1].request, returns[0].request);
  assert.deepEqual(returns[1].request, { kind: 'delegation', status: 'failed', worker: worker.id, result: 'original worker failure' });
  assert.equal(returns[1].recentRelevantMessages.length, 6);
  assert.ok(returns[1].recentRelevantMessages.some(message => message.text === 'Originating request'));
  assert.ok(returns[1].recentRelevantMessages.some(message => message.text === 'Original worker assignment'));
  assert.doesNotMatch(JSON.stringify(returns[1]), /summary unavailable|retried worker output/);
});

test('result tasks written by older Studio versions remain retryable', async t => {
  const requests = [];
  const { runtime, conversation, lead, worker } = setup(t, async run => {
    requests.push(JSON.parse(run.prompt).request);
    return 'summary';
  });
  const records = [
    [{ worker: worker.id, status: 'done', result: 'Legacy result' }, { kind: 'delegation' }],
    [{ goal: 'Legacy goal', results: [{ name: 'Worker', status: 'done', result: 'Legacy brief' }] }, { kind: 'briefing' }],
    ['Unexpected older text', null],
  ];
  for (const [value, discriminant] of records) {
    const id = randomUUID();
    runtime.db.put('tasks', { id, conversation, member: lead.id, trace: id, path: [lead.id], reason: 'result',
      text: discriminant ? JSON.stringify(value) : value, attachments: [], private: false, status: 'interrupted',
      attempt: 1, deadline: 0 }, conversation);
    runtime.retry(id);
    await until(() => runtime.db.get('tasks', id).status === 'done');
    assert.deepEqual(requests.at(-1), discriminant ? { ...discriminant, ...value } : value);
  }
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

test('a member conversation keeps one recipient and its private history across restart', async t => {
  const prompts = [];
  const fixture = setup(t, async run => {
    prompts.push({ member: run.member.id, prompt: JSON.parse(run.prompt) });
    if (run.task.private) {
      await assert.rejects(run.tool('send_message', { member: fixture.worker.id, text: 'do not forward' }, 'forward'), /Private/);
    }
    return 'reply';
  });
  const { runtime, lead, worker, project, conversation, org, root } = fixture;
  const direct = runtime.memberConversation(project.id, lead.id);
  assert.equal(runtime.memberConversation(project.id, lead.id).id, direct.id);
  const anotherProject = runtime.project(org.id, 'Separate project', root, false);
  assert.throws(() => runtime.memberConversation(anotherProject.id, lead.id), /not found in this project/);
  assert.throws(() => runtime.send(direct.id, 'misroute', [], false, worker.id), /fixed recipient/);
  assert.throws(() => runtime.draftBriefs(direct.id, 'brief team'), /team conversation/);
  await assert.rejects(runtime.projectOptions(direct.id), /team conversation/);
  const first = runtime.send(direct.id, 'private direct context', [], false);
  assert.equal(first.member, lead.id);
  assert.equal(first.private, true);
  await until(() => runtime.snapshot(direct.id).tasks[0].status === 'done');
  const restored = fixture.restart();
  assert.equal(restored.memberConversation(project.id, lead.id).id, direct.id);
  restored.send(direct.id, 'follow up', [], false);
  await until(() => restored.snapshot(direct.id).tasks[1].status === 'done');
  assert.ok(prompts[1].prompt.recentRelevantMessages.some(message => message.text === 'private direct context'));
  restored.send(conversation, 'team request', [], false, lead.id);
  await until(() => restored.snapshot(conversation).tasks[0].status === 'done');
  assert.deepEqual(prompts[2].prompt.recentRelevantMessages, []);
  restored.removeMember(lead.id);
  assert.throws(() => restored.send(direct.id, 'unavailable', [], false), /address a member/);
  assert.equal(restored.snapshot(direct.id).messages.length, 4);
});

test('direct chat model is scoped, persisted and frozen per submitted task', async t => {
  const calls = [];
  const fixture = setup(t, async run => { calls.push([run.member.client, run.member.model]); return 'model reply'; });
  const { runtime, project, lead, worker, conversation } = fixture;
  const direct = runtime.memberConversation(project.id, lead.id);
  const other = runtime.memberConversation(project.id, worker.id);
  const choices = await runtime.chatModelOptions(direct.id);
  assert.ok(choices.candidates.some(c => c.client === 'claude' && c.model === 'actual-option'));
  await assert.rejects(runtime.setChatModel(direct.id, { client: 'mock', model: '' }), /no longer available/);
  await assert.rejects(runtime.setChatModel(conversation, { client: 'codex', model: '' }), /direct conversation/);
  await runtime.setChatModel(direct.id, { client: 'claude', model: 'actual-option' });
  const first = runtime.send(direct.id, 'first', [], true);
  await runtime.setChatModel(direct.id, { client: 'codex', model: 'actual-option' });
  const second = runtime.send(direct.id, 'second', [], true);
  await until(() => runtime.snapshot(direct.id).tasks.every(task => task.status === 'done'));
  assert.deepEqual(calls, [['claude', 'actual-option'], ['codex', 'actual-option']]);
  assert.equal(first.chatModel.client, 'claude');
  assert.equal(second.chatModel.client, 'codex');
  assert.equal(runtime.snapshot().members.find(m => m.id === lead.id).client, 'codex');
  assert.equal(runtime.snapshot().conversations.find(c => c.id === other.id).chatModel, undefined);
  const restored = fixture.restart();
  const state = restored.snapshot(direct.id);
  assert.deepEqual(state.conversations.find(c => c.id === direct.id).chatModel, { client: 'codex', model: 'actual-option' });
  assert.deepEqual(state.messages.filter(m => m.kind === 'agent').map(m => m.chatModel.client), ['claude', 'codex']);
  await restored.setChatModel(direct.id, null);
  assert.equal(restored.snapshot().conversations.find(c => c.id === direct.id).chatModel, undefined);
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

test('stopping a conversation leaves other conversations and the team running', async t => {
  const { runtime, conversation, project, lead, worker } = setup(t, async run => {
    await delay(800, undefined, { signal: run.signal }); return 'finished';
  });
  const other = runtime.conversation(project.id, 'Other').id;
  runtime.send(conversation, 'stop this turn', [], false, lead.id);
  runtime.send(other, 'finish this turn', [], false, worker.id);
  await until(() => runtime.snapshot(conversation).activity.length === 2);
  runtime.cancelConversation(conversation);
  assert.equal(runtime.snapshot(conversation).tasks[0].status, 'cancelled');
  assert.equal(runtime.snapshot(conversation).stopped, false);
  await until(() => runtime.snapshot(other).tasks[0].status === 'done');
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

test('project text reads require a one-time approval and reject paths outside the project', async t => {
  const { runtime, conversation, root } = setup(t, async run => {
    await assert.rejects(run.tool('read_project_file', { path: '../outside.txt' }, 'outside'), /relative path/);
    const file = await run.tool('read_project_file', { path: 'notes.txt' }, 'notes');
    assert.equal(file.text, 'Approved workspace text');
    return 'Read the selected file';
  });
  writeFileSync(join(root, 'notes.txt'), 'Approved workspace text');
  runtime.send(conversation, 'Read notes.txt', [], false);
  await until(() => runtime.snapshot(conversation).approvals.length === 1);
  const pending = runtime.snapshot(conversation).approvals[0];
  assert.match(pending.description, /notes.txt/);
  assert.equal(pending.status, 'pending');
  runtime.approve(pending.id, true);
  await until(() => runtime.snapshot(conversation).tasks[0].status === 'done');
});

for (const outcome of ['applied', 'denied', 'stale']) {
  test(`an exact project file edit is ${outcome} after its one-time review`, async t => {
    const edit = { path: 'notes.md', oldText: 'Status: draft', newText: 'Status: reviewed' };
    const before = '\ufeff# Notes\r\nStatus: draft\r\n';
    const concurrent = '\ufeff# Notes\r\nStatus: draft\r\nAnother writer added a note.\r\n';
    let finished = false;
    const { runtime, conversation, root } = setup(t, async run => {
      assert.ok(offeredTools(run).includes('propose_project_file_edit'));
      assert.ok(!offeredTools({ ...run, project: { ...run.project, demo: true } }).includes('propose_project_file_edit'));
      assert.ok(!offeredTools({ ...run, task: { ...run.task, reason: 'assignment' } }).includes('propose_project_file_edit'));
      await assert.rejects(run.tool('propose_project_file_edit', { ...edit, path: '../outside.md' }, 'outside'), /relative path/);
      await assert.rejects(run.tool('propose_project_file_edit', { ...edit, path: 'app.js' }, 'invalid-extension'), /\.md or \.txt/);
      const receipt = run.tool('propose_project_file_edit', edit, 'edit');
      const duplicate = run.tool('propose_project_file_edit', edit, 'edit');
      await assert.rejects(run.tool('propose_project_file_edit', { ...edit, newText: 'Different' }, 'edit'), /already proposed/);
      assert.deepEqual(await receipt, { path: edit.path, outcome });
      assert.deepEqual(await duplicate, { path: edit.path, outcome });
      assert.deepEqual(await run.tool('propose_project_file_edit', edit, 'edit'), { path: edit.path, outcome });
      finished = true;
      return 'Edit decision handled';
    });
    const target = join(root, edit.path);
    writeFileSync(target, before);
    runtime.send(conversation, 'Change the status in notes.md to reviewed.', [], false);
    await until(() => runtime.snapshot(conversation).approvals.length === 1);
    const [approval] = runtime.snapshot(conversation).approvals;
    assert.equal(approval.status, 'pending');
    assert.deepEqual(approval.fileEdit, edit);
    assert.equal(readFileSync(target, 'utf8'), before);
    if (outcome === 'stale') writeFileSync(target, concurrent);
    runtime.approve(approval.id, outcome !== 'denied');
    assert.throws(() => runtime.approve(approval.id, true), /no longer pending/);
    await until(() => runtime.snapshot(conversation).tasks.some(task => task.status === 'done' || task.status === 'failed'));
    const state = runtime.snapshot(conversation);
    assert.equal(state.tasks[0].error, undefined);
    assert.equal(finished, true);
    assert.equal(state.approvals.length, 1);
    assert.equal(state.approvals[0].status, outcome === 'denied' ? 'denied' : 'allowed');
    assert.equal(state.approvals[0].fileEdit.outcome, outcome === 'denied' ? undefined : outcome);
    const expected = outcome === 'applied' ? before.replace(edit.oldText, edit.newText) : outcome === 'stale' ? concurrent : before;
    assert.equal(readFileSync(target, 'utf8'), expected);
  });
}

test('a real user turn lists only approved directory names and needs separate file read approval', async t => {
  const { runtime, conversation, root } = setup(t, async run => {
    assert.ok(offeredTools(run).includes('list_project_directory'));
    assert.ok(!offeredTools({ ...run, project: { ...run.project, demo: true } }).includes('list_project_directory'));
    for (const path of ['..', '../workspace', root, 'workspace/private', 'workspace/.hidden']) {
      await assert.rejects(run.tool('list_project_directory', { path }, path), /relative path/);
    }
    await assert.rejects(run.tool('list_project_directory', { path: 'workspace/link' }, 'link'), /cannot follow links/);
    const listing = await run.tool('list_project_directory', { path: 'workspace' }, 'shared');
    assert.deepEqual(listing, {
      path: 'workspace',
      entries: [{ name: 'nested', kind: 'directory' }, { name: 'notes.txt', kind: 'file' }],
      truncated: false,
    });
    await assert.rejects(run.tool('list_project_directory', { path: '.' }, 'shared'), /not approved/);
    const file = await run.tool('read_project_file', { path: 'workspace/notes.txt' }, 'shared');
    assert.deepEqual(file, { path: 'workspace/notes.txt', text: 'Only released by file approval' });
    await assert.rejects(run.tool('read_project_file', { path: 'workspace/nested/detail.md' }, 'shared'), /not approved/);
    return 'Directory and file approvals checked';
  });
  const directory = join(root, 'workspace');
  for (const name of ['nested', 'private', '.hidden']) mkdirSync(join(directory, name), { recursive: true });
  writeFileSync(join(directory, 'notes.txt'), 'Only released by file approval');
  writeFileSync(join(directory, 'nested', 'detail.md'), 'Nested content');
  for (const name of ['.env', 'awsCredentials.json', 'secret.pem', 'id_ed25519']) {
    writeFileSync(join(directory, name), 'Fixture credential');
  }
  symlinkSync(join(directory, 'nested'), join(directory, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  runtime.send(conversation, 'Find the workspace notes', [], false);
  for (const [index, [label, allowed]] of [
    [/^List names .*workspace$/, true],
    [/^List names .*project root/, false],
    [/^Read local project file.*notes\.txt$/, true],
    [/^Read local project file.*detail\.md$/, false],
  ].entries()) {
    await until(() => runtime.snapshot(conversation).approvals.length === index + 1);
    const approval = runtime.snapshot(conversation).approvals[index];
    assert.equal(approval.status, 'pending');
    assert.match(approval.description, label);
    runtime.approve(approval.id, allowed);
  }
  await until(() => runtime.snapshot(conversation).tasks[0].status === 'done');
});

test('project directory listings are bounded and blocked in delegated turns', async t => {
  const fixture = setup(t, async run => {
    if (run.task.reason === 'result') return 'Checked worker restrictions';
    const listing = await run.tool('list_project_directory', { path: '.' }, 'root');
    assert.equal(listing.entries.length, 100);
    assert.equal(listing.truncated, true);
    await run.tool('assign_task', { member: fixture.worker.id, text: 'Try browsing' }, 'assign');
    return 'Listed the root';
  }, { worker: async run => {
    assert.ok(!offeredTools(run).includes('list_project_directory'));
    await assert.rejects(run.tool('list_project_directory', { path: '.' }, 'delegated'), /direct request/);
    return 'Delegated listing blocked';
  } });
  const { runtime, conversation, root } = fixture;
  for (let count = 0; count < 110; count++) writeFileSync(join(root, `entry-${count}.txt`), '');
  runtime.send(conversation, 'List the project files', [], false);
  await until(() => runtime.snapshot(conversation).approvals.length === 1);
  runtime.approve(runtime.snapshot(conversation).approvals[0].id, true);
  await until(() => runtime.snapshot(conversation).tasks.some(task => task.reason === 'result' && task.status === 'done'));
  const state = runtime.snapshot(conversation);
  assert.equal(state.tasks.find(task => task.reason === 'assignment').status, 'done');
  assert.equal(state.approvals.length, 1);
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
    const prompt = JSON.parse(run.prompt);
    assert.deepEqual(prompt.request, { kind: 'briefing', goal: 'Draft a plan',
      results: [{ name: 'Worker', status: 'done', result: 'worker-result' }] });
    assert.ok(prompt.recentRelevantMessages.every(message => message.text !== 'Draft a plan'));
    return 'chief-summary';
  }, { worker: async run => {
    executions.push(run.task.reason);
    const prompt = JSON.parse(run.prompt);
    assert.equal(prompt.request, 'Edited task');
    assert.equal(prompt.approvedRolePrompt, 'Edited role');
    assert.equal(prompt.responsibilities, undefined);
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


test('delegates a worker task to a loopback A2A HTTP agent and returns its result', async t => {
  const seen = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const call = JSON.parse(raw);
    seen.push({ auth: req.headers.authorization, call });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: { kind: 'message', role: 'agent', messageId: 'answer', parts: [{ kind: 'text', text: 'external worker result' }] } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const connection = { key: 'fixture-secret', model: 'agent', endpoint: `http://127.0.0.1:${server.address().port}` };
  const workerAdapter = createA2AAdapter(() => connection);
  const { runtime, conversation } = setup(t, async run => {
    if (run.task.reason === 'result') return 'lead received external result';
    const members = await run.tool('list_members', {}, 'list');
    await run.tool('assign_task', { member: members.find(member => member.name === 'Worker').id, text: 'Write checklist' }, 'assign');
    return 'delegated';
  }, { workerAdapter });
  runtime.send(conversation, 'Delegate', [], false);
  await until(() => runtime.snapshot(conversation).messages.some(message => message.text === 'lead received external result'));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].auth, 'Bearer fixture-secret');
  assert.equal(seen[0].call.method, 'message/send');
  assert.ok(!JSON.stringify(seen[0].call).includes('fixture-secret'));
  assert.ok(runtime.snapshot(conversation).tasks.some(task => task.result === 'external worker result'));
});
