import { setTimeout } from 'node:timers/promises';
import type { Adapter } from './adapter.js';

export const mockAdapter: Adapter = {
  async discover() { return { ready: true, detail: 'Simulation only. No provider is called.', models: [] }; },
  async run(run) {
    let text: string;
    if (run.task.flow) {
      const stage = run.task.flow.stage;
      if (stage === 'plan') return JSON.stringify({
        manager: 'lead', members: [
          { key: 'lead', name: 'Ari', role: 'Project manager', candidate: 'model-0', reportsTo: null, instructions: 'Verify scope and consolidate deliverables.', rationale: 'One accountable lead for the project.' },
          { key: 'maker', name: 'Jules', role: 'Writer', candidate: 'model-0', reportsTo: 'lead', instructions: 'Produce the requested project documents.', rationale: 'Keeps execution context focused.' },
          { key: 'reviewer', name: 'Sam', role: 'Reviewer', candidate: 'model-0', reportsTo: 'lead', instructions: 'Check the draft against its acceptance criteria.', rationale: 'Reviews independently of the writer.' },
        ], steps: [
          { key: 'draft', title: 'Draft the acceptance checklist', assignee: 'maker', reviewer: 'reviewer', dependsOn: [], brief: 'Write an acceptance checklist for the requested goal.', acceptance: 'Each criterion names an owner and verification method.' },
          { key: 'handover', title: 'Prepare the handover notes', assignee: 'maker', reviewer: null, dependsOn: ['draft'], brief: 'Use the reviewed checklist to write concise handover notes.', acceptance: 'Includes the reviewed checklist and owners.' },
        ],
      });
      if (stage === 'review') return JSON.stringify(run.task.flow.revision
        ? { decision: 'pass', feedback: 'Each criterion has an owner and a verification method.' }
        : { decision: 'revise', feedback: 'Add an explicit verification method to each criterion.' });
      if (stage === 'deliver') return '### Project delivery complete\n\nThe revised checklist passed independent review. The handover notes are ready. This is a simulated delivery.';
      return run.task.flow.revision ? '## Reviewed checklist\n\n- Owner: release lead. Verify using a smoke test.'
        : run.task.flow.step === 'handover' ? '## Handover\n\nThe release lead owns the approved smoke test.'
          : '## Draft checklist\n\n- Confirm the release scope with the release lead.';
    }
    if (run.task.reason === 'briefing') {
      const prompt = JSON.parse(run.prompt) as { recipients: { id: string; role: string }[] };
      return JSON.stringify(prompt.recipients.slice(0, 6).map(member => ({
        member: member.id, rolePrompt: `Work as the ${member.role}. Return findings to the chief assistant.`,
        taskPrompt: `Draft a short checklist for: ${run.task.text.slice(0, 1000)}. Include an owner and a verification step.`,
      })));
    }
    if (run.task.reason === 'result') {
      const result = JSON.parse(run.task.text) as { result: string; status: string };
      if ('results' in result) return '### Team briefing complete\n\nThe approved briefs have been executed in the simulated workspace.';
      text = result.status === 'done'
        ? '### Team handoff complete\n\nRowan’s checklist covers ownership, decisions and the first review. The draft is attached to Rowan’s result.'
        : `### Team handoff needs review\n\nThe worker returned ${result.status}: ${result.result}`;
    } else if (['assignment', 'message', 'briefed'].includes(run.task.reason)) {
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
    if (['assignment', 'message', 'briefed'].includes(run.task.reason)) await run.tool('submit_result', { text }, 'result');
    return text;
  },
};
