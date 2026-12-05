'use strict';
const Evidence = typeof require === 'function' ? require('./evidence.js') : globalThis.DaniuEvidence;
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '—').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const finite = value => displayNumber(value);
const num = (value, digits = 2) => finite(value) === null ? '待确认' : Number(value).toLocaleString('zh-CN', {maximumFractionDigits:digits});
const money = value => finite(value) === null || finite(value) <= 0 ? '待确认' : '$' + num(value, 1);
const LABELS = {
  FLAT:'空仓', LONG:'多仓', SHORT:'空头仓位', BOTH:'单向持仓', PASS:'通过', FAIL:'异常', NORMAL:'正常',
  BUY:'买单', SELL:'卖单', LIMIT:'限价单', MARKET:'市价单', STOP:'止损单', STOP_MARKET:'市价止损单', TAKE_PROFIT:'止盈单', TAKE_PROFIT_MARKET:'市价止盈单',
  READY_FOR_REVIEW:'有机会，待人工复核', SETUP_READY:'条件就绪，待人工复核', WAIT_FOR_CONFIRMATION:'等待确认', WAIT_CONFIRMATION:'等待确认',
  RISK_NOT_LOCKED:'风险未锁定', RISK_BLOCKED:'风险条件阻断', HOLD:'继续持有', REDUCE:'减仓决策', EXIT:'退出决策',
  NO_NEW_TRADE:'暂无新增交易决策', NO_SETUP:'暂无机会形态', NO_DECISION:'暂无决策记录', WATCH:'保持关注', ARMED:'进入观察区域',
  INVALIDATED:'条件已失效', EXPIRED:'机会已过期', STALE:'数据已过期', UNKNOWN:'待确认', UNCONFIRMED:'尚未确认', WAIT:'等待', POSITION_ONLY:'仅仓位管理', UNAVAILABLE:'不可用', NOT_STARTED:'尚未开始', WAITING_GENESIS:'等待首个未来边界', FROZEN_PROSPECTIVE:'已冻结待运行',
  BULLISH_ALIGNMENT:'多个周期偏多', BEARISH_ALIGNMENT:'多个周期偏空', MIXED:'多周期方向不一致',
  BULLISH:'偏多结构', BEARISH:'偏空结构', NEUTRAL:'中性结构', SIDEWAYS:'横盘结构',
  BULL_REGIME_CONFIRMED:'牛市已确认', BULL_REGIME_CANDIDATE:'牛市候选', BULL_CORRECTION:'牛市修正', BEAR_REGIME:'熊市状态', NEUTRAL_REGIME:'中性市场',
  LONG_BIAS:'方向偏多', SHORT_BIAS:'方向偏空', LONG_BIAS_OFF:'多头偏向未启用', SHORT_BIAS_OFF:'空头偏向未启用', NONE:'无',
  TREND_PULLBACK:'趋势回踩', BREAKOUT_CONFIRMATION:'突破确认', LEGACY_POSITION_MANAGEMENT:'已有仓位管理',
  BULL_BREAKOUT:'牛市突破模式', TACTICAL_SHORT:'战术做空模式', PRICE_DISCOVERY:'价格发现模式',
  CAPTURING:'采集中', CONFIGURED:'已配置', DISABLED:'未启用', RUNNING:'运行中', READY:'准备就绪',
  WAITING_THRESHOLD:'等待样本达标', WAITING_24H_MATURITY:'等待 24 小时成熟', WRITTEN:'已生成检查点', WRITTEN_VALIDATED:'检查点已复核', REVALIDATED:'检查点已复核', THRESHOLD_REACHED:'样本达到检查点', INCOMPLETE_DATA:'数据不完整',
  WAITING_15M_BOUNDARY:'等待十五分钟边界', FAIL_CLOSED:'异常，已停止放行', PAUSED_FAIL_CLOSED:'异常，已暂停',
  NO_PRODUCTION_CHANGE:'未变更生产策略', READ_ONLY:'只读模式', READONLY:'只读模式', READ_ONLY_GATEWAY:'只读数据网关', OBSERVE_ONLY_NO_SIGNAL_NO_TRADING:'仅观察，不产生信号或交易',
  SYSTEM_OK:'系统运行正常', 'SYSTEM OK':'系统运行正常', ATTENTION:'需要关注', LOADING:'正在读取', DATA_ERROR:'数据读取失败',
  PENDING_RISK_INCREASING_ORDER:'存在待增加风险订单', PENDING_ADD_WHILE_RISK_NOT_LOCKED:'止损保护不完整，且存在待加仓订单',
  FULL_EXCHANGE_STOP:'交易所止损完整覆盖', STOP_TOO_WIDE:'止损距离过宽', BORDERLINE:'风险处于边界',
  isolated:'逐仓', cross:'全仓', ISOLATED:'逐仓', CROSS:'全仓',
  CLOSED_STRATEGY_TRADE:'按已平仓策略交易统计', WIN:'盈利', LOSS:'亏损', BREAKEVEN:'盈亏平衡', OPEN:'未平仓', NO_TRADE:'未成交',
  ADD_WHILE_RISK_LOCKED:'风险未锁定时的进攻决策记录', TRADE_ABOVE_RISK_LIMIT:'超过风险限额记录', NO_STOP:'缺少止损记录', INVALID_RR:'盈亏比不合格记录',
  MONITOR_BASELINE:'监控基线已建立', POSITION_STATE:'仓位状态变化', V1_2_DECISION:'收到新的决策记录',
  V5_AUDIT:'V5 审计状态变化', SYSTEM_FAIL:'系统组件异常', MONITOR_ERROR:'监控读取异常', NOTIFICATION_TEST:'通知测试记录',
  INFO:'信息', ERROR:'错误', CRITICAL:'重要风险', WARNING:'提醒', SUCCESS:'成功', FAILED:'失败',
};
const COMPONENTS = {binance:'币安账户与行情', journal:'交易决策日志', v5_collector:'V5 数据采集', v5_audit:'V5 数据审计', v5_evaluator:'V5 样本评估', notification:'手机通知', shadow_observer:'影子观察记录', phase2_shadow:'Phase 2 Minimal 研究'};
const goodStates = new Set(['PASS','NORMAL','CAPTURING','RUNNING','SUCCESS','WAITING_GENESIS']);
const badStates = new Set(['FAIL','FAILED','ERROR','CRITICAL','RISK_NOT_LOCKED','FAIL_CLOSED','PAUSED_FAIL_CLOSED','SYSTEM_FAIL']);
const label = value => value === null || value === undefined || value === '' ? '待确认' : LABELS[value] || (/\p{Script=Han}/u.test(String(value)) ? String(value) : '待确认状态');
const tone = value => goodStates.has(value) ? 'good' : badStates.has(value) ? 'bad' : ['FLAT','LONG','SHORT','CONFIGURED','HOLD','NONE','isolated','cross','ISOLATED','CROSS'].includes(value) ? 'neutral' : 'warn';
const raw = value => `<small class="raw">${esc(value)}</small>`;
const state = value => `<span class="text-state tone-${tone(value)}" title="${esc(value)}">${esc(label(value))}${raw(value)}</span>`;
const kv = (name, value) => `<div class="kv"><span>${esc(name)}</span><b>${value}</b></div>`;
const date = value => {const d = value ? new Date(value) : null; return d && Number.isFinite(d.getTime()) ? d.toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',hour12:false}) + ' 北京时间' : '时间未确认';};
const age = minutes => finite(minutes) === null ? '时间待确认' : Number(minutes) < 1 ? '刚刚' : Number(minutes) < 60 ? `${Math.floor(minutes)} 分钟前` : Number(minutes) < 1440 ? `${Math.floor(minutes / 60)} 小时前` : `${Math.floor(minutes / 1440)} 天前`;

// Only describe backend fields; missing account data is never displayed as FLAT.
function positionView(d) {
  if (d.system?.binance !== 'PASS') return {title:'仓位待确认', raw:'ACCOUNT_UNCONFIRMED', copy:'账户数据未确认，暂不能判断有无仓位。', tone:'warn', known:false};
  const p = d.position;
  if (p && p.symbol !== undefined && p.symbol !== 'BTCUSD_PERP') return {title:'仓位待确认',raw:'INSTRUMENT_MISMATCH',copy:'返回标的与 BTCUSD_PERP 不符，不能显示为当前合约仓位。',tone:'warn',known:false};
  if (p === null || (p && finite(p.positionAmt) === 0)) return {title:'暂无该合约仓位', raw:'FLAT', copy:'仅指BTCUSD_PERP合约；现货BTC余额需另核对。', tone:'neutral', known:true, flat:true};
  const qty = finite(p?.positionAmt);
  if (!p || qty === null || !Number.isSafeInteger(qty)) return {title:'仓位待确认', raw:p?.positionSide, copy:'仓位字段不完整或不是可确认的整数张，请查看来源。', tone:'warn', known:false};
  if ((p.positionSide==='LONG' && qty<0) || (p.positionSide==='SHORT' && qty>0)) return {title:'仓位待确认',raw:'POSITION_CONFLICT',copy:'仓位方向与数量符号冲突，请核对来源。',tone:'warn',known:false};
  const side = ['LONG','SHORT'].includes(p.positionSide) ? p.positionSide : (!p.positionSide || p.positionSide === 'BOTH') ? (qty > 0 ? 'LONG' : 'SHORT') : null;
  return {title:side === 'LONG' ? '持有多单' : side === 'SHORT' ? '持有空单' : '方向待确认', raw:p.positionSide || side, copy:`持仓 ${num(Math.abs(qty), 0)} 张 · 开仓均价 ${money(p.entryPrice)}`, tone:'neutral', known:Boolean(side), flat:false};
}

function riskView(d, p = positionView(d)) {
  const s = d.protective_stop || {};
  if (!p.known) return {title:'保护待确认', raw:d.risk_state, copy:'账户数据不完整，不能确认止损覆盖。', tone:'warn'};
  if (p.flat) return {title:'无持仓待保护', raw:d.risk_state, copy:d.orders_source_status && d.orders_source_status !== 'FRESH' ? '该合约空仓；订单来源待确认，不能据此认定没有挂单。' : d.risk_increasing_orders?.length ? '当前空仓，但仍有待增加风险订单。' : '当前没有持仓止损需求。', tone:d.risk_increasing_orders?.length || (d.orders_source_status && d.orders_source_status !== 'FRESH') ? 'warn' : 'neutral'};
  if (s.required === true && s.locked === false) return {title:'保护不完整', raw:d.risk_state, copy:'后台未检测到完整交易所保护止损。', tone:'bad'};
  if (s.required === true && s.locked === true && s.coverage_status === 'FULL' && s.qualification_status === 'QUALIFIED' && finite(s.stop_price) > 0 && d.risk_state !== 'RISK_NOT_LOCKED') return {title:'来源报告完整覆盖', raw:d.risk_state, copy:`覆盖与资格均已确认 · 止损价 ${money(s.stop_price)}。仍需人工复核。`, tone:'neutral'};
  return {title:'保护待确认', raw:d.risk_state, copy:'保护止损信息不完整，请人工核对。', tone:'warn'};
}

function opportunityView(d) {
  const o = d.opportunity || {};
  if (d.system?.journal !== 'PASS' || !o.status) return {title:'机会待确认', raw:o.status, copy:'暂未取得可靠的决策记录。', tone:'warn'};
  if (o.source_status && o.source_status !== 'FRESH') return {title:'决策来源待确认',raw:o.record_status,copy:'记录保留供追溯；来源时间或读取结果未确认，不代表当前交易机会。',tone:'warn'};
  if (o.status === 'NO_DECISION' || !o.decision_id) return {title:'暂无决策记录', raw:o.status, copy:'尚无可供复核的最新决策。', tone:'neutral'};
  if (o.stale === true) return {title:'等待决策更新', raw:o.status, copy:`${age(o.age_minutes)}的记录已过期，不代表当前交易机会。`, tone:'warn'};
  if (o.stale !== false) return {title:'决策时效待确认', raw:o.status, copy:'记录时效未确认，请先核对原始记录。', tone:'warn'};
  if (['READY_FOR_REVIEW','SETUP_READY'].includes(o.status)) return d.evidence_rows?.some(row=>row.key!=='review' && row.status!=='FRESH') ? {title:'当前条件待确认',raw:o.status,copy:'日志有待复核机会，但当前来源证据不齐，不能据此新增风险。',tone:'warn'} : {title:'有待复核机会', raw:o.status, copy:'已有决策待人工复核，仍需检查风险与时效。', tone:'warn'};
  return {title:label(o.status), raw:o.status, copy:`${age(o.age_minutes)} · 最新决策记录，仅供人工复核。`, tone:'neutral'};
}

function evidenceWarnings(d) {
  const names={capture:'V5 采集',audit:'V5 审计',derived_watermark:'PFV 统计水位',evaluation:'P2 评估',grid_watermark:'P2 网格水位'};
  const result=[...(d.evidence_warnings || [])];
  for (const [group, expected] of [[d.v5?.freshness,['capture','audit','derived_watermark']],[d.phase2_shadow?.freshness,['evaluation','grid_watermark']]]) {
    if (!group || !Object.keys(group).length) { result.push('研究证据时间未提供'); continue; }
    for (const key of expected) if (!group[key]) result.push(`${names[key]}：时间未确认`);
    for (const [key,value] of Object.entries(group)) if (value?.status !== 'FRESH') result.push(`${names[key] || key}：${value?.status==='STALE'?'超过显示时效':'时间未确认'}`);
  }
  return result;
}
function freshnessHtml(group={}) {
  const names={capture:'采集最后捕获',audit:'审计检查时间',derived_watermark:'统计覆盖水位（每日更新）',evaluation:'评估完成时间（每小时）',grid_watermark:'最新网格水位'};
  if (!Object.keys(group).length) return '<p class="empty">证据时间未提供，不能确认新鲜度。</p>';
  return Object.entries(group).map(([key,v])=>kv(names[key] || key,`${esc(date(v?.at))}<br><small>${v?.status==='FRESH'?'时间在显示范围内':v?.status==='STALE'?'已滞后，请核查':'时间未确认'} · ${esc(age(v?.age_seconds == null ? null : v.age_seconds/60))} · 显示阈值 ${num(v?.max_age_seconds/60,0)} 分钟</small>`)).join('');
}
function systemView(d) {
  const s = d.system || {}, names = Object.keys(COMPONENTS);
  const missing = names.filter(k => !goodStates.has(s[k]) && !(k === 'notification' && s[k] === 'CONFIGURED'));
  if (d.safety?.automatic_trading !== false || d.safety?.order_endpoints !== false) return {title:'安全边界待核查', raw:'SAFETY_UNCONFIRMED', copy:'未确认自动交易与下单接口均为关闭状态。', tone:'bad'};
  if (missing.length) return {title:missing.some(k => badStates.has(s[k])) ? '系统需要关注' : '部分状态待确认', raw:'ATTENTION', copy:`${missing.length} 项需关注：${missing.map(k => k === 'phase2_shadow' && isSealedPhase2V1(d.phase2_shadow) ? 'Phase 2 V1 已封存（样本缺口）' : COMPONENTS[k]).join('、')}`, tone:missing.some(k => badStates.has(s[k])) ? 'bad' : 'warn'};
  const warnings=evidenceWarnings(d);
  if(warnings.length) return {title:'证据时效需核查',raw:'ATTENTION',copy:warnings.join('；'),tone:'warn'};
  return {title:'系统运行正常', raw:'SYSTEM OK', copy:'数据服务正常 · 手机通知已配置。', tone:'good'};
}

function reviewHtml(review) {
  if (!review || typeof review !== 'object' || Array.isArray(review)) return '<p class="empty">近七天日志暂不可用，不能据此判断交易次数或表现。</p>';
  const decisions = finite(review.decisionCount), trades = finite(review.tradeCount), closed = finite(review.closedTradeCount);
  const hasClosed = closed !== null && closed > 0;
  let html = `<p class="review-lead">近 7 天记录了 <strong>${num(decisions,0)}</strong> 次决策、<strong>${num(trades,0)}</strong> 笔交易。</p>`;
  html += `<div class="metric-grid"><div class="metric"><span>决策记录</span><strong>${num(decisions,0)} <small>次</small></strong></div><div class="metric"><span>交易记录</span><strong>${num(trades,0)} <small>笔</small></strong></div><div class="metric"><span>已平仓样本</span><strong>${num(closed,0)} <small>笔</small></strong></div></div>`;
  if (!hasClosed) html += `<p class="empty">${closed === 0 ? '暂无已平仓交易样本，暂不能评估胜率与平均交易表现。决策记录不等于真实成交。' : '已平仓样本数待确认，暂不展示收益表现。'}</p>`;
  else html += '<div class="journal-list">' + kv('盈利 / 亏损 / 持平', `${num(review.winCount,0)} / ${num(review.lossCount,0)} / ${num(review.breakevenCount,0)} 笔`) + kv('胜率', finite(review.winRate) === null ? '待确认' : num(review.winRate) + '%') + kv('已实现盈亏', `${num(review.totalRealizedPnlBtc,8)} BTC`) + kv('平均每笔盈亏', `${num(review.expectancyBtc,8)} BTC`) + kv('平均盈亏比', num(review.payoffRatio)) + '</div>';
  const performance = Object.entries(review.decisionPerformance || {});
  if (performance.length) html += '<div class="journal-list">' + performance.map(([decision,v]) => kv(label(decision) + ' · 决策次数', num(v?.count,0) + ' 次' + raw(decision))).join('') + '</div>';
  html += '<details><summary>查看日志统计与风险记录</summary>' + kv('未平仓 / 未成交记录', `${num(review.openTradeCount,0)} / ${num(review.noTradeCount,0)} 笔`) + kv('已平仓策略交易', num(review.closedStrategyTrades,0) + ' 笔') + kv('连续策略亏损', review.lossStreakConfirmed === true ? `${num(review.consecutiveStrategyLosses,0)} 笔（后台已确认）` : '待确认') + kv('连亏统计依据', state(review.lossStreakBasis));
  html += Object.entries(review.riskViolations || {}).map(([key,value]) => kv(label(key), num(value,0) + raw(key))).join('');
  html += Object.entries(review.strategyPerformance || {}).map(([key,v]) => kv('策略记录 · ' + label(key), `${num(v?.tradeCount,0)} 笔交易` + raw(key))).join('');
  return html + '</details>';
}

function card(id, prefix, view) {
  $(id).className = `summary-card tone-${view.tone}`;
  $(prefix+'Main').textContent = view.title;
  $(prefix+'Raw').textContent = view.raw ?? '原始状态未提供';
  $(prefix+'Meta').textContent = view.copy;
}

// Display-only: explicit BTC asset fields; do not guess units or total assets.
function displayNumber(value) {
  if (Evidence) return Evidence.strictNumber(value);
  if(typeof value==='number') return Number.isFinite(value)?value:null;
  if(typeof value!=='string' || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null;
  const n=Number(value); return Number.isFinite(n)?n:null;
}
function accountDisplay(d={}) {
  const known=d.system?.binance==='PASS';
  const account=d.account??{};
  const hasAssets=Object.prototype.hasOwnProperty.call(account,'assets');
  const matches=Array.isArray(account.assets)?account.assets.filter(x=>x?.asset==='BTC'):null;
  let asset=known && matches?.length===1?matches[0]:known && matches===null && account.asset==='BTC'?account:null;
  if(hasAssets && matches===null) asset=null;
  if(matches!==null && matches.length!==1) asset=null;
  if(asset && account.asset==='BTC' && matches && ['walletBalance','marginBalance'].some(k=>displayNumber(account[k])!==displayNumber(asset[k]))) asset=null;
  const btc=asset ? displayNumber(asset.walletBalance) : null;
  const equity=asset ? displayNumber(asset.marginBalance) : null;
  const reference=displayNumber(d.market?.price);
  const estimated=equity!==null && reference!==null && reference>0 ? displayNumber(equity*reference) : null;
  const orders=known && Number.isInteger(d.open_order_count) && d.open_order_count>=0 ? d.open_order_count : null;
  return {btc,equity,estimated,orders,accountAt:null,positionAt:null,ordersAt:null,scope:'COIN-M BTC；不含现货、其他钱包和币种'};
}
function renderAccountSummary(d) {
  const a=accountDisplay(d);
  $('accountSummary').innerHTML='<div class="journal-list">'+kv('账户范围',esc(a.scope))+kv('COIN-M钱包BTC',a.btc===null?'未确认':num(a.btc,8)+' BTC')+kv('COIN-M含浮盈亏权益',a.equity===null?'未确认':num(a.equity,8)+' BTC')+kv('该部分估算U等价',a.estimated===null?'未确认':num(a.estimated,2)+' U等价')+kv('现货BTC / 全账户总权益','未接入，不能认定为0')+kv('上游普通订单报告数',a.orders===null?'未确认':num(a.orders,0)+' 笔')+'</div><p class="notice">'+(d.protective_stop?.coverage_status==='FULL' && d.protective_stop?.qualification_status==='QUALIFIED' ? '订单数量与保护资格分开核对。' : '条件委托与止损保护状态尚未独立核验。')+'普通订单报告为0不能说明没有止损或止盈。</p><p class="empty">U等价由该部分BTC权益按参考价换算，采用USD≈USDT；不是实际USDT余额。账户范围与估值依据必须先核实。</p>';
  const at=key=>{const row=d.evidence_rows?.find(x=>x.key===key);return row?.observedAt ? esc(date(row.observedAt))+' · '+esc(EVIDENCE_REASONS[row.reason] || '证据待核验') : '上游未提供，不能以刷新时间替代';};
  $('accountTimes').innerHTML=kv('看板响应生成时间',esc(date(d.generated_at)))+kv('余额获取时间',at('account'))+kv('仓位获取时间',at('position'))+kv('挂单获取时间',at('orders'));
}
function renderDevelopmentReview() {
  $('developmentReview').innerHTML=`<p class="notice">历史静态结果 · 截至北京时间2026-10-02 23:05:23（UTC 15:05:23），不随页面刷新。主卡未准入，不切换生产。初始虚拟2600U，与用户当前账户独立。</p><div class="journal-list">${kv('共同窗口（UTC）','2022-01-23 08:17 至2023-01-01 00:00前；仅2022子窗口')}${kv('执行成本','每边10bps费用 + 5bps逆向滑点；现行精度；真实历史扣费币种未核实')}${kv('主动样本','同一22笔已平仓交易；不是两组44笔独立样本')}</div><div style="overflow-x:auto"><table><thead><tr><th>方案</th><th>期末U</th><th>净收益</th><th>分钟close回撤</th></tr></thead><tbody><tr><td>全持BTC</td><td>1202.77</td><td>-53.74%</td><td>67.79%</td></tr><tr><td>全主动</td><td>2539.02</td><td>-2.35%</td><td>2.70%</td></tr><tr><td>50/50混合</td><td>1870.89</td><td>-28.04%</td><td>39.61%</td></tr><tr><td>静态50/50</td><td>1901.39</td><td>-26.87%</td><td>38.90%</td></tr></tbody></table></div><p class="empty">全主动平均BTC暴露1.24%；少跌主要来自现金，主动本身亏60.98U，混合比静态少30.49U。不能据此证明牛市参与或优于生产。2023及2024–2025收益未开启。</p><details><summary>高级口径与研究限制</summary><p class="empty">来源：冻结现货主卡2026-10-02单次开发评估；7处有效缺口、180根4h暖机后选最长连续段。22笔不是22个独立市场阶段。期末长期持有按市值估值，没有伪造卖出；USDT=1USD，闲置收益0。历史过滤和base-asset手续费未确认，formal_eligible=false。</p></details>`;
}

function renderHome(d) {
  renderAccountSummary(d);
  const p=positionView(d), r=riskView(d,p), o=opportunityView(d), s=systemView(d);
  card('positionCard','position',p); card('riskCard','risk',r); card('opportunityCard','opp',o); card('systemCard','system',s);
  $('overall').className=`badge tone-${s.tone}`; $('overall').innerHTML=esc(s.tone==='good' ? '系统正常' : '系统待关注') + raw(s.raw);
  const priority = !p.known ? ['账户数据待确认','暂不能确认仓位和止损，请先查看系统状态。','danger'] : r.tone==='bad' ? ['请优先核查止损保护','后台报告止损未完整覆盖，请查看保护详情。','danger'] : s.tone!=='good' ? ['请核查系统状态',s.copy,''] : o.tone==='warn' ? ['交易机会需要人工复核',o.copy,''] : ['当前状态已更新','仓位、保护、决策与系统状态见下方。','good'];
  $('priority').className='notice '+priority[2]; $('priorityTitle').textContent=priority[0]; $('priorityText').textContent=priority[1];
  const attention = [...(d.risk_alerts || []).map(label), ...evidenceWarnings(d)];
  if (d.risk_increasing_orders?.length) attention.push(`当前有 ${d.risk_increasing_orders.length} 个待增加风险订单，详情在仓位页。`);
  if (d.opportunity?.stale === true) attention.push('最新决策记录已过期，等待更新。');
  if (!attention.length) attention.push('当前接口未返回额外风险提醒；仍需人工复核。');
  $('attentionList').innerHTML=attention.map(x=>`<p>${esc(x)}</p>`).join('');
}
function renderPosition(d) {
  const p=positionView(d), position=d.position || {}, stop=d.protective_stop || {};
  $('tradePosition').innerHTML = p.known && !p.flat ? kv('方向', state(p.raw)) + kv('持仓张数', num(Math.abs(Number(position.positionAmt)),0)+' 张') + kv('开仓均价', money(position.entryPrice)) + kv('标记价格',money(position.markPrice)) + kv('未实现盈亏',num(position.unRealizedProfit,8)+' BTC') + kv('保证金模式',state(position.marginType)) + kv('交易所杠杆',num(position.leverage)+' 倍'+raw('Exchange leverage')) : `<p class="empty">${esc(p.copy)}</p>`;
  $('riskDetail').innerHTML=kv('当前保护情况',esc(riskView(d,p).title)) + kv('后台风险状态',state(d.risk_state)) + kv('止损触发价',p.flat ? '当前无持仓' : money(stop.stop_price)) + kv('止损覆盖张数',p.flat ? '当前无持仓' : num(stop.coverage_qty,0)+' 张');
  $('riskDetail').innerHTML += (d.risk_alerts || []).map(x=>kv('风险提醒',state(x))).join('');
  $('riskDetail').innerHTML += (d.risk_increasing_orders || []).map((x,i)=>kv(`待增加风险订单 ${i+1}`, `${esc(label(x.type))} · ${esc(label(x.side))}<br>${num(x.origQty,0)} 张 · ${money(x.price)}` + raw([x.type,x.side].filter(Boolean).join(' · ')))).join('');
  const o=d.opportunity || {};
  $('decisionStatus').textContent=opportunityView(d).title;
  const currentPlan=['READY_FOR_REVIEW','SETUP_READY'].includes(o.status) && o.stale===false && d.evidence_rows?.filter(row=>row.key!=='review').every(row=>row.status==='FRESH');
  $('decisionDetail').innerHTML=`<p class="empty ${o.stale?'tone-warn':''}">${esc(opportunityView(d).copy)} 该记录来自 V1.2 日志，不是实时自动交易信号。</p><div class="journal-list">`+kv('决策编号',o.decision_id ? '#'+esc(o.decision_id) : '暂无')+kv('方向偏向',state(o.direction_bias))+kv('策略',state(o.strategy))+kv('记录时间',esc(date(o.created_at)))+kv('日志计划入场价',currentPlan?money(o.planned_entry):'当前计划未确认')+kv('日志计划止损价',currentPlan?money(o.planned_stop):'当前计划未确认')+kv('该决策风险状态',state(o.risk_state))+'</div>';
  $('decisionDetail').innerHTML += '<div id="decisionTrace" class="decision-trace">'+kv('原始决策',state(o.decision))+kv('日志原状态',esc(o.record_status || o.status || '未提供'))+kv('下一触发',esc(o.next_trigger || '日志未提供；不推测触发条件'))+kv('尚缺条件',esc(o.missing_conditions || '请核对原始决策说明；未提供结构化缺项'))+kv('失效 / 过期条件',esc(o.invalidation_condition || o.expiry_condition || '日志未提供；不可据此自行延长有效期'))+'</div>';
  if (o.reason) $('decisionDetail').innerHTML += `<details><summary>查看原始决策说明</summary><p class="decision-copy">${esc(o.reason)}</p></details>`;
  $('review').innerHTML=reviewHtml(d.review_7d);
}
function renderMarket(m={}) {
  const priceText=finite(m.price)===null?'—':money(m.price); $('price').textContent=priceText; if($('heroPrice')) $('heroPrice').textContent=priceText;
  $('regime').innerHTML=state(m.regime_hint);
  const tfs={'15m':'15 分钟','1h':'1 小时','4h':'4 小时','1d':'1 天'};
  $('marketTable').innerHTML=Object.entries(tfs).map(([tf,name])=>{const x=m.timeframes?.[tf] || {};return `<section class="timeframe"><div class="section-heading"><h3>${name}${raw(tf)}</h3>${state(x.structure)}</div>`+kv('收盘价',num(x.lastClose,1))+kv('短期均线',num(x.ema20,1)+raw('EMA20'))+kv('中期均线',num(x.ema50,1)+raw('EMA50'))+kv('长期均线',num(x.ema200,1)+raw('EMA200'))+kv('相对强弱',num(x.rsi14,1)+raw('RSI14'))+kv('成交量比',num(x.volumeRatio20)+raw('volumeRatio20'))+'</section>';}).join('');
}
function checkpoint(value) {
  const match=/^A\s+(\d+)\/(\d+)\s*·\s*([A-Z0-9_]+)$/.exec(value || '');
  return match ? `A 阶段：${match[1]} / ${match[2]} 个样本 · ${esc(label(match[3]))}${raw(value)}` : '检查点待确认'+raw(value);
}
function renderV5(v={}) {
  const cps=v.checkpoints || {};
  const cpRows=['A','B','C'].map((name,i)=>{const c=cps[name] || {}; const threshold=c.threshold ?? [30,60,100][i]; const published=c.b1_at_checkpoint != null; return kv(`检查点 ${name}`,`${num(published ? c.b1_at_checkpoint : c.b1_current ?? v.b1_samples,0)} / ${threshold} 个 B1 触发 · ${state(c.status)}${published ? ` · 发布时 B2 ${num(c.b2_at_checkpoint,0)}`:''}`);}).join('');
  const metrics=['B1','B2'].map(name=>{const m=v.point_metrics?.[name] || {}; return kv(`${name}：触发 / 24h成熟 / 待成熟`,`${num(m.triggered,0)} / ${num(m.complete_24h,0)} / ${num(m.pending,0)}`);}).join('');
  $('v5Detail').innerHTML='<div class="journal-list">'+kv('采集状态',state(v.health))+kv('审计结果',state(v.audit))+kv('派生结果有效性',state(v.evaluator))+freshnessHtml(v.freshness)+metrics+cpRows+'</div><p class="empty">PFV 分母为事件；A/B/C 按 B1 触发 30/60/100，并等待检查点队列全部24h成熟。B2≥30不代表过关。检查点是研究进度，不是策略有效或交易许可。前向收益为费用前参考价格收益；continuation不是交易胜率。重叠与相关事件不能当作独立交易。</p>';
  if(v.audit_errors?.length) $('v5Detail').innerHTML+=`<p class="notice danger">审计报告 ${num(v.audit_errors.length,0)} 项异常，请核查服务器审计证据。</p>`;
}
const SHADOW_NAMES = {
  FREQTRADE_SHADOW_V1:'Freqtrade',
  SIMPLE_TREND_V2_V5_NATIVE:'Simple Trend V2'
};
const ARCHIVE_SHADOW_NAMES = {
  V1_2_JOURNAL:'V1.2',
  SIMPLE_TREND_V1:'Simple Trend V1',
  FREQTRADE_SHADOW_V1:'Freqtrade',
  V5_B1_FIRST_BREAK:'B1',
  V5_B2_15M_CLOSE_CONFIRM:'B2'
};
const shadowLabel = value => ({LONG:'看多',SHORT:'看空',WAIT:'等待',POSITION_ONLY:'仅仓位管理',STALE:'数据过期',UNAVAILABLE:'不可用'})[value] || label(value);
function shadowCheckpoint(name, value={}) {
  const current = value.current ?? (['WRITTEN','REVALIDATED'].includes(value.status) ? value.threshold : null);
  return `${name}: ${num(current,0)} / ${num(value.threshold ?? name,0)} · ${label(value.status)}`;
}
function isSealedPhase2V1(shadow={}) {
  return shadow?.health === 'PAUSED_FAIL_CLOSED' && shadow.capture_count === 769
    && Date.parse(shadow.latest?.boundary_utc) === 1789997400000;
}
function phase2Status(shadow={}) {
  return isSealedPhase2V1(shadow)
    ? `<span class="text-state tone-bad" title="PAUSED_FAIL_CLOSED">已封存：前瞻样本缺失${raw(shadow.health)}</span>`
    : state(shadow?.health);
}
function renderShadow(shadow={}, archive={}) {
  const latest=shadow.latest || {}, sources=latest.sources || {};
  const rows=Object.entries(SHADOW_NAMES).map(([key,name])=>{
    const value=sources[key] || 'UNAVAILABLE';
    const t=value==='LONG'?'good':value==='SHORT'?'bad':'neutral';
    return `<div class="health-item"><div>${esc(name)}${raw(key)}</div><div><span class="text-state tone-${t}">${esc(shadowLabel(value))}${raw(value)}</span></div></div>`;
  }).join('');
  const cps=shadow.checkpoints || {};
  const cpText=Object.entries(cps).sort(([a],[b])=>Number(String(a).replace(/\D/g,''))-Number(String(b).replace(/\D/g,''))).map(([name,v])=>shadowCheckpoint(name,v || {})).join(' · ') || '检查点等待数据';
  const boundary=latest.boundary_utc ? date(latest.boundary_utc) : '尚无正式研究边界';
  const genesis=shadow.first_eligible_boundary_utc ? date(shadow.first_eligible_boundary_utc) : '待确认';
  const note=shadow.health==='WAITING_GENESIS'
    ? 'Minimal 研究层已冻结，等待第一个未来边界。它只读取 V5 immutable RAW 做确定性重建，不复制行情 RAW，也不产生交易指令。'
    : '方向型实验只比较 Freqtrade 与 V5-native Simple Trend V2；B1/B2 继续按事件型实验留在 V5。这里显示的是研究边界，不是实时交易信号。';
  $('shadowDetail').innerHTML = `<p class="empty">${note}</p><div class="journal-list">${kv('研究状态',state(shadow.health))}${kv('实验编号',esc(shadow.experiment_id || '待确认'))}${kv('首个未来边界',esc(genesis))}${kv('最新评价边界',esc(boundary))}${kv('研究边界数',num(shadow.capture_count,0)+' 个')}${kv('已满 24 小时',num(shadow.complete_24h_count,0)+' 个')}${kv('RAW 重复保存',num(shadow.raw_copy_bytes,0)+' B')}${kv('检查点',esc(cpText))}</div><div class="health-grid">${rows}</div>`;

  $('shadowDetail').innerHTML += `<div class="journal-list">${freshnessHtml(shadow.freshness)}</div><p class="empty">P2中途方向走对不等于24h终点为正或交易盈利；不同期限成熟样本不同，应比较同一24h成熟队列。P2 分母为15分钟网格；100/300/1000要求24h成熟网格，包含WAIT，仅代表进度。WAIT不进入方向准确率；每个期限使用各自成熟方向样本。费用前参考收益不是净利润，重叠24h窗口不是独立交易。最新方向只用于研究，不能替代生产V1.2决策。</p>`;
  $('shadowDetail').innerHTML += Object.entries(shadow.sources || {}).map(([key,m])=>{const h=m.horizons?.['24'] || {}; return `<div class="journal-list">${kv(SHADOW_NAMES[key] || key,`24h方向样本 ${num(h.sample_count,0)} / 成熟网格 ${num(m.mature_24h_count,0)}`)}${kv('方向准确率 / 覆盖率',`${finite(h.directional_accuracy)==null?'未确认':num(h.directional_accuracy*100)+'%'} / ${finite(m.signal_coverage)==null?'未确认':num(m.signal_coverage*100)+'%'}`)}${kv('24h费用前方向调整参考收益',finite(h.mean_direction_adjusted_return)==null?'未确认':num(h.mean_direction_adjusted_return*100,3)+'%')}</div>`;}).join('');
  const aLatest=archive.latest || {}, aSources=aLatest.sources || {};
  const aRows=Object.entries(ARCHIVE_SHADOW_NAMES).map(([key,name])=>{
    const value=aSources[key] || 'UNAVAILABLE';
    return `<div class="health-item"><div>${esc(name)}${raw(key)}</div><div>${state(value)}</div></div>`;
  }).join('');
  const acps=archive.checkpoints || {};
  const acp=Object.entries(acps).sort(([a],[b])=>Number(String(a).replace(/\D/g,''))-Number(String(b).replace(/\D/g,''))).map(([name,v])=>v?.status==='WAITING_THRESHOLD'?`${name}: ${num(v.current,0)} / ${num(v.threshold,0)} · 未达标，已封存`:shadowCheckpoint(name,v||{})).join(' · ') || '无';
  $('shadowV1Archive').innerHTML=`<p class="empty">V1 已永久封存，不恢复、不回填。以下仅为最后有效边界的历史快照，不代表当前行情。</p><div class="journal-list">${kv('封存状态',phase2Status(archive))}${kv('最后有效边界',esc(aLatest.boundary_utc?date(aLatest.boundary_utc):'待确认'))}${kv('封存记录',num(archive.capture_count,0)+' 个')}${kv('已满 24 小时',num(archive.complete_24h_count,0)+' 个')}${kv('检查点',esc(acp))}</div><div class="health-grid">${aRows}</div>`;
}

function renderSystem(d) {
  $('healthGrid').innerHTML=Object.entries(COMPONENTS).map(([key,name])=>`<div class="health-item"><div>${name}${raw(key)}</div><div>${key==='phase2_shadow' && d.system?.[key]===d.phase2_shadow?.health ? phase2Status(d.phase2_shadow) : state(d.system?.[key])}</div></div>`).join('');
  const flag = value => value===false ? '<span class="tone-good">已关闭</span>'+raw('false') : value===true ? '<span class="tone-bad">已开启，需核查</span>'+raw('true') : '待确认';
  $('safety').innerHTML=kv('自动交易',flag(d.safety?.automatic_trading))+kv('下单接口',flag(d.safety?.order_endpoints))+kv('币安网关模式',state(d.safety?.binance_mode))+kv('生产策略状态',state(d.safety?.production_change))+kv('影子观察状态',state(d.shadow_observer?.status))+kv('影子观察记录',num(d.shadow_observer?.count,0)+' 条');
  const messages={MONITOR_BASELINE:'已建立监控初始记录。',POSITION_STATE:'仓位记录发生变化，请在仓位页核对。',V1_2_DECISION:'已收到新的 V1.2 决策日志，请查看原始记录及其时效。',RISK_NOT_LOCKED:'后台未检测到完整的交易所保护止损。',PENDING_ADD_WHILE_RISK_NOT_LOCKED:'止损保护未完整覆盖，同时存在待增加风险订单。',V5_AUDIT:'V5 数据审计状态已变化，请核查研究页面。',SYSTEM_FAIL:'有系统组件报告异常，请核查服务状态。',MONITOR_ERROR:'监控读取遇到异常，原始错误已保留供排查。',NOTIFICATION_TEST:'记录了一次手机通知通道测试。'};
  $('events').innerHTML=(d.events || []).map(e=>`<article class="event"><div class="event-heading"><div>${state(e.kind)}</div><time>${esc(date(e.at))}</time></div><p>${esc(messages[e.kind] || '系统产生了一条记录，请展开查看原文。')} · ${esc(label(e.level))}</p><details><summary>查看原始记录</summary><div class="original">${esc(e.kind)} · ${esc(e.level)}\n${esc(e.message)}</div></details></article>`).join('') || '<p class="empty">暂无系统记录。</p>';
}

const DASHBOARD_POLL_MS = 60000;
const REQUEST_TIMEOUT_MS = 12000;
// The candidate evidence adapter is display-only. It never fetches data or changes a strategy.
let displaySnapshot=null, displayReceivedAt=null, evidenceClock=null, paintedEvidence=null;
const EVIDENCE_STATUS={FRESH:'来源时间有效',STALE:'数据已过期',UNKNOWN:'待确认',ERROR:'来源异常',FUTURE_TIMESTAMP:'时间异常'};
const EVIDENCE_REASONS={MISSING_SOURCE_EVIDENCE:'缺少该来源的独立采集证据',INVALID_POSITION_RECORD:'合约或方向数量存在冲突，当前仓位待确认',MISSING_SOURCE_ID:'来源名称或标识未提供',SOURCE_ERROR:'来源报告读取失败',SOURCE_REPORTED_STALE:'来源报告数据已过期',SOURCE_STATUS_UNCONFIRMED:'来源读取结果尚未确认',INVALID_OBSERVED_AT:'采集时间缺失或格式无效',INVALID_MAX_AGE_SECONDS:'显示有效期尚未提供',INVALID_CURRENT_TIME:'当前时钟异常',SOURCE_TIME_IN_FUTURE:'采集时间晚于当前时钟，请核对',DISPLAY_AGE_EXCEEDED:'超过来源声明的显示有效期',SOURCE_OBSERVATION_CURRENT:'来源采集时间在显示有效期内',UNSUPPORTED_EVIDENCE_CONTRACT:'来源格式尚未适配，不能据此确认当前状态',MISSING_EVIDENCE_CONTRACT:'接口未提供可核验的来源时间'};
function clearSnapshot() {
  displaySnapshot=null; displayReceivedAt=null; paintedEvidence=null;
  clearInterval(evidenceClock); evidenceClock=null;
}
function renderEvidence(rows) {
  $('dataEvidence').innerHTML=rows.map(row=>`<article class="evidence-item ${row.status==='FRESH'?'':'evidence-warning'}"><div><h3>${esc(row.label)}</h3><span class="evidence-state">${esc(EVIDENCE_STATUS[row.status] || '待确认')}</span></div><p>${esc(EVIDENCE_REASONS[row.reason] || '证据待核验')}</p><small>采集：${esc(date(row.observedAt))}</small><details><summary>查看来源与显示时效</summary><p>${esc(row.source || '来源未提供')}<br>核验时距采集 ${num(row.ageSeconds,0)} 秒 · 显示有效期 ${num(row.maxAgeSeconds,0)} 秒</p><small class="raw">${esc(row.reason)}</small></details></article>`).join('');
}
function renderResearchSources() {
  const repo='https://github.com/a215688925-commits/daniu-btc-research/blob/main/';
  const items=[
    ['现货四组探索','历史模拟 · 未准入','同一窗口的比较不能证明实盘盈利；未开放年份保持未开放。','research/structure_pullback/FROZEN_PARAMETERS.json','冻结与来源'],
    ['旧 4h 候选','已封存','失败结果保留，不能重新运行后挑选较好结果。','docs/research-limits.md','原结论'],
    ['分段 reset','研究原型','缺口成交不可裁决；完整公平重放尚未完成。','docs/segmented-reset-v1.md','协议与限制']
  ];
  $('researchSources').innerHTML='<p class="empty">以下为仓库固定版本的研究证据，不读取或重跑实验。</p><div class="research-source-grid">'+items.map(([name,status,reason,path,text])=>`<article class="research-source"><h3>${esc(name)}</h3><p class="tone-warn">${esc(status)}</p><p>${esc(reason)}</p><a href="${repo+path}" target="_blank" rel="noopener noreferrer">${esc(text)} ↗</a><small class="raw">${esc(path)}</small></article>`).join('')+'</div><p class="empty">净基差资格候选：真实市场资格仍未确认。本页仅展示，不运行研究，也不改变准入状态。</p>';
}
function paintSnapshot() {
  if(!displaySnapshot) return;
  const projected=Evidence.projectDashboard(displaySnapshot,Date.now(),displayReceivedAt);
  const signature=JSON.stringify(projected.rows.map(row=>[row.key,row.status,row.reason]));
  if(signature===paintedEvidence) return;
  paintedEvidence=signature;
  const d=projected.data;
  renderHome(d); renderMarket(d.market); renderPosition(d); renderV5(d.v5); renderShadow(d.phase2_shadow,d.phase2_v1_archive); renderSystem(d); renderEvidence(projected.rows);
  $('simulationBanner')?.classList.toggle('hidden',displaySnapshot.simulation!==true);
  $('updated').textContent='快照生成 '+date(d.generated_at)+' · 页面每 60 秒读取缓存';
}
function renderSnapshot(d,receivedAt) {
  if(!d || typeof d!=='object' || Array.isArray(d) || !Evidence) throw new Error('INVALID_SNAPSHOT');
  clearSnapshot(); displaySnapshot=d; displayReceivedAt=receivedAt;
  paintSnapshot(); renderDevelopmentReview(); renderResearchSources();
  $('dashboard').classList.remove('stale-view'); $('dataError').classList.add('hidden');
  evidenceClock=setInterval(()=>{if(displaySnapshot) paintSnapshot();},10000);
}

let timer=null, refreshing=false;
let dashboardActive=false, dashboardEpoch=0, refreshController=null, lastDashboardAttempt=null;
const requestClock = () => typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
async function jsonFetch(url, options={}) {
  const controller = new AbortController();
  const externalSignal = options.signal;
  let timeout, abort;
  const cancelled = new Promise((resolve, reject) => {
    abort = () => { reject(new Error('ABORTED')); controller.abort(); };
    if (externalSignal?.aborted) abort();
    else externalSignal?.addEventListener('abort', abort, {once:true});
    timeout = setTimeout(() => { reject(new Error('TIMEOUT')); controller.abort(); }, REQUEST_TIMEOUT_MS);
  });
  const request = (async () => {
    if (controller.signal.aborted) throw new Error('ABORTED');
    let response;
    try {
      response = await fetch(url,{credentials:'same-origin',...options,signal:controller.signal,headers:{'Content-Type':'application/json',...(options.headers||{})}});
    } catch (error) {
      if (!controller.signal.aborted) setOfflineState(true);
      throw error;
    }
    if (controller.signal.aborted) throw new Error('ABORTED');
    setOfflineState(false);
    if (response.status===401) throw new Error('AUTH');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  })();
  try { return await Promise.race([request,cancelled]); }
  finally { clearTimeout(timeout); externalSignal?.removeEventListener('abort',abort); }
}
function stopDashboardSession() {
  dashboardEpoch++;
  dashboardActive=false;
  clearInterval(timer); timer=null;
  refreshController?.abort(); refreshController=null;
  refreshing=false; lastDashboardAttempt=null;
  $('refresh').disabled=false;
  clearSnapshot();
  resetSessionDisplay();
}
function resetSessionDisplay() {
  const pending={title:'数据待确认',raw:'NO_CURRENT_SNAPSHOT',copy:'等待当前会话的数据。',tone:'warn'};
  [['positionCard','position'],['riskCard','risk'],['opportunityCard','opp'],['systemCard','system']].forEach(([id,key])=>card(id,key,pending));
  for (const id of ['accountSummary','accountTimes','tradePosition','riskDetail','decisionStatus','decisionDetail','review','marketTable','regime','v5Detail','shadowDetail','shadowV1Archive','healthGrid','events','safety','dataEvidence']) {
    if ($(id)) $(id).innerHTML='<p class="empty">等待当前会话的数据，状态未确认。</p>';
  }
  $('price').textContent='—'; if($('heroPrice')) $('heroPrice').textContent='—';
  $('overall').className='badge tone-warn'; $('overall').textContent='等待当前会话数据';
  $('priority').className='notice'; $('priorityTitle').textContent='正在核对当前状态'; $('priorityText').textContent='等待当前会话的数据。';
  $('attentionList').innerHTML='<p>尚无当前会话的数据。</p>';
  $('updated').textContent='等待当前会话首次读取';
  $('actionStatus').textContent='';
  $('dataError').classList.add('hidden');
  $('dashboard').classList.remove('stale-view');
  $('simulationBanner')?.classList.add('hidden');
}
function setTab(name) {
  if (!['home','market','trades','v5','system'].includes(name)) return;
  document.querySelectorAll('.tabs button').forEach(btn=>{btn.classList.toggle('active',btn.dataset.tab===name); if(btn.dataset.tab===name) btn.setAttribute('aria-current','page'); else btn.removeAttribute('aria-current');});
  document.querySelectorAll('.tab').forEach(el=>el.classList.toggle('active',el.id===`tab-${name}`));
  window.scrollTo({top:0,behavior:'instant'});
}
function showLogin() { stopDashboardSession(); $('login').classList.remove('hidden'); $('dashboard').classList.add('hidden'); }
function showDashboard() { stopDashboardSession(); dashboardActive=true; $('login').classList.add('hidden'); $('dashboard').classList.remove('hidden'); setTab('home'); refresh(); timer=setInterval(refresh,DASHBOARD_POLL_MS); }
function unavailable() {
  clearSnapshot();
  $('dashboard').classList.add('stale-view'); $('dataError').classList.remove('hidden'); $('dataError').textContent='数据刷新失败，当前状态待确认。等待下一批缓存读取；页面不会立即重复请求。';
  const view={title:'数据待确认',raw:'DATA ERROR',copy:'暂时无法读取最新数据。',tone:'warn'};
  [['positionCard','position'],['riskCard','risk'],['opportunityCard','opp'],['systemCard','system']].forEach(([id,key])=>card(id,key,view));
  $('overall').className='badge tone-bad'; $('overall').innerHTML='读取失败'+raw('DATA ERROR'); $('price').textContent='—'; if($('heroPrice')) $('heroPrice').textContent='—';
  $('priority').className='notice danger'; $('priorityTitle').textContent='暂不能确认当前状态'; $('priorityText').textContent='等待下一批数据；在恢复前无法确认仓位、保护与机会。';
  $('attentionList').innerHTML='<p>数据尚未恢复，请查看系统状态或稍后刷新。</p>';
  $('accountSummary').innerHTML='<p class="empty">本次读取失败；余额、权益、仓位和挂单均未确认，不能显示旧值为当前值。</p>';
  $('accountTimes').innerHTML='<p class="empty">本次无有效账户获取时间。</p>';
  for (const id of ['tradePosition','riskDetail','decisionStatus','decisionDetail','review','marketTable','regime','v5Detail','shadowDetail','healthGrid','events','safety','dataEvidence']) {
    if ($(id)) $(id).innerHTML='<p class="empty">本次读取失败，当前数据未确认。</p>';
  }
  $('updated').textContent='本次读取失败 · 等待下一批缓存数据';
}
async function refresh() {
  if (!dashboardActive || refreshing || document.visibilityState==='hidden' || (typeof navigator!=='undefined' && navigator.onLine===false)) return;
  const now=requestClock();
  if (lastDashboardAttempt!==null && now-lastDashboardAttempt<DASHBOARD_POLL_MS) return;
  lastDashboardAttempt=now;
  const epoch=dashboardEpoch, controller=new AbortController();
  refreshController=controller; refreshing=true; $('refresh').disabled=true;
  try {
    const d=await jsonFetch('/api/dashboard',{signal:controller.signal});
    if (!dashboardActive || dashboardEpoch!==epoch || controller.signal.aborted) return;
    renderSnapshot(d,Date.now());
  } catch (error) {
    if (!dashboardActive || dashboardEpoch!==epoch || controller.signal.aborted) return;
    if(error.message==='AUTH') showLogin(); else unavailable();
  } finally {
    if (dashboardEpoch===epoch && refreshController===controller) {
      refreshController=null; refreshing=false; $('refresh').disabled=false;
    }
  }
}
let installPrompt = null;
function setOfflineState(isOffline) {
  const banner = $('offlineBanner');
  if (!banner) return;
  banner.classList.toggle('hidden', !isOffline);
}
function syncOnlineState() { setOfflineState(!navigator.onLine); }
function setupPwa() {
  syncOnlineState();
  window.addEventListener('online', syncOnlineState);
  window.addEventListener('offline', syncOnlineState);
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    $('installApp')?.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    $('installApp')?.classList.add('hidden');
    if ($('actionStatus')) $('actionStatus').textContent = 'DANIU BTC 已安装到主屏幕。';
  });
  $('installApp')?.addEventListener('click', async () => {
    if (!installPrompt) {
      $('actionStatus').textContent = '如浏览器未显示安装入口，请使用浏览器菜单中的“安装应用 / 添加到主屏幕”。';
      return;
    }
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    $('installApp').classList.add('hidden');
  });
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js', {scope:'/'}).catch(() => {}));
  }
}

