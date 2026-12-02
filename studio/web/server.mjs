import { createServer } from 'node:http';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, extname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command } from '../dist/shared/domain.js';
import { Runtime } from '../dist/main/runtime.js';
import { fetchSweRanking } from '../dist/main/hr-ranking.js';
import { Store } from '../dist/main/store.js';
import { mockAdapter } from '../dist/main/mock.js';

// This server is deliberately restricted to loopback and simulated adapters.
const data = process.env.AOM_WEB_DATA;
const password = process.env.AOM_WEB_PASSWORD;
const origin = process.env.AOM_WEB_ORIGIN;
if (!data || !password || password.length < 20 || !origin) throw new Error('Set AOM_WEB_DATA, AOM_WEB_ORIGIN and a password of at least 20 characters.');
const parsedOrigin = new URL(origin);
if (!['https:', 'http:'].includes(parsedOrigin.protocol) || parsedOrigin.origin !== origin ||
    (parsedOrigin.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(parsedOrigin.hostname))) throw new Error('Origin must be HTTPS or localhost for local testing.');
const root = resolve(data);
mkdirSync(root, { recursive: true, mode: 0o700 });
const sessions = new Map();
const listeners = new Set();
const runtime = new Runtime(new Store(join(root, 'studio.sqlite')), { mock: mockAdapter }, join(root, 'artifacts'), () => {
  for (const res of listeners) res.write('data: changed\n\n');
});
const renderer = fileURLToPath(new URL('../dist/renderer/', import.meta.url));
const salt = randomBytes(32);
const expected = scryptSync(password, salt, 32);
let attempts = [];
function send(res, status, body, headers = {}) { res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }); res.end(body); }
function json(res, status, value, headers = {}) { send(res, status, JSON.stringify(value), { 'Content-Type': 'application/json', ...headers }); }
function authorized(req) {
  const id = /(?:^|;\s*)aom_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  const expiry = id && sessions.get(id);
  if (!expiry || expiry < Date.now()) { if (id) sessions.delete(id); return false; }
  return true;
}
async function body(req, max = 7_100_000) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) throw new Error('Request too large.'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function run(c) {
  let value = null;
  switch (c.op) {
    case 'hr-ranking': value = await fetchSweRanking(); break;
    case 'project-evidence': value = runtime.projectEvidence(c.project); break;
    case 'snapshot': value = runtime.snapshot(c.conversation); break;
    case 'organization': value = runtime.organization(c.name); break;
    case 'project': {
      if (!c.demo) throw new Error('Only simulated projects are available.');
      const dir = join(root, 'projects', randomUUID()); mkdirSync(dir, { recursive: true, mode: 0o700 });
      value = runtime.project(c.organization, c.name, dir, true, c.emptyRoster, c.locale); break;
    }
    case 'conversation': value = runtime.conversation(c.project, c.name); break;
    case 'update-project': value = runtime.updateProject(c.project, c.changes); break;
    case 'update-conversation': value = runtime.updateConversation(c.conversation, c.changes); break;
    case 'chat-model-options': value = await runtime.chatModelOptions(c.conversation); break;
    case 'chat-model': value = await runtime.setChatModel(c.conversation, c.selection); break;
    case 'member-conversation': value = runtime.memberConversation(c.project, c.member); break;
    case 'member': if (c.data.client !== 'mock') throw new Error('Simulation only.'); value = runtime.saveMember(c.data, c.onlyIfEmpty); break;
    case 'remove': runtime.removeMember(c.id); break;
    case 'discover': if (c.client !== 'mock') throw new Error('Simulation only.'); value = await runtime.discover(c.client); break;
    case 'chief': runtime.setChief(c.project, c.member); break;
    case 'draft-briefs': runtime.draftBriefs(c.conversation, c.goal); break;
    case 'dispatch-briefs': runtime.dispatchBriefs(c.conversation, c.task, c.briefs, c.saveRoles); break;
    case 'project-options': value = await runtime.projectOptions(c.conversation); break;
    case 'plan-project': if (c.client !== 'mock') throw new Error('Simulation only.'); await runtime.planProject(c.conversation, c.goal, c.client, c.model, c.locale, c.candidates); break;
    case 'template-project': await runtime.templateProject(c.conversation, c.goal, c.template, c.locale, c.candidates); break;
    case 'repeat-project': await runtime.repeatProject(c.conversation, c.run); break;
    case 'approve-project': await runtime.approveProject(c.conversation, c.run, c.plan, c.budget, c.localHandoff, c.staffing, c.goal, c.parallel); break;
    case 'retry-project-stage': runtime.retryProjectStage(c.conversation,c.run,c.task); break;
    case 'cancel-project': runtime.cancelProject(c.conversation, c.run); break;
    case 'record-delivery-decision': runtime.recordDeliveryDecision(c.conversation, c.run, c.data); break;
    case 'send': runtime.send(c.conversation, c.text, c.attachments, c.private, c.member); break;
    case 'stop': runtime.stop(); break;
    case 'resume': runtime.resume(); break;
    case 'cancel': runtime.cancel(c.id); break;
    case 'cancel-conversation': runtime.cancelConversation(c.conversation); break;
    case 'retry': runtime.retry(c.id); break;
    case 'approve': runtime.approve(c.id, c.allow); break;
    default: throw new Error('This desktop operation is unavailable in the web preview.');
  }
  return value;
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (req.method === 'POST' && req.headers.origin !== origin) return json(res, 403, { error: 'Invalid origin.' });
    if (url.pathname === '/api/login' && req.method === 'POST') {
      attempts = attempts.filter(time => time > Date.now() - 60_000);
      if (attempts.length >= 5) return json(res, 429, { error: 'Try again later.' });
      attempts.push(Date.now());
      const input = await body(req, 4096);
      const supplied = scryptSync(typeof input.password === 'string' ? input.password.slice(0, 1024) : '', salt, 32);
      if (!timingSafeEqual(supplied, expected)) return json(res, 401, { error: 'Incorrect password.' });
      attempts = []; const token = randomBytes(32).toString('hex'); sessions.clear(); sessions.set(token, Date.now() + 12 * 3600_000);
      return json(res, 200, { ok: true }, { 'Set-Cookie': `aom_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${parsedOrigin.protocol === 'https:' ? '; Secure' : ''}` });
    }
    if (url.pathname.startsWith('/api/') && !authorized(req)) return json(res, 401, { error: 'Sign in required.' });
    if (url.pathname === '/api/session') return json(res, 200, { ok: true });
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n'); listeners.add(res); req.on('close', () => listeners.delete(res)); return;
    }
    if (url.pathname === '/api/command' && req.method === 'POST') {
      const parsed = command.safeParse(await body(req));
      if (!parsed.success) return json(res, 400, { ok: false, error: 'Invalid command.' });
      try { return json(res, 200, { ok: true, value: await run(parsed.data) }); }
      catch (e) { return json(res, 400, { ok: false, error: e instanceof Error ? e.message : 'Operation failed.' }); }
    }
    if (url.pathname === '/api/upload' && req.method === 'POST') {
      const input = await body(req); const parsed = command.safeParse({ op: 'attachment', conversation: input.conversation });
      if (!parsed.success || typeof input.name !== 'string' || typeof input.content !== 'string' || input.content.length > 7_000_000) throw new Error('Invalid upload.');
      const name = basename(input.name.replaceAll('\\', '/')); const ext = extname(name).toLowerCase();
      if (!['.md','.txt','.csv','.json','.ts','.js','.py','.log','.yaml','.yml','.png','.jpg','.jpeg'].includes(ext)) throw new Error('Unsupported file.');
      const tmpDir = join(root, 'upload-' + randomUUID()); mkdirSync(tmpDir, { mode: 0o700 });
      const tmp = join(tmpDir, name);
      try { writeFileSync(tmp, Buffer.from(input.content, 'base64'), { flag: 'wx', mode: 0o600 }); return json(res, 200, { ok: true, value: runtime.attach(parsed.data.conversation, tmp) }); }
      finally { rmSync(tmpDir, { recursive: true, force: true }); }
    }
    if (url.pathname === '/api/artifact' && req.method === 'POST') {
      const parsed = command.safeParse(await body(req, 4096));
      if (!parsed.success || !['artifact', 'image-preview'].includes(parsed.data.op)) throw new Error('Invalid request.');
      const c = parsed.data; if (c.op !== 'artifact' && c.op !== 'image-preview') throw new Error('Invalid request.');
      const f = runtime.artifact(c.conversation, c.id);
      if (c.op === 'image-preview') return json(res, 200, { ok: true, value: f.imagePath ? { dataUrl: `data:image/${f.artifact.image};base64,${runtime.imageBytes(f.imagePath).toString('base64')}` } : null });
      return json(res, 200, { ok: true, value: { name: f.artifact.name, content: (f.imagePath ? runtime.imageBytes(f.imagePath) : Buffer.from(f.text ?? '')).toString('base64') } });
    }
    if (req.method !== 'GET') return send(res, 404, 'Not found');
    const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^(index\.html|assets\/[A-Za-z0-9._-]+)$/.test(path)) return send(res, 404, 'Not found');
    let bytes = readFileSync(join(renderer, path));
    if (path === 'index.html') bytes = Buffer.from(bytes.toString().replace("connect-src 'none'", "connect-src 'self'"));
    return send(res, 200, bytes, { 'Content-Type': path.endsWith('.html') ? 'text/html; charset=utf-8' : path.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
  } catch { return json(res, 400, { ok: false, error: 'Request failed.' }); }
});
server.listen(Number(process.env.AOM_WEB_PORT || 4173), '127.0.0.1', () => console.log('AOM web preview listening on loopback'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { for (const res of listeners) res.end(); server.close(() => { runtime.shutdown(); process.exit(0); }); });
