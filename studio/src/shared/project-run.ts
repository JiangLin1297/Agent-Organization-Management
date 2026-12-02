import { z } from 'zod';
import { realClients } from './connections.js';
import { memberNameLimit, type StudioLocale } from './language.js';

const label = z.string().trim().min(1).max(120);
const detail = z.string().trim().min(1).max(2_000);
const ref = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const orgTemplate = z.enum(['simple', 'standard', 'complex']);
export type OrgTemplate = z.infer<typeof orgTemplate>;
export const plannerClient = z.enum([...realClients, 'mock']);
export const candidateSelection = z.object({ client: plannerClient, model: z.string().max(200) }).strict();
export type CandidateSelection = z.infer<typeof candidateSelection>;
export const runBudget = z.number().int().min(1).max(24);
export const projectGoal = z.string().trim().min(1).max(16_000);

export const projectPlan = z.object({
  manager: ref,
  members: z.array(z.object({
    key: ref, name: z.string().trim().min(1).max(memberNameLimit), role: label, candidate: ref, reportsTo: ref.nullable(),
    instructions: detail, rationale: detail,
  }).strict()).min(1).max(6),
  steps: z.array(z.object({
    key: ref, title: label, assignee: ref, reviewer: ref.nullable(),
    dependsOn: z.array(ref).max(4), handoffHeadings: z.record(ref, label).optional(), brief: detail, acceptance: detail,
  }).strict()).min(1).max(4),
}).strict();

export type ProjectPlan = z.infer<typeof projectPlan>;
export type PlanStep = ProjectPlan['steps'][number];
export interface Candidate {
  key: string; client: z.infer<typeof plannerClient>; model: string; label: string;
}
export type FlowStage = 'plan' | 'execute' | 'review' | 'deliver';
export function eligibleStaffing(plan: ProjectPlan, candidates: Candidate[],
  roster: (Pick<Candidate, 'client' | 'model'> & { id: string })[], staffing: Record<string, string>): Record<string, string> {
  return Object.fromEntries(plan.members.flatMap(seat => {
    const choice = candidates.find(option => option.key === seat.candidate);
    const employee = roster.find(person => person.id === staffing[seat.key]);
    return choice && employee?.client === choice.client && employee.model === choice.model ? [[seat.key, employee.id]] : [];
  }));
}
export interface FlowWork {
  run: string; stage: FlowStage; step?: string; revision?: number;
}
export interface TokenUsage { input: number; output: number; cachedInput?: number }
export const deliveryDecision = z.object({
  decision: z.enum(['accepted', 'changes-requested']), feedback: z.string().trim().max(2000),
}).strict();
export type DeliveryDecision = z.infer<typeof deliveryDecision>;
export interface DeliveryAction extends DeliveryDecision { recorded: number }
export interface ProjectRun {
  id: string; project: string; conversation: string; goal: string;
  locale?: StudioLocale;
  status: 'planning' | 'approval' | 'running' | 'delivered' | 'blocked' | 'cancelled';
  planner: Candidate; plannerId: string; candidates: Candidate[];
  plan?: ProjectPlan; members?: Record<string, string>;
  budget?: number; used: number; localHandoff?: boolean;
  parallel?: boolean; failedTask?: string;
  template?: OrgTemplate; repeatedFrom?: string; suggestedStaffing?: Record<string, string>;
  created: number; deadline?: number; error?: string; deliveryActions?: DeliveryAction[];
}
export const verdict = z.object({
  decision: z.enum(['pass', 'revise']), feedback: detail, editLine: z.string().max(16000).optional(),
}).strict();

export function jsonOutput(content: string): unknown {
  const text = content.trim();
  const fence = text.match(/^```(?:json)?\s*([\s\S]+?)\s*```$/i);
  return JSON.parse(fence?.[1] ?? text);
}

export function validateProjectPlan(value: unknown, candidates: Candidate[]): ProjectPlan {
  const parsed = projectPlan.safeParse(value);
  if (!parsed.success) throw new Error('The proposed team or task plan has an invalid format.');
  const plan = parsed.data;
  const people = new Map(plan.members.map(member => [member.key, member]));
  const steps = new Map(plan.steps.map(step => [step.key, step]));
  const options = new Set(candidates.map(candidate => candidate.key));
  if (people.size !== plan.members.length || steps.size !== plan.steps.length || !people.has(plan.manager)) {
    throw new Error('The plan has duplicate identifiers or no valid manager.');
  }
  for (const member of plan.members) {
    if (!options.has(member.candidate)) throw new Error('The plan uses a model outside the available roster.');
    if (member.key === plan.manager) {
      if (member.reportsTo !== null) throw new Error('The manager must be the head of the organization.');
      continue;
    }
    const visited = new Set([member.key]);
    let supervisor = member.reportsTo;
    while (supervisor !== plan.manager) {
      if (!supervisor || !people.has(supervisor) || visited.has(supervisor)) {
        throw new Error('Each member must report to the manager through an acyclic organization.');
      }
      visited.add(supervisor);
      supervisor = people.get(supervisor)!.reportsTo;
    }
  }
  const complete = new Set<string>();
  function check(step: PlanStep, ancestors: Set<string>) {
    if (complete.has(step.key)) return;
    if (ancestors.has(step.key)) throw new Error('The plan contains a dependency loop.');
    if (!people.has(step.assignee) || (step.reviewer && (!people.has(step.reviewer) || step.reviewer === step.assignee))) {
      throw new Error('Each task requires a valid executor and a separate reviewer when review is enabled.');
    }
    const next = new Set([...ancestors, step.key]);
    if (new Set(step.dependsOn).size !== step.dependsOn.length) throw new Error('The plan has duplicate dependencies.');
    if (Object.keys(step.handoffHeadings ?? {}).some(key => !step.dependsOn.includes(key))) {
      throw new Error('Evidence selection must reference a task dependency.');
    }
    for (const key of step.dependsOn) {
      const prior = steps.get(key);
      if (!prior) throw new Error('The plan references a missing task.');
      check(prior, next);
    }
    complete.add(step.key);
  }
  for (const step of plan.steps) check(step, new Set());
  return plan;
}
