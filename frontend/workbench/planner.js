(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DaniuPlanner = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /**
   * Pure manual-input COIN-M BTCUSD_PERP simulation; no I/O or persistence.
   * Implements the documented inverse-contract risk formulas (see docs/WORKBENCH_PRODUCT_20261027.md), not a strategy or
   * execution engine. NORMAL and the regime are unverified user assumptions.
   * Nothing here certifies LIVE_VALIDATION graduation or a confirmed regime.
   *
   * Required inputs: symbol, direction (LONG/SHORT), stage
   * (LIVE_VALIDATION/NORMAL), regime (the five CORE regimes), quantity (a
   * nonnegative safe integer), contract_size_usd, equity_btc, entry_price,
   * stop_price, current_open_risk_btc. target_price is optional; null/empty
   * means absent. Prices, equity and contract size must be positive. Every
   * number is explicit; no account values or contract metadata are inferred.
   * LONG requires stop < entry; SHORT requires stop > entry.
   *
   * RiskBTC = q*C*abs(1/entry - 1/stop).
   * Budget = min(singleRate*equity, max(0, .0135*equity-currentOpenRisk)).
   * singleRate is .005 in LIVE_VALIDATION, .0075 in NORMAL.
   * Planned effective leverage = q*C/(equity*entry), not combined account
   * leverage. Lmax is 1; only NORMAL + BULL_REGIME_CONFIRMED uses ceiling 2.
   * maxRisk = floor(Budget/[C*abs(1/entry-1/stop)]).
   * maxLeverage = floor(Lmax*equity*entry/C).
   * min(maxRisk,maxLeverage) is ONLY the risk/leverage theoretical limit;
   * it is not an executable size, recommendation, or permission to trade.
   * Decimal inputs are parsed to bounded BigInt rational numbers. Risk and
   * leverage comparisons, integer floors, and 1.8/2R comparisons are exact;
   * Number values are only display approximations, never gate operands.
   * input_decimals preserves the decimal text used for the calculations.
   * Numeric input values use their canonical String(value) decimal form;
   * form input strings retain their original decimal significance.
   * Input text is limited to 128 characters, 64 coefficient digits and an
   * exponent within +/-400. Unsupported precision is explicitly rejected.
   * Unrepresentable display/intermediate ranges fail closed, including underflow.
   *
   * Stop adverse-fill simulations use 0/10/25 bps, LONG stop*(1-bps/10000)
   * and SHORT stop*(1+bps/10000). They are hypothetical fills, not forecasts.
   * Optional mechanical R:R = abs(1/entry-1/target)/abs(1/entry-1/stop),
   * computed per contract even if q=0. 1.8 and 2R comparisons only describe
   * this arithmetic; neither grants setup/entry qualification. A target must
   * be on the profitable side. No target or 2R price is invented.
   *
   * All responses (including errors) carry simulation_only:true and
   * authorization:'NO_TRADE_AUTHORIZATION'. calculate never emits a setup
   * status. Margin, fees, funding, exchange step/size limits, existing account
   * leverage, protection, daily loss and loss-streak eligibility are unknown.
   * Rates/ceilings are fixed to CORE; extra input keys cannot override them.
   */
  const REGIMES = ['BEAR_REGIME', 'NEUTRAL_REGIME', 'BULL_REGIME_CANDIDATE', 'BULL_REGIME_CONFIRMED', 'BULL_CORRECTION'];
  const LIMITATIONS = Object.freeze([
    '人工输入模拟；风险与杠杆两项理论上限，不是可执行张数或交易建议。',
    '保证金、手续费、资金费、交易所步进与数量限制未接入，不能据此认定可以下单。',
    '有效杠杆只计算本计划名义敞口与输入权益，未合并已有仓位；当前账户和保护资格未核验。',
    '阶段、市场状态、当日亏损与连亏资格未验证；正常阶段和牛市选项只是输入假设。',
    '止损不利成交情景为模拟，不是预测；实际损失可能超出这些假设。',
    '目标盈亏比只作逆合约机械计算；达到 1.8 或 2R 均不授予交易资格。',
    '显示数值为近似值；预算、整数上限与 R:R 边界按原始十进制精确比较，不以显示舍入值放行。'
  ]);

  function strictNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null;
    const number = Number(value);
    if (!Number.isFinite(number) || (number === 0 && /[1-9]/.test(value.split(/[eE]/)[0]))) return null;
    return number;
  }

  function emptyResult(status, errors, inputs = null) {
    return {ok: false, simulation_only: true, authorization: 'NO_TRADE_AUTHORIZATION',
      result_label: '风险与杠杆两项理论上限', status, errors, inputs,
      limits: null, quantity: null, scenarios: [], target: null, limitations: LIMITATIONS.slice()};
  }

  function exactIntegerText(value) {
    if (typeof value !== 'string') return true;
    const [mantissa, exponent = '0'] = value.replace(/^[+-]/, '').split(/[eE]/);
    const fractionLength = (mantissa.split('.')[1] || '').length;
    const digits = mantissa.replace('.', '');
    const fractionalDigits = fractionLength - Number(exponent);
    return fractionalDigits <= 0 || !/[1-9]/.test(digits.slice(Math.max(0, digits.length - fractionalDigits)));
  }

  function rational(n, d = 1n) {
    if (d === 0n) throw {field: 'calculation', code: 'NUMERIC_RANGE', message: '计算分母不能为零。'};
    if (d < 0n) {n = -n; d = -d;}
    let a = n < 0n ? -n : n, b = d;
    while (b !== 0n) {const next = a % b; a = b; b = next;}
    return {n: n / a, d: d / a};
  }
  const ZERO = rational(0n), ONE = rational(1n);
  const add = (a, b) => rational(a.n * b.d + b.n * a.d, a.d * b.d);
  const subtract = (a, b) => rational(a.n * b.d - b.n * a.d, a.d * b.d);
  const multiply = (a, b) => rational(a.n * b.n, a.d * b.d);
  const divide = (a, b) => rational(a.n * b.d, a.d * b.n);
  const absolute = a => rational(a.n < 0n ? -a.n : a.n, a.d);
  const compare = (a, b) => {const delta = a.n * b.d - b.n * a.d; return delta < 0n ? -1 : delta > 0n ? 1 : 0;};

  function decimal(value, field) {
    const text = String(value);
    if (text.length > 128) throw {field, code: 'PRECISION_UNSUPPORTED', message: field + '超过支持的十进制长度，请减少小数位或指数长度。'};
    const parts = /^([+-]?)(\d*\.?\d*)(?:[eE]([+-]?\d+))?$/.exec(text);
    const coefficient = parts ? parts[2].replace('.', '') : '';
    const exponent = parts ? Number(parts[3] || 0) : Infinity;
    if (!parts || coefficient.length > 64 || !Number.isFinite(exponent) || Math.abs(exponent) > 400) {
      throw {field, code: 'PRECISION_UNSUPPORTED', message: field + '超过支持的十进制长度或精度范围，请减少小数位或指数长度。'};
    }
    const fractional = (parts[2].split('.')[1] || '').length;
    const shift = exponent - fractional;
    const numerator = BigInt(coefficient || '0') * (parts[1] === '-' ? -1n : 1n);
    return shift >= 0 ? rational(numerator * 10n ** BigInt(shift)) : rational(numerator, 10n ** BigInt(-shift));
  }

  function validate(input) {
    const data = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const errors = [], values = {}, exact = {};
    const issue = (field, code, message) => errors.push({field, code, message});
    for (const [field, allowed] of [['symbol', ['BTCUSD_PERP']], ['direction', ['LONG', 'SHORT']],
      ['stage', ['LIVE_VALIDATION', 'NORMAL']], ['regime', REGIMES]]) {
      if (!allowed.includes(data[field])) issue(field, 'INVALID_CHOICE', '请明确选择有效的' + field + '。');
      else values[field] = data[field];
    }
    for (const field of ['quantity', 'contract_size_usd', 'equity_btc', 'entry_price', 'stop_price', 'current_open_risk_btc']) {
      const number = strictNumber(data[field]);
      if (number === null) issue(field, 'INVALID_NUMBER', field + '必须为明确的有限数值。');
      else if (field === 'quantity' && (!Number.isSafeInteger(number) || number < 0 || !exactIntegerText(data[field]))) issue(field, 'INVALID_QUANTITY', '计划张数必须为非负安全整数。');
      else if (field === 'current_open_risk_btc' ? number < 0 : field !== 'quantity' && number <= 0) issue(field, 'INVALID_RANGE', field + '超出允许的数值范围。');
      else {
        try {exact[field] = decimal(data[field], field); values[field] = number;}
        catch (error) {issue(field, error.code, error.message);}
      }
    }
    values.target_price = null;
    if (data.target_price !== undefined && data.target_price !== null && data.target_price !== '') {
      const target = strictNumber(data.target_price);
      if (target === null || target <= 0) issue('target_price', 'INVALID_TARGET', '可选目标价必须为正的有限数值。');
      else {
        try {exact.target_price = decimal(data.target_price, 'target_price'); values.target_price = target;}
        catch (error) {issue('target_price', error.code, error.message);}
      }
    }
    if (values.entry_price !== undefined && values.stop_price !== undefined && values.direction) {
      if (values.direction === 'LONG' ? compare(exact.stop_price, exact.entry_price) >= 0 : compare(exact.stop_price, exact.entry_price) <= 0) {
        issue('stop_price', 'STOP_DIRECTION', '多头止损必须低于入场价，空头止损必须高于入场价。');
      }
    }
    if (values.target_price !== null && values.entry_price !== undefined && values.direction) {
      if (values.direction === 'LONG' ? compare(exact.target_price, exact.entry_price) <= 0 : compare(exact.target_price, exact.entry_price) >= 0) {
        issue('target_price', 'TARGET_DIRECTION', '目标价必须位于该方向的盈利一侧。');
      }
    }
    return {values, errors, exact};
  }

  function checked(value, field, positive = false) {
    if (!Number.isFinite(value) || (positive && value <= 0)) throw {field, code: 'NUMERIC_RANGE', message: field + '超出可可靠计算的数值范围，不能按零风险处理。'};
    return value;
  }

  function display(value, field) {
    if (value.n === 0n) return 0;
    const numerator = (value.n < 0n ? -value.n : value.n).toString(), denominator = value.d.toString();
    const top = numerator.slice(0, 17), bottom = denominator.slice(0, 17);
    const exponent = (numerator.length - top.length) - (denominator.length - bottom.length);
    const [mantissa, localExponent] = (Number(top) / Number(bottom)).toExponential(16).split('e');
    const approximation = Number(`${value.n < 0n ? '-' : ''}${mantissa}e${Number(localExponent) + exponent}`);
    return checked(approximation, field, value.n > 0n);
  }

  function floorContracts(value, field) {
    const count = value.n / value.d;
    if (count < 0n || count > BigInt(Number.MAX_SAFE_INTEGER)) throw {field, code: 'UNSAFE_CONTRACT_LIMIT', message: '理论张数超出安全整数范围，无法确认。'};
    return Number(count);
  }

  function calculate(input) {
    const {values: v, errors, exact: x} = validate(input);
    if (errors.length) return emptyResult('INVALID_INPUT', errors);
    try {
      const q = x.quantity, c = x.contract_size_usd, equity = x.equity_btc, entry = x.entry_price;
      const inverseEntry = divide(ONE, entry);
      const riskDistance = absolute(subtract(inverseEntry, divide(ONE, x.stop_price)));
      const riskPerContract = multiply(c, riskDistance);
      const equityNotional = multiply(equity, entry);
      const singleRate = v.stage === 'LIVE_VALIDATION' ? rational(1n, 200n) : rational(3n, 400n);
      const leverageCeiling = v.stage === 'NORMAL' && v.regime === 'BULL_REGIME_CONFIRMED' ? rational(2n) : ONE;
      const singleBudget = multiply(singleRate, equity);
      const totalBudget = multiply(rational(27n, 2000n), equity);
      const remainder = subtract(totalBudget, x.current_open_risk_btc);
      const remainingBudget = compare(remainder, ZERO) < 0 ? ZERO : remainder;
      const riskBudget = compare(singleBudget, remainingBudget) <= 0 ? singleBudget : remainingBudget;
      const notional = multiply(q, c);
      // These range checks only determine whether the numeric display can be
      // represented. Every financial decision below still uses exact rationals.
      display(riskPerContract, 'risk_per_contract_btc');
      display(equityNotional, 'equity_reference_notional');
      display(divide(c, equityNotional), 'leverage_per_contract');
      display(notional, 'planned_notional_usd');
      const riskLimit = floorContracts(divide(riskBudget, riskPerContract), 'max_contracts_risk');
      const leverageLimit = floorContracts(divide(multiply(leverageCeiling, equityNotional), c), 'max_contracts_leverage');
      const risk = multiply(q, riskPerContract);
      const leverage = divide(notional, equityNotional);
      const totalRisk = add(x.current_open_risk_btc, risk);
      const pct = (value, field) => display(multiply(divide(value, equity), rational(100n)), field);
      const withinBudget = value => compare(value, riskBudget) <= 0 && compare(add(x.current_open_risk_btc, value), totalBudget) <= 0;
      const scenarios = [0, 10, 25].map(slippage => {
        const factor = rational(BigInt(v.direction === 'LONG' ? 10000 - slippage : 10000 + slippage), 10000n);
        const fill = multiply(x.stop_price, factor);
        const fillDisplay = display(fill, 'fill_price');
        if (slippage > 0 && (v.direction === 'LONG' ? fillDisplay >= v.stop_price : fillDisplay <= v.stop_price)) {
          throw {field: 'fill_price', code: 'NUMERIC_RANGE', message: '不利成交价格精度不足，无法可靠展示该模拟情景。'};
        }
        const distance = absolute(subtract(inverseEntry, divide(ONE, fill)));
        const scenarioRisk = multiply(q, multiply(c, distance));
        const total = add(x.current_open_risk_btc, scenarioRisk);
        return {simulation_only: true, slippage_bps: slippage, fill_price: fillDisplay, risk_btc: display(scenarioRisk, 'scenario_risk_btc'),
          risk_pct: pct(scenarioRisk, 'scenario_risk_pct'), total_risk_btc: display(total, 'scenario_total_risk_btc'),
          total_risk_pct: pct(total, 'scenario_total_risk_pct'), within_risk_budget: withinBudget(scenarioRisk)};
      });
      let target = null;
      if (v.target_price !== null) {
        const rewardDistance = absolute(subtract(inverseEntry, divide(ONE, x.target_price)));
        const reward = multiply(q, multiply(c, rewardDistance));
        const rr = divide(rewardDistance, riskDistance);
        target = {price: v.target_price, reward_btc: display(reward, 'reward_btc'), rr: display(rr, 'reward_risk_ratio'),
          meets_minimum_rr: compare(rr, rational(9n, 5n)) >= 0, has_2r_reference: compare(rr, rational(2n)) >= 0};
      }
      const result = emptyResult('VALID_SIMULATION', [], v);
      result.ok = true;
      result.input_decimals = Object.fromEntries(Object.keys(x).map(key => [key, String(input[key])]));
      result.limits = {single_risk_rate: display(singleRate, 'single_risk_rate'), total_risk_rate: 0.0135, leverage_ceiling: display(leverageCeiling, 'leverage_ceiling'),
        single_risk_budget_btc: display(singleBudget, 'single_risk_budget_btc'), total_risk_budget_btc: display(totalBudget, 'total_risk_budget_btc'),
        remaining_total_budget_btc: display(remainingBudget, 'remaining_total_budget_btc'), risk_budget_btc: display(riskBudget, 'risk_budget_btc'),
        max_contracts_risk: riskLimit, max_contracts_leverage: leverageLimit,
        theoretical_max_contracts: Math.min(riskLimit, leverageLimit)};
      result.quantity = {contracts: v.quantity, risk_btc: display(risk, 'risk_btc'), risk_pct: pct(risk, 'risk_pct'), effective_leverage: display(leverage, 'effective_leverage'),
        total_risk_btc: display(totalRisk, 'total_risk_btc'), total_risk_pct: pct(totalRisk, 'total_risk_pct'),
        within_risk_budget: withinBudget(risk), within_leverage_ceiling: compare(leverage, leverageCeiling) <= 0};
      result.scenarios = scenarios;
      result.target = target;
      return result;
    } catch (error) {
      return emptyResult('CALCULATION_UNAVAILABLE', [{field: error.field || 'calculation',
        code: error.code || 'NUMERIC_RANGE', message: error.message || '数值范围无法可靠计算。'}], v);
    }
  }

  return Object.freeze({calculate, strictNumber});
});
