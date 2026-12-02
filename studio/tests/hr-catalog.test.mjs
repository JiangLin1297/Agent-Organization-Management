import assert from 'node:assert/strict';
import test from 'node:test';
import { command } from '../dist/shared/domain.js';
import { estimateHrCost, hrCheckedOn, hrModels, hrPricesNeedReview, hrPriceReviewDays, hrSources, parseHrTokens } from '../dist/shared/hr-catalog.js';

test('HR estimates scale by the published input and output prices', () => {
  const sol = hrModels.find(model => model.id === 'gpt-6.2-sol');
  assert.equal(estimateHrCost(sol.price, 100_000, 20_000), 0.4);
  assert.equal(estimateHrCost(sol.price, 0, 0), 0);
  const doubao = hrModels.find(model => model.id === 'doubao-seed-2.1-lite');
  assert.equal(doubao.price.currency, 'CNY');
  assert.equal(estimateHrCost(doubao.price, 100_000, 20_000), 0.268);
  assert.equal(doubao.results, undefined);
  assert.equal(sol.results.ale.margin, undefined);
});

test('HR token inputs and the price review boundary are explicit', () => {
  for (const raw of ['', '-1', '1e4', '1.5', '1000000001']) assert.equal(parseHrTokens(raw), undefined);
  assert.equal(parseHrTokens('0'), 0);
  assert.equal(parseHrTokens('1000000000'), 1_000_000_000);
  const reviewAt = Date.parse(hrCheckedOn) + hrPriceReviewDays * 86_400_000;
  assert.equal(hrPricesNeedReview(reviewAt - 1), false);
  assert.equal(hrPricesNeedReview(reviewAt), true);
});

test('the desktop accepts only bundled source identifiers for external links', () => {
  for (const source of Object.keys(hrSources)) {
    assert.equal(command.safeParse({ op: 'hr-source', source }).success, true);
    assert.equal(new URL(hrSources[source]).protocol, 'https:');
  }
  for (const source of ['https://example.test/', 'file:///C:/data', 'constructor', '__proto__']) {
    assert.equal(command.safeParse({ op: 'hr-source', source }).success, false);
  }
});

test('SWE-bench importer orders only checked Verified systems and rejects missing evidence', async () => {
  const { parseSweRanking } = await import('../dist/main/hr-ranking.js');
  const row = (name, resolved, checked) => ({ name, resolved, checked, date: '2026-01-12' });
  const boards = [{ name: 'Lite', results: [row('Other', 100, true)] }, { name: 'Verified',
    results: [row('B', 75, true), row('Unknown', 99, 'false'), row('A', 80, true)] }];
  const result = parseSweRanking('<script id="leaderboard-data">' + JSON.stringify(boards) + '</script>');
  assert.deepEqual(result.rows.map(item => item.name), ['A', 'B']);
  assert.equal(result.count, 2);
  assert.throws(() => parseSweRanking('<html/>'));
});
