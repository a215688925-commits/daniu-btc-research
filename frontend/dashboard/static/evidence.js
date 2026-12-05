(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DaniuEvidence = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /**
   * Display-only candidate contract, NOT a recovered or verified v19 schema.
   * The old R3 response has no such evidence and therefore remains UNKNOWN.
   * This module performs no I/O, strategy evaluation, sizing, or research runs.
   * It never changes frozen research, strategy thresholds, or input objects.
   *
   * Explicit proposed input (illustrative simulation; not account evidence):
   * evidence: {
   *   schema_version: 'dashboard-evidence/v1-candidate',
   *   sources: {
   *     account: {status: 'OK', observed_at: '2026-10-27T00:00:00Z',
   *               max_age_seconds: 60, source: 'simulation fixture'},
   *     position: {...}, orders: {...}, market: {...}, decision: {...},
   *     review: {...}
   *   }
   * }
   * Each source needs its OWN nonempty source identifier, explicit successful
   * observation and display age policy. No default age policy is invented.
   * A generated_at, receivedAt,
   * service PASS, decision created_at, or server-reported FRESH is insufficient.
   * Supported observed_at syntax is a valid calendar ISO date-time with seconds,
   * up to millisecond precision, and Z or +/-HH:MM timezone. Higher precision
   * is UNKNOWN rather than silently truncated. Any future time is unconfirmed,
   * with no clock-skew allowance. max_age_seconds is a finite nonnegative decimal.
   *
   * Full protection additionally needs protective_stop.coverage_status='FULL'
   * and qualification_status='QUALIFIED', locked=true, consistent quantities,
   * a positive stop price, and fresh account/position/orders/market evidence.
   * These are display prerequisites, NOT a replacement stop qualification or
   * risk engine. Neither locked=true nor a source timestamp grants permission.
   * An explicit non-BTCUSD_PERP symbol or LONG-negative/SHORT-positive quantity
   * conflict makes position evidence UNKNOWN and hides dependent protection.
   * Missing symbol alone does not introduce a new field requirement.
   *
   * projectDashboard(data, now, receivedAt) accepts explicit clocks (epoch ms,
   * Date, or the supported ISO format) and returns {data, rows, warnings}.
   * It never reads the clock itself; repeating it with later now ages evidence.
   * receivedAt is receipt metadata only. rows have key, label, status,
   * observedAt, ageSeconds, maxAgeSeconds, reason and source. The detached data
   * copy also has evidence_rows/evidence_warnings and each *_source_status.
   * Nonfresh current numeric fields are hidden. Historical decision identity,
   * created_at, reason, strategy and decision remain traceable; record_status
   * retains the original status. Display staleness NEVER creates EXPIRED or
   * invalidates a strategy. Existing strategy blocks and stale=true survive.
   * Empty projected order lists require orders_source_status='FRESH' before
   * any UI may conclude that no orders exist. review independently covers
   * review_7d financial statistics: nonfresh review makes review_7d=null and
   * never borrows decision's observation time. Review freshness is not an
   * opportunity or protection gate. Research branches are unchanged.
   */
  const SCHEMA_VERSION = 'dashboard-evidence/v1-candidate';
  const SOURCE_LABELS = Object.freeze({
    account: '账户', position: '仓位', orders: '订单', market: '行情', decision: '决策记录', review: '复盘统计'
  });
  const SOURCE_KEYS = Object.keys(SOURCE_LABELS);
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

  /** Accept finite numbers and decimal numeric strings; never coerce containers. */
  function strictNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null;
    const number = Number(value);
    if (number === 0 && /[1-9]/.test(value.split(/[eE]/)[0])) return null;
    return Number.isFinite(number) ? number : null;
  }

  function isoTime(value) {
    if (typeof value !== 'string') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
    if (!m) return null;
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59) return null;
    if (m[8] !== 'Z' && (Number(m[10]) > 23 || Number(m[11]) > 59)) return null;
    const stamp = Date.parse(value);
    return Number.isFinite(stamp) ? stamp : null;
  }

  function clockTime(value) {
    if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 8640000000000000 ? value : null;
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
    return isoTime(value);
  }

  /** Conservative source-only display freshness; no timestamp fallbacks. */
  function sourceFreshness(source, now) {
    const s = record(source) ? source : {};
    const observed = isoTime(s.observed_at);
    const limit = strictNumber(s.max_age_seconds);
    const current = clockTime(now);
    const row = {
      status: 'UNKNOWN', observedAt: observed === null ? null : s.observed_at,
      ageSeconds: observed !== null && current !== null && current >= observed ? (current - observed) / 1000 : null,
      maxAgeSeconds: limit !== null && limit >= 0 ? limit : null,
      reason: 'MISSING_SOURCE_EVIDENCE', source: typeof s.source === 'string' && s.source.trim() ? s.source.trim() : null
    };
    if (!record(source)) return row;
    if (['ERROR', 'FAIL', 'FAILED'].includes(s.status) || (own(s, 'error') && s.error !== null && s.error !== undefined)) {
      return {...row, status: 'ERROR', reason: 'SOURCE_ERROR'};
    }
    if (s.status === 'STALE') return {...row, status: 'STALE', reason: 'SOURCE_REPORTED_STALE'};
    if (s.status === 'FUTURE_TIMESTAMP') return {...row, status: 'FUTURE_TIMESTAMP', reason: 'SOURCE_TIME_IN_FUTURE'};
    if (s.status !== 'OK') return {...row, reason: 'SOURCE_STATUS_UNCONFIRMED'};
    if (row.source === null) return {...row, reason: 'MISSING_SOURCE_ID'};
    if (observed === null) return {...row, reason: 'INVALID_OBSERVED_AT'};
    if (row.maxAgeSeconds === null) return {...row, reason: 'INVALID_MAX_AGE_SECONDS'};
    if (current === null) return {...row, reason: 'INVALID_CURRENT_TIME'};
    if (observed > current) return {...row, status: 'FUTURE_TIMESTAMP', reason: 'SOURCE_TIME_IN_FUTURE'};
    return {...row, status: row.ageSeconds > limit ? 'STALE' : 'FRESH', reason: row.ageSeconds > limit ? 'DISPLAY_AGE_EXCEEDED' : 'SOURCE_OBSERVATION_CURRENT'};
  }

  // API responses are JSON-like. Copy recursively so projection never edits a
  // shared response or a frozen research object. Define keys safely, including
  // literal JSON '__proto__' fields; do not invoke JSON serialization hooks.
  function copy(value) {
    if (Array.isArray(value)) return value.map(copy);
    if (!record(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, copy(child)]));
  }

  function numbers(value, keys) {
    if (!record(value)) return;
    for (const key of keys) if (own(value, key)) value[key] = strictNumber(value[key]);
  }

  function projectDashboard(input, now, receivedAt) {
    const original = record(input) ? input : {};
    const data = copy(original);
    const envelope = record(original.evidence) ? original.evidence : {};
    const accepted = envelope.schema_version === SCHEMA_VERSION && record(envelope.sources);
    const rows = SOURCE_KEYS.map(key => {
      const row = sourceFreshness(accepted ? envelope.sources[key] : undefined, now);
      if (!accepted) row.reason = own(envelope, 'schema_version') ? 'UNSUPPORTED_EVIDENCE_CONTRACT' : 'MISSING_EVIDENCE_CONTRACT';
      return {key, label: SOURCE_LABELS[key], ...row};
    });
    const byKey = Object.fromEntries(rows.map(row => [row.key, row]));
    const fresh = key => byKey[key].status === 'FRESH';
    const statusText = {UNKNOWN: '来源证据未确认', STALE: '超过显示时效', ERROR: '来源读取失败', FUTURE_TIMESTAMP: '来源时间在未来'};
    const warnings = rows.filter(row => row.status !== 'FRESH').map(row => `${row.label}：${statusText[row.status]}`);
    for (const key of SOURCE_KEYS) data[key + '_source_status'] = byKey[key].status;
    data.evidence_received_at = clockTime(receivedAt) === null ? null : new Date(clockTime(receivedAt)).toISOString();

    if (!fresh('account')) data.account = {};
    else {
      if (!record(data.account)) data.account = {};
      const fields = ['walletBalance', 'marginBalance', 'availableBalance', 'unrealizedProfit', 'equity'];
      numbers(data.account, fields);
      if (Array.isArray(data.account.assets)) data.account.assets.forEach(asset => numbers(asset, fields));
    }

    if (!fresh('position')) data.position = {};
    else if (data.position !== null) {
      if (!record(data.position)) data.position = {};
      numbers(data.position, ['positionAmt', 'entryPrice', 'markPrice', 'unRealizedProfit', 'leverage', 'liquidationPrice', 'isolatedWallet']);
      const p = data.position;
      const wrongSymbol = p.symbol !== undefined && p.symbol !== null && p.symbol !== '' && p.symbol !== 'BTCUSD_PERP';
      const sideConflict = (p.positionSide === 'LONG' && p.positionAmt < 0) || (p.positionSide === 'SHORT' && p.positionAmt > 0);
      if (wrongSymbol || sideConflict) {
        byKey.position.status = 'UNKNOWN';
        byKey.position.reason = 'INVALID_POSITION_RECORD';
        data.position_source_status = 'UNKNOWN';
        data.position = {};
        warnings.push('仓位：合约或方向与张数冲突，当前仓位及保护数值未确认');
      }
    }

    if (!fresh('orders')) {
      data.open_order_count = null;
      data.risk_increasing_orders = [];
    } else {
      const count = strictNumber(data.open_order_count);
      data.open_order_count = Number.isSafeInteger(count) && count >= 0 ? count : null;
      if (!Array.isArray(data.risk_increasing_orders)) data.risk_increasing_orders = [];
      data.risk_increasing_orders.forEach(order => numbers(order, ['origQty', 'executedQty', 'price', 'stopPrice']));
    }

    if (!fresh('market')) data.market = {price: null, timeframes: {}, regime_hint: 'UNKNOWN'};
    else {
      if (!record(data.market)) data.market = {};
      numbers(data.market, ['price']);
      if (!record(data.market.timeframes)) data.market.timeframes = {};
      Object.values(data.market.timeframes).forEach(frame => numbers(frame, ['lastClose', 'ema20', 'ema50', 'ema200', 'rsi14', 'atr14', 'high20', 'low20', 'volumeRatio20']));
    }

    const opportunity = record(data.opportunity) ? data.opportunity : {};
    opportunity.record_status = opportunity.status ?? null;
    opportunity.source_status = byKey.decision.status;
    if (!fresh('decision')) {
      opportunity.status = 'UNKNOWN';
      opportunity.planned_entry = null;
      opportunity.planned_stop = null;
      opportunity.age_minutes = null;
      opportunity.direction_bias = 'UNKNOWN';
      opportunity.risk_state = 'UNKNOWN';
    } else numbers(opportunity, ['planned_entry', 'planned_stop', 'age_minutes']);
    data.opportunity = opportunity;

    if (!fresh('review') || !record(data.review_7d)) data.review_7d = null;
    else {
      const reviewFields = ['decisionCount', 'tradeCount', 'closedTradeCount', 'winCount', 'lossCount',
        'breakevenCount', 'winRate', 'totalRealizedPnlBtc', 'expectancyBtc', 'payoffRatio',
        'openTradeCount', 'noTradeCount', 'closedStrategyTrades', 'consecutiveStrategyLosses'];
      numbers(data.review_7d, reviewFields);
      for (const group of ['decisionPerformance', 'strategyPerformance']) {
        if (record(data.review_7d[group])) Object.values(data.review_7d[group]).forEach(value => numbers(value, [...reviewFields, 'count']));
      }
      if (record(data.review_7d.riskViolations)) numbers(data.review_7d.riskViolations, Object.keys(data.review_7d.riskViolations));
    }

    const stop = record(data.protective_stop) ? data.protective_stop : {};
    const protectionFresh = ['account', 'position', 'orders', 'market'].every(fresh);
    numbers(stop, ['stop_price', 'coverage_qty', 'position_qty']);
    stop.coverage_status = ['FULL', 'PARTIAL', 'NONE'].includes(stop.coverage_status) ? stop.coverage_status : 'UNKNOWN';
    stop.qualification_status = ['QUALIFIED', 'UNQUALIFIED'].includes(stop.qualification_status) ? stop.qualification_status : 'UNKNOWN';
    stop.source_status = protectionFresh ? 'FRESH' : 'UNKNOWN';
    const qty = strictNumber(data.position?.positionAmt);
    const full = protectionFresh && stop.required === true && stop.locked === true
      && stop.coverage_status === 'FULL' && stop.qualification_status === 'QUALIFIED'
      && Number.isSafeInteger(qty) && qty !== 0 && stop.stop_price > 0
      && Number.isSafeInteger(stop.coverage_qty) && stop.coverage_qty >= Math.abs(qty)
      && (stop.position_qty === undefined || stop.position_qty === Math.abs(qty));
    if (!full && stop.locked !== false) stop.locked = null;
    if (stop.coverage_status === 'FULL' && !full) {
      stop.coverage_status = 'UNKNOWN';
      warnings.push('止损保护：完整覆盖证据不足，不能确认足额保护');
    }
    if (!protectionFresh) {
      stop.locked = null;
      stop.coverage_status = 'UNKNOWN';
      stop.qualification_status = 'UNKNOWN';
      stop.stop_price = null;
      stop.coverage_qty = null;
      stop.position_qty = null;
      stop.orders = [];
      if (!fresh('position')) stop.required = null;
      data.risk_state = 'UNKNOWN';
    } else if (!full && data.risk_state === 'PASS') data.risk_state = 'UNKNOWN';
    data.protective_stop = stop;
    data.evidence_rows = rows;
    data.evidence_warnings = warnings;
    return {data, rows, warnings};
  }

  return Object.freeze({SCHEMA_VERSION, strictNumber, sourceFreshness, projectDashboard});
});
