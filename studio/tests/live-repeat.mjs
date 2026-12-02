import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from '@playwright/test';

if (process.env.AOM_LIVE !== '1') throw Error('Set AOM_LIVE=1 to authorize the real repeat acceptance.');
const profile = 'E:/AOM/simulation-profile';
const output = 'E:/AOM/acceptance/period-two';
const projectId = 'bebc37cf-9de6-45d9-a5ff-da837bae6e2e';
const conversation = '9211e12e-ea03-43b3-b476-8f68a8f59f0a';
const sourceId = '702bf122-71e5-4994-8d89-593e7994a70a';
await mkdir(output, { recursive: true });
const report = { projectId, conversation, sourceId, started: new Date().toISOString(), outcome: 'started' };
let app;
try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), timeout: 30000 });
  const page = await app.firstWindow();
  await page.locator('#root .app-shell').waitFor();
  const command = async data => page.evaluate(async data => {
    const response = await window.aom.run(data);
    if (!response.ok) throw Error(response.error);
    return response.value;
  }, data);
  const before = await command({op:'snapshot', conversation});
  assert.ok(!before.tasks.some(t => ['queued', 'running'].includes(t.status)), 'Another task is active.');
  assert.ok(!before.projectRuns.some(r => ['planning', 'approval', 'running'].includes(r.status)), 'Another project is active.');
  const source = before.projectRuns.find(r => r.id === sourceId && r.project === projectId && r.status === 'delivered');
  assert.ok(source?.plan && source.members && source.plan.steps.length === 1 && source.plan.members.length === 2);
  const oldTasks = before.tasks.filter(t => t.flow?.run === sourceId);
  const writerId = oldTasks.find(t => t.flow?.stage === 'execute').member;
  const reviewerId = oldTasks.filter(t => t.flow?.stage === 'review').at(-1).member;
  const writer = before.members.find(m => m.id === writerId);
  const reviewer = before.members.find(m => m.id === reviewerId);
  assert.equal(writer.client, 'deepseek');
  assert.equal(reviewer.client, 'codex');
  assert.equal(reviewer.model, 'gpt-5.6-luna');
  report.writer = { id: writer.id, client: writer.client, model: writer.model };
  report.reviewer = { id: reviewer.id, client: reviewer.client, model: reviewer.model };
  await command({op:'repeat-project', conversation, run:sourceId});
  let state = await command({op:'snapshot', conversation});
  const proposal = state.projectRuns.find(r => r.repeatedFrom === sourceId && r.status === 'approval');
  assert.ok(proposal);
  report.proposalId = proposal.id;
  assert.equal(proposal.used, 0);
  assert.equal(state.tasks.filter(t => t.flow?.run === proposal.id).length, 0);
  assert.equal(state.tasks.length, before.tasks.length);
  assert.deepEqual(proposal.suggestedStaffing, source.members);
  report.beforeApproval = { agentRuns: proposal.used, projectTasks: 0, totalTasksUnchanged: true };
  const plan = structuredClone(proposal.plan);
  const step = plan.steps[0];
  assert.equal(source.members[step.assignee], writerId);
  assert.equal(source.members[step.reviewer], reviewerId);
  const goal = '合成测试第二期，日期 2026-12-02。请交付中文 Markdown《值班交接卡》；标识 AOM-PERIOD-TWO；以下均为虚构验收样例，不代表真实业务状态：当前状态为待交接，负责人为青禾，交接窗口为 09:30，待办事项为核对监控面板，升级联系人为蓝舟。只使用这些本期事实，不要沿用上期占位符或虚构签字、部署及验证结果。';
  step.brief = '根据本期合成样例撰写《值班交接卡》：日期 2026-12-02；标识 AOM-PERIOD-TWO；当前状态待交接；负责人青禾；交接窗口 09:30；待办事项核对监控面板；升级联系人蓝舟。明确标为虚构测试数据，不添加未给出的事实。';
  step.acceptance = '中文 Markdown 包含 AOM-PERIOD-TWO、2026-12-02、待交接、青禾、09:30、核对监控面板、蓝舟；标明这些是合成测试数据；不得包含上期 [待填写]，不得声称已经部署、测试通过或获得人工签字。';
  report.approval = { budget: 4, localHandoff: true, goal, brief: step.brief, acceptance: step.acceptance, staffing: proposal.suggestedStaffing };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('Proposal ready: zero agent runs; approving 4-run maximum using the original two employees.');
  await command({op:'approve-project',conversation,run:proposal.id,plan,budget:4,localHandoff:true,staffing:proposal.suggestedStaffing,goal});
  const end = Date.now()+360000;
  while (Date.now()<end) {
    state = await command({op:'snapshot', conversation});
    const run = state.projectRuns.find(r => r.id === proposal.id);
    if (['delivered','blocked','cancelled'].includes(run.status)) break;
    await delay(1000);
  }
  const run = state.projectRuns.find(r => r.id === proposal.id);
  const tasks = state.tasks.filter(t => t.flow?.run === proposal.id);
  report.status = run.status;
  report.used = run.used;
  report.error = run.error;
  report.turns = tasks.map(task => ({ stage: task.flow.stage, revision: task.flow.revision, status: task.status,
    member: task.member, client: state.members.find(m => m.id === task.member)?.client,
    model: state.members.find(m => m.id === task.member)?.model, usage: task.usage, error: task.error }));
  report.members = run.members;
  await writeFile(join(output,'report.json'), JSON.stringify(report,null,2), 'utf8');
  assert.equal(run.status,'delivered',run.error || 'Timed out or project did not deliver.');
  assert.deepEqual(run.members, source.members);
  assert.ok(tasks.some(t => t.flow.stage === 'execute' && t.member === writerId && t.status === 'done'));
  const review = tasks.filter(t => t.flow.stage === 'review').at(-1);
  assert.equal(review.member, reviewerId);
  assert.equal(review.status, 'done');
  report.review = JSON.parse(review.result);
  assert.equal(report.review.decision, 'pass');
  const receipt = state.messages.find(m => m.sender === 'Studio' && m.task && tasks.some(t => t.id === m.task) && m.attachments?.length)
    ?? state.messages.filter(m => m.sender === 'Studio' && m.attachments?.length).at(-1);
  assert.ok(receipt?.attachments?.length, 'No delivery artifact found.');
  const file = join(output, '交接卡.md');
  await app.evaluate(({dialog}, path) => { dialog.showSaveDialog = async () => ({canceled:false,filePath:path}); }, file);
  await command({op:'artifact', conversation, id:receipt.attachments[0]});
  const markdown = await readFile(file, 'utf8');
  for (const value of ['AOM-PERIOD-TWO','2026-12-02','待交接','青禾','09:30','核对监控面板','蓝舟']) assert.ok(markdown.includes(value), `Missing ${value}`);
  assert.ok(!markdown.includes('[待填写]'), 'Old placeholder is present.');
  report.artifact = file;
  report.verifiedValues = ['AOM-PERIOD-TWO','2026-12-02','待交接','青禾','09:30','核对监控面板','蓝舟'];
  report.outcome = 'passed';
  console.log(JSON.stringify(report));
} catch (error) {
  report.outcome = 'failed';
  report.failure = String(error?.stack ?? error);
  console.error(report.failure);
  process.exitCode = 1;
} finally {
  report.finished = new Date().toISOString();
  await writeFile(join(output,'report.json'),JSON.stringify(report,null,2),'utf8');
  if (app) await app.close();
}
