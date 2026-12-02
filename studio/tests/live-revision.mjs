import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexAdapter } from '../dist/main/codex.js';
import { applyRevision, lineInstruction, replaceScopedLine, revisionInstruction } from '../dist/main/revision.js';

if (process.env.AOM_LIVE !== '1') {
  console.log('Set AOM_LIVE=1 to run metered Codex revision turns.');
} else {
  const model = 'gpt-5.6-luna';
  const root = mkdtempSync(join(tmpdir(), 'aom-revision-'));
  try {
    const catalog = await codexAdapter.discover();
    assert.ok(catalog.ready && catalog.models.some(m => m.id === model), 'Required model unavailable');
    const draft = Array.from({length: 48}, (_, i) =>
      'Check ' + String(i + 1).padStart(2, '0') + ' | owner: release team | evidence: attach the dated test report.').join('\n');
    const old = 'Check 37 | owner: release team';
    const updated = 'Check 37 | owner: operations';
    const expected = draft.replace(old, updated);
    const results = [];
    const line = draft.split('\n')[36];
    for (const format of process.argv.includes('--line-only') ? ['line'] : ['full', 'edit', 'line']) {
      const payload = { job: 'Make only the requested edit. Preserve all other text, spacing and line order.',
        previous: format === 'line' ? line : draft, feedback: 'Change the owner of Check 37 to operations.',
        format: format === 'full' ? 'Return the entire corrected document as plain text, without fences.' : format === 'line' ? lineInstruction : revisionInstruction(draft) };
      let usage;
      let submitted = '';
      const start = Date.now();
      const output = await codexAdapter.run({
        member: { model, effort: '' }, project: {root}, task: { flow:{stage:'execute', revision:1} },
        prompt: JSON.stringify(payload), attachments: [], signal: AbortSignal.timeout(180000),
        reference() {}, delta() {}, usage: value => {usage=value;},
        tool: async (name, args) => {
          if (name === 'submit_result') { submitted = args.text; return {accepted:true}; }
          if (name === 'report_progress') return {accepted:true};
          throw new Error('Unexpected tool');
        }, approval: async () => false,
      });
      const response = submitted || output;
      const document = format === 'edit' ? applyRevision(draft,response) : format === 'line' ? replaceScopedLine(draft,line,response) : response;
      results.push({format, usedEditPacket:response.startsWith('AOM-EDIT/1'), exact:document === expected,
        input:usage?.input, cachedInput:usage?.cachedInput, output:usage?.output,
        elapsedSeconds:Math.round((Date.now()-start)/1000)});
      console.log(JSON.stringify(results.at(-1)));
    }
    assert.ok(results.every(r => r.exact && Number.isFinite(r.input) && Number.isFinite(r.output)));
  } finally {rmSync(root,{recursive:true,force:true});}
}
