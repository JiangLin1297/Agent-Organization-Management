export const hrSources = {
  swe: 'https://www.swebench.com/',
  terminal: 'https://snorkel.ai/leaderboard/terminal-bench/',
  ale: 'https://snorkel.ai/leaderboard/agents-last-exam/',
  openai: 'https://developers.openai.com/api/docs/pricing',
  anthropic: 'https://platform.claude.com/docs/en/about-claude/pricing',
  deepseek: 'https://api-docs.deepseek.com/quick_start/pricing/',
  glm: 'https://docs.z.ai/guides/overview/pricing',
  qwen: 'https://www.alibabacloud.com/help/en/model-studio/model-pricing',
  doubao: 'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh',
} as const;
export interface SweRanking { fetchedAt: number; count: number; rows: { name: string; date: string; score: number }[] }
export type HrSource = keyof typeof hrSources;
export const hrCheckedOn = '2026-12-01';
export const hrPriceReviewDays = 30;

export const hrBenchmarks = {
  terminal: { name: 'Terminal-Bench 4.1', scope: 'Resolution rate on 66 terminal tasks, reported with the published margin.' },
  ale: { name: 'Agents’ Last Exam v1.1', scope: 'Pass rate on 122 professional workflow tasks.' },
} as const;
export type HrBenchmark = keyof typeof hrBenchmarks;

export interface HrResult {
  score: number;
  margin?: number;
  harness: string;
  effort?: 'max';
}

export interface HrPrice {
  input: number;
  output: number;
  currency: 'USD' | 'CNY';
  source: Exclude<HrSource, HrBenchmark>;
  scope: string;
}

interface HrModel {
  id: string;
  name: string;
  price?: HrPrice;
  results?: Partial<Record<HrBenchmark, HrResult>>;
}

const openAiScope = 'OpenAI API · Standard · up to 272K input tokens per request';
const anthropicScope = 'Claude API · base text rates';
const codex = (score: number, margin: number): HrResult => ({ score, margin, harness: 'Codex', effort: 'max' });
const claude = (score: number, margin: number): HrResult => ({ score, margin, harness: 'Claude Code', effort: 'max' });

export const hrModels: readonly HrModel[] = [
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5',
    price: { input: 0.1, output: 0.5, currency: 'USD', source: 'anthropic', scope: 'Claude API · up to 100K input tokens per request' },
    results: { terminal: claude(40, 3.6) } },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5',
    price: { input: 4, output: 20, currency: 'USD', source: 'anthropic', scope: anthropicScope },
    results: { terminal: claude(65.8, 3.1), ale: { score: 43.4, harness: 'Claude Code', effort: 'max' } } },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5',
    price: { input: 2, output: 10, currency: 'USD', source: 'anthropic', scope: anthropicScope },
    results: { terminal: claude(63.9, 3) } },
  { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash 1017',
    price: { input: 0.3, output: 1.2, currency: 'USD', source: 'deepseek', scope: 'DeepSeek API · peak rates' },
    results: { terminal: claude(38.5, 3.8), ale: { score: 36.1, harness: 'OpenClaw' } } },
  { id: 'doubao-seed-2.1-lite', name: 'Doubao Seed 2.1 Lite',
    price: { input: 1.6, output: 5.4, currency: 'CNY', source: 'doubao', scope: 'Volcano Ark · low latency · text input · up to 1,024K input tokens per request' } },
  { id: 'glm-5.3', name: 'GLM-5.3',
    price: { input: 1.4, output: 4.4, currency: 'USD', source: 'glm', scope: 'Z.AI international API · check BigModel China rates separately' },
    results: { terminal: claude(41.2, 3.3), ale: { score: 26.2, harness: 'ZCode', effort: 'max' } } },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra',
    price: { input: 1, output: 5, currency: 'USD', source: 'openai', scope: openAiScope },
    results: { terminal: codex(53.3, 3.1), ale: { score: 41.8, harness: 'Codex' } } },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra',
    price: { input: 8, output: 40, currency: 'USD', source: 'openai', scope: openAiScope },
    results: { terminal: codex(62.1, 2.3), ale: { score: 47.5, harness: 'Codex' } } },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol',
    price: { input: 2, output: 10, currency: 'USD', source: 'openai', scope: openAiScope },
    results: { terminal: codex(61.5, 2.8), ale: { score: 41.8, harness: 'Codex' } } },
  { id: 'qwen3.7-plus-2026-05-26', name: 'Qwen 3.7 Plus',
    price: { input: 0.276, output: 1.101, currency: 'USD', source: 'qwen', scope: 'Model Studio · Beijing · pinned version · up to 256K input tokens per request' } },
  { id: 'qwen3.8-max-0902', name: 'Qwen 3.8 Max 0902',
    price: { input: 1.65, output: 4.951, currency: 'USD', source: 'qwen', scope: 'Model Studio · Global deployment · pinned version' },
    results: { terminal: claude(27, 3.9) } },
];

export function hrPricesNeedReview(now = Date.now()) {
  return now >= Date.parse(hrCheckedOn) + hrPriceReviewDays * 86_400_000;
}

export function parseHrTokens(raw: string): number | undefined {
  if (!/^\d{1,10}$/.test(raw)) return undefined;
  const tokens = Number(raw);
  return tokens <= 1_000_000_000 ? tokens : undefined;
}

export function estimateHrCost(price: HrPrice, input: number, output: number) {
  return (input * price.input + output * price.output) / 1_000_000;
}
