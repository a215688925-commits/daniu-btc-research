'use strict';
// All values below are fabricated simulation fixtures, never real account data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const evidence = require('../../frontend/dashboard/static/evidence.js');
const {strictNumber, sourceFreshness, projectDashboard, SCHEMA_VERSION} = evidence;
const NOW = Date.parse('2026-10-27T00:01:00Z');
const keys = ['account', 'position', 'orders', 'market', 'decision', 'review'];
let assertions = 0;
function check(name, run) {
  run(); assertions += 1;
  process.stdout.write(`PASS ${name}\n`);
}
function source(overrides = {}) {
  return {status: 'OK', observed_at: '2026-10-27T00:00:30Z', max_age_seconds: 60, source: 'simulation fixture', ...overrides};
}
function fixture() {
  return {
    simulation: true, generated_at: '2026-10-27T00:01:00Z',
    system: {binance: 'PASS', journal: 'PASS'},
    evidence: {schema_version: SCHEMA_VERSION, sources: Object.fromEntries(keys.map(key => [key, source()]))},
    account: {asset: 'BTC', walletBalance: '0.2', marginBalance: '0.21'},
    position: {positionAmt: '2', positionSide: 'LONG', entryPrice: '50000', markPrice: '51000'},
    open_order_count: 1, risk_increasing_orders: [{type: 'LIMIT', origQty: '1', price: '49000'}],
    market: {price: '51000', regime_hint: 'BULLISH_ALIGNMENT', timeframes: {'1h': {lastClose: '50900', structure: 'BULLISH'}}},
    protective_stop: {required: true, locked: true, stop_price: 48000, coverage_qty: 2, position_qty: 2, coverage_status: 'FULL', qualification_status: 'QUALIFIED'},
    risk_state: 'PASS',
    opportunity: {status: 'SETUP_READY', decision: 'SETUP_READY', decision_id: 'simulation-1', created_at: '2026-10-26T00:00:00Z', strategy: 'TREND_PULLBACK', reason: 'simulation historical record', stale: false, planned_entry: '50000', planned_stop: '48000'},
    review_7d: {decisionCount: '4', tradeCount: '2', closedTradeCount: '2', totalRealizedPnlBtc: '0.002', winRate: '50', expectancyBtc: '0.001', payoffRatio: '1.2', decisionPerformance: {HOLD: {count: '2'}}, strategyPerformance: {NONE: {tradeCount: '1'}}, riskViolations: {NO_STOP: '0'}, lossStreakBasis: 'SIMULATION_ONLY'},
    v5: {health: 'FROZEN_PROSPECTIVE', freshness: {capture: {status: 'STALE'}}},
    phase2_shadow: {health: 'PAUSED_FAIL_CLOSED', capture_count: 769},
    phase2_v1_archive: {health: 'PAUSED_FAIL_CLOSED', capture_count: 769}
  };
}
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

