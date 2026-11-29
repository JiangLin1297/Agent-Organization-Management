import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { claudeEnvironment } from '../dist/main/claude.js';

const fixture = { key: 'fixture-credential', model: 'fixture-model' };
const root = mkdtempSync(join(tmpdir(), 'aom-native-claude-'));
let returned = '';
let completed = false;
let authenticated = false;
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 25000);
const http = createServer(async (request, response) => {
  if (request.method !== 'POST' || !request.url?.startsWith('/v1/messages')) {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  authenticated ||= request.headers.authorization === `Bearer ${fixture.key}`;
  const teamTool = body.tools?.find(item => item.name === 'mcp__aom__submit_result');
  const priorToolResult = body.messages.some(item =>
    Array.isArray(item.content) && item.content.some(content => content.type === 'tool_result'));
  const invoke = teamTool && !priorToolResult;
  const content = invoke
    ? { type: 'tool_use', id: 'toolu_local_fixture', name: teamTool.name, input: { text: 'Native MCP fixture result' } }
    : { type: 'text', text: 'Verified completion.' };
  const message = { id: 'msg_local_fixture', type: 'message', role: 'assistant', model: fixture.model,
    content: [content], stop_reason: invoke ? 'tool_use' : 'end_turn', stop_sequence: null,
    usage: { input_tokens: 6, output_tokens: 5 } };
  if (!body.stream) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message));
    return;
  }
  const event = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  event('message_start', { message: { ...message, content: [], stop_reason: null } });
  const blank = invoke ? { ...content, input: {} } : { type: 'text', text: '' };
  event('content_block_start', { index: 0, content_block: blank });
  event('content_block_delta', { index: 0, delta: invoke
    ? { type: 'input_json_delta', partial_json: JSON.stringify(content.input) }
    : { type: 'text_delta', text: content.text } });
  event('content_block_stop', { index: 0 });
  event('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
  event('message_stop', {});
  response.end();
});
let session;
try {
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const mcp = createSdkMcpServer({ name: 'aom', version: '0.1.0', tools: [
    tool('submit_result', 'Submit the team result', { text: z.string() }, async args => {
      returned = args.text;
      return { content: [{ type: 'text', text: 'Accepted' }] };
    }),
  ] });
  const env = claudeEnvironment('deepseek', fixture, join(root, 'config'));
  env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${http.address().port}`;
  env.NO_PROXY = '127.0.0.1,localhost';
  session = query({ prompt: 'Call submit_result.', options: {
    env, cwd: root, abortController: controller, model: fixture.model, tools: [],
    settingSources: [], strictMcpConfig: true, persistSession: false, maxTurns: 4,
    mcpServers: { aom: mcp }, allowedTools: ['mcp__aom__submit_result'],
  } });
  for await (const event of session) {
    if (event.type === 'result' && event.subtype === 'success' && !event.is_error) {
      completed = true;
    }
  }
  assert.equal(authenticated, true);
  assert.equal(returned, 'Native MCP fixture result');
  assert.equal(completed, true);
  console.log('Actual Claude Code SDK/CLI completed an Anthropic-compatible exchange and invoked the in-process MCP tool against a loopback fixture.');
} finally {
  clearTimeout(timeout);
  session?.close();
  http.closeAllConnections();
  http.close();
  rmSync(root, { recursive: true, force: true });
}
