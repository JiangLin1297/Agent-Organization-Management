import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { codexAdapter } from '../dist/main/codex.js';
import { Runtime } from '../dist/main/runtime.js';
import { Store } from '../dist/main/store.js';
import { fullBudget } from '../dist/shared/project-budget.js';

const model = 'gpt-5.6-luna';
const draft = Array.from({length:48}, (_, i) =>
  'Check ' + String(i + 1).padStart(2, '0') + ' | owner: release team | evidence: attach the dated test report.').join('\n');
const expected = draft.replace('Check 37 | owner: release team', 'Check 37 | owner: operations');
const goal = 'Deliver the supplied 48-line checklist. Owner of Check 37 must be operations. Preserve every other character. Output only the checklist, without code fences.';
const plan = {
  manager:'reviewer', members:['writer','reviewer'].map(key => ({key, name:key, role:key, candidate:'model-0',
    reportsTo:key === 'writer' ? 'reviewer' : null, instructions:'Follow the approved task.', rationale:'Independent writer and reviewer.'})),
  steps:[{key:'checklist', title:'Release checklist', assignee:'writer', reviewer:'reviewer', dependsOn:[],
    brief:goal, acceptance:'Check 37 specifies owner: operations. Preserve the 48 checklist entries. Do not add commentary.'}],
};

async function cycle(mode) {
  const root=mkdtempSync(join(tmpdir(),'aom-cycle-'));
  let offeredLine=false;
  const adapter = {
    async discover(){return {ready:true, detail:'Controlled test', models:[{id:model,name:model,efforts:[]}]};},
    async run(run) {
      const { stage,revision } = run.task.flow;
      if(stage === 'plan') return JSON.stringify(plan);
      if(stage === 'execute' && !revision) return draft;
      const packet=JSON.parse(run.prompt);
      if (mode === 'full') {
        delete packet.localEdit;
        if (stage==='execute') {
          packet.previous=draft;
          packet.revisionFormat='Return the entire corrected Markdown without fences.';
        }
      }
      if(stage==='execute') offeredLine=packet.previous !== draft;
      return codexAdapter.run({...run,prompt:JSON.stringify(packet)});
    },
  };
  const runtime=new Runtime(new Store(join(root,'s.sqlite')),{codex:adapter},join(root,'artifacts'),undefined,120000);
  try {
    const org=runtime.organization('Revision comparison');
    const project=runtime.project(org.id,'Synthetic checklist',root,false,true);
    const conv=runtime.snapshot().conversations.find(c=>c.project===project.id).id;
    async function waitFor(want) {
      const until=Date.now()+360000;
      while(Date.now()<until) {
        const state=runtime.snapshot(conv);
        if(state.projectRuns[0]?.status===want) return state;
        if(state.projectRuns[0]?.status==='blocked') throw Error(state.projectRuns[0].error);
        await delay(100);
      }
      throw Error('Timed out waiting for '+want);
    }
    await runtime.planProject(conv,goal,'codex',model);
    const proposal=(await waitFor('approval')).projectRuns[0];
    // The planner fixture refers to the first catalog key. Bind both seats to the explicit model.
    const candidate=proposal.candidates.find(c=>c.model===model);
    for(const seat of proposal.plan.members) seat.candidate=candidate.key;
    const start=Date.now();
    await runtime.approveProject(conv,proposal.id,proposal.plan,fullBudget(proposal.plan,true),true);
    const state=await waitFor('delivered');
    const turns=state.tasks.filter(t=>t.usage).map(t=>({stage:t.flow.stage,...t.usage}));
    assert.deepEqual(turns.map(t=>t.stage),['review','execute','review']);
    const file=runtime.artifact(conv,state.artifacts[0].id).text;
    const exact=file==='# Release checklist\n\n'+expected;
    console.log(JSON.stringify({mode, offeredLine, exact, turns,elapsedSeconds:Math.round((Date.now()-start)/1000)}));
    assert.ok(exact);
  } finally {
    runtime.shutdown();
    for(let i=0;i<50 && runtime.snapshot().activity.length;i++) await delay(100);
    runtime.db.close();rmSync(root,{recursive:true,force:true});
  }
}

if(process.env.AOM_LIVE==='1') {
  for(const mode of ['full','protocol']) await cycle(mode);
} else console.log('Set AOM_LIVE=1 for six metered review, revision and re-review turns.');
