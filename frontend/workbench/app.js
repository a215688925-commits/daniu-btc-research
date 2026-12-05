/* Local-only decision workbench. No fetch, account connection, or order action. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '—').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number = value => window.DaniuEvidence.strictNumber(value);
  const fmt = (value, digits=2) => {
    const parsed=number(value);
    if(parsed===null)return '待确认';
    return (parsed!==0 && Math.abs(parsed)<10**(-digits)) || Math.abs(parsed)>=1e12?parsed.toExponential(3):parsed.toLocaleString('zh-CN',{maximumFractionDigits:digits});
  };
  const price = value => number(value)===null || number(value)<=0 ? '待确认' : '$'+fmt(value,1);
  const time = value => { const d=new Date(value); return value && Number.isFinite(d.getTime()) ? d.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+' 北京时间' : '未提供'; };
  const pages={overview:'总览',market:'市场',planner:'计划沙盘',research:'研究',drafts:'本地草案',health:'数据健康'};
  const statusName={FRESH:'来源时间有效',STALE:'来源已过期',UNKNOWN:'待确认',ERROR:'来源错误',FUTURE_TIMESTAMP:'时间待核对'};
  const statusClass=status=>({FRESH:'fresh',STALE:'stale',ERROR:'error'})[status] || 'unknown';
  const reasonName={MISSING_SOURCE_EVIDENCE:'没有提供独立来源证据',MISSING_EVIDENCE_CONTRACT:'未提供来源说明',UNSUPPORTED_EVIDENCE_CONTRACT:'来源格式不受支持',SOURCE_ERROR:'来源报告读取错误',SOURCE_REPORTED_STALE:'来源已标记过期',SOURCE_STATUS_UNCONFIRMED:'来源是否成功尚未确认',INVALID_OBSERVED_AT:'来源观察时间无效或缺失',INVALID_MAX_AGE_SECONDS:'缺少有效的显示时效规则',INVALID_CURRENT_TIME:'本地时间无法核对',SOURCE_TIME_IN_FUTURE:'来源时间在未来，需核对时钟',DISPLAY_AGE_EXCEEDED:'已超过来源给出的显示有效期',SOURCE_OBSERVATION_CURRENT:'来源时间在给定显示范围内',MISSING_SOURCE_ID:'没有可追溯的来源名称',INVALID_POSITION_RECORD:'仓位合约或方向与张数冲突'};
  const sourceKeys=['account','position','orders','market','decision','review'];
  const formKeys=['symbol','direction','stage','regime','quantity','contract_size_usd','equity_btc','entry_price','stop_price','current_open_risk_btc','target_price'];
  let snapshot=null, receivedAt=null, sourceMode='disconnected', lastCalculation=null, toastTimer=null, observation=null, importSequence=0;
  const pill=status=>`<span class="status-pill ${statusClass(status)}">${esc(statusName[status] || '待确认')}</span>`;
  const kv=(name,value)=>`<div class="key-value-row"><span>${esc(name)}</span><strong>${value}</strong></div>`;

  function toast(message) {
    $('toast').textContent=message;$('toast').classList.remove('hidden');clearTimeout(toastTimer);
    toastTimer=setTimeout(()=>$('toast').classList.add('hidden'),4500);
  }
  function navigate(view, updateHash=true) {
    if(!pages[view])view='overview';
    document.querySelectorAll('[data-view]').forEach(button=>{const active=button.dataset.view===view;button.classList.toggle('active',active);active?button.setAttribute('aria-current','page'):button.removeAttribute('aria-current');});
    document.querySelectorAll('.page').forEach(page=>{const active=page.id==='page-'+view;page.hidden=!active;page.classList.toggle('active',active);});
    $('current-page').textContent=pages[view];
    if(updateHash && location.hash!=='#'+view)history.replaceState(null,'','#'+view);
    if(view==='drafts')renderDrafts();
    window.scrollTo({top:0,behavior:'instant'});
  }
  function syntheticFixture(scenario='normal') {
    const now=Date.now(), observed=new Date(now-(scenario==='stale'?240000:0)).toISOString();
    const sources=Object.fromEntries(sourceKeys.map(key=>[key,{status:'OK',observed_at:observed,max_age_seconds:120,source:'SIMULATION / synthetic '+key+' fixture'}]));
    if(scenario==='missing'){delete sources.account;delete sources.orders;delete sources.decision;}
    if(scenario==='error'){sources.market={...sources.market,status:'ERROR',error:'SIMULATED_SOURCE_FAILURE'};sources.position={...sources.position,status:'ERROR',error:'SIMULATED_SOURCE_FAILURE'};}
    const timeframes={};
    [['15m',65000,64920,64870,64600,54.2,1.12],['1h',64980,64720,64400,63800,57.8,1.08],['4h',64800,64300,65050,65600,48.3,.91],['1d',64200,65500,67100,62800,45.6,.87]].forEach(([tf,lastClose,ema20,ema50,ema200,rsi14,volumeRatio20])=>{timeframes[tf]={lastClose,ema20,ema50,ema200,rsi14,volumeRatio20,structure:'SIMULATION'};});
    return {simulation:true,generated_at:new Date(now).toISOString(),system:{binance:'PASS',journal:'PASS'},evidence:{schema_version:window.DaniuEvidence.SCHEMA_VERSION,sources},account:{assets:[{asset:'BTC',walletBalance:'0.05',marginBalance:'0.051'}]},position:{symbol:'BTCUSD_PERP',positionAmt:3,positionSide:'LONG',entryPrice:64000,markPrice:65000},open_order_count:1,risk_increasing_orders:[],risk_state:'UNKNOWN',protective_stop:{required:true,locked:null,coverage_status:'UNKNOWN',qualification_status:'UNKNOWN'},market:{price:65000,timeframes},opportunity:{status:'WATCH',decision_id:'SIMULATION-001',created_at:new Date(now-60000).toISOString(),age_minutes:1,stale:false,decision:'WATCH',strategy:'TREND_PULLBACK',direction_bias:'LONG_BIAS',reason:'合成示例：观察价格与均线关系，等待人工复核。不是实时信号。'},review_7d:{decisionCount:8,tradeCount:0,closedTradeCount:0}};
  }
  function loadSnapshot(value, mode) {
    snapshot=value;receivedAt=Date.now();sourceMode=mode;
    $('import-error').classList.add('hidden');renderData();
  }
  function renderData() {
    const expandedSources=[...document.querySelectorAll('#evidence-list details[open]')].map(detail=>detail.closest('[data-source]')?.dataset.source);
    const projected=window.DaniuEvidence.projectDashboard(snapshot || {},Date.now(),receivedAt);
    const d=projected.data, rows=projected.rows;
    const demo=sourceMode==='simulation', imported=sourceMode==='imported';
    $('simulationBanner').classList.toggle('hidden',!demo && !(imported && snapshot?.simulation===true));
    $('importBanner').classList.toggle('hidden',!imported);
    $('data-controls').classList.toggle('hidden',!snapshot);
    $('scenario-control').classList.toggle('hidden',!demo);
    $('load-demo').textContent=demo?'重新载入合成演示':'加载合成演示';
    $('context-status').textContent=demo?'SIMULATION · 合成示例，非真实账户':imported?'手工导入 · 来源未经验证':'未接入 · 暂无当前数据';
    $('snapshot-time').textContent=snapshot?'快照生成 '+time(snapshot.generated_at):'';
    const fresh=rows.filter(row=>row.status==='FRESH').length;
    $('overview-badge').className='status-pill '+(!snapshot?'unknown':fresh===rows.length?'fresh':'stale');
    $('overview-badge').textContent=!snapshot?'未接入':fresh===rows.length?'所载入来源时间有效':'部分依据需核对';
    $('health-badge').className=$('overview-badge').className;$('health-badge').textContent=$('overview-badge').textContent;
    $('fresh-count').textContent=snapshot?`${fresh} / ${rows.length} 类来源时间有效；内容真实性未核验`:'尚无当前来源';
    $('health-receipt').textContent=receivedAt?'本页载入 '+time(new Date(receivedAt).toISOString()):'尚未载入快照';
    const validPrice=d.market_source_status==='FRESH' && number(d.market?.price)>0;
    $('overview-price').textContent=validPrice?price(d.market.price):snapshot?'价格待确认':'等待数据';
    $('overview-price-note').textContent=validPrice?(demo?'虚构参考价 · 仅用于体验工作台': '导入文件参考价 · 未验证，不代表实时价格'):'没有有效行情依据，不推测价格或趋势。';
    let btc=null;
    if(d.account_source_status==='FRESH' && d.system?.binance==='PASS') {
      const assets=Array.isArray(d.account?.assets)?d.account.assets.filter(a=>a?.asset==='BTC'):[];
      if(assets.length===1) {
        const conflict=d.account?.asset==='BTC' && ['walletBalance','marginBalance'].some(key=>number(d.account[key])!==number(assets[0][key]));
        if(!conflict)btc=number(assets[0].marginBalance);
      }
      else if(!Object.hasOwn(d.account || {},'assets') && d.account?.asset==='BTC')btc=number(d.account.marginBalance);
    }
    const reportedQuantity=d.position_source_status==='FRESH' && d.system?.binance==='PASS' ? number(d.position?.positionAmt):null;
    const directionKnown=[undefined,null,'','BOTH','LONG','SHORT'].includes(d.position?.positionSide);
    const quantity=Number.isSafeInteger(reportedQuantity) && directionKnown?reportedQuantity:null;
    const flat=d.position_source_status==='FRESH' && d.system?.binance==='PASS' && (d.position===null || quantity===0);
    const positionText=flat?'该合约空仓':quantity!==null?`${quantity>0?'多仓':'空头仓位'} · ${fmt(Math.abs(quantity),0)} 张`:'待确认';
    const stop=d.protective_stop || {};
    const full=quantity!==null && quantity!==0 && d.system?.binance==='PASS' && stop.source_status==='FRESH' && stop.locked===true && stop.coverage_status==='FULL' && stop.qualification_status==='QUALIFIED' && d.risk_state!=='RISK_NOT_LOCKED';
    const riskText=flat?'无该合约持仓待保护':full?'所载入资料报告完整覆盖':'保护待确认';
    $('overview-facts').innerHTML=kv('COIN-M BTC 权益',btc===null?'待确认':fmt(btc,8)+' BTC')+kv('BTCUSD_PERP 仓位',esc(positionText))+kv('止损保护',esc(riskText))+kv('普通订单报告数',d.orders_source_status==='FRESH' && number(d.open_order_count)!==null?fmt(d.open_order_count,0)+' 笔':'待确认')+'<p class="form-help">仅指所载入 COIN-M BTC 范围，不含现货或全账户；普通订单数不能证明条件止损覆盖。</p>';
    const actions=!snapshot?[['01','先选择一份依据','可载入合成演示，或手工导入来源明确的快照。未接入时不显示猜测数字。'],['02','把人工假设写进沙盘','无需载入任何账户，也能单独检查逆合约风险公式。'],['03','保留待确认事项','计算结果可保存为本地模拟草案，之后继续复核。']]:[['01',fresh<rows.length?'先核对缺失或失效来源':'核对内容与来源真实性',fresh<rows.length?'过期、错误或缺失的依据不会支撑当前数值展示。':'时间有效只是一项检查，不能证明内容真实或允许交易。'],['02','独立复核止损与风险','不要用普通订单数或服务正常推定止损足额。'],['03','把观察转成人工假设','计划沙盘只计算你给定的条件，不会自动采用账户数据或生成订单。']];
    $('next-steps').innerHTML=actions.map(([n,title,copy])=>`<div class="step-item"><span>${n}</span><div><h3>${esc(title)}</h3><p>${esc(copy)}</p></div></div>`).join('');
    $('source-summary').innerHTML=rows.map(row=>sourceCard(row,false)).join('');
    $('evidence-list').innerHTML=rows.map(row=>sourceCard(row,true)).join('');
    for(const detail of document.querySelectorAll('#evidence-list details'))if(expandedSources.includes(detail.closest('[data-source]')?.dataset.source))detail.open=true;
    renderMarket(d,rows.find(row=>row.key==='market'));
    renderDeviationChart(d.market || {},rows.find(row=>row.key==='market'),{'15m':'15 分钟','1h':'1 小时','4h':'4 小时','1d':'1 天'},'overview-comparison');
    renderObservation(d,rows.find(row=>row.key==='decision'));
  }
  function sourceCard(row,detail) {
    const observed=row.observedAt?time(row.observedAt):'来源未提供';
    return `<article class="source-card" data-source="${esc(row.key)}" data-status="${esc(row.status)}"><div class="panel-heading"><h3>${esc(row.label)}</h3>${pill(row.status)}</div><p>${esc(reasonName[row.reason] || '来源仍需人工核对')}</p><small>观察时间：${esc(observed)}</small>${detail?`<div class="divider"></div><p class="mono">${esc(row.source || '来源名称未提供')}</p><div class="key-value">${kv('距观察时间',row.ageSeconds===null?'待确认':fmt(row.ageSeconds,0)+' 秒')}${kv('显示有效期',row.maxAgeSeconds===null?'待确认':fmt(row.maxAgeSeconds,0)+' 秒')}</div><details><summary>原始状态与核对原因</summary><p class="mono">${esc(row.status)} / ${esc(row.reason)}</p></details>`:''}</article>`;
  }
  function renderMarket(d,row) {
    const fresh=row?.status==='FRESH';
    $('market-price').textContent=fresh?price(d.market?.price):'—';
    $('market-status').className='status-pill '+statusClass(row?.status);$('market-status').textContent=statusName[row?.status] || '行情待确认';
    $('market-source').textContent=fresh?`来源：${row.source || '未提供'} · 观察 ${time(row.observedAt)}`:'行情来源未确认，指标不会以旧值继续展示。';
    const labels={'15m':'15 分钟','1h':'1 小时','4h':'4 小时','1d':'1 天'};
    renderDeviationChart(d.market || {},row,labels);
    $('timeframe-grid').innerHTML=Object.entries(labels).map(([tf,title])=>{
      const values=fresh?d.market?.timeframes?.[tf] || {}:{};
      if(!fresh || !Object.keys(values).length)return `<article class="timeframe-card"><div class="panel-heading"><h3>${title}</h3><span class="chip">${tf}</span></div><p class="muted">该周期指标待确认。</p><p class="form-help">未取得有效来源，不展示旧值，也不将缺失数据当作零。</p></article>`;
      const distance=deviation(values);
      const mechanical=distance===null?'关系待确认':`较 EMA200 ${distance>0?'高于':distance<0?'低于':'相等'} ${fmt(Math.abs(distance),2)}%`;
      const structure=({BULLISH:'偏多结构',BEARISH:'偏空结构',NEUTRAL:'中性结构',SIDEWAYS:'横盘结构',SIMULATION:'合成结构示例'})[values.structure] || '待确认';
      return `<article class="timeframe-card"><div class="panel-heading"><h3>${title}</h3><span class="chip">${tf}</span></div><strong class="reference-price">${price(values.lastClose)}</strong><p class="muted">所载入快照收盘价</p><div class="key-value">${kv('来源报告结构',esc(structure))}${kv('EMA20',price(values.ema20))}${kv('EMA50',price(values.ema50))}${kv('EMA200',price(values.ema200))}${kv('RSI14',fmt(values.rsi14,1))}${kv('成交量比',fmt(values.volumeRatio20,2))}</div><p class="form-help">${esc(mechanical)}<br>仅算术比较，不判断信号或趋势准入。</p></article>`;
    }).join('');
  }
  function deviation(values) {
    const close=number(values?.lastClose),ema=number(values?.ema200);
    const result=close!==null && close>0 && ema!==null && ema>0?(close/ema-1)*100:null;
    return result!==null && Number.isFinite(result)?result:null;
  }
  const deviationLabel=value=>Math.abs(value)>=1000?value.toExponential(2):fmt(value,2);
  function renderDeviationChart(market,row,labels,target='ema-comparison') {
    const heading='<div class="deviation-heading"><div><p class="eyebrow">CROSS-TIMEFRAME COMPARISON</p><h2>四周期距 EMA200</h2></div><span class="muted">同一快照 · 0 轴代表均线</span></div>';
    if(row?.status!=='FRESH') {
      $(target).innerHTML=heading+'<div class="deviation-empty" data-chart-state="unavailable"><strong>等待有效的行情来源</strong><p>来源缺失、过期或错误时，不绘制假零值。恢复有效依据后才能比较。</p></div>';
      return;
    }
    const values=Object.entries(labels).map(([tf,label])=>({tf,label,value:deviation(market.timeframes?.[tf])}));
    const valid=values.filter(item=>item.value!==null);
    if(!valid.length){$(target).innerHTML=heading+'<div class="deviation-empty" data-chart-state="unavailable"><strong>缺少可比较的收盘价或 EMA200</strong><p>只有有限且为正的收盘价与均线值，才能参与计算。</p></div>';return;}
    const maximum=Math.max(1,...valid.map(item=>Math.abs(item.value)));
    const power=10**Math.floor(Math.log10(maximum));
    const roundedScale=Math.ceil(maximum/power)*power;
    const scale=Number.isFinite(roundedScale)?roundedScale:maximum;
    const accessible=values.map(item=>item.label+(item.value===null?'：数据未确认':`：${item.value<0?'低于':item.value>0?'高于':'等于'} EMA200 ${deviationLabel(Math.abs(item.value))}%`)).join('；');
    const rows=values.map(item=>{
      if(item.value===null)return `<div class="deviation-row" data-timeframe="${item.tf}"><span class="deviation-label">${item.label}</span><div class="deviation-missing">该周期缺少有效指标</div><span class="deviation-value">待确认</span></div>`;
      const width=Math.min(50,Math.abs(item.value)/scale*50),left=item.value<0?50-width:50;
      return `<div class="deviation-row" data-timeframe="${item.tf}" data-deviation-value="${item.value}"><span class="deviation-label">${item.label}</span><div class="deviation-track" aria-hidden="true"><span class="deviation-zero"></span><span class="deviation-bar ${item.value<0?'negative':'positive'}" style="left:${left}%;width:${width}%"></span>${item.value===0?'<span class="deviation-point"></span>':''}</div><strong class="deviation-value ${item.value<0?'negative':'positive'}">${item.value>0?'+':''}${deviationLabel(item.value)}%</strong></div>`;
    }).join('');
    $(target).innerHTML=heading+`<div class="deviation-chart" role="img" aria-label="${esc(accessible)}" data-chart-state="available"><div class="deviation-axis"><span>低于均线</span><div><span>−${deviationLabel(scale)}%</span><span>0</span><span>+${deviationLabel(scale)}%</span></div><span>高于均线</span></div>${rows}</div><div class="deviation-footnote"><span><i class="legend-dot positive"></i>高于 EMA200</span><span><i class="legend-dot negative"></i>低于 EMA200</span><p>（收盘价 ÷ EMA200 − 1）× 100%。不同周期的机械距离，不是历史走势、趋势确认或买卖信号。来源：${esc(row.source || '未提供')}。</p></div>`;
  }
  function renderObservation(d,row) {
    const o=d.opportunity || {},id=typeof o.decision_id==='string' || typeof o.decision_id==='number'?String(o.decision_id):'';
    observation=id?{id,at:o.created_at,source:row?.source || '未提供',reason:typeof o.reason==='string'?o.reason:'未提供',status:row?.status || 'UNKNOWN',recordStatus:o.record_status || '未提供'}:null;
    $('use-observation').disabled=!observation;
    if(!observation){$('signal-content').innerHTML='<div class="empty-state"><h3>暂无可追溯的决策记录</h3><p>需要原始记录编号和来源。没有记录时不生成机会或交易建议。</p></div>';return;}
    const labels={WATCH:'观察',NO_SETUP:'无形态',ARMED:'进入观察区域',WAIT_CONFIRMATION:'等待确认',WAIT_FOR_CONFIRMATION:'等待确认',SETUP_READY:'条件就绪，待人工复核',READY_FOR_REVIEW:'待人工复核',RISK_BLOCKED:'风险阻断',INVALIDATED:'原记录已失效',EXPIRED:'原记录已过期',UNKNOWN:'待确认'};
    const historical=row?.status!=='FRESH' || o.stale!==false || ['EXPIRED','INVALIDATED'].includes(o.record_status);
    $('signal-content').innerHTML=`<div class="notice ${historical?'warning':''}"><strong>${historical?'历史记录 · 不作为当前机会':'原始决策日志 · 仍需人工复核'}</strong><span>这里保留编号、时间和说明用于追溯，不产生实时交易信号。</span></div><div class="key-value">${kv('原记录编号',esc(id))}${kv('原记录时间',esc(time(o.created_at)))}${kv('原记录状态',esc(labels[o.record_status] || '待确认')+' <small class="mono">'+esc(o.record_status || '未提供')+'</small>')}${kv('策略原值',esc(o.strategy || '未提供'))}${kv('当前来源时效',pill(row?.status))}${kv('来源观察时间',esc(time(row?.observedAt)))}</div><p class="form-help">来源：${esc(row?.source || '未提供')}</p><h3>原始说明</h3><p class="draft-note">${esc(observation.reason)}</p><p class="form-help">带入沙盘只会添加记录编号、时间与来源说明到人工备注；权益、数量和价格仍由你自行填写。</p>`;
  }
  function readPlan() {return Object.fromEntries(formKeys.map(key=>[key,$(key).value]));}
  function invalidatePlan() {
    lastCalculation=null;$('save-draft').disabled=true;$('plan-validation').textContent='';$('draft-save-status').textContent='';
    $('plan-result').innerHTML='<div class="empty-state"><span aria-hidden="true">▤</span><h3>假设已变更，等待计算</h3><p>重新计算后才能保存，避免把旧结果关联到新输入。</p></div>';
  }
  function calculatePlan() {
    invalidatePlan();
    if(!window.DaniuPlanner){$('plan-validation').textContent='计算模块未加载，请重新打开工作台。';return;}
    const result=window.DaniuPlanner.calculate(readPlan());
    if(!result.ok){$('plan-validation').innerHTML='<ul>'+result.errors.map(e=>`<li>${esc(e.message)}</li>`).join('')+'</ul>';return;}
    lastCalculation=result;$('save-draft').disabled=false;
    const q=result.quantity,l=result.limits;
    const bounded=q.within_risk_budget && q.within_leverage_ceiling;
    const metric=(title,value,id,unit,digits)=>`<div class="metric"><span class="metric-label">${title}</span><strong class="metric-value" data-testid="${id}" data-value="${value}" style="--metric-digits:${Math.max(fmt(value,digits).length,6)}"><span class="metric-number">${fmt(value,digits)}</span><small>${unit}</small></strong></div>`;
    $('plan-result').innerHTML=`<div class="notice ${bounded?'success':'danger'}"><strong>${bounded?'风险与杠杆两项未超限':'当前假设触及风险边界'}</strong><span>这是条件计算，仍不能认定为交易可执行。</span></div><div class="metric-grid">${metric('计划止损风险',q.risk_btc,'plan-risk-btc','BTC',10)}${metric('占假设权益',q.risk_pct,'plan-risk-pct','%',6)}${metric('本计划有效杠杆',q.effective_leverage,'plan-leverage','×',6)}</div><div class="key-value">${kv('假设新增后总开放风险',fmt(q.total_risk_pct,6)+'%')}${kv('单笔风险上限',fmt(l.single_risk_rate*100,2)+'%')}${kv('总开放风险上限',fmt(l.total_risk_rate*100,2)+'%')}${kv('风险与杠杆两项理论最大张数',fmt(l.theoretical_max_contracts,0)+' 张')}</div><p class="form-help">显示值近似，预算边界按原始十进制精确比较。理论上限不是推荐张数；本计划杠杆不包含已有仓位敞口，真实信号、保护资格与其他禁令仍需独立检查。</p><h3>止损不利成交：三种假设</h3><div class="table-wrap"><table><thead><tr><th>滑点</th><th>假设成交价</th><th>风险 BTC</th><th>权益占比</th></tr></thead><tbody>${result.scenarios.map(s=>`<tr><td>${fmt(s.slippage_bps,0)} bps</td><td>${price(s.fill_price)}</td><td>${fmt(s.risk_btc,10)}</td><td>${fmt(s.risk_pct,6)}%</td></tr>`).join('')}</tbody></table></div><p class="form-help">计算未计手续费与资金费；0 / 10 / 25 bps 只是止损不利成交假设，实际损失可能更大。</p>${result.target?`<div class="key-value">${kv('假设目标毛收益 BTC',fmt(result.target.reward_btc,10))}${kv('假设目标盈亏比',fmt(result.target.rr,3)+' R')}</div>`:'<p class="form-help">未填写目标价，不计算目标盈亏比。</p>'}<details><summary>公式与计算限制</summary><p class="mono">RiskBTC = contracts × contractSize × |1 / entry − 1 / stop|</p><ul>${result.limitations.map(text=>`<li>${esc(text)}</li>`).join('')}</ul><p><a href="https://www.binance.com/en/support/faq/detail/360036498511" target="_blank" rel="noopener noreferrer">Binance 币本位合约盈亏公式 ↗</a><br><a href="https://developers.binance.com/docs/derivatives/coin-margined-futures/market-data/rest-api/Exchange-Information" target="_blank" rel="noopener noreferrer">合约信息与面值字段说明 ↗</a><br>文档用于核对公式和字段，本页没有实时查询合约元数据。</p></details>`;
  }
  function loadPlan(inputs, title='', note='') {
    for(const key of formKeys)$(key).value=inputs[key] ?? '';
    $('draft-title').value=title;$('draft-note').value=note;calculatePlan();
  }
  function renderDrafts() {
    $('drafts-error').textContent='';
    try {
      if(!window.DaniuDrafts)throw new Error('本地草案模块未加载。');
      const drafts=window.DaniuDrafts.list();$('export-drafts').disabled=drafts.length===0;
      $('draft-list').innerHTML=drafts.length?drafts.map(d=>`<article class="draft-card"><div class="panel-heading"><h2>${esc(d.title)}</h2><span class="chip">SIMULATION</span></div><p class="draft-meta">${esc(time(d.createdAt))} · ${esc(d.sourceMode==='simulation'?'合成演示时的人工草案':d.sourceMode==='imported'?'导入快照时的人工草案':'独立人工假设')}</p><div class="key-value">${kv('方向 / 张数',esc(d.inputs.direction==='LONG'?'多头假设':'空头假设')+' / '+fmt(d.inputs.quantity,0)+' 张')}${kv('计划止损风险',fmt(d.calculation.quantity?.risk_btc,10)+' BTC')}${kv('入场 / 止损',price(d.inputs.entry_price)+' / '+price(d.inputs.stop_price))}</div><p class="draft-note">${esc(d.note || '未记录额外观察。')}</p><div class="draft-actions"><button class="button quiet" data-load-draft="${esc(d.id)}">继续推演</button><button class="button danger small" data-delete-draft="${esc(d.id)}">删除草案</button></div></article>`).join(''):'<div class="empty-state"><span aria-hidden="true">▱</span><h2>给下一次复核留下线索</h2><p>在计划沙盘填写假设、计算并保存后，草案会出现在这里。</p><button class="button primary" data-go="planner">创建第一份草案</button></div>';
    } catch(error){$('drafts-error').textContent=error.message;$('draft-list').innerHTML='';$('export-drafts').disabled=true;}
  }
  function renderResearch() {
    const base='https://github.com/a215688925-commits/daniu-btc-research/blob/main/';
    const entries=[
      {label:'资格未完成',name:'现货结构回踩 · 四组探索',description:'2022 子窗口的一次开发结果。主动策略本身亏损，少跌主要来自现金暴露；不能证明牛市参与或生产优势。',limit:'同一 22 笔已平仓交易不是 44 个独立样本；2023 与 2024–2025 收益未开放。',path:'research/structure_pullback/FROZEN_PARAMETERS.json',link:'查看冻结与来源'},
      {label:'失败与封存',name:'旧 4h 候选',description:'保留原冻结结论与失败结果。封存意味着停止该次评估，不因结果不理想而重新挑选窗口。',limit:'不恢复旧一次运行，不把历史模拟结果描述为实盘表现。',path:'docs/research-limits.md',link:'查看原始结论'},
      {label:'待进一步验证',name:'分段 reset · 研究原型',description:'用于讨论数据缺口下的公平重放。完整四账本重放尚未完成，不能给出策略准入。',limit:'持仓缺口仍为 NOT_ADJUDICABLE，不假定止损或恢复成交。',path:'docs/segmented-reset-v1.md',link:'查看协议与限制'},
      {label:'研究进展不等于准入',name:'V5 / Phase 2 方向研究',description:'检查点代表研究进度。费用前参考收益和方向准确率不能替代净利润、真实执行成本或风险验证。',limit:'每个期限有自己的成熟样本；等待状态与重叠网格不能当作独立成交。',path:'docs/WORKBENCH_PRODUCT_20261027.md',link:'查看接手与验收边界'}
    ];
    $('research-grid').innerHTML=entries.map(e=>`<article class="research-card"><span class="research-label">${esc(e.label)}</span><h2>${esc(e.name)}</h2><p>${esc(e.description)}</p><div class="notice warning">${esc(e.limit)}</div><a class="button quiet" href="${base+e.path}" target="_blank" rel="noopener noreferrer">${esc(e.link)} ↗</a><small class="mono">研究资料</small></article>`).join('');
  }
  document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>navigate(button.dataset.view)));
  document.addEventListener('click',event=>{
    const go=event.target.closest('[data-go]');if(go)navigate(go.dataset.go);
    const load=event.target.closest('[data-load-draft]'),remove=event.target.closest('[data-delete-draft]');
    if(load || remove)try {
      if(load){const draft=window.DaniuDrafts.list().find(d=>d.id===load.dataset.loadDraft);if(!draft)throw new Error('草案已不存在。');loadPlan(draft.inputs,draft.title,draft.note);navigate('planner');toast('已载入人工假设，请重新核对当前条件。');}
      else{window.DaniuDrafts.remove(remove.dataset.deleteDraft);renderDrafts();toast('本地草案已删除。');}
    }catch(error){$('drafts-error').textContent=error.message;}
  });
  window.addEventListener('hashchange',()=>navigate(location.hash.slice(1),false));
  $('load-demo').addEventListener('click',()=>{importSequence++;loadSnapshot(syntheticFixture($('scenario-select').value),'simulation');toast('已载入合成演示；所有数字均为虚构示例。');});
  $('scenario-select').addEventListener('change',()=>{if(sourceMode==='simulation'){importSequence++;loadSnapshot(syntheticFixture($('scenario-select').value),'simulation');}});
  $('clear-data').addEventListener('click',()=>{importSequence++;snapshot=null;receivedAt=null;sourceMode='disconnected';$('import-error').classList.add('hidden');renderData();toast('已清除载入数据，工作台恢复未接入。');});
  $('snapshot-file').addEventListener('change',async event=>{
    const file=event.target.files?.[0];if(!file)return;
    const epoch=++importSequence;
    try {
      if(file.size>500*1024)throw new Error('文件超过 500 KB，请导入较小的 JSON 快照。');
      const value=JSON.parse(await file.text());
      if(epoch!==importSequence)return;
      if(!value || typeof value!=='object' || Array.isArray(value) || value.evidence?.schema_version!==window.DaniuEvidence.SCHEMA_VERSION)throw new Error('快照格式不支持：需要 dashboard-evidence/v1-candidate 来源说明。');
      window.DaniuEvidence.projectDashboard(value,Date.now(),Date.now());
      loadSnapshot(value,'imported');toast('已在本页载入快照；来源未经验证，不代表实时状态。');
    }catch(error){if(epoch!==importSequence)return;$('import-error').textContent='导入未完成：'+(error instanceof SyntaxError?'文件不是有效 JSON。':error.message);$('import-error').classList.remove('hidden');}
    finally{event.target.value='';}
  });
  $('planner-form').addEventListener('submit',event=>{event.preventDefault();calculatePlan();});
  $('planner-form').addEventListener('input',invalidatePlan);
  $('planner-form').addEventListener('change',invalidatePlan);
  $('load-plan-example').addEventListener('click',()=>{loadPlan({symbol:'BTCUSD_PERP',direction:'LONG',stage:'LIVE_VALIDATION',regime:'BULL_REGIME_CANDIDATE',quantity:3,contract_size_usd:100,equity_btc:1.25,entry_price:40000,stop_price:38000,current_open_risk_btc:0,target_price:44000});toast('已载入固定虚构假设，未读取任何账户或市场数据。');});
  $('use-observation').addEventListener('click',()=>{
    if(!observation)return;
    if(!$('draft-title').value)$('draft-title').value=('观察复核 · '+observation.id).slice(0,80);
    const context=`待人工复核的观察：${observation.id}\n原记录时间：${time(observation.at)}\n来源：${observation.source}\n载入方式：${sourceMode==='simulation'?'SIMULATION 合成演示':'手工导入，来源未验证'}\n来源时效：${statusName[observation.status] || '待确认'}\n原记录状态：${observation.recordStatus}\n仅保留追溯线索，不表示当前交易机会或交易许可。`;
    $('draft-note').value=[$('draft-note').value,context].filter(Boolean).join('\n\n');
    navigate('planner');toast('观察线索已写入草案备注；计划数量、价格和权益未自动填写。');
  });
  $('save-draft').addEventListener('click',()=>{
    try{if(!lastCalculation?.ok)throw new Error('请先完成有效计算。');const inputs=readPlan(),current=window.DaniuPlanner.calculate(inputs);if(!current.ok)throw new Error('当前假设无法计算，请重新核对输入。');window.DaniuDrafts.save({title:$('draft-title').value,note:$('draft-note').value,inputs,calculation:current,sourceMode});lastCalculation=current;$('draft-save-status').textContent='已保存在此浏览器，可到本地草案继续推演或导出。';toast('本地模拟草案已保存。');}
    catch(error){$('draft-save-status').textContent=error.message;}
  });
  $('export-drafts').addEventListener('click',()=>{
    try{const json=window.DaniuDrafts.exportAll(),url=URL.createObjectURL(new Blob([json],{type:'application/json'})),anchor=document.createElement('a');anchor.href=url;anchor.download='daniu-simulation-drafts-'+new Date().toISOString().slice(0,10)+'.json';document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('本地草案 JSON 已导出。');}catch(error){$('drafts-error').textContent=error.message;}
  });
  renderResearch();renderDrafts();renderData();navigate(location.hash.slice(1) || 'overview',false);
  setInterval(()=>{if(snapshot && document.visibilityState!=='hidden')renderData();},5000);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible' && snapshot)renderData();});
})();
