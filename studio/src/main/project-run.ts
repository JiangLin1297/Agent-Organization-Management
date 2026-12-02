import { projectEvidence } from './project-evidence.js';
import { applyRevision, lineInstruction, replaceScopedLine, revisionInstruction, scopedLine } from './revision.js';
import { randomUUID } from 'node:crypto';
import type { Member, Task } from '../shared/domain.js';
import { defaultMemberName, outputLanguages, type StudioLocale } from '../shared/language.js';
import { makeOrgTemplate } from '../shared/org-template.js';
import { fullBudget, minimumRuns } from '../shared/project-budget.js';
import {
  deliveryDecision, eligibleStaffing, jsonOutput, projectGoal, runBudget, validateProjectPlan, verdict,
  type Candidate, type OrgTemplate, type FlowWork, type PlanStep, type ProjectPlan, type ProjectRun,
} from '../shared/project-run.js';
import type { Store } from './store.js';

const active = new Set(['queued', 'running']);
const inProgress = new Set(['planning', 'running']);
const maximumRevision = 1;

interface Events {
  notice(task: Task, text: string): void;
  deliver(task: Task, summary: string, outputs: { title: string; text: string }[], assembledLocally?: boolean): void;
}

export class ProjectWork {
  constructor(private db: Store, private timeout: number, private events: Events) {}

  recover() {
    for (const run of this.db.all('runs')) {
      if (inProgress.has(run.status)) this.save({ ...run, status: 'blocked', error: 'The previous process stopped. Review partial results and start a new plan when ready.' });
      if (!run.plan || !run.members) continue;
      const roster = new Map(this.db.all('members', run.project).map(member => [member.id, member]));
      for (const person of run.plan.members) {
        const member = roster.get(run.members[person.key]);
        if (!member || member.reportsTo !== undefined) continue;
        const supervisor = person.reportsTo && roster.get(run.members[person.reportsTo]);
        this.db.put('members', { ...member, reportsTo: supervisor ? supervisor.id : null }, run.project);
      }
    }
  }

  start(conversation: string, project: string, goal: string, planner: Candidate, candidates: Candidate[], locale: StudioLocale) {
    const id = randomUUID();
    const run: ProjectRun = { id, conversation, project, goal, planner, candidates, locale, plannerId: randomUUID(),
      status: 'planning', used: 0, created: Date.now() };
    this.db.atomic(() => {
      this.requireIdle(project);
      this.save(run);
      const thread = this.db.get('conversations', conversation);
      if (thread?.name === 'New conversation' && !thread.customName) {
        this.db.put('conversations', { ...thread, name: goal.replace(/\s+/g, ' ').slice(0, 44) }, project);
      }
      const task = this.queue(run, { run: id, stage: 'plan' }, run.plannerId, 'Draft a project organization and delivery plan.');
      this.events.notice(task, 'Planning requested. One agent run is authorized for this draft.');
    });
  }

  fromTemplate(conversation: string, project: string, goal: string, template: OrgTemplate, candidates: Candidate[], locale: StudioLocale) {
    this.db.atomic(() => {
      this.requireIdle(project);
      const thread = this.db.get('conversations', conversation);
      if (!thread || thread.project !== project || thread.directMember || thread.archived || this.db.get('projects', project)?.archived)
        throw new Error('Use an active team conversation to plan a project.');
      if (!candidates.length) throw new Error('Select at least one available team model.');
      const plan = validateProjectPlan(makeOrgTemplate(template, candidates, locale), candidates);
      this.save({ id: randomUUID(), conversation, project, goal, template, plan, locale, candidates, planner: candidates[0],
        plannerId: randomUUID(), status: 'approval', localHandoff: true, used: 0, created: Date.now() });
      if (thread.name === 'New conversation' && !thread.customName)
        this.db.put('conversations', { ...thread, name: goal.replace(/\s+/g, ' ').slice(0, 44) }, project);
    });
  }

