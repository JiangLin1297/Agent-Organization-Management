import { createInterface } from 'node:readline';

const emit = (packet) => process.stdout.write(JSON.stringify(packet) + '\n');
const reply = (id, result) => emit({ id, result });
const threadId = 'fixture-thread';
const turnId = 'fixture-turn';
let input = '';

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params, result } = JSON.parse(line);
  switch (method) {
    case 'initialize': reply(id, {}); break;
    case 'account/login/start': {
      const authUrl = process.argv.includes('untrusted-auth')
        ? 'https://auth.openai.com.example.invalid/authorize' : 'https://auth.openai.com/authorize?state=fixture';
      reply(id, { type: 'chatgpt', loginId: 'fixture-login', authUrl });
      if (!process.argv.includes('hold-auth')) setTimeout(() => {
        emit({ method: 'account/login/completed', params: { loginId: 'another-login', success: true } });
        emit({ method: 'account/login/completed', params: { loginId: 'fixture-login', success: true } });
      }, 50);
      break;
    }
    case 'account/read': reply(id, { account: { type: 'fixture' }, requiresOpenaiAuth: true }); break;
    case 'model/list': reply(id, { data: [{ id: 'fixture-model', displayName: 'Fixture model',
      supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }], nextCursor: null }); break;
    case 'config/read': reply(id, { config: {
      mcp_servers: { inherited: {} }, ...(process.argv.includes('custom-provider') ? { model_provider: 'custom' } : {}),
    } }); break;
    case 'thread/start': {
      if (params.config?.mcp_servers?.inherited?.enabled !== false) process.exit(4);
      if (process.argv.includes('verify-https') && (params.modelProvider !== 'aom_openai_https' ||
        params.config.model_providers?.aom_openai_https?.supports_websockets !== false ||
        params.config.model_providers?.aom_openai_https?.requires_openai_auth !== true ||
        params.config.model_providers?.aom_openai_https?.base_url !== undefined)) process.exit(5);
      if (process.argv.includes('custom-provider') && (params.modelProvider !== undefined ||
        params.config.model_providers !== undefined)) process.exit(6);
      if (params.sandbox !== 'read-only' || !params.dynamicTools.some(tool => tool.name === 'assign_task')) process.exit(2);
      reply(id, { thread: { id: threadId }, sandbox: { type: 'readOnly', networkAccess: process.argv.includes('loose-policy') } });
      break;
    }
    case 'mcpServerStatus/list': reply(id, { data: [{
      runtimeStatus: process.argv.includes('active-mcp') ? 'ready' : 'disabled', tools: {},
    }], nextCursor: null }); break;
    case 'turn/start':
      input = params.input[0].text;
      if (process.argv.includes('image-turn') &&
        !(params.input[1]?.type === 'localImage' && params.input[1]?.path === 'scoped-fixture.png')) process.exit(3);
      reply(id, { turn: { id: turnId, status: 'inProgress' } });
      if (input.includes('hold')) return;
      emit({ id: 'tool', method: 'item/tool/call', params: { threadId, turnId, callId: 'a', tool: 'list_members', arguments: {} } });
      break;
    case 'turn/interrupt':
      reply(id, {});
      emit({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted' } } });
      break;
    default:
      if (id === 'tool' && result?.success) emit({ id: 'approve', method: 'item/commandExecution/requestApproval',
        params: { threadId, turnId, command: 'fixture command' } });
      if (id === 'approve' && result?.decision === 'decline') {
        for (const inputTokens of [90, 110]) emit({ method: 'thread/tokenUsage/updated', params: {
          threadId, turnId, tokenUsage: { total: { inputTokens, outputTokens: 20, cachedInputTokens: 40 } },
        } });
        emit({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: 'fixture output' } });
        emit({ method: 'item/completed', params: { threadId, turnId, item: { id: 'message', type: 'agentMessage', text: 'fixture output' } } });
        emit({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
      }
  }
});