check('strict numbers reject coercion and invalid values', () => {
  for (const bad of [null, undefined, '', ' ', '\t', ' 1 ', true, false, [], [1], {}, new Number(1), NaN, Infinity, -Infinity, 'Infinity', 'NaN', '0x10', '1,000', '1e999', '1e-999']) assert.equal(strictNumber(bad), null);
  for (const [value, expected] of [[0, 0], ['0', 0], ['-1.5', -1.5], ['.25', 0.25], ['+2e2', 200]]) assert.equal(strictNumber(value), expected);
});
check('source timestamp requires valid calendar, explicit zone and seconds', () => {
  for (const timestamp of ['', null, '2026-10-27', '2026-10-27T00:00:00', '2026-02-30T00:00:00Z', '2025-02-29T00:00:00Z', '2026-10-27T24:00:00Z', '2026-10-27T00:00:60Z', '2026-10-27T00:00:00+24:00', '2026-10-27T00:00:00+00:60', ' 2026-10-27T00:00:00Z', 1793059230000]) assert.equal(sourceFreshness(source({observed_at: timestamp}), NOW).status, 'UNKNOWN');
  assert.equal(sourceFreshness(source({observed_at: '2026-10-27T08:00:30+08:00'}), NOW).status, 'FRESH');
  assert.equal(sourceFreshness(source({observed_at: '2024-02-29T00:00:00Z'}), Date.parse('2024-02-29T00:00:01Z')).status, 'FRESH');
});
check('display age policy is explicit and rejects invalid limits', () => {
  for (const limit of [undefined, null, '', ' ', true, [], {}, -1, Infinity, 'Infinity']) assert.equal(sourceFreshness(source({max_age_seconds: limit}), NOW).status, 'UNKNOWN');
  assert.equal(sourceFreshness(source({max_age_seconds: '60'}), NOW).status, 'FRESH');
  assert.equal(sourceFreshness(source({max_age_seconds: 0, observed_at: '2026-10-27T00:01:00Z'}), NOW).status, 'FRESH');
});
check('a successful response with no source identifier is still unknown', () => {
  for (const identity of [undefined, null, '', ' ', '\n', true, [], {}]) {
    const row = sourceFreshness(source({source: identity}), NOW);
    assert.equal(row.status, 'UNKNOWN');
    assert.equal(row.reason, 'MISSING_SOURCE_ID');
    const d = fixture(); d.evidence.sources.account.source = identity;
    assert.deepEqual(projectDashboard(d, NOW, NOW).data.account, {});
  }
});
check('future source times are never clamped to fresh', () => {
  const row = sourceFreshness(source({observed_at: '2026-10-27T00:01:00.001Z'}), NOW);
  assert.equal(row.status, 'FUTURE_TIMESTAMP');
  assert.equal(row.ageSeconds, null);
  assert.equal(sourceFreshness(source({observed_at: '2026-10-27T00:01:00.000000001Z'}), NOW).status, 'UNKNOWN');
});
check('source explicit failures and unknown statuses never become fresh', () => {
  assert.equal(sourceFreshness(source({status: 'ERROR'}), NOW).status, 'ERROR');
  assert.equal(sourceFreshness(source({error: 'simulation failure'}), NOW).status, 'ERROR');
  assert.equal(sourceFreshness(source({status: 'STALE'}), NOW).status, 'STALE');
  for (const status of [undefined, 'FRESH', 'PASS', true, 'UNKNOWN']) assert.equal(sourceFreshness(source({status}), NOW).status, 'UNKNOWN');
  for (const clock of [undefined, null, '', '1793059260000', '2026-10-27T00:01:00', true, [], Infinity, new Date('invalid')]) assert.equal(sourceFreshness(source(), clock).status, 'UNKNOWN');
});
check('browser UMD and CommonJS expose the same small API', () => {
  const context = {window: {}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../frontend/dashboard/static/evidence.js'), 'utf8'), context);
  assert.deepEqual(Object.keys(context.window.DaniuEvidence).sort(), Object.keys(evidence).sort());
  assert.equal(context.window.DaniuEvidence.strictNumber(' '), null);
});
check('legacy service PASS and response time cannot manufacture evidence', () => {
  const d = fixture(); delete d.evidence;
  d.position = null; d.open_order_count = 0;
  const {data, rows} = projectDashboard(d, NOW, NOW);
  assert.ok(rows.every(row => row.status === 'UNKNOWN'));
  assert.deepEqual(data.account, {});
  assert.deepEqual(data.position, {});
  assert.equal(data.open_order_count, null);
  assert.equal(data.market.price, null);
  assert.equal(data.protective_stop.locked, null);
  assert.equal(data.opportunity.status, 'UNKNOWN');
  assert.equal(data.review_7d, null);
  assert.equal(data.evidence_received_at, '2026-10-27T00:01:00.000Z');
});
check('unknown candidate schema is rejected explicitly', () => {
  const d = fixture(); d.evidence.schema_version = 'v19-assumed';
  assert.ok(projectDashboard(d, NOW, NOW).rows.every(row => row.status === 'UNKNOWN' && row.reason === 'UNSUPPORTED_EVIDENCE_CONTRACT'));
});
check('every source ages independently without service health laundering', () => {
  for (const key of keys) {
    const d = fixture(); d.evidence.sources[key] = source({status: 'ERROR'});
    const projected = projectDashboard(d, NOW, NOW);
    for (const row of projected.rows) assert.equal(row.status, row.key === key ? 'ERROR' : 'FRESH');
    assert.equal(projected.data.system.binance, 'PASS');
    if (key !== 'market') assert.equal(projected.data.market.price, 51000);
    if (key !== 'account') assert.equal(projected.data.account.walletBalance, 0.2);
    if (key !== 'position') assert.equal(projected.data.position.positionAmt, 2);
    if (key !== 'review') assert.equal(projected.data.review_7d.totalRealizedPnlBtc, 0.002);
  }
});
check('source absence never borrows response, receipt, or decision creation time', () => {
  const d = fixture(); delete d.evidence.sources.decision.observed_at;
  d.opportunity.created_at = d.generated_at;
  const projected = projectDashboard(d, NOW, NOW);
  assert.equal(projected.rows.find(row => row.key === 'decision').status, 'UNKNOWN');
  assert.equal(projected.data.opportunity.planned_entry, null);
  assert.equal(projected.data.opportunity.decision_id, 'simulation-1');
  assert.equal(projected.data.opportunity.created_at, d.generated_at);
  assert.equal(projected.data.opportunity.reason, d.opportunity.reason);
  assert.equal(projected.data.opportunity.strategy, 'TREND_PULLBACK');
  assert.equal(projected.data.opportunity.decision, 'SETUP_READY');
  assert.equal(projected.data.opportunity.record_status, 'SETUP_READY');
});
check('local clock alone ages a response across the inclusive display boundary', () => {
  const d = fixture();
  const boundary = Date.parse('2026-10-27T00:01:30Z');
  assert.ok(projectDashboard(d, boundary, NOW).rows.every(row => row.status === 'FRESH'));
  const later = projectDashboard(d, boundary + 1, NOW);
  assert.ok(later.rows.every(row => row.status === 'STALE'));
  assert.equal(later.data.position.positionAmt, undefined);
  assert.equal(later.data.opportunity.status, 'UNKNOWN');
  assert.equal(d.opportunity.status, 'SETUP_READY');
  d.generated_at = '2026-10-27T00:01:30.001Z';
  assert.ok(projectDashboard(d, boundary + 1, boundary + 1).rows.every(row => row.status === 'STALE'));
});
check('missing coverage or qualification never yields full protection', () => {
  for (const key of ['coverage_status', 'qualification_status']) {
    for (const value of [undefined, 'UNKNOWN', '', true]) {
      const d = fixture(); d.protective_stop[key] = value;
      const {data} = projectDashboard(d, NOW, NOW);
      assert.notEqual(data.protective_stop.locked, true);
      assert.notEqual(data.protective_stop.coverage_status, 'FULL');
      assert.notEqual(data.risk_state, 'PASS');
    }
  }
});
check('complete protection needs all related source evidence and consistent values', () => {
  assert.equal(projectDashboard(fixture(), NOW, NOW).data.protective_stop.locked, true);
  for (const key of ['account', 'position', 'orders', 'market']) {
    const d = fixture(); delete d.evidence.sources[key];
    assert.equal(projectDashboard(d, NOW, NOW).data.protective_stop.locked, null);
  }
  for (const patch of [{locked: false}, {stop_price: ''}, {stop_price: -1}, {coverage_qty: 1}, {coverage_qty: 2.5}, {position_qty: 3}, {required: false}]) {
    const d = fixture(); Object.assign(d.protective_stop, patch);
    assert.notEqual(projectDashboard(d, NOW, NOW).data.protective_stop.coverage_status, 'FULL');
  }
  const imprecise = fixture();
  imprecise.position.positionAmt = '9007199254740993';
  imprecise.protective_stop.coverage_qty = '9007199254740992';
  delete imprecise.protective_stop.position_qty;
  imprecise.open_order_count = '9007199254740993';
  const {data} = projectDashboard(imprecise, NOW, NOW);
  assert.notEqual(data.protective_stop.coverage_status, 'FULL');
  assert.equal(data.open_order_count, null);
});
check('explicit contract and position direction conflicts hide position and protection', () => {
  for (const patch of [{symbol: 'ETHUSD_PERP'}, {positionSide: 'LONG', positionAmt: '-2'}, {positionSide: 'SHORT', positionAmt: '2'}]) {
    const d = fixture(); Object.assign(d.position, patch);
    const projected = projectDashboard(d, NOW, NOW);
    assert.deepEqual(projected.data.position, {});
    assert.equal(projected.data.position_source_status, 'UNKNOWN');
    const row = projected.rows.find(value => value.key === 'position');
    assert.equal(row.status, 'UNKNOWN');
    assert.equal(row.reason, 'INVALID_POSITION_RECORD');
    assert.equal(projected.data.protective_stop.source_status, 'UNKNOWN');
    assert.equal(projected.data.protective_stop.stop_price, null);
    assert.equal(projected.data.protective_stop.coverage_qty, null);
    assert.equal(projected.data.protective_stop.locked, null);
    assert.equal(projected.data.risk_state, 'UNKNOWN');
    assert.equal(projected.data.account.walletBalance, 0.2);
  }
  const missingSymbol = fixture(); delete missingSymbol.position.symbol;
  assert.equal(projectDashboard(missingSymbol, NOW, NOW).data.protective_stop.locked, true);
  const validShort = fixture(); validShort.position.positionSide = 'SHORT'; validShort.position.positionAmt = '-2';
  assert.equal(projectDashboard(validShort, NOW, NOW).data.position_source_status, 'FRESH');
});
check('fresh source does not revive stale or blocked strategy records', () => {
  for (const status of ['EXPIRED', 'INVALIDATED', 'RISK_BLOCKED', 'SETUP_READY']) {
    const d = fixture(); d.opportunity.status = status; d.opportunity.stale = true;
    const {data} = projectDashboard(d, NOW, NOW);
    assert.equal(data.opportunity.status, status);
    assert.equal(data.opportunity.stale, true);
  }
});
check('review has independent provenance and never borrows decision evidence', () => {
  const d = fixture(); delete d.evidence.sources.review;
  d.review_7d.generated_at = d.generated_at;
  const projected = projectDashboard(d, NOW, NOW);
  const row = projected.rows.find(value => value.key === 'review');
  assert.equal(row.label, '复盘统计');
  assert.equal(row.status, 'UNKNOWN');
  assert.equal(projected.data.review_source_status, 'UNKNOWN');
  assert.equal(projected.data.review_7d, null);
  assert.ok(projected.warnings.some(warning => warning.startsWith('复盘统计：')));
  assert.equal(projected.data.opportunity.status, 'SETUP_READY');
  assert.equal(projected.data.protective_stop.locked, true);
  const missingDecision = fixture(); delete missingDecision.evidence.sources.decision;
  assert.equal(projectDashboard(missingDecision, NOW, NOW).data.review_7d.totalRealizedPnlBtc, 0.002);
});
check('review ages locally without expiring independent current sources or research', () => {
  const d = fixture(); d.evidence.sources.review.max_age_seconds = 30;
  assert.equal(projectDashboard(d, NOW, NOW).data.review_7d.totalRealizedPnlBtc, 0.002);
  const projected = projectDashboard(d, NOW + 1, NOW);
  assert.equal(projected.rows.find(row => row.key === 'review').status, 'STALE');
  assert.ok(projected.rows.filter(row => row.key !== 'review').every(row => row.status === 'FRESH'));
  assert.equal(projected.data.review_7d, null);
  assert.equal(projected.data.opportunity.status, 'SETUP_READY');
  assert.equal(projected.data.protective_stop.locked, true);
  assert.deepEqual(projected.data.v5, d.v5);
  assert.equal(d.review_7d.totalRealizedPnlBtc, '0.002');
});
check('fresh review retains provenance and sanitizes financial and nested numeric fields', () => {
  const d = fixture();
  d.review_7d.totalRealizedPnlBtc = ' ';
  d.review_7d.winRate = [];
  d.review_7d.expectancyBtc = false;
  d.review_7d.decisionPerformance.HOLD.count = {};
  d.review_7d.riskViolations.NO_STOP = true;
  const {data} = projectDashboard(d, NOW, NOW);
  assert.equal(data.review_7d.totalRealizedPnlBtc, null);
  assert.equal(data.review_7d.winRate, null);
  assert.equal(data.review_7d.expectancyBtc, null);
  assert.equal(data.review_7d.decisionPerformance.HOLD.count, null);
  assert.equal(data.review_7d.riskViolations.NO_STOP, null);
  assert.equal(data.review_7d.strategyPerformance.NONE.tradeCount, 1);
  assert.equal(data.review_7d.payoffRatio, 1.2);
  assert.equal(data.review_7d.lossStreakBasis, 'SIMULATION_ONLY');
  assert.equal(data.review_7d.closedTradeCount, 2);
});
check('unknown order evidence is not a confirmed zero and flat requires position evidence', () => {
  const d = fixture(); d.position = null; d.open_order_count = 0;
  let projected = projectDashboard(d, NOW, NOW);
  assert.equal(projected.data.position, null);
  delete d.evidence.sources.orders;
  projected = projectDashboard(d, NOW, NOW);
  assert.equal(projected.data.open_order_count, null);
  assert.equal(projected.data.orders_source_status, 'UNKNOWN');
  delete d.evidence.sources.position;
  assert.deepEqual(projectDashboard(d, NOW, NOW).data.position, {});
});
check('fresh but malformed numeric fields remain unknown', () => {
  const d = fixture(); d.account.walletBalance = ' '; d.position.positionAmt = [];
  d.market.price = true; d.market.timeframes['1h'].lastClose = {};
  d.open_order_count = false; d.opportunity.planned_entry = ' ';
  const {data} = projectDashboard(d, NOW, NOW);
  assert.equal(data.account.walletBalance, null);
  assert.equal(data.position.positionAmt, null);
  assert.equal(data.market.price, null);
  assert.equal(data.market.timeframes['1h'].lastClose, null);
  assert.equal(data.open_order_count, null);
  assert.equal(data.opportunity.planned_entry, null);
});
check('projection is detached, deterministic, and preserves frozen research unchanged', () => {
  const d = deepFreeze(fixture());
  const one = projectDashboard(d, NOW + 120000, NOW);
  const two = projectDashboard(d, NOW + 120000, NOW);
  assert.deepEqual(one, two);
  for (const key of ['v5', 'phase2_shadow', 'phase2_v1_archive']) {
    assert.deepEqual(one.data[key], d[key]);
    assert.notEqual(one.data[key], d[key]);
  }
  one.data.phase2_shadow.capture_count = -1;
  assert.equal(d.phase2_shadow.capture_count, 769);
  assert.equal(d.protective_stop.locked, true);
  assert.equal(d.opportunity.status, 'SETUP_READY');
});
check('absent and malformed top-level data project safely to unknown', () => {
  for (const input of [null, undefined, [], true, 'invalid']) assert.ok(projectDashboard(input, NOW, NOW).rows.every(row => row.status === 'UNKNOWN'));
});
process.stdout.write(`Evidence module: ${assertions} simulation-only checks passed.\n`);
