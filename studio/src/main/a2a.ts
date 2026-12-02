import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { localEndpoint } from '../shared/connections.js';
import type { Adapter } from './adapter.js';
import { promptText } from './codex.js';
import { configuredCatalog, type GetConfig } from './provider.js';

const part = z.object({ kind: z.literal('text'), text: z.string().max(32000) });
const resultSchema = z.object({
  kind: z.enum(['message', 'task']), parts: z.array(part).optional(), id: z.string().max(256).optional(),
  status: z.object({ state: z.string(), message: z.object({ parts: z.array(part) }).optional() }).optional(),
  artifacts: z.array(z.object({ parts: z.array(part) })).max(32).optional(),
});

// Studio reads output from artifacts or status. In A2A v0.3, zero may mean unlimited.
const historyLength = 1;

export function createA2AAdapter(get: GetConfig, request = fetch): Adapter {
  async function rpc(endpoint: string, key: string, method: string, params: unknown, signal: AbortSignal) {
    const id = randomUUID();
    try {
      const response = await request(endpoint, { method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
      if (!response.ok) { await response.body?.cancel(); throw new Error('HTTP error'); }
      const data = z.object({ jsonrpc: z.literal('2.0'), id: z.string(), result: resultSchema }).parse(await response.json());
      if (data.id !== id) throw new Error('Mismatched response');
      return data.result;
    } catch {
      signal.throwIfAborted();
      throw new Error('A2A request failed. Check the endpoint, agent and connection.');
    }
  }
  async function exchange(text: string, signal: AbortSignal) {
    const config = get('a2a');
    if (!config?.endpoint || !localEndpoint(config.endpoint)) throw new Error('Configure a local A2A endpoint in Settings first.');
    let value = await rpc(config.endpoint, config.key, 'message/send', {
      message: { kind: 'message', role: 'user', messageId: randomUUID(), parts: [{ kind: 'text', text }] },
      configuration: { blocking: true, acceptedOutputModes: ['text/plain'], historyLength },
    }, signal);
    for (let i = 0; value.kind === 'task' && ['submitted', 'working'].includes(value.status?.state ?? '') && i < 60; i++) {
      if (!value.id) throw new Error('A2A task has no ID.');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 1000);
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
      value = await rpc(config.endpoint, config.key, 'tasks/get', { id: value.id, historyLength }, signal);
    }
    if (value.kind === 'task' && value.status?.state !== 'completed') throw new Error(`A2A task did not complete (${value.status?.state ?? 'unknown'}).`);
    const parts = value.kind === 'message' ? value.parts : value.artifacts?.flatMap(item => item.parts) ?? value.status?.message?.parts;
    const output = parts?.map(item => item.text).join('\n').slice(0, 32000).trim();
    if (!output) throw new Error('A2A agent returned no text.');
    return output;
  }
  return {
    async discover() { return configuredCatalog('a2a', get); },
    async test() { await exchange('Reply with the word OK.', AbortSignal.timeout(25000)); },
    async run(run) {
      if (run.attachments.some(file => file.imagePath)) throw new Error('This A2A connection accepts text only.');
      const text = await exchange(promptText(run), run.signal);
      run.delta(text);
      return text;
    },
  };
}
