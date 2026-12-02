import type { EvidenceTask } from './domain.js';
import { jsonOutput, verdict, type OrgTemplate, type ProjectRun } from './project-run.js';

type WorkflowOrigin = OrgTemplate | 'custom' | 'unknown';

function origin(run: ProjectRun, byId: Map<string, ProjectRun>): WorkflowOrigin {
  const visited = new Set<string>();
  let current: ProjectRun | undefined = run;
  while (current && !visited.has(current.id)) {
    if (current.template) return current.template;
    if (!current.repeatedFrom) return 'custom';
    visited.add(current.id);
    current = byId.get(current.repeatedFrom);
  }
  return 'unknown';
}

function reviewDecision(task: EvidenceTask) {
  if (task.flow?.stage !== 'review' || task.status !== 'done' || !task.result) return undefined;
  try {
    const parsed = verdict.safeParse(jsonOutput(task.result));
    return parsed.success ? parsed.data : undefined;
  } catch { return undefined; }
}

export function projectEvidence(runs: readonly ProjectRun[], tasks: readonly EvidenceTask[]) {
  const byId = new Map(runs.map(run => [run.id, run]));
  const byRun = new Map<string, EvidenceTask[]>();
  for (const task of tasks) {
    if (!task.flow || byId.get(task.flow.run)?.conversation !== task.conversation) continue;
    const list = byRun.get(task.flow.run) ?? [];
    list.push(task);
    byRun.set(task.flow.run, list);
  }
  return runs.filter(run => ['delivered', 'blocked', 'cancelled'].includes(run.status) || run.used > 0)
    .map(run => {
      const work = byRun.get(run.id) ?? [];
      const reviews = work.flatMap(task => {
        const result = reviewDecision(task);
        return result ? [{ ...result, step: task.flow?.step, revision: task.flow?.revision ?? 0, id: task.id }] : [];
      });
      const starts = work.filter(task => task.adapterStarted === true || (task.adapterStarted === undefined &&
        (task.status === 'done' || task.usage !== undefined))).length;
      const unknownStarts = work.filter(task => task.adapterStarted === undefined && !['queued', 'done'].includes(task.status) &&
        task.usage === undefined).length + Math.max(0, run.used - work.length);
      return {
        run, origin: origin(run, byId), starts, unknownStarts,
        metered: work.filter(task => task.usage !== undefined).length,
        input: work.reduce((total, task) => total + (task.usage?.input ?? 0), 0),
        output: work.reduce((total, task) => total + (task.usage?.output ?? 0), 0),
        steps: run.plan?.steps.length ?? 0,
        plannedReviews: run.plan?.steps.filter(step => step.reviewer).length ?? 0,
        reviewedSteps: new Set(reviews.flatMap(review => review.step ? [review.step] : [])).size,
        reviews,
        revisions: work.filter(task => task.flow?.stage === 'execute' && !!task.flow.revision && task.status === 'done').length,
        assessment: run.status === 'delivered' ? run.deliveryActions?.at(-1) : undefined,
      };
    }).sort((left, right) => right.run.created - left.run.created);
}

export type EvidenceCase = ReturnType<typeof projectEvidence>[number];

export function summarizeEvidence(cases: readonly EvidenceCase[]) {
  return cases.reduce((total, item) => ({
    delivered: total.delivered + Number(item.run.status === 'delivered'),
    accepted: total.accepted + Number(item.assessment?.decision === 'accepted'),
    returned: total.returned + Number(item.assessment?.decision === 'changes-requested'),
    starts: total.starts + item.starts,
    unknownStarts: total.unknownStarts + item.unknownStarts,
    metered: total.metered + item.metered,
    input: total.input + item.input,
    output: total.output + item.output,
    reviewedSteps: total.reviewedSteps + item.reviewedSteps,
    plannedReviews: total.plannedReviews + item.plannedReviews,
    steps: total.steps + item.steps,
    reviewReturns: total.reviewReturns + item.reviews.filter(review => review.decision === 'revise').length,
    revisions: total.revisions + item.revisions,
  }), {
    delivered: 0, accepted: 0, returned: 0, starts: 0, unknownStarts: 0, metered: 0, input: 0, output: 0,
    reviewedSteps: 0, plannedReviews: 0, steps: 0, reviewReturns: 0, revisions: 0,
  });
}
