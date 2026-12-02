import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProviderAdapter } from '../dist/main/provider.js';
import { claudeEnvironment, createClaudeAdapter } from '../dist/main/claude.js';
import { providerProfiles, providers } from '../dist/shared/connections.js';

const configs = Object.fromEntries(providers.map(provider => [provider, { key: 'fixture-token-' + provider, model: 'fixture-model-' + provider }]));
const projectResults = {
  plan: JSON.stringify({ manager: 'lead', members: [{ key: 'lead', name: 'Coordinator', role: 'Coordinator',
    candidate: 'connected', reportsTo: null, instructions: 'Draft the deliverable', rationale: 'Can execute the task' }],
  steps: [{ key: 'draft', title: 'Draft the deliverable', assignee: 'lead', reviewer: null, dependsOn: [],
    brief: 'Write the requested deliverable', acceptance: 'State the concrete outputs' }] }),
  execute: '# Deliverable\n\nFixture output.',
  review: '{"decision":"pass","feedback":"Meets the criteria."}',
  deliver: 'Delivered the independently reviewed work.',
};

for (const provider of providers.filter(name => name !== 'a2a')) {
  test(`${provider} routes credentials only to its official endpoint and completes a scoped tool roundtrip`, async () => {
    const messages = [];
    const transport = async (url, request) => {
      assert.equal(url, providerProfiles[provider].api + '/chat/completions');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers.authorization, 'Bearer ' + configs[provider].key);
      const body = JSON.parse(request.body);
      assert.equal(body.model, configs[provider].model);
      assert.ok(!request.body.includes(configs[provider].key));
      messages.push(body.messages);
      return Response.json({ choices: [{ message: messages.length === 1
        ? { content: null, tool_calls: [{ id: 'tool-1', type: 'function', function: { name: 'list_members', arguments: '{}' } }] }
        : { content: 'Verified test reply' } }] });
    };
    const adapter = createProviderAdapter(provider, name => configs[name], transport);
    assert.equal((await adapter.discover()).models[0].id, configs[provider].model);
    const result = await adapter.run({
      member: {}, prompt: 'fixture', attachments: [], signal: new AbortController().signal,
      delta: () => {}, tool: async name => { assert.equal(name, 'list_members'); return ['Lead']; },
    });
    assert.equal(result, 'Verified test reply');
    assert.deepEqual(messages[1].at(-1), { role: 'tool', tool_call_id: 'tool-1', content: '["Lead"]' });
  });

  test(`${provider} completes every project stage in one text request without tools`, async () => {
    for (const [stage, expected] of Object.entries(projectResults)) {
      let requests = 0;
      const deltas = [];
      const usage = [];
      const adapter = createProviderAdapter(provider, name => configs[name], async (_url, request) => {
        assert.equal(++requests, 1);
        const body = JSON.parse(request.body);
        assert.equal(Object.hasOwn(body, 'tools'), false);
        assert.equal(body.max_tokens, 4096);
        assert.match(body.messages[0].content, /final response/);
        assert.equal(body.messages[1].content, stage);
        return Response.json({ choices: [{ message: { content: expected } }],
          usage: { prompt_tokens: 40, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 8 } } });
      });
      const result = await adapter.run({
        member: {}, task: { reason: 'project', flow: { run: 'fixture', stage } },
        prompt: stage, attachments: [], signal: new AbortController().signal,
        delta: value => deltas.push(value), usage: value => usage.push(value),
        tool: () => assert.fail('A project stage must not invoke tools'),
      });
      assert.equal(requests, 1);
      assert.equal(result, expected);
      assert.deepEqual(deltas, [expected]);
      assert.deepEqual(usage, [{ input: 40, output: 12, cachedInput: 8 }]);
    }
  });
}

test('a text-only project stage rejects an unsolicited tool call', async () => {
  let requests = 0;
  const calls = [];
  const deltas = [];
  const adapter = createProviderAdapter('deepseek', () => configs.deepseek, async () => {
    requests++;
    return Response.json({ choices: [{ message: { content: 'Unfinished output', tool_calls: [{
      id: 'progress', type: 'function', function: { name: 'report_progress', arguments: '{"text":"Working"}' },
    }] } }] });
  });
  await assert.rejects(adapter.run({
    member: {}, task: { flow: { run: 'fixture', stage: 'execute' } },
    prompt: 'Execute the task', attachments: [], signal: new AbortController().signal,
    delta: value => deltas.push(value), tool: async name => calls.push(name),
  }), /tool call during a text-only project stage/);
  assert.equal(requests, 1);
  assert.deepEqual(calls, []);
  assert.deepEqual(deltas, []);
});

