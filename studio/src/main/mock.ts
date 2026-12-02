import { setTimeout } from 'node:timers/promises';
import type { ResultHandoff } from '../shared/domain.js';
import type { Adapter } from './adapter.js';

export const mockAdapter: Adapter = {
  async discover() { return { ready: true, detail: 'Simulation only. No provider is called.', models: [] }; },
  async run(run) {
    let text: string;
    if (run.task.flow) {
      const { stage, step, revision } = run.task.flow;
      const chinese = (JSON.parse(run.prompt) as { language?: string }).language?.includes('Simplified Chinese');
      const local = (english: string, chineseText: string) => chinese ? chineseText : english;
      const owner = local('Project manager', '项目经理');
      const writer = local('Writer', '文档撰写员');
      const reviewer = local('Reviewer', '独立审核员');
      if (stage === 'plan') return JSON.stringify({
        manager: 'lead', members: [
          { key: 'lead', name: owner, role: owner, candidate: 'model-0', reportsTo: null,
            instructions: local('Verify scope and consolidate deliverables.', '核对范围并汇总交付成果。'),
            rationale: local('One accountable lead for the project.', '由一名负责人对项目交付负责。') },
          { key: 'maker', name: writer, role: writer, candidate: 'model-0', reportsTo: 'lead',
            instructions: local('Produce the requested project documents.', '编写所需项目文档。'),
            rationale: local('Keeps execution context focused.', '专注于执行和文档编写。') },
          { key: 'reviewer', name: reviewer, role: reviewer, candidate: 'model-0', reportsTo: 'lead',
            instructions: local('Check the draft against its acceptance criteria.', '按验收标准审核草稿。'),
            rationale: local('Reviews independently of the writer.', '由撰写人以外的成员独立审核。') },
        ], steps: [
          { key: 'draft', title: local('Draft the acceptance checklist', '编写验收清单'), assignee: 'maker', reviewer: 'reviewer', dependsOn: [],
            brief: local('Write an acceptance checklist for the requested goal.', '根据目标编写验收清单。'),
            acceptance: local('Each criterion names an owner and verification method.', '每项标准均注明负责人和验证方法。') },
          { key: 'handover', title: local('Prepare the handover notes', '编写交接说明'), assignee: 'maker', reviewer: null, dependsOn: ['draft'],
            brief: local('Use the reviewed checklist to write concise handover notes.', '根据通过审核的清单编写简明交接说明。'),
            acceptance: local('Includes the reviewed checklist and owners.', '包含审核通过的清单和负责人。') },
        ],
      });
      if (stage === 'review') return JSON.stringify(revision
        ? { decision: 'pass', feedback: local('Each criterion has an owner and a verification method.', '每项标准都有负责人和验证方法。') }
        : { decision: 'revise', feedback: local('Add an explicit verification method to each criterion.', '请为每项标准补充明确的验证方法。') });
      if (stage === 'deliver') return local(
        '### Project delivery complete\n\nThe revised checklist passed independent review. The handover notes are ready. This is a simulated delivery.',
        '### 项目交付完成\n\n修订后的验收清单通过了独立审核，交接说明已准备好。此次交付为模拟。');
      if (revision) return local('## Reviewed checklist\n\n- Owner: release lead. Verify using a smoke test.',
        '## 审核通过的验收清单\n\n- 负责人：发布负责人。验证方法：运行冒烟测试。');
      if (step === 'handover') return local('## Handover\n\nThe release lead owns the approved smoke test.',
        '## 交接说明\n\n由发布负责人执行已通过审核的冒烟测试。');
      return local('## Draft checklist\n\n- Confirm the release scope with the release lead.',
        '## 验收清单草稿\n\n- 与发布负责人确认发布范围。');
    }
    if (run.task.reason === 'briefing') {
      const prompt = JSON.parse(run.prompt) as { recipients: { id: string; role: string }[] };
      return JSON.stringify(prompt.recipients.slice(0, 6).map(member => ({
        member: member.id, rolePrompt: `Work as the ${member.role}. Return findings to the chief assistant.`,
        taskPrompt: `Draft a short checklist for: ${run.task.text.slice(0, 1000)}. Include an owner and a verification step.`,
      })));
    }
    if (run.task.reason === 'result') {
      const { request } = JSON.parse(run.prompt) as { request: ResultHandoff | string };
      if (typeof request !== 'string' && request.kind === 'briefing') {
        return '### Team briefing complete\n\nThe approved briefs have been executed in the simulated workspace.';
      }
      text = typeof request !== 'string' && request.status === 'done'
        ? '### Team handoff complete\n\nThe checklist covers ownership, decisions and the first review. The draft is attached to the result.'
        : `### Team handoff needs review\n\n${typeof request === 'string' ? request : `The worker returned ${request.status}: ${request.result}`}`;
    } else if (['assignment', 'message', 'briefed'].includes(run.task.reason)) {
      text = 'I drafted an opening checklist for the project.\n\n- Confirm the project goal and owner.\n- Keep a short record of decisions.\n- Schedule a review after the first handoff.\n\n> This is a simulated result.';
      await run.tool('report_progress', { text: 'Drafting the opening checklist.' }, 'progress');
    } else if (!run.task.private && run.member.canDelegate) {
      const members = await run.tool('list_members', {}, 'roster') as { id: string }[];
      const target = members.find(member => member.id !== run.member.id);
      if (target) await run.tool('assign_task', { member: target.id, text: run.task.text }, 'delegate');
      text = target ? 'I handed this off to the assigned team member. I’ll summarize the result when it arrives.' : 'There is no other team member to assign.';
    } else text = 'Received your message in the simulated workspace.';
    for (const line of text.split('\n')) {
      await setTimeout(40, undefined, { signal: run.signal });
      run.delta(line + '\n');
    }
    if (['assignment', 'message', 'briefed'].includes(run.task.reason)) await run.tool('submit_result', { text }, 'result');
    return text;
  },
};
