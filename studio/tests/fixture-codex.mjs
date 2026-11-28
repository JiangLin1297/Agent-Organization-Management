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
    case 'account/read': reply(id, { account: { type: 'fixture' }, requiresOpenaiAuth: true }); break;
    case 'model/list': reply(id, { data: [{ id: 'fixture-model', displayName: 'Fixture model',
      supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }], nextCursor: null }); break;
    case 'thread/start': {
      if (params.sandbox !== 'read-only' || !params.dynamicTools.some(tool => tool.name === 'assign_task')) process.exit(2);
      reply(id, { thread: { id: threadId }, sandbox: { type: 'readOnly', networkAccess: process.argv.includes('loose-policy') } });
      break;
    }
    case 'mcpServerStatus/list': reply(id, { data: [], nextCursor: null }); break;
    case 'turn/start':
      input = params.input[0].text;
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
        emit({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: 'fixture output' } });
        emit({ method: 'item/completed', params: { threadId, turnId, item: { id: 'message', type: 'agentMessage', text: 'fixture output' } } });
        emit({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
      }
  }
});
