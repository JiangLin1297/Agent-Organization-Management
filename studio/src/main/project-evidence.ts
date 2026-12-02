import type { PlanStep } from '../shared/project-run.js';

const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const headingLine = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/;

export function projectEvidence(step: PlanStep, dependency: string, output: string) {
  const title = step.handoffHeadings?.[dependency];
  if (!title) return { task: dependency, output };

  const lines = output.split(/\r?\n/);
  const headings: { title: string; line: number; level: number }[] = [];
  let fence: string | undefined;
  for (const [index, line] of lines.entries()) {
    const marker = fenceLine.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const heading = headingLine.exec(line);
    if (heading) headings.push({
      title: heading[2].replace(/[ \t]+#+$/, '').trim(), line: index, level: heading[1].length,
    });
  }
  const matches = headings.filter(heading => heading.title === title);
  if (matches.length === 1) {
    const start = matches[0];
    const end = headings.find(heading => heading.line > start.line && heading.level <= start.level);
    const section = lines.slice(start.line, end?.line ?? lines.length).join('\n').trimEnd();
    if (section.includes('\n')) return { task: dependency, section: title, output: section };
  }
  return { task: dependency, output };
}