  repeatSource(conversation: string, id: string) {
    const source = this.scoped(conversation, id);
    const thread = this.db.get('conversations', conversation);
    const project = this.db.get('projects', source.project);
    if (!project || project.archived || !thread || thread.archived || thread.directMember || thread.project !== source.project ||
        source.status !== 'delivered' || !source.plan || !source.members) {
      throw new Error('Choose a delivered workflow in an active team conversation.');
    }
    this.requireIdle(source.project);
    return { ...source, plan: source.plan, members: source.members };
  }

  repeat(conversation: string, id: string, current: Candidate[]) {
    return this.db.atomic(() => {
      const source = this.repeatSource(conversation, id);
      const candidates = source.candidates.flatMap(prior => {
        const choice = current.find(option => option.client === prior.client && option.model === prior.model);
        return choice ? [{ ...choice, key: prior.key }] : [];
      });
      if (source.plan.members.some(seat => !candidates.some(choice => choice.key === seat.candidate))) {
        throw new Error('A model in the delivered workflow is unavailable. Restore its connection or draft a new workflow.');
      }
      const plan = validateProjectPlan(source.plan, candidates);
      const roster = this.db.all('members', source.project);
      return this.save({ id: randomUUID(), project: source.project, conversation, goal: source.goal,
        locale: source.locale, status: 'approval', planner: source.planner, plannerId: randomUUID(), candidates,
        plan, repeatedFrom: source.id, suggestedStaffing: eligibleStaffing(plan, candidates, roster, source.members),
        localHandoff: source.localHandoff, parallel: source.parallel, used: 0, created: Date.now() });
    });
  }

  private requireIdle(project: string) {
    if (this.db.all('runs').some(run => run.project === project && ['planning', 'approval', 'running'].includes(run.status))) {
      throw new Error('This project already has an active proposal or delivery.');
    }
  }

  approval(conversation: string, id: string, draft: ProjectPlan, budget: number, current: Candidate[], localHandoff?: boolean, staffing?: Record<string, string>, goal?: string, parallel?: boolean) {
    this.db.atomic(() => this.approve(conversation, id, draft, budget, current, localHandoff, staffing, goal, parallel));
  }

  private approve(conversation: string, id: string, draft: ProjectPlan, budget: number, current: Candidate[], localHandoff?: boolean, staffing?: Record<string, string>, goal?: string, parallel?: boolean) {
    const run = this.scoped(conversation, id);
    if (run.status !== 'approval') throw new Error('This plan is no longer awaiting approval.');
    if ((run.repeatedFrom || run.template) && (this.db.get('conversations', conversation)?.archived || this.db.get('projects', run.project)?.archived)) {
      throw new Error('Choose a delivered workflow in an active team conversation.');
    }
    localHandoff ??= run.localHandoff ?? false;
    const choices = run.candidates.filter(choice => current.some(item => item.client === choice.client && item.model === choice.model));
    const plan = validateProjectPlan(draft, choices);
    const planningRuns = run.repeatedFrom || run.template ? 0 : 1;
    if (runBudget.parse(budget) < minimumRuns(plan, localHandoff, planningRuns)) throw new Error('Increase the run budget to cover execution, review and final delivery.');
    if (budget > fullBudget(plan, localHandoff, planningRuns)) throw new Error('The budget exceeds the project’s maximum useful run count.');
    const approvedGoal = (run.repeatedFrom || run.template) && goal !== undefined ? projectGoal.parse(goal) : run.goal;
    const roster = this.db.all('members', run.project);
    staffing ??= eligibleStaffing(plan, choices, roster, run.suggestedStaffing ?? {});
    const assigned = Object.entries(staffing);
    if (new Set(Object.values(staffing)).size !== assigned.length) throw new Error('Each project role requires a different employee.');
    for (const [key, memberId] of assigned) {
      const seat = plan.members.find(person => person.key === key);
      const candidate = choices.find(option => option.key === seat?.candidate);
      const employee = roster.find(person => person.id === memberId);
      if (!seat || !employee || !candidate || employee.client !== candidate.client || employee.model !== candidate.model) {
        throw new Error('Select an employee in this project using the approved connection and model.');
      }
      seat.name = employee.name;
    }
    const hasLead = roster.some(member => member.lead);
    const members = Object.fromEntries(plan.members.map(person => [person.key, Object.hasOwn(staffing, person.key) ? staffing[person.key] : randomUUID()]));
    for (const person of plan.members) {
      if (Object.hasOwn(staffing, person.key)) continue;
      const chosen = choices.find(candidate => candidate.key === person.candidate)!;
      const id = members[person.key];
      const locale = run.locale ?? 'en';
      const generated = defaultMemberName(person.role, chosen.client, chosen.model, locale);
      this.db.put('members', {
        id, project: run.project, name: person.name, role: person.role, instructions: person.instructions,
        reportsTo: person.reportsTo ? members[person.reportsTo] : null,
        autoNameLocale: person.name === generated ? locale : undefined,
        client: chosen.client, model: chosen.model, effort: '', lead: !hasLead && person.key === plan.manager, canDelegate: false,
      }, run.project);
    }
    const next = { ...run, goal: approvedGoal, status: 'running' as const, plan, budget, members, localHandoff, parallel: parallel ?? run.parallel, deadline: Date.now() + this.timeout * budget };
    this.save(next);
    this.advance(next);
  }

