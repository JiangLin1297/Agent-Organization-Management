import { randomUUID } from 'node:crypto';
import type { Member, Task } from '../shared/domain.js';
import { fullBudget, minimumRuns } from '../shared/project-budget.js';
import {
  jsonOutput, runBudget, validateProjectPlan, verdict,
  type Candidate, type FlowWork, type PlanStep, type ProjectPlan, type ProjectRun,
} from '../shared/project-run.js';
import type { Store } from './store.js';

const active = new Set(['queued', 'running']);
const inProgress = new Set(['planning', 'running']);
const maximumRevision = 1;
const context = (value: string | undefined) => (value ?? '').slice(0, 4_000);

interface Events {
  notice(task: Task, text: string): void;
  deliver(task: Task, summary: string, outputs: { title: string; text: string }[]): void;
}

export class ProjectWork {
  constructor(private db: Store, private timeout: number, private events: Events) {}

  recover() {
    for (const run of this.db.all('runs')) {
      if (inProgress.has(run.status)) this.save({ ...run, status: 'blocked', error: 'The previous process stopped. Review partial results and start a new plan when ready.' });
    }
  }

  start(conversation: string, project: string, goal: string, planner: Candidate, candidates: Candidate[]) {
    const projectRuns = this.db.all('runs').filter(run => run.project === project);
    if (projectRuns.some(run => ['planning', 'approval', 'running'].includes(run.status))) {
      throw new Error('This project already has an active proposal or delivery.');
    }
    const id = randomUUID();
    const run: ProjectRun = { id, conversation, project, goal, planner, candidates, plannerId: randomUUID(),
      status: 'planning', used: 0, created: Date.now() };
    this.db.atomic(() => {
      this.save(run);
      const thread = this.db.get('conversations', conversation);
      if (thread?.name === 'New conversation') {
        this.db.put('conversations', { ...thread, name: goal.replace(/\s+/g, ' ').slice(0, 44) }, project);
      }
      const task = this.queue(run, { run: id, stage: 'plan' }, run.plannerId, 'Draft a project organization and delivery plan.');
      this.events.notice(task, 'Planning requested. One agent run is authorized for this draft.');
    });
  }

  approval(conversation: string, id: string, draft: ProjectPlan, budget: number, current: Candidate[]) {
    const run = this.scoped(conversation, id);
    if (run.status !== 'approval') throw new Error('This plan is no longer awaiting approval.');
    const choices = run.candidates.filter(choice => current.some(item => item.client === choice.client && item.model === choice.model));
    const plan = validateProjectPlan(draft, choices);
    if (runBudget.parse(budget) < minimumRuns(plan)) throw new Error('Increase the run budget to cover execution, review and final delivery.');
    if (budget > fullBudget(plan)) throw new Error('The budget exceeds the project’s maximum useful run count.');
    const hasLead = this.db.all('members', run.project).some(member => member.lead);
    this.db.atomic(() => {
      const members: Record<string, string> = {};
      for (const person of plan.members) {
        const chosen = choices.find(candidate => candidate.key === person.candidate)!;
        const id = randomUUID();
        members[person.key] = id;
        this.db.put('members', {
          id, project: run.project, name: person.name, role: person.role, instructions: person.instructions,
          client: chosen.client, model: chosen.model, effort: '', lead: !hasLead && person.key === plan.manager, canDelegate: false,
        }, run.project);
      }
      const next = { ...run, status: 'running' as const, plan, budget, members, deadline: Date.now() + this.timeout * budget };
      this.save(next);
      this.advance(next);
    });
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
    return { id: run.plannerId, project: run.project, name: 'Project planner', role: 'Project planner', instructions: '',
      client: run.planner.client, model: run.planner.model, effort: '', lead: false, canDelegate: false };
  }

