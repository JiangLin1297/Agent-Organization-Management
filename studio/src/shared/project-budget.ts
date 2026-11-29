import type { ProjectPlan } from './project-run.js';

export const minimumRuns = (plan: ProjectPlan) => 2 + plan.steps.reduce((total, step) => total + (step.reviewer ? 2 : 1), 0);
export const fullBudget = (plan: ProjectPlan) => minimumRuns(plan) + 2 * plan.steps.filter(step => step.reviewer).length;