  retryStage(conversation: string, id: string, taskId: string) {
    this.db.atomic(() => {
      const run = this.scoped(conversation, id);
      const tasks = this.tasks(run);
      const task = tasks.find(entry => entry.id === (run.failedTask ?? tasks.at(-1)?.id));
      if (run.status !== 'blocked' || !run.plan || !run.members || !run.budget || run.budget >= 24 || tasks.some(entry => active.has(entry.status)) ||
          !task?.flow || task.id !== taskId || task.status !== 'failed' || task.flow.stage === 'plan') {
        throw new Error('This stage is no longer eligible for retry.');
      }
      if (this.db.all('runs').some(other => other.project === run.project &&
          ['planning','approval','running'].includes(other.status))) throw new Error('Another project run is active.');
      for (const seat of run.plan.members) {
        const employee = this.db.get('members', run.members[seat.key]);
        const choice = run.candidates.find(c => c.key === seat.candidate);
        if (!employee || employee.project !== run.project || !choice || employee.client !== choice.client || employee.model !== choice.model) {
          throw new Error('The approved team changed. Create a new plan.');
        }
      }
      const budget = run.budget + 1;
      const next = { ...run, status: 'running' as const, error: undefined, failedTask: undefined, budget,
        deadline: Date.now() + (budget - run.used) * this.timeout };
      this.queue(next, task.flow, task.member, task.text);
    });
  }

  recordDeliveryDecision(conversation: string, id: string, data: unknown) {
    const run = this.scoped(conversation, id);
    if (run.status !== 'delivered') throw new Error('Only delivered projects can be assessed.');
    const decision = deliveryDecision.parse(data);
    this.save({ ...run, deliveryActions: [...(run.deliveryActions ?? []), { ...decision, recorded: Date.now() }] });
  }

  cancel(conversation: string, id: string) {
    const run = this.scoped(conversation, id);
    if (!['planning', 'approval', 'running'].includes(run.status)) return [];
    this.save({ ...run, status: 'cancelled', error: 'Cancelled by the user.' });
    return this.tasks(run).filter(task => active.has(task.status)).map(task => task.id);
  }

  member(task: Task): Member | undefined {
    const run = task.flow && this.db.get('runs', task.flow.run);
    if (!run) return;
    if (task.flow?.stage !== 'plan') return this.db.get('members', task.member);
    const role = run.locale === 'zh-CN' ? '项目规划员' : 'Project planner';
    return { id: run.plannerId, project: run.project,
      name: defaultMemberName(role, run.planner.client, run.planner.model, run.locale), role, instructions: '',
      client: run.planner.client, model: run.planner.model, effort: '', lead: false, canDelegate: false };
  }