  prompt(task: Task) {
    const work = task.flow!;
    const run = this.scoped(task.conversation, work.run);
    if (work.stage === 'plan') return JSON.stringify({
      job: 'Draft a small project organization and dependency plan. No tasks have been approved. Return only JSON.',
      goal: run.goal,
      connectedCandidates: run.candidates,
      constraints: [
        'Choose only listed candidate keys. Use the smallest team and task list that can accomplish the goal. A manager may also be the executor.',
        'One manager is the root. All other reporting lines reach the manager. Dependencies must be acyclic.',
        'Review is optional for simple tasks. If present, the reviewer is a different member from the executor.',
        'All tasks must produce text or Markdown and have verifiable acceptance criteria. This project supports text deliverables.',
      ],
      schemaExample: {
        manager: 'lead', members: [{ key: 'lead', name: 'Example', role: 'Coordinator', candidate: run.planner.key,
          reportsTo: null, instructions: 'Coordinate the work', rationale: 'Selected for this role' }],
        steps: [{ key: 'draft', title: 'Produce the draft', assignee: 'lead', reviewer: null, dependsOn: [],
          brief: 'Write the requested deliverable', acceptance: 'State the concrete outputs' }],
      },
    });
    const plan = run.plan!;
    const tasks = this.tasks(run);
    if (work.stage === 'deliver') return JSON.stringify({
      job: 'Summarize the actual completed deliverables and reviewer decisions. Preserve unresolved limitations.',
      goal: context(run.goal),
      deliverables: plan.steps.map(step => {
        const result = this.last(tasks, step.key, 'execute');
        const review = this.last(tasks, step.key, 'review');
        return { title: step.title, result: context(result?.result), review: review?.result };
      }),
    });
    const step = plan.steps.find(item => item.key === work.step)!;
    const execution = this.last(tasks, step.key, 'execute');
    if (work.stage === 'review') return JSON.stringify({
      job: 'Review the work against acceptance. Return only JSON {decision: "pass" or "revise", feedback: string}.',
      title: step.title, acceptance: step.acceptance, output: execution?.result,
    });
    const priorReview = this.last(tasks, step.key, 'review');
    return JSON.stringify({
      job: work.revision ? 'Revise the work to address review feedback.' : 'Execute this task and return the deliverable in Markdown.',
      role: this.member(task)?.instructions, title: step.title, brief: step.brief, acceptance: step.acceptance,
      inputs: step.dependsOn.map(key => ({ task: key, output: context(this.last(tasks, key, 'execute')?.result) })),
      previous: work.revision ? context(execution?.result) : undefined,
      feedback: work.revision ? priorReview?.result : undefined,
    });
  }

  complete(task: Task, output: string) {
    const work = task.flow!;
    const run = this.scoped(task.conversation, work.run);
    if (!inProgress.has(run.status)) return;
    if (task.status !== 'done') {
      this.block(run, task, task.error ?? 'The workflow was interrupted.');
      return;
    }
    try {
      if (work.stage === 'plan') {
        const plan = validateProjectPlan(jsonOutput(output), run.candidates);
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
        if (work.stage === 'execute' && (!output.trim() || output.length > 16_000 || output === 'The client completed without returning text.')) {
          throw new Error('The executor must return a text deliverable no longer than 16,000 characters.');
        }
        if (work.stage === 'review') {
          const decision = verdict.parse(jsonOutput(output));
          this.db.put('tasks', { ...task, result: JSON.stringify(decision) }, task.conversation);
        }
        this.advance(run);
      }
    } catch (error) {
      const message = error instanceof SyntaxError || (error instanceof Error && error.name === 'ZodError')
        ? 'The model returned invalid structured output. Review the run before trying another plan.'
        : error instanceof Error ? error.message : 'The workflow could not continue.';
      this.block(run, task, message);
    }
  }

  private advance(run: ProjectRun) {
    const plan = run.plan!;
    const tasks = this.tasks(run);
    if (tasks.some(task => active.has(task.status))) return;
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
      this.queue(run, { run: run.id, stage: 'deliver' }, run.members![plan.manager], 'Summarize the approved deliverables.');
      return;
    }
    const step = plan.steps.find(item => !finished.has(item.key) && item.dependsOn.every(dependency => finished.has(dependency)));
    if (!step) throw new Error('No work could be scheduled from the approved dependencies.');
    this.queueStep(run, step, 'execute', 0);
  }

  private queueStep(run: ProjectRun, step: PlanStep, stage: 'execute' | 'review', revision: number) {
    this.queue(run, { run: run.id, step: step.key, stage, revision },
      run.members![stage === 'review' ? step.reviewer! : step.assignee],
      stage === 'review' ? 'Review ' + step.title : revision ? 'Revise ' + step.title : step.title);
  }

  private queue(run: ProjectRun, flow: FlowWork, member: string, description: string) {
    if (run.budget !== undefined && run.used >= run.budget) throw new Error('The approved agent-run budget is exhausted. Partial results are available.');
    if (run.deadline && run.deadline <= Date.now()) throw new Error('The project delivery deadline elapsed.');
    const id = randomUUID();
    const task: Task = { id, member, conversation: run.conversation, reason: 'project',
      trace: run.id, path: [member], text: description, attachments: [], private: false, flow,
      deadline: Math.min(Date.now() + this.timeout, run.deadline ?? Infinity), status: 'queued', attempt: 1 };
    this.db.put('tasks', task, run.conversation);
    this.save({ ...run, used: run.used + 1 });
    return task;
  }

  private last(tasks: Task[], step: string, stage: FlowWork['stage']) {
    return tasks.findLast(task => task.flow?.step === step && task.flow.stage === stage);
  }

  private tasks(run: ProjectRun) { return this.db.all('tasks', run.conversation).filter(task => task.flow?.run === run.id); }

  private block(run: ProjectRun, task: Task, error: string) {
    this.save({ ...run, status: 'blocked', error });
    this.events.notice(task, error);
  }

  private save(run: ProjectRun) { return this.db.put('runs', run, run.conversation); }

  private scoped(conversation: string, id: string) {
    const run = this.db.get('runs', id);
    if (!run || run.conversation !== conversation) throw new Error('The project run is outside this conversation.');
    return run;
  }
}
