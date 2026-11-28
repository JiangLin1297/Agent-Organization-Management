import { setTimeout } from 'node:timers/promises';
import type { Adapter } from './adapter.js';

export const mockAdapter: Adapter = {
  async discover() { return { ready: true, detail: 'Simulation only. No provider is called.', models: [] }; },
  async run(run) {
    let text: string;
    if (run.task.reason === 'result') {
      const result = JSON.parse(run.task.text) as { result: string; status: string };
      text = result.status === 'done'
        ? '### Team handoff complete\n\nRowan’s checklist covers ownership, decisions and the first review. The draft is attached to Rowan’s result.'
        : `### Team handoff needs review\n\nThe worker returned ${result.status}: ${result.result}`;
    } else if (run.task.reason === 'assignment' || run.task.reason === 'message') {
      text = 'I drafted an opening checklist for the project.\n\n- Confirm the project goal and owner.\n- Keep a short record of decisions.\n- Schedule a review after the first handoff.\n\n> This is a simulated result.';
      await run.tool('report_progress', { text: 'Drafting the opening checklist.' }, 'progress');
    } else if (!run.task.private && run.member.canDelegate) {
      const members = await run.tool('list_members', {}, 'roster') as { id: string }[];
      const target = members.find(member => member.id !== run.member.id);
      if (target) await run.tool('assign_task', { member: target.id, text: run.task.text }, 'delegate');
      text = target ? 'I handed this off to Rowan. I’ll summarize the result when it arrives.' : 'There is no other team member to assign.';
    } else text = 'Received your message in the simulated workspace.';
    for (const line of text.split('\n')) {
      await setTimeout(40, undefined, { signal: run.signal });
      run.delta(line + '\n');
    }
    if (run.task.reason === 'assignment' || run.task.reason === 'message') await run.tool('submit_result', { text }, 'result');
    return text;
  },
};
