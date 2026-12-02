import { z } from 'zod';
import type { SweRanking } from '../shared/hr-catalog.js';

const entry = z.object({
  checked: z.literal(true), name: z.string().min(1).max(300),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), resolved: z.number().min(0).max(100),
});

export function parseSweRanking(html: string): SweRanking {
  const embedded = html.match(/<script\b[^>]*\bid=["']leaderboard-data["'][^>]*>([\s\S]*?)<\/script>/i);
  const board = z.array(z.object({ name: z.string(), results: z.array(z.unknown()) }))
    .parse(JSON.parse(embedded?.[1] ?? '[]')).find(item => item.name === 'Verified');
  const rows = (board?.results ?? []).flatMap(value => {
    const row = entry.safeParse(value);
    return row.success ? [{ name: row.data.name, date: row.data.date, score: row.data.resolved }] : [];
  }).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  if (!rows.length) throw new Error('The leaderboard returned no checked Verified submissions.');
  return { fetchedAt: Date.now(), count: rows.length, rows: rows.slice(0, 10) };
}

let latest: SweRanking | undefined;
let pending: Promise<SweRanking> | undefined;
export async function fetchSweRanking(request = fetch) {
  if (latest && Date.now() - latest.fetchedAt < 60_000) return latest;
  pending ??= (async () => {
    const response = await request('https://www.swebench.com/', { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok || !response.body) throw new Error('The public leaderboard is unavailable.');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 8_000_000) { await reader.cancel(); throw new Error('The public leaderboard exceeded the download limit.'); }
      chunks.push(value);
    }
    latest = parseSweRanking(Buffer.concat(chunks).toString('utf8'));
    return latest;
  })().finally(() => { pending = undefined; });
  return pending;
}
