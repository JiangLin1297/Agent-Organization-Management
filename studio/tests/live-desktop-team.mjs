import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from '@playwright/test';
import { fullBudget } from '../dist/shared/project-budget.js';

const profile = process.env.AOM_LIVE_DESKTOP_PROFILE;
const output = process.env.AOM_LIVE_OUTPUT;
if (process.env.AOM_LIVE !== '1' || !profile || !output) {
  console.log('Set AOM_LIVE=1, AOM_LIVE_DESKTOP_PROFILE and AOM_LIVE_OUTPUT. Close that profile first. This creates a visible real project and uses the saved provider connections.');
} else {
  await mkdir(output, {recursive:true});
  const folder = await mkdtemp(join(resolve(output), 'workspace-'));
  const file = join(folder,'交接卡.md');
  const app = await electron.launch({ args:['.', '--user-data-dir='+resolve(profile)], cwd:process.cwd() });
  try {
    const page = await app.firstWindow();
    await page.locator('#root .app-shell').waitFor();
    const command = async data => page.evaluate(async data => {
      const response = await window.aom.run(data);
      if (!response.ok) throw Error(response.error);
      return response.value;
    }, data);
    const model = 'gpt-5.6-luna';
    const deep = await command({op:'discover',client:'deepseek'});
    assert.ok(deep.ready && deep.models.length, 'DeepSeek is not configured in this profile.');
    console.log('Selected saved DeepSeek model:',deep.models[0].id);
    await command({op:'test-connection',client:'deepseek'});
    console.log('DeepSeek real text request succeeded.');
    const codex = await command({op:'discover',client:'codex'});
    assert.ok(codex.ready && codex.models.some(m=>m.id===model),'Codex Luna unavailable.');
    await app.evaluate(({dialog},{folder,file})=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});
      dialog.showSaveDialog=async()=>({canceled:false,filePath:file});
    },{folder,file});
    const prior = await command({op:'snapshot'});
    const org = prior.organizations.find(o=>o.name==='AOM 真实验收') || await command({op:'organization',name:'AOM 真实验收'});
    const name = 'DeepSeek × Codex 联动 · '+new Date().toLocaleTimeString('zh-CN',{hour12:false});
    const project = await command({op:'project',organization:org.id,name,demo:false,emptyRoster:true,locale:'zh-CN'});
    await page.getByRole('button',{name,exact:true}).click();
    const conversation = (await command({op:'snapshot'})).conversations.find(c=>c.project===project.id).id;
    const marker = 'AOM-' + Math.random().toString(36).slice(2,9).toUpperCase();
    const box = page.locator('.composer textarea');
    await box.fill('请记住本次对话的标记 ' + marker + '。仅回复「收到」。');
    await box.press('Enter');
    const chooser = page.getByRole('dialog', {name:/Start a chat|开始对话/});
    const select = chooser.getByRole('combobox');
    const deepOption = select.locator('option').filter({hasText:new RegExp('^DeepSeek · '+deep.models[0].id+'$')});
    await deepOption.waitFor({state:'attached'});
    await select.selectOption(await deepOption.getAttribute('value'));
    await chooser.getByRole('button',{name:/Send message|发送消息/}).click();
    const stateQuery = () => command({op:'snapshot',conversation});
    async function waitReply(count) {
      const end = Date.now()+120000;
      while(Date.now()<end) {
        const state = await stateQuery();
        const chats = state.tasks.filter(task => task.reason==='user');
        if(chats.length===count && chats.at(-1).status==='done') return chats.at(-1);
        if(chats.at(-1)?.status==='failed') throw Error(chats.at(-1).error);
        await delay(200);
      }
      throw Error('Timed out waiting for chat reply');
    }
    await waitReply(1);
    await box.fill('上一条消息给出的标记是什么？仅回复标记本身。');
    await box.press('Enter');
    const reply = await waitReply(2);
    assert.equal(reply.result.trim(),marker);
    const assistant = (await stateQuery()).members.find(member => member.project===project.id);
    assert.equal(assistant.client,'deepseek');
    console.log('Direct DeepSeek chat passed a two-turn recall check.');
    const goal='只安排一项写作任务和两名员工。直接连接的 DeepSeek 担任撰写人，Codex gpt-5.6-luna 担任经理兼独立审核人。交付中文 Markdown《值班交接卡》，包含标识 AOM-CROSS-TEAM，以及当前状态、待办事项、升级联系人三个字段。所有字段值均为[待填写]，不要虚构业务事实或签字。';
    const started=Date.now();
    await command({op:'plan-project',conversation,goal,client:'codex',model,locale:'zh-CN',
      candidates:[{client:'codex',model},{client:'deepseek',model:deep.models[0].id}]});
    async function waitFor(status){
      const end=Date.now()+240000;
      while(Date.now()<end){
        const state=await command({op:'snapshot',conversation});
        const run=state.projectRuns.find(r=>r.project===project.id);
        if(run?.status===status)return {state,run};
        if(['blocked','cancelled'].includes(run?.status))throw Error(run.error||run.status);
        await delay(250);
      }
      throw Error('Timed out waiting for '+status);
    }
    const {state:before,run:draft}=await waitFor('approval');
    assert.deepEqual(before.tasks.filter(t=>t.flow).map(t=>t.flow.stage),['plan']);
    assert.equal(draft.candidates.length,2);
    const plan=draft.plan;
    assert.equal(plan.steps.length,1);assert.equal(plan.members.length,2);
    const step=plan.steps[0];
    const writer=plan.members.find(p=>p.key===step.assignee);
    const reviewer=plan.members.find(p=>p.key!==writer.key);
    step.reviewer=reviewer.key;
    writer.candidate=draft.candidates.find(c=>c.client==='deepseek'&&c.model===deep.models[0].id).key;
    reviewer.candidate=draft.candidates.find(c=>c.client==='codex'&&c.model===model).key;
    console.log('Approval gate passed; executing with DeepSeek, reviewing with Codex.');
    await command({op:'approve-project',conversation,run:draft.id,plan,budget:fullBudget(plan,true),localHandoff:true,staffing:{[writer.key]:assistant.id}});
    const {state,run}=await waitFor('delivered');
    const turns=state.tasks.filter(task=>task.flow).map(task=>{
      const person=state.members.find(m=>m.id===task.member)??run.planner;
      return {stage:task.flow.stage,client:person.client,model:person.model,status:task.status,usage:task.usage};
    });
    assert.ok(turns.some(t=>t.stage==='execute'&&t.client==='deepseek'&&t.usage?.output>0));
    assert.ok(turns.some(t=>t.stage==='review'&&t.client==='codex'&&t.usage?.output>0));
    const verdict=JSON.parse(state.tasks.filter(t=>t.flow?.stage==='review').at(-1).result);
    assert.equal(verdict.decision,'pass');
    const receipt=state.messages.find(m=>m.sender==='Studio'&&m.attachments?.length);
    await command({op:'artifact',conversation,id:receipt.attachments[0]});
    const markdown=await readFile(file,'utf8');
    for(const word of ['AOM-CROSS-TEAM','当前状态','待办事项','升级联系人']) assert.ok(markdown.includes(word));
    assert.equal((markdown.match(/\[待填写\]/g)??[]).length,3);
    await page.getByRole('button',{name:'deliverable-1.md',exact:true}).waitFor();
    await page.screenshot({path:join(folder,'delivered.png')});
    const report={name,conversation,folder,turns,verdict,chat:state.tasks.filter(t=>t.reason==='user').map(t=>t.usage),reusedWriter:run.members[writer.key]===assistant.id,seconds:Math.round((Date.now()-started)/1000)};
    await writeFile(join(folder,'report.json'),JSON.stringify(report,null,2),'utf8');
    console.log(JSON.stringify(report));
  } finally {await app.close();}
}
