import { defaultMemberName, type StudioLocale } from './language.js';
import type { Candidate, OrgTemplate, PlanStep, ProjectPlan } from './project-run.js';

export const orgTemplates = {
  simple: { title: 'Simple', summary: '1 role · A self-contained, low-risk task' },
  standard: { title: 'Standard', summary: '2 roles · Delivery with an independent review' },
  complex: { title: 'Complex', summary: '5 roles · Work that splits into parallel tracks and needs integration' },
} as const satisfies Record<OrgTemplate, { title: string; summary: string }>;

type Text = readonly [english: string, chinese: string];
const manager = ['Project manager', '项目负责人'] as const;
const review = ['Quality reviewer', '质量审核员'] as const;
const scope = {
  title: ['Define scope and criteria', '明确范围和验收标准'],
  brief: ['Turn the project goal into deliverables, constraints, and acceptance checks. Record assumptions and open questions.', '将项目目标细化为交付物、约束和验收检查项，记录假设与待确认问题。'],
  acceptance: ['Each deliverable has a verifiable check, and open questions are clearly identified.', '每项交付物都有可验证的检查项，待确认问题已明确列出。'],
} as const;

export function makeOrgTemplate(template: OrgTemplate, candidates: Candidate[], locale: StudioLocale): ProjectPlan {
  const model = candidates[0];
  if (!model) throw new Error('Connect a model in Settings to plan this project.');
  const local = (value: Text) => value[locale === 'zh-CN' ? 1 : 0];
  function member(key: string, roleText: Text, reportsTo: string | null, instructions: Text): ProjectPlan['members'][number] {
    const role = local(roleText);
    return { key, role, reportsTo, candidate: model.key, name: defaultMemberName(role, model.client, model.model, locale),
      instructions: local(instructions), rationale: local(['Assigned by the organization template.', '此岗位来自组织架构模板。']) };
  }
  function step(key: string, assignee: string, reviewer: string | null, dependsOn: string[],
    text: { title: Text; brief: Text; acceptance: Text }): PlanStep {
    return { key, assignee, reviewer, dependsOn, title: local(text.title), brief: local(text.brief), acceptance: local(text.acceptance) };
  }

  const deliver = {
    title: ['Produce the deliverable', '完成交付物'],
    brief: ['Produce the deliverable using the project goal and any agreed scope. Record how you checked the result.', '根据项目目标和已约定的范围完成交付物，并记录检查过程。'],
    acceptance: ['The result addresses the project goal and includes verification details and unresolved items.', '结果符合项目目标，并附有验证说明和未解决事项。'],
  } as const;
  if (template === 'simple') {
    return { manager: 'manager', members: [
      member('manager', ['Delivery specialist', '交付专员'], null,
        ['Complete the deliverable and verify it against the project goal.', '完成交付物，并对照项目目标验证结果。']),
    ], steps: [step('produce', 'manager', null, [], deliver)] };
  }

  const quality = member('reviewer', review, 'manager',
    ['Check evidence and acceptance criteria and give actionable feedback on gaps.', '核对依据和验收标准，针对差距提出可执行的反馈。']);
  if (template === 'standard') {
    const lead = member('manager', ['Delivery lead', '交付负责人'], null,
      ['Define scope, produce the requested result, and address review feedback.', '明确范围，完成交付物并处理审核反馈。']);
    return { manager: 'manager', members: [lead, quality], steps: [step('produce', 'manager', 'reviewer', [], deliver)] };
  }

  const lead = member('manager', manager, null,
    ['Define deliverables, split the work into compatible tracks, and communicate the outcome.', '明确交付物，将工作划分为可衔接的方向，并汇报交付结果。']);
  return { manager: 'manager', members: [lead, quality,
    member('primary', ['Primary workstream specialist', '核心工作专员'], 'manager',
      ['Produce the core deliverable within the agreed scope.', '在约定范围内完成核心交付物。']),
    member('support', ['Supporting workstream specialist', '支持工作专员'], 'manager',
      ['Produce supporting research, evidence, or validation for the core deliverable.', '为核心交付物提供配套研究、证据或验证。']),
    member('integrator', ['Integration lead', '整合负责人'], 'manager',
      ['Reconcile both workstreams and assemble the final deliverable.', '协调两个工作方向的成果，整合为最终交付物。']),
  ], steps: [
    step('scope', 'manager', null, [], { ...scope,
      brief: ['Define deliverables and acceptance checks. Split work into a core track and a supporting track with a clear handoff.', '明确交付物与验收标准，将工作分为核心和支持两个方向，并约定交接内容。'],
    }),
    step('primary', 'primary', null, ['scope'], {
      title: ['Complete the core workstream', '完成核心工作'],
      brief: ['Build or draft the core deliverable defined in scope. Record the decisions and evidence needed for integration.', '按范围完成核心交付物，记录整合所需的决策和依据。'],
      acceptance: ['The core output meets its agreed criteria and is ready to integrate.', '核心成果符合约定的标准，可交付整合。'],
    }),
    step('support', 'support', null, ['scope'], {
      title: ['Complete the supporting workstream', '完成支持工作'],
      brief: ['Independently prepare supporting research, evidence, or validation based on scope.', '按已确定的范围，独立准备配套研究、依据或验证材料。'],
      acceptance: ['Supporting material is traceable and its limitations are documented.', '支持材料可追溯，且有明确的适用范围和局限说明。'],
    }),
    step('integrate', 'integrator', 'reviewer', ['primary', 'support'], {
      title: ['Integrate and verify', '整合及验证'],
      brief: ['Combine the workstream outputs, reconcile conflicting conclusions, and check the complete deliverable against scope.', '合并两个方向的成果，协调冲突的结论，并按范围检查完整的交付物。'],
      acceptance: ['The assembled result meets the agreed criteria and documents verification and outstanding gaps.', '整合结果符合约定标准，并记录验证情况与遗留问题。'],
    }),
  ] };
}