  prompt(task: Task) {
    const work = task.flow!;
    const run = this.scoped(task.conversation, work.run);
    const language = 'Write all human-readable fields and deliverables in ' + outputLanguages[run.locale ?? 'en']
      + '. Keep schema keys, identifiers, model names and decision codes unchanged.';
    if (work.stage === 'plan') return JSON.stringify({
      language,
      job: 'Draft a small project organization and dependency plan. No tasks have been approved. Return only JSON.',
      goal: run.goal,
      connectedCandidates: run.candidates,
      constraints: [
        'Use job titles as member names. Studio adds the selected client and model.',
        'Choose only listed candidate keys. Prefer an explicit model when available. Use the smallest team and task list that can accomplish the goal. A manager may also be the executor.',
        'Use unique ASCII identifiers up to 64 characters, starting with a lowercase letter and using only lowercase letters, digits, hyphens or underscores. References must match exactly.',
        'One manager is the root. All other reporting lines reach the manager. Dependencies must be acyclic.',
        'Record independent sign-off in the review stage; do not require a writer to certify their own work. Review is optional for simple tasks. Set the step’s reviewer field to a different member from the executor. Add a separate review step only when the user explicitly requests a standalone review deliverable.',
        'All tasks must produce text or Markdown and have verifiable acceptance criteria. This project supports text deliverables.',
      ],
      schemaExample: {
        manager: 'lead', members: [{ key: 'lead', name: 'Coordinator', role: 'Coordinator', candidate: run.planner.key,
          reportsTo: null, instructions: 'Coordinate the work', rationale: 'Selected for this role' }],
        steps: [{ key: 'draft', title: 'Produce the draft', assignee: 'lead', reviewer: null, dependsOn: [],
          brief: 'Write the requested deliverable', acceptance: 'State the concrete outputs' }],
      },
    });
    const plan = run.plan!;
    const tasks = this.tasks(run);
    if (work.stage === 'deliver') return JSON.stringify({
      language,
      job: 'Summarize the actual completed deliverables and reviewer decisions. Preserve unresolved limitations.',
      goal: run.goal,
      deliverables: plan.steps.map(step => {
        const result = this.last(tasks, step.key, 'execute');
        const review = this.last(tasks, step.key, 'review');
        return { title: step.title, result: result?.result ?? '', review: review?.result };
      }),
    });
    const step = plan.steps.find(item => item.key === work.step)!;
    const execution = work.stage === 'execute' ? this.previousDraft(tasks, task) : this.last(tasks, step.key, 'execute');
    if (work.stage === 'review') return JSON.stringify({
      language,
      job: 'Review the content against acceptance. Your verdict records the independent review. Flag unsupported operational status or sign-offs, including claims attributed to a reviewer. Never ask the author to attest on your behalf. Return only JSON {decision: "pass" or "revise", feedback: string}.',
      localEdit: execution?.result && revisionInstruction(execution.result)
        ? 'If the only defect is confined to one self-contained line, add editLine containing that exact original line to the revise verdict. Otherwise omit editLine.' : undefined,
      reviewerInstructions: plan.members.find(person => person.key === step.reviewer)?.instructions,
      request: run.goal, title: step.title, acceptance: step.acceptance, output: execution?.result,
    });
    const priorReview = work.revision ? this.revisionReview(tasks, task) : undefined;
    const line = execution?.result && scopedLine(execution.result, priorReview?.editLine);
    return JSON.stringify({
      language,
      job: work.revision ? 'Revise the work to address review feedback.' : 'Execute this task and return the deliverable in Markdown.',
      request: run.goal, evidence: 'Use placeholders for unknown operational facts. Approval to write a document is not evidence of deployment, testing or sign-off.',
      role: plan.members.find(person => person.key === step.assignee)?.instructions, title: step.title, brief: step.brief, acceptance: step.acceptance,
      inputs: step.dependsOn.map(key => projectEvidence(step, key, this.last(tasks, key, 'execute')?.result ?? '')),
      previous: work.revision ? line || execution?.result : undefined,
      revisionFormat: line ? lineInstruction : execution?.result ? revisionInstruction(execution.result) : undefined,
      feedback: priorReview?.feedback,
    });
  }

