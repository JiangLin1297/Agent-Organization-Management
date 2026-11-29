import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProviderAdapter } from '../dist/main/provider.js';
import { claudeEnvironment, createClaudeAdapter } from '../dist/main/claude.js';
import { providerProfiles, providers } from '../dist/shared/connections.js';

const configs = Object.fromEntries(providers.map(provider => [provider, { key: 'fixture-token-' + provider, model: 'fixture-model-' + provider }]));

for (const provider of providers) {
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
}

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