test('interactive delegation dispatches an advertised tool and denies an unadvertised tool', async () => {
  const args = { member: 'worker', text: 'Draft the requested section' };
  const calls = [];
  const adapter = createProviderAdapter('deepseek', () => configs.deepseek, async (_url, request) => {
    const body = JSON.parse(request.body);
    assert.ok(body.tools.some(item => item.function.name === 'assign_task'));
    assert.ok(body.tools.every(item => item.function.name !== 'read_project_file'));
    if (body.messages.length === 2) return Response.json({ choices: [{ message: { tool_calls: [
      { id: 'assign', type: 'function', function: { name: 'assign_task', arguments: JSON.stringify(args) } },
      { id: 'read', type: 'function', function: { name: 'read_project_file', arguments: '{"path":"fixture.md"}' } },
    ] } }] });
    const [accepted, rejected] = body.messages.slice(-2);
    assert.deepEqual(accepted, { role: 'tool', tool_call_id: 'assign', content: '{"accepted":true}' });
    assert.equal(rejected.tool_call_id, 'read');
    assert.match(JSON.parse(rejected.content).error, /scope/);
    return Response.json({ choices: [{ message: { content: 'Work assigned.' } }] });
  });
  const result = await adapter.run({
    member: { canDelegate: true }, task: { reason: 'user' }, project: { demo: true },
    prompt: 'Delegate this work', attachments: [], signal: new AbortController().signal, delta() {},
    tool: async (...call) => { calls.push(call); return { accepted: true }; },
  });
  assert.equal(result, 'Work assigned.');
  assert.deepEqual(calls, [['assign_task', args, 'assign']]);
});

test('Claude Code receives only the chosen backend credential and model mappings', async () => {
  for (const name of ['deepseek', 'glm']) {
    const options = claudeEnvironment(name, configs[name], '/separate-profile', {
      PATH: '/bin', ANTHROPIC_API_KEY: 'wrong-credential', CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CONFIG_DIR: '/native-profile', A_RANDOM_SECRET: 'unrelated',
    });
    assert.equal(options.ANTHROPIC_BASE_URL, providerProfiles[name].anthropic);
    assert.equal(options.ANTHROPIC_AUTH_TOKEN, configs[name].key);
    assert.equal(options.ANTHROPIC_DEFAULT_HAIKU_MODEL, configs[name].model);
    assert.equal(options.CLAUDE_CONFIG_DIR, '/separate-profile');
    assert.equal(options.ANTHROPIC_API_KEY, undefined);
    assert.equal(options.CLAUDE_CODE_USE_BEDROCK, undefined);
    assert.equal(options.A_RANDOM_SECRET, undefined);
    assert.equal((await createClaudeAdapter(name, provider => configs[provider], '/unused').discover()).ready, true);
  }
});

test('provider error surfaces its status but discards remote response text and credentials', async () => {
  const adapter = createProviderAdapter('deepseek', provider => configs[provider],
    async () => new Response('fixture-token-deepseek', { status: 401 }));
  await assert.rejects(adapter.test(), error =>
    error.message.includes('HTTP 401') && !error.message.includes('fixture-token-deepseek'));
});


test('local A2A agent receives text and returns a completed task artifact', async () => {
  const { createA2AAdapter } = await import('../dist/main/a2a.js');
  const adapter = createA2AAdapter(() => ({ key: '', model: 'agent', endpoint: 'http://127.0.0.1:9999' }), async (url, request) => {
    assert.equal(url, 'http://127.0.0.1:9999');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.authorization, undefined);
    const body = JSON.parse(request.body);
    assert.equal(body.method, 'message/send');
    assert.equal(body.params.message.parts[0].kind, 'text');
    assert.match(body.params.message.parts[0].text, /fixture/);
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { kind: 'task', id: 'task-1', status: { state: 'completed' }, artifacts: [{ parts: [{ kind: 'text', text: 'agent result' }] }] } });
  });
  const deltas = [];
  assert.equal(await adapter.run({ member: {}, prompt: 'fixture', attachments: [], signal: new AbortController().signal, delta: text => deltas.push(text) }), 'agent result');
  assert.deepEqual(deltas, ['agent result']);
});