  complete(task: Task, output: string) {
    const work = task.flow!;
    const run = this.scoped(task.conversation, work.run);
    if (!inProgress.has(run.status)) return;
    if (task.status !== 'done') {
      if (!this.tasks(run).some(entry => active.has(entry.status))) this.advanceAfterCompletion(run, task);
      return;
    }
    try {
      if (work.stage === 'plan') {
        const plan = validateProjectPlan(jsonOutput(output), run.candidates);
        for (const person of plan.members) {
          const candidate = run.candidates.find(option => option.key === person.candidate)!;
          person.name = defaultMemberName(person.role, candidate.client, candidate.model, run.locale);
        }
        this.save({ ...run, plan, status: 'approval' });
        this.events.notice(task, 'The organization and delivery plan are ready for your approval.');
      } else if (work.stage === 'deliver') {
        if (!output.trim() || output === 'The client completed without returning text.') {
          throw new Error('The manager did not return a delivery summary. Review the completed work in the task history.');
        }
        this.events.deliver(task, output, run.plan!.steps.map(step => ({
          title: step.title, text: this.last(this.tasks(run), step.key, 'execute')?.result ?? '',
        })));
        this.save({ ...run, status: 'delivered' });
      } else {
        if (work.stage === 'execute' && work.revision) {
          const tasks = this.tasks(run);
          const prior = this.previousDraft(tasks, task);
          if (!prior?.result) throw new Error('The prior revision is unavailable.');
          const decision = this.revisionReview(tasks, task);
          const line = scopedLine(prior.result, decision?.editLine);
          output = line ? replaceScopedLine(prior.result, line, output) : applyRevision(prior.result, output);
          this.db.put('tasks', { ...task, result: output }, task.conversation);
        }
        if (work.stage === 'execute' && (!output.trim() || output.length > 16_000 || output === 'The client completed without returning text.')) {
          throw new Error('The executor must return a text deliverable no longer than 16,000 characters.');
        }
        if (work.stage === 'review') {
          const decision = verdict.parse(jsonOutput(output));
          this.db.put('tasks', { ...task, result: JSON.stringify(decision) }, task.conversation);
        }
      }
    } catch (error) {
      const message = error instanceof SyntaxError || (error instanceof Error && error.name === 'ZodError')
        ? 'The model returned invalid structured output. Review the run before trying another plan.'
        : error instanceof Error ? error.message : 'The workflow could not continue.';
      const failed = this.db.put('tasks', { ...task, status: 'failed', error: message, result: undefined }, task.conversation);
      if (!this.tasks(run).some(entry => active.has(entry.status))) this.advanceAfterCompletion(run, failed);
      return;
    }
    if (work.step) this.advanceAfterCompletion(run, task);
  }

  private advanceAfterCompletion(run: ProjectRun, task: Task) {
    try { this.advance(run); }
    catch (error) {
      this.block(run, task, error instanceof Error ? error.message : 'The workflow could not continue.');
    }
  }

  private advance(run: ProjectRun) {
    const plan = run.plan!;
    const tasks = this.tasks(run);
    if (tasks.some(task => active.has(task.status))) return;
    const latest = new Map(tasks.map(task => [JSON.stringify([task.flow?.stage, task.flow?.step, task.flow?.revision]), task]));
    const failed = [...latest.values()].find(task => task.status !== 'done');
    if (failed) {
      this.block(run, failed, failed.error ?? 'The workflow was interrupted.');
      return;
    }
    const finished = new Set<string>();
    for (const step of plan.steps) {
      const execution = this.last(tasks, step.key, 'execute');
      const review = this.last(tasks, step.key, 'review');
      if (!execution) continue;
      if (!step.reviewer) {
        finished.add(step.key);
        continue;
      }
      if (!review || review.flow!.revision !== execution.flow!.revision) {
        this.queueStep(run, step, 'review', execution.flow!.revision!);
        return;
      }
      const decision = verdict.parse(jsonOutput(review.result!));
      if (decision.decision === 'pass') {
        finished.add(step.key);
      } else {
        if (review.flow!.revision! >= maximumRevision) {
          this.block(run, review, 'Independent review still requires changes after one revision. Review the feedback and partial output.');
          return;
        }
        this.queueStep(run, step, 'execute', review.flow!.revision! + 1);
        return;
      }
    }
    if (finished.size === plan.steps.length) {
      if (run.localHandoff) {
        const outputs = plan.steps.map(step => ({ title: step.title, text: this.last(tasks, step.key, 'execute')!.result! }));
        const heading = run.locale === 'zh-CN' ? '交付文件' : 'Delivered files';
        const summary = heading + '\n\n' + outputs.map(entry => '- ' + entry.title).join('\n');
        this.events.deliver(tasks[tasks.length - 1], summary, outputs, true);
        this.save({ ...run, status: 'delivered' });
        return;
      }
      this.queue(run, { run: run.id, stage: 'deliver' }, run.members![plan.manager], 'Summarize the approved deliverables.');
      return;
    }
    const ready = plan.steps.filter(item => !finished.has(item.key) && item.dependsOn.every(dependency => finished.has(dependency)));
    if (!ready.length) throw new Error('No work could be scheduled from the approved dependencies.');
    this.queueStep(run, ready[0], 'execute', 0);
    const sibling = run.parallel && ready.find(step => step.assignee !== ready[0].assignee);
    const current = this.db.get('runs', run.id)!;
    if (sibling && current.budget !== undefined && current.used < current.budget && Date.now() < (current.deadline ?? Infinity)) {
      this.queueStep(current, sibling, 'execute', 0);
    }
  }