function boot() {
  setupPwa();
  document.querySelectorAll('[data-tab]').forEach(btn=>btn.addEventListener('click',()=>setTab(btn.dataset.tab)));
  $('refresh').addEventListener('click',refresh);
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault(); $('loginError').textContent=''; $('loginSubmit').disabled=true;
    stopDashboardSession();
    const epoch=dashboardEpoch;
    try {await jsonFetch('/api/login',{method:'POST',body:JSON.stringify({username:$('username').value,password:$('password').value})}); if(epoch!==dashboardEpoch) return; $('password').value=''; showDashboard();}
    catch(error) {if(epoch!==dashboardEpoch) return; $('loginError').textContent=error.message==='AUTH'?'用户名或密码不正确。':error.message==='HTTP 429'?'尝试次数较多，请稍后再试。':'暂时无法登录，请检查网络后重试。';}
    finally {$('loginSubmit').disabled=false;}
  });
  $('testNotify').addEventListener('click',async()=>{
    $('testNotify').disabled=true;
    const epoch=dashboardEpoch;
    try {const result=await jsonFetch('/api/notification/test',{method:'POST',body:'{}'}); if(epoch!==dashboardEpoch) return; $('actionStatus').textContent=result.ok?'通知测试已发送，请查看手机。':'通知发送未成功，请检查通道。';}
    catch(error) {if(epoch!==dashboardEpoch) return; if(error.message==='AUTH') showLogin(); else $('actionStatus').textContent=error.message==='TIMEOUT'?'通知请求超时，送达结果未确认，请先核对手机。':'通知测试失败，请稍后重试。';}
    finally {$('testNotify').disabled=false;}
  });
  $('logout').addEventListener('click',async()=>{
    const epoch=dashboardEpoch;
    try {await jsonFetch('/api/logout',{method:'POST',body:'{}'}); if(epoch===dashboardEpoch) showLogin();}
    catch(error) {if(epoch!==dashboardEpoch) return; if(error.message==='AUTH') showLogin(); else $('actionStatus').textContent='退出结果未确认，请检查网络后重试。';}
  });
  const epoch=dashboardEpoch;
  (async()=>{try {const session=await jsonFetch('/api/session'); if(epoch!==dashboardEpoch) return; if(session.authenticated) showDashboard(); else showLogin();} catch(_) {if(epoch===dashboardEpoch) showLogin();}})();
}
if (typeof document !== 'undefined') boot();
if (typeof module !== 'undefined') module.exports={accountDisplay,date,esc,finite,num,label,state,positionView,riskView,opportunityView,systemView,reviewHtml,checkpoint,shadowCheckpoint,isSealedPhase2V1,phase2Status,evidenceWarnings,freshnessHtml};