test('A2A endpoint validation rejects remote and credential-bearing URLs', async () => {
  const { localEndpoint } = await import('../dist/shared/connections.js');
  for (const url of ['http://example.com', 'http://127.0.0.1.example.com', 'http://user:pass@127.0.0.1', 'http://127.0.0.1?x=1', 'https://127.0.0.1']) assert.equal(localEndpoint(url), false, url);
  assert.equal(localEndpoint('http://127.0.0.1:9999/a2a'), true);
});

test('private result submission consumes one API turn and excludes disallowed tool schemas', async () => {
  let requests = 0;
  const usage = [];
  const adapter = createProviderAdapter('deepseek', () => configs.deepseek, async (_url, request) => {
    assert.equal(++requests, 1);
    const body = JSON.parse(request.body);
    assert.deepEqual(body.tools.map(item => item.function.name).sort(),
      ['list_members', 'report_progress', 'request_approval', 'submit_result']);
    return Response.json({ choices: [{ message: { tool_calls: [{ id: 'done', type: 'function',
      function: { name: 'submit_result', arguments: JSON.stringify({ text: 'Reviewed output' }) } }] } }],
      usage: { prompt_tokens: 60, completion_tokens: 12, prompt_cache_hit_tokens: 35 } });
  });
  const result = await adapter.run({
    member: {}, task: { reason: 'assignment', private: true }, project: { demo: false },
    prompt: 'test', attachments: [], signal: new AbortController().signal, usage: value => usage.push(value),
    tool: async () => ({ accepted: true }), delta() {},
  });
  assert.equal(result, 'Reviewed output');
  assert.deepEqual(usage, [{ input: 60, output: 12, cachedInput: 35 }]);
});

test('A2A errors discard server text and cancellation interrupts an in-flight request', async () => {
  const { createA2AAdapter } = await import('../dist/main/a2a.js');
  const { createServer } = await import('node:http');
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const call = JSON.parse(raw);
    if (call.params.message.parts[0].text === 'hold') return;
    res.writeHead(401).end('fixture-secret');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const adapter = createA2AAdapter(() => ({ key: 'fixture-secret', model: 'agent', endpoint: `http://127.0.0.1:${server.address().port}` }));
    const makeRun = (prompt, signal) => ({ member: {}, prompt, attachments: [], signal, delta() {} });
    await assert.rejects(adapter.run(makeRun('error', new AbortController().signal)), error => !error.message.includes('fixture-secret'));
    const controller = new AbortController();
    const pending = adapter.run(makeRun('hold', controller.signal));
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(pending, error => error.name === 'AbortError');
  } finally { server.closeAllConnections(); server.close(); }
});

test('A2A polls a working task and handles its completed text artifact', async () => {
  const { createA2AAdapter } = await import('../dist/main/a2a.js');
  const methods = [];
  const adapter = createA2AAdapter(() => ({ key: '', model: 'agent', endpoint: 'http://127.0.0.1:9999' }), async (_url, request) => {
    const call = JSON.parse(request.body);
    methods.push(call.method);
    if (call.method === 'message/send') {
      assert.deepEqual(call.params.configuration, { blocking: true, acceptedOutputModes: ['text/plain'], historyLength: 1 });
    } else {
      assert.deepEqual(call.params, { id: 'task-1', historyLength: 1 });
    }
    return Response.json({ jsonrpc: '2.0', id: call.id, result: call.method === 'message/send'
      ? { kind: 'task', id: 'task-1', status: { state: 'working' } }
      : { kind: 'task', id: 'task-1', status: { state: 'completed' }, artifacts: [{ parts: [{ kind: 'text', text: 'done' }] }] } });
  });
  assert.equal(await adapter.run({ member: {}, prompt: 'fixture', attachments: [], signal: new AbortController().signal, delta() {} }), 'done');
  assert.deepEqual(methods, ['message/send', 'tasks/get']);
});

