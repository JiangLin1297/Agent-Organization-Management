import type { ProjectPlan } from './project-run.js';

export const minimumRuns = (plan: ProjectPlan, localHandoff = false, planningRuns: 0 | 1 = 1) =>
  planningRuns + (localHandoff ? 0 : 1) + plan.steps.reduce((total, step) => total + (step.reviewer ? 2 : 1), 0);
export const fullBudget = (plan: ProjectPlan, localHandoff = false, planningRuns: 0 | 1 = 1) =>
  minimumRuns(plan, localHandoff, planningRuns) + 2 * plan.steps.filter(step => step.reviewer).length;
