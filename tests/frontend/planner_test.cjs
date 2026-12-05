'use strict';
// Entirely synthetic manual plan fixtures; no account or backend reads.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {calculate, strictNumber} = require('../../frontend/workbench/planner.js');
let checks = 0;
const test = (name, run) => {run(); checks += 1; console.log('PASS ' + name);};
const fixture = patch => ({symbol: 'BTCUSD_PERP', direction: 'LONG', stage: 'LIVE_VALIDATION',
  regime: 'NEUTRAL_REGIME', quantity: 3, contract_size_usd: 100, equity_btc: 1.25,
  entry_price: 40000, stop_price: 38000, current_open_risk_btc: 0, ...patch});
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= Math.max(1e-15, Math.abs(expected) * 1e-12), `${actual} ≈ ${expected}`);
function finiteTree(value) {
  if (typeof value === 'number') assert.ok(Number.isFinite(value));
  else if (value && typeof value === 'object') Object.values(value).forEach(finiteTree);
}
test('long inverse risk, percentages and planned leverage match CORE', () => {
  const result = calculate(fixture());
  assert.equal(result.ok, true);
  near(result.quantity.risk_btc, 300 * Math.abs(1 / 40000 - 1 / 38000));
  near(result.quantity.risk_pct, result.quantity.risk_btc / 1.25 * 100);
  near(result.quantity.effective_leverage, 300 / (1.25 * 40000));
  assert.equal(result.limits.single_risk_rate, 0.005);
  assert.equal(result.limits.leverage_ceiling, 1);
  assert.equal(result.quantity.within_risk_budget, true);
  finiteTree(result);
});
test('short inverse formula is asymmetric from equal-distance long risk', () => {
  const short = calculate(fixture({direction: 'SHORT', stop_price: 42000}));
  assert.equal(short.ok, true);
  near(short.quantity.risk_btc, 300 * (1 / 40000 - 1 / 42000));
  assert.notEqual(short.quantity.risk_btc, calculate(fixture()).quantity.risk_btc);
});
test('only NORMAL plus explicitly confirmed bull input enables 2x ceiling', () => {
  for (const stage of ['LIVE_VALIDATION', 'NORMAL']) for (const regime of ['BEAR_REGIME', 'NEUTRAL_REGIME', 'BULL_REGIME_CANDIDATE', 'BULL_REGIME_CONFIRMED', 'BULL_CORRECTION']) {
    const result = calculate(fixture({stage, regime}));
    assert.equal(result.limits.leverage_ceiling, stage === 'NORMAL' && regime === 'BULL_REGIME_CONFIRMED' ? 2 : 1);
    assert.equal(result.limits.single_risk_rate, stage === 'NORMAL' ? 0.0075 : 0.005);
  }
});
test('remaining total risk caps the single-plan budget', () => {
  const result = calculate(fixture({current_open_risk_btc: 0.016}));
  near(result.limits.risk_budget_btc, 0.0135 * 1.25 - 0.016);
  assert.ok(result.limits.risk_budget_btc < result.limits.single_risk_budget_btc);
  assert.equal(result.limits.theoretical_max_contracts, Math.min(result.limits.max_contracts_risk, result.limits.max_contracts_leverage));
});
test('exhausted or exceeded budgets return zero theoretical size, never negative', () => {
  for (const risk of [0.0135 * 1.25, 0.1]) {
    const result = calculate(fixture({current_open_risk_btc: risk}));
    assert.equal(result.ok, true);
    assert.equal(result.limits.remaining_total_budget_btc, 0);
    assert.equal(result.limits.risk_budget_btc, 0);
    assert.equal(result.limits.max_contracts_risk, 0);
    assert.equal(result.limits.theoretical_max_contracts, 0);
    assert.equal(result.quantity.within_risk_budget, false);
  }
});
test('floored sizes obey risk and leverage boundaries without epsilon permission', () => {
  const cases = [fixture(), fixture({stage: 'NORMAL', stop_price: 39999}), fixture({equity_btc: 0.004, contract_size_usd: 100}), fixture({current_open_risk_btc: 0.016})];
  for (const input of cases) {
    const result = calculate(input);
    assert.equal(result.ok, true);
    const riskUnit = input.contract_size_usd * Math.abs(1 / input.entry_price - 1 / input.stop_price);
    assert.ok(result.limits.max_contracts_risk * riskUnit <= result.limits.risk_budget_btc);
    assert.ok(result.limits.max_contracts_leverage * input.contract_size_usd / (input.equity_btc * input.entry_price) <= result.limits.leverage_ceiling);
    assert.ok(Number.isSafeInteger(result.limits.theoretical_max_contracts));
  }
  assert.equal(calculate(fixture({equity_btc: 0.004})).limits.max_contracts_leverage, 1);
});
test('division rounding cannot approve an integer whose actual risk exceeds budget', () => {
  const result = calculate(fixture({quantity: 5, contract_size_usd: 1,
    equity_btc: 252.99999999999997, entry_price: 2, stop_price: 1 / 0.753}));
  assert.equal(result.ok, true);
  assert.equal(result.limits.risk_budget_btc, 1.265);
  assert.equal(result.limits.max_contracts_risk, 4);
  assert.equal(result.quantity.within_risk_budget, false);
});
test('original decimal budget text and Number boundaries use exact risk comparisons', () => {
  for (const equity_btc of ['0.37499999999999999', 0.37499999999999994]) {
    const result = calculate(fixture({quantity: 3, equity_btc, entry_price: 40000, stop_price: 32000}));
    assert.equal(result.ok, true);
    assert.equal(result.limits.max_contracts_risk, 2);
    assert.equal(result.quantity.within_risk_budget, false);
    assert.equal(result.scenarios[0].within_risk_budget, false);
    assert.equal(result.input_decimals.equity_btc, String(equity_btc));
  }
  const short = calculate(fixture({quantity: 10, direction: 'SHORT', equity_btc: '.5', stop_price: '44000'}));
  assert.equal(short.limits.max_contracts_risk, 11);
});
test('exact integer prices recognize 1.8 and 2R without an epsilon', () => {
  const minimum = calculate(fixture({quantity: 1, equity_btc: 100, entry_price: 100, stop_price: 90, target_price: 125}));
  assert.equal(minimum.target.rr, 1.8);
  assert.equal(minimum.target.meets_minimum_rr, true);
  assert.equal(minimum.target.has_2r_reference, false);
  const two = calculate(fixture({quantity: 1, equity_btc: 100, entry_price: 100, stop_price: 80, target_price: 200}));
  assert.equal(two.target.rr, 2);
  assert.equal(two.target.has_2r_reference, true);
  assert.equal(two.limits.max_contracts_risk, 2);
  const below = calculate(fixture({quantity: 1, equity_btc: 100, entry_price: 100, stop_price: 80, target_price: '199.99999999999999'}));
  assert.equal(below.target.has_2r_reference, false);
});
test('user quantity above either limit is described and never silently resized', () => {
  const result = calculate(fixture({quantity: 1000}));
  assert.equal(result.ok, true);
  assert.equal(result.quantity.contracts, 1000);
  assert.equal(result.quantity.within_risk_budget, false);
  assert.equal(result.quantity.within_leverage_ceiling, false);
  assert.equal(result.authorization, 'NO_TRADE_AUTHORIZATION');
});
test('three adverse stop-fill scenarios have correct directions and increasing risk', () => {
  for (const direction of ['LONG', 'SHORT']) {
    const input = fixture({direction, stop_price: direction === 'LONG' ? 38000 : 42000});
    const result = calculate(input);
    assert.deepEqual(result.scenarios.map(s => s.slippage_bps), [0, 10, 25]);
    near(result.scenarios[0].risk_btc, result.quantity.risk_btc);
    for (const scenario of result.scenarios) {
      const factor = direction === 'LONG' ? 1 - scenario.slippage_bps / 10000 : 1 + scenario.slippage_bps / 10000;
      near(scenario.fill_price, input.stop_price * factor);
      near(scenario.risk_btc, 300 * Math.abs(1 / 40000 - 1 / scenario.fill_price));
      assert.equal(scenario.simulation_only, true);
    }
    assert.ok(result.scenarios[2].risk_btc > result.scenarios[1].risk_btc);
    assert.ok(result.scenarios[1].risk_btc > result.scenarios[0].risk_btc);
  }
});
test('optional target uses inverse per-contract RR and grants no qualification', () => {
  assert.equal(calculate(fixture()).target, null);
  for (const absent of ['', null, undefined]) assert.equal(calculate(fixture({target_price: absent})).target, null);
  const short = calculate(fixture({direction: 'SHORT', entry_price: 100, stop_price: 200, target_price: 50}));
  near(short.target.rr, 2);
  assert.equal(short.target.meets_minimum_rr, true);
  assert.equal(short.target.has_2r_reference, true);
  const low = calculate(fixture({target_price: 41000}));
  assert.equal(low.target.meets_minimum_rr, false);
  assert.equal(low.target.has_2r_reference, false);
  const long = calculate(fixture({entry_price: 100, stop_price: 50, target_price: 100000}));
  assert.ok(long.target.rr < 1);
  assert.equal(long.target.has_2r_reference, false);
});
test('zero planned contracts are explicit zero exposure with per-contract RR', () => {
  const result = calculate(fixture({quantity: 0, target_price: 50000}));
  assert.equal(result.ok, true);
  assert.equal(result.quantity.risk_btc, 0);
  assert.equal(result.quantity.effective_leverage, 0);
  assert.equal(result.target.reward_btc, 0);
  assert.ok(result.target.rr > 0);
});
test('every required field must be provided, with no guessed zero account values', () => {
  for (const field of Object.keys(fixture())) {
    const input = fixture(); delete input[field];
    const result = calculate(input);
    assert.equal(result.ok, false, field);
    assert.equal(result.status, 'INVALID_INPUT');
    assert.ok(result.errors.some(e => e.field === field));
    assert.equal(result.quantity, null);
  }
});
test('strict numeric input rejects coercion, infinity, overflow and underflow strings', () => {
  for (const value of [null, undefined, '', ' ', '\t', ' 1', true, false, [], [1], {}, NaN, Infinity, '0x10', '1e999', '1e-999']) {
    assert.equal(strictNumber(value), null);
    assert.equal(calculate(fixture({equity_btc: value})).ok, false);
  }
  assert.equal(calculate(fixture({quantity: '3', equity_btc: '1.25'})).ok, true);
});
test('quantity, price and direction validation reject inconsistent plans', () => {
  for (const patch of [{quantity: -1}, {quantity: 1.2}, {quantity: '9007199254740993'}, {equity_btc: 0}, {entry_price: -1}, {contract_size_usd: 0}, {current_open_risk_btc: -0.1}, {stop_price: 40000}, {stop_price: 41000}, {direction: 'SHORT', stop_price: 39000}, {target_price: 40000}, {target_price: 39000}, {direction: 'SHORT', stop_price: 41000, target_price: 42000}, {target_price: ' '}, {symbol: 'BTCUSDT'}, {stage: 'live'}, {regime: 'BULL_CONFIRMED'}]) {
    assert.equal(calculate(fixture(patch)).status, 'INVALID_INPUT', JSON.stringify(patch));
  }
});
test('quantity strings must be mathematically integral before Number rounding', () => {
  for (const quantity of ['3.0000000000000001', '9007199254740991.1', '2.999999999999999999', '29999999999999999999e-19']) {
    const result = calculate(fixture({quantity}));
    assert.equal(result.status, 'INVALID_INPUT');
    assert.ok(result.errors.some(error => error.field === 'quantity'));
  }
  for (const quantity of ['3.0', '3e0', '30e-1', '300.00e-2']) {
    const result = calculate(fixture({quantity}));
    assert.equal(result.ok, true);
    assert.equal(result.quantity.contracts, 3);
  }
});
test('extreme intermediate overflow, underflow and unsafe limit sizes fail closed', () => {
  for (const patch of [{entry_price: 1e308, stop_price: 1e307}, {entry_price: 1e-320, stop_price: 1e-321}, {equity_btc: 5e-324}, {contract_size_usd: 1e308}, {contract_size_usd: 1e-320}, {equity_btc: 1e308}, {current_open_risk_btc: 1e308}]) {
    const result = calculate(fixture(patch));
    assert.equal(result.ok, false, JSON.stringify(patch));
    assert.equal(result.status, 'CALCULATION_UNAVAILABLE');
    assert.equal(result.quantity, null);
    assert.deepEqual(result.scenarios, []);
    finiteTree(result);
  }
});
test('extra threshold inputs cannot override fixed CORE rates or permission', () => {
  const result = calculate(fixture({single_risk_rate: 1, total_risk_rate: 10, leverage_ceiling: 100, authorization: 'TRADE', simulation_only: false}));
  assert.equal(result.limits.single_risk_rate, 0.005);
  assert.equal(result.limits.total_risk_rate, 0.0135);
  assert.equal(result.limits.leverage_ceiling, 1);
  assert.equal(result.simulation_only, true);
  assert.equal(result.authorization, 'NO_TRADE_AUTHORIZATION');
});
test('unsupported decimal precision is explicit rather than silently rounded', () => {
  for (const patch of [{equity_btc: '1.' + '0'.repeat(70) + '1'}, {current_open_risk_btc: '0e401'}, {equity_btc: '1e+' + '0'.repeat(130) + '1'}]) {
    const result = calculate(fixture(patch));
    assert.equal(result.ok, false);
    assert.equal(result.status, 'INVALID_INPUT');
    assert.ok(result.errors.some(error => error.code === 'PRECISION_UNSUPPORTED'));
    assert.equal(result.limits, null);
  }
});
test('all responses remain simulation-only, deterministic, detached and finite', () => {
  const input = Object.freeze(fixture({target_price: 45000}));
  const a = calculate(input), b = calculate(input);
  assert.deepEqual(a, b);
  a.inputs.quantity = 99;
  assert.equal(input.quantity, 3);
  for (const value of [input, {}, null, [], true]) {
    const result = calculate(value);
    assert.equal(result.simulation_only, true);
    assert.equal(result.authorization, 'NO_TRADE_AUTHORIZATION');
    assert.notEqual(result.status, 'SETUP_READY');
    finiteTree(result);
  }
});
test('browser UMD exports same pure API without storage or network globals', () => {
  const sandbox = {window: {}};
  vm.runInNewContext(fs.readFileSync('frontend/workbench/planner.js', 'utf8'), sandbox);
  assert.deepEqual(Object.keys(sandbox.window.DaniuPlanner).sort(), ['calculate', 'strictNumber']);
  assert.equal(sandbox.window.DaniuPlanner.calculate(fixture()).ok, true);
});
console.log(`Planner: ${checks} simulation-only checks passed.`);
