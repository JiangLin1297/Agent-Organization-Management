import type { Command, DesktopApi, Result } from '../shared/domain.js';

type Reply = { ok: true; value: Result } | { ok: false; error: string };
const request = async (path: string, data: unknown): Promise<Reply> => {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  if (response.status === 401) { location.reload(); throw new Error('Sign in required.'); }
  return response.json() as Promise<Reply>;
};
function chooseFile(): Promise<File | undefined> {
  return new Promise(resolve => {
    const input = document.createElement('input'); input.type = 'file';
    input.accept = '.md,.txt,.csv,.json,.ts,.js,.py,.log,.yaml,.yml,.png,.jpg,.jpeg';
    input.onchange = () => resolve(input.files?.[0]); input.oncancel = () => resolve(undefined); input.click();
  });
}
function encode(bytes: Uint8Array) {
  let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
const api: DesktopApi = {
  async run(c: Command): Promise<Reply> {
    if (c.op === 'copy') { await navigator.clipboard.writeText(c.text); return { ok: true, value: null }; }
    if (c.op === 'attachment') {
      const file = await chooseFile(); if (!file) return { ok: true, value: null };
      if (file.size > 5 * 1024 * 1024) return { ok: false, error: 'File is too large.' };
      return request('/api/upload', { conversation: c.conversation, name: file.name, content: encode(new Uint8Array(await file.arrayBuffer())) });
    }
    if (c.op === 'artifact' || c.op === 'image-preview') {
      const reply = await request('/api/artifact', c);
      if (reply.ok && c.op === 'artifact' && reply.value && 'content' in reply.value) {
        const file = reply.value as unknown as { name: string; content: string };
        const a = document.createElement('a'); a.href = `data:application/octet-stream;base64,${file.content}`; a.download = file.name; a.click();
        return { ok: true, value: null };
      }
      return reply;
    }
    return request('/api/command', c);
  },
  subscribe(listener) { const stream = new EventSource('/api/events'); stream.onmessage = listener; return () => stream.close(); },
};
export async function startWeb() {
  if (window.aom) return;
  const session = await fetch('/api/session');
  if (!session.ok) {
    const container = document.getElementById('root')!;
    const form = document.createElement('form'); form.style.cssText = 'max-width:360px;margin:15vh auto;padding:24px;font:16px sans-serif';
    const title = document.createElement('h1'); title.textContent = 'AOM Studio';
    const label = document.createElement('label'); label.textContent = '单用户预览密码';
    const input = document.createElement('input'); input.type = 'password'; input.required = true; input.autocomplete = 'current-password'; input.style.cssText = 'display:block;width:100%;margin:12px 0;padding:10px';
    const button = document.createElement('button'); button.type = 'submit'; button.textContent = '登录';
    const message = document.createElement('p'); message.setAttribute('role', 'alert');
    label.append(input); form.append(title, label, button, message); container.append(form);
    await new Promise<void>(resolve => { form.onsubmit = event => { event.preventDefault(); button.disabled = true;
      void fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: input.value }) })
        .then(response => { if (response.ok) { form.remove(); resolve(); } else { message.textContent = '登录失败，请稍后重试。'; button.disabled = false; } })
        .catch(() => { message.textContent = '无法连接服务器。'; button.disabled = false; });
    }; });
  }
  window.aom = api;
}
