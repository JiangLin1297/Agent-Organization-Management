import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { fullBudget } from '../dist/shared/project-budget.js';
const dir = mkdtempSync(join(tmpdir(), 'aom-web-test-'));
const origin = 'http://127.0.0.1:4173';
const env = { ...process.env, AOM_WEB_DATA: dir, AOM_WEB_PASSWORD: 'local-test-password-123456', AOM_WEB_ORIGIN: origin };
let child;
async function start() {
 child = spawn(process.execPath, ['web/server.mjs'], { env, stdio: ['ignore','pipe','inherit'] });
 await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', code => reject(new Error('Server exited '+code))); });
}
async function stop() { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
const post = (url, data, cookie = '') => fetch(origin + url, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(data) });
try {
 await start();
 assert.equal((await fetch(origin+'/api/session')).status, 401);
 assert.equal((await post('/api/login',{password:'wrong'})).status, 401);
 let login = await post('/api/login',{password:env.AOM_WEB_PASSWORD}); assert.equal(login.status,200);
 let cookie = login.headers.get('set-cookie').split(';')[0];
 const cmd = async value => { const r = await post('/api/command',value,cookie); const out = await r.json(); assert.equal(out.ok,true,JSON.stringify(out)); return out.value; };
 const org = await cmd({op:'organization',name:'Test'});
 const project = await cmd({op:'project',organization:org.id,name:'Demo',demo:true});
 const snapshot = await cmd({op:'snapshot'}); const conv = snapshot.conversations[0];
 const direct = await cmd({op:'member-conversation',project:project.id,member:snapshot.members[0].id});
 await cmd({op:'send',conversation:direct.id,member:snapshot.members[0].id,text:'Private hello',attachments:[],private:true});
 await cmd({op:'send',conversation:conv.id,text:'Hello',attachments:[],private:false});
 await cmd({op:'plan-project',conversation:conv.id,goal:'Prepare a checklist',client:'mock',model:'',candidates:[{client:'mock',model:''}]});
 let draft; for (let i=0;i<100;i++) { const state=await cmd({op:'snapshot',conversation:conv.id}); draft=state.projectRuns.find(run=>run.status==='approval'); if(draft) break; await new Promise(resolve=>setTimeout(resolve,50)); }
 assert.ok(draft,'plan did not reach approval');
 await cmd({op:'approve-project',conversation:conv.id,run:draft.id,plan:draft.plan,budget:fullBudget(draft.plan)});
 const upload = await post('/api/upload',{conversation:conv.id,name:'hello.txt',content:Buffer.from('test content').toString('base64')},cookie);
 const artifact = await upload.json(); assert.equal(artifact.ok,true,JSON.stringify(artifact)); assert.equal(artifact.value.name,'hello.txt');
 const image = await post('/api/upload',{conversation:conv.id,name:'pixel.png',content:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aKsAAAAASUVORK5CYII='},cookie);
 assert.equal((await image.json()).ok,true);
 const download = await post('/api/artifact',{op:'artifact',conversation:conv.id,id:artifact.value.id},cookie);
 assert.equal(Buffer.from((await download.json()).value.content,'base64').toString(),'test content');
 const denied = await post('/api/artifact',{op:'artifact',conversation:direct.id,id:artifact.value.id},cookie); assert.equal(denied.status,400);
 const wrongOrigin = await fetch(origin+'/api/command',{method:'POST',headers:{Origin:'https://example.com','Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({op:'stop'})}); assert.equal(wrongOrigin.status,403);
 assert.equal((await post('/api/command',{op:'project',organization:org.id,name:'real',demo:false},cookie)).status,400);
 await stop(); await start();
 login = await post('/api/login',{password:env.AOM_WEB_PASSWORD}); cookie = login.headers.get('set-cookie').split(';')[0];
 const after = await (await post('/api/command',{op:'snapshot',conversation:conv.id},cookie)).json();
 assert.equal(after.value.projects[0].id, project.id); assert.equal(after.value.artifacts[0].name,'hello.txt');
 console.log('Web API checks passed: authentication, simulated project approval, chat, upload/download, real mode rejected, restart persistence.');
} finally { if (child && child.exitCode === null) await stop(); rmSync(dir,{recursive:true,force:true}); }