test('A2A bounds repeated task history over HTTP while preserving the same prompt and result', async t => {
  const { createA2AAdapter } = await import('../dist/main/a2a.js');
  const { createServer } = await import('node:http');
  const prompt = JSON.stringify({ request: '核对发布清单', recentRelevantMessages: ['保留验收条件'] });
  const attachments = [{ artifact: { name: '发布清单.txt' }, text: '负责人：值班人员\n核对“上线”记录。' }];
  const history = Array.from({ length: 8 }, (_, index) => ({
    kind: 'message', role: index % 2 ? 'agent' : 'user', messageId: `history-${index}`,
    parts: [{ kind: 'text', text: `第 ${index + 1} 条：${'验收说明和历史记录。'.repeat(50)}` }],
  }));
  const transfers = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const call = JSON.parse(raw);
    const sending = call.method === 'message/send';
    const limit = sending ? call.params.configuration.historyLength : call.params.historyLength;
    const result = {
      kind: 'task', id: 'task-1', contextId: 'context-1', history: limit ? history.slice(-limit) : history,
      status: { state: sending ? 'working' : 'completed' },
      artifacts: sending ? undefined : [{ artifactId: 'checklist', parts: [{ kind: 'text', text: '核对完成。' }] }],
    };
    const response = JSON.stringify({ jsonrpc: '2.0', id: call.id, result });
    transfers.push({ method: call.method, text: call.params.message?.parts[0].text, limit,
      request: raw.length, response: Buffer.byteLength(response), authorization: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' }).end(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const get = () => ({ key: 'fixture-secret', model: 'agent', endpoint: `http://127.0.0.1:${server.address().port}` });
    const deltas = [];
    const run = { prompt, attachments, signal: AbortSignal.timeout(10000), delta: value => deltas.push(value) };
    // Reproduce the previous requests by removing the one new parameter before transport.
    const baseline = createA2AAdapter(get, (url, request) => {
      const body = JSON.parse(request.body);
      delete (body.params.configuration ?? body.params).historyLength;
      return fetch(url, { ...request, body: JSON.stringify(body) });
    });
    assert.equal(await baseline.run(run), '核对完成。');
    assert.equal(await createA2AAdapter(get).run(run), '核对完成。');
    assert.deepEqual(deltas, ['核对完成。', '核对完成。']);
    assert.deepEqual(transfers.map(({ method, limit }) => [method, limit]), [
      ['message/send', undefined], ['tasks/get', undefined], ['message/send', 1], ['tasks/get', 1],
    ]);
    assert.ok(transfers.every(transfer => transfer.authorization === 'Bearer fixture-secret'));
    assert.equal(transfers[0].text, transfers[2].text);
    assert.equal(transfers[2].text, prompt + '\n' + JSON.stringify([{ name: attachments[0].artifact.name, text: attachments[0].text }]));
    const total = (items, field) => items.reduce((sum, item) => sum + item[field], 0);
    const previous = transfers.slice(0, 2);
    const bounded = transfers.slice(2);
    const previousBytes = total(previous, 'request') + total(previous, 'response');
    const boundedBytes = total(bounded, 'request') + total(bounded, 'response');
    assert.ok(boundedBytes < previousBytes);
    t.diagnostic(`Loopback HTTP bodies in UTF-8 bytes (previous → bounded): request ${total(previous, 'request')} → ${total(bounded, 'request')}, response ${total(previous, 'response')} → ${total(bounded, 'response')}, combined ${previousBytes} → ${boundedBytes}`);
  } finally { server.closeAllConnections(); server.close(); }
});

test('A2A accepts direct and completed status messages, even when task history is returned', async () => {
  const { createA2AAdapter } = await import('../dist/main/a2a.js');
  const get = () => ({ key: '', model: 'agent', endpoint: 'http://127.0.0.1:9999' });
  const parts = [{ kind: 'text', text: 'output' }];
  const status = { state: 'completed', message: { parts } };
  const history = [{ kind: 'message', role: 'user', messageId: 'ignored', parts: [{ kind: 'text', text: 'fixture' }] }];
  for (const result of [{ kind: 'message', parts }, { kind: 'task', id: 'task-1', status, history }]) {
    const adapter = createA2AAdapter(get, async (_url, request) =>
      Response.json({ jsonrpc: '2.0', id: JSON.parse(request.body).id, result }));
    assert.equal(await adapter.run({ prompt: 'fixture', attachments: [], signal: AbortSignal.timeout(1000), delta() {} }), 'output');
  }
});
