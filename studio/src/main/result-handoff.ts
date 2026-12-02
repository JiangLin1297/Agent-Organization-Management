import { z } from 'zod';
import type { ResultHandoff, Task } from '../shared/domain.js';

const status = z.enum(['done', 'failed', 'cancelled', 'interrupted']);
const entry = z.object({ status, result: z.string() });
const delegation = entry.extend({ worker: z.string() });
const briefing = z.object({ goal: z.string(), results: z.array(entry.extend({ name: z.string() })) });

export function resultHandoff(task: Task): ResultHandoff | undefined {
  if (task.reason !== 'result') return;
  if (task.handoff) return task.handoff;

  // Older result tasks stored an encoded request in the text field.
  let legacy: unknown;
  try { legacy = JSON.parse(task.text); }
  catch { return; }
  const batch = briefing.safeParse(legacy);
  if (batch.success) return { kind: 'briefing', ...batch.data };
  const single = delegation.safeParse(legacy);
  if (single.success) return { kind: 'delegation', ...single.data };
}