  private queueStep(run: ProjectRun, step: PlanStep, stage: 'execute' | 'review', revision: number) {
    const review = run.locale === 'zh-CN' ? '审核：' : 'Review ';
    const revise = run.locale === 'zh-CN' ? '返工：' : 'Revise ';
    this.queue(run, { run: run.id, step: step.key, stage, revision },
      run.members![stage === 'review' ? step.reviewer! : step.assignee],
      stage === 'review' ? review + step.title : revision ? revise + step.title : step.title);
  }

  private queue(run: ProjectRun, flow: FlowWork, member: string, description: string) {
    if (run.budget !== undefined && run.used >= run.budget) throw new Error('The approved agent-run budget is exhausted. Partial results are available.');
    if (run.deadline && run.deadline <= Date.now()) throw new Error('The project delivery deadline elapsed.');
    const id = randomUUID();
    const task: Task = { id, member, conversation: run.conversation, reason: 'project',
      trace: run.id, path: [member], text: description, attachments: [], private: false, flow,
      deadline: Math.min(Date.now() + this.timeout, run.deadline ?? Infinity), status: 'queued', attempt: 1, adapterStarted: false };
    this.db.put('tasks', task, run.conversation);
    this.save({ ...run, used: run.used + 1 });
    return task;
  }

  private revisionReview(tasks: Task[], task: Task) {
    const review = tasks.find(item => item.flow?.step === task.flow!.step && item.flow?.stage === 'review' &&
      item.flow.revision === task.flow!.revision! - 1 && item.status === 'done');
    return review?.result ? verdict.parse(jsonOutput(review.result)) : undefined;
  }

  private previousDraft(tasks: Task[], task: Task) {
    const work = task.flow!;
    if (!work.revision) return undefined;
    return tasks.find(prior => prior.flow?.run === work.run &&
      prior.flow.step === work.step && prior.flow.stage === 'execute' &&
      prior.flow.revision === work.revision! - 1 && prior.status === 'done');
  }

  private last(tasks: Task[], step: string, stage: FlowWork['stage']) {
    return tasks.findLast(task => task.flow?.step === step && task.flow.stage === stage);
  }

  private tasks(run: ProjectRun) { return this.db.all('tasks', run.conversation).filter(task => task.flow?.run === run.id); }

  private block(run: ProjectRun, task: Task, error: string) {
    this.save({ ...run, status: 'blocked', failedTask: task.status === 'failed' ? task.id : undefined, error });
    this.events.notice(task, error);
  }

  private save(run: ProjectRun) { return this.db.put('runs', run, run.conversation); }

  private scoped(conversation: string, id: string) {
    const run = this.db.get('runs', id);
    if (!run || run.conversation !== conversation) throw new Error('The project run is outside this conversation.');
    return run;
  }
}
