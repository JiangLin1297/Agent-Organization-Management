import { z } from 'zod';

const marker = 'AOM-EDIT/1';
const edits = z.array(z.object({
  old: z.string().min(1).max(16000), new: z.string().max(16000),
}).strict()).min(1).max(16);

// Small drafts are cheaper to return whole. This threshold is measured in characters.
export function revisionInstruction(draft: string) {
  return draft.length < 1000 ? undefined :
    'For local changes, reply with AOM-EDIT/1 on its own first line, then a JSON array of {"old":"unique exact original text","new":"replacement"}. Each match refers to the original draft. For a broad rewrite return the full Markdown.';
}

export function applyRevision(draft: string, response: string): string {
  const packet = response.trimStart();
  if (!/^AOM-EDIT\/1(?:\s|$)/.test(packet)) return response;
  const [header, ...body] = packet.split(/\r?\n/);
  if (header.trimEnd() !== marker) throw new Error('Invalid revision header.');
  const changes = edits.parse(JSON.parse(body.join('\n')));
  const spans = changes.map(change => {
    const start = draft.indexOf(change.old);
    if (start < 0 || draft.indexOf(change.old, start + 1) >= 0) {
      throw new Error('Revision text must match exactly once in the previous draft.');
    }
    return { start, end: start + change.old.length, text: change.new };
  }).sort((a, b) => a.start - b.start);
  let cursor = 0;
  const pieces: string[] = [];
  for (const span of spans) {
    if (span.start < cursor) throw new Error('Revision edits overlap.');
    pieces.push(draft.slice(cursor, span.start), span.text);
    cursor = span.end;
  }
  pieces.push(draft.slice(cursor));
  const result = pieces.join('');
  if (!result.trim() || result.length > 16000) throw new Error('Revision falls outside the deliverable length limit.');
  return result;
}

export function scopedLine(draft: string, candidate?: string): string | undefined {
  if (!candidate?.trim() || !revisionInstruction(draft) || candidate.length > 500 || /[\r\n]/.test(candidate)) return;
  const lines = draft.split(/\r?\n/);
  if (lines.filter(line => line === candidate).length === 1) return candidate;
}

export const lineInstruction = 'Return only the corrected version of the supplied line. Preserve its Markdown syntax. Studio replaces that one line and sends the complete document for independent review.';

export function replaceScopedLine(draft: string, line: string, response: string) {
  const replacement = response.replace(/\r?\n$/, '');
  if (!scopedLine(draft, line) || !replacement.trim() || replacement.length > 1000 || /[\r\n]/.test(replacement)) {
    throw new Error('Expected one corrected line for the scoped revision.');
  }
  return draft.split(/(\r?\n)/).map(part => part === line ? replacement : part).join('');
}
