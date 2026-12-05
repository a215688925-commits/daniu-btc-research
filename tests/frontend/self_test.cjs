const baseAssert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
let assertionCount=0;
const assert=new Proxy(baseAssert,{get:(target,key)=>typeof target[key]==='function'?(...args)=>{assertionCount++;return target[key](...args);}:target[key]});
const x=require('../../frontend/dashboard/static/app.js');
const DaniuEvidence=require('../../frontend/dashboard/static/evidence.js');
const known={system:{binance:'PASS'},account:{assets:[{asset:'BTC',walletBalance:'0.05',marginBalance:'0.051'}]},market:{price:'50000'},open_order_count:0};
assert.equal(x.accountDisplay(known).btc,.05);assert.equal(x.accountDisplay(known).estimated,2550);assert.equal(x.accountDisplay(known).orders,0);
assert.equal(x.accountDisplay({...known,system:{binance:'FAIL'}}).btc,null);assert.equal(x.accountDisplay({...known,system:{binance:'FAIL'}}).orders,null);
assert.equal(x.accountDisplay({...known,account:{totalWalletBalance:2600}}).btc,null);
assert.equal(x.accountDisplay({...known,account:{assets:[{asset:'ETH',walletBalance:20,marginBalance:20}]}}).estimated,null);
assert.equal(x.accountDisplay({...known,market:{price:null}}).estimated,null);
assert.equal(x.accountDisplay(known).accountAt,null);assert.equal(x.accountDisplay(known).ordersAt,null);
for(const bad of [' ','\t',[],[1],{},false,null,'NaN',Infinity]) {
 for(const field of ['walletBalance','marginBalance']) {
  const d={...known,account:{assets:[{...known.account.assets[0],[field]:bad}]}};
  assert.equal(x.accountDisplay(d)[field==='walletBalance'?'btc':'equity'],null);
 }
}
assert.equal(x.accountDisplay({...known,account:{assets:[known.account.assets[0],known.account.assets[0]]}}).btc,null);
assert.equal(x.accountDisplay({...known,account:{asset:'BTC',walletBalance:'0.05',marginBalance:'0.051'}}).estimated,2550);
assert.equal(x.accountDisplay({...known,account:{asset:'ETH',walletBalance:'0.05',marginBalance:'0.051'}}).estimated,null);
assert.equal(x.accountDisplay({...known,account:{asset:'BTC',walletBalance:'0.06',marginBalance:'0.051',assets:known.account.assets}}).btc,null);
assert.equal(x.accountDisplay({...known,account:{asset:'BTC',walletBalance:'0.05',marginBalance:'0.051',assets:{}}}).btc,null);
assert.equal(x.accountDisplay({...known,account:{asset:'BTC',walletBalance:'0.05',marginBalance:'0.051',assets:null}}).btc,null);
assert.equal(x.accountDisplay({...known,account:{asset:'BTC',walletBalance:'0.05',marginBalance:'0.051',assets:true}}).btc,null);
assert.equal(x.accountDisplay({...known,account:{asset:'BTC',walletBalance:'0.05',marginBalance:'0.051',assets:'bad'}}).btc,null);
assert.equal(x.accountDisplay({...known,account:{assets:[{asset:'BTC',walletBalance:'1',marginBalance:'1e308'}]}}).estimated,null);
assert.ok(x.date('2026-10-02T15:00:00Z').includes('23:00:00'));assert.ok(x.date('2026-10-02T15:00:00Z').includes('北京时间'));
assert.equal(x.date('bad'),'时间未确认');
assert.ok(x.positionView({...known,position:null}).copy.includes('现货BTC'));assert.ok(x.positionView({...known,position:null}).title.includes('该合约'));
const sw=fs.readFileSync(__dirname+'/../../frontend/dashboard/static/sw.js','utf8'),html=fs.readFileSync(__dirname+'/../../frontend/dashboard/static/index.html','utf8'),js=fs.readFileSync(__dirname+'/../../frontend/dashboard/static/app.js','utf8');
for(const asset of ['app.js','evidence.js','style.css']) {
 assert.ok(sw.includes(asset+'?v=evidence-20261027'));
 assert.ok(html.includes(asset+'?v=evidence-20261027'));
}
assert.ok(js.includes('历史静态结果'));assert.ok(js.includes('2026-10-02 23:05:23'));assert.ok(js.includes('至2023-01-01 00:00前'));
assert.ok(html.indexOf('id="accountSummary"')>html.indexOf('id="priority"'));
assert.ok(html.indexOf('id="accountSummary"')>html.indexOf('id="systemCard"'));
const css=fs.readFileSync(__dirname+'/../../frontend/dashboard/static/style.css');
assert.ok(css.length<40000);assert.ok(!/base64/i.test(css.toString('utf8')));
const handlers={},requests=[],cache=[];
vm.runInNewContext(sw,{URL,self:{location:{origin:'https://preview.invalid'},addEventListener:(k,v)=>handlers[k]=v},fetch:r=>{requests.push(r.url);return Promise.resolve({})},caches:{match:r=>{cache.push(r.url);return Promise.resolve(null)}}});
for(const route of ['/api/dashboard','/api/session','/health'])handlers.fetch({request:{method:'GET',url:'https://preview.invalid'+route},respondWith:()=>{}});
assert.equal(requests.length,3);assert.equal(cache.length,0);
assert.ok(js.includes('仅2022子窗口'));assert.ok(js.includes('P2中途方向走对不等于24h'));assert.ok(js.includes('主动本身亏60.98U'));assert.ok(!x.esc('<img onerror=x>').includes('<img'));
const nodes={},context={module:{exports:{}},console,DaniuEvidence,clearInterval(){}};
vm.runInNewContext(js,context);context.document={getElementById:id=>nodes[id]??=( {classList:{add(){},remove(){}},textContent:'',innerHTML:'OLD_SNAPSHOT'})};
vm.runInNewContext('unavailable()',context);
assert.ok(nodes.accountSummary.innerHTML.includes('本次读取失败'));assert.ok(!nodes.accountSummary.innerHTML.includes('OLD_SNAPSHOT'));
assert.ok(nodes.accountTimes.innerHTML.includes('无有效账户获取时间'));
for(const id of ['tradePosition','riskDetail','decisionStatus','decisionDetail','review','marketTable','regime','v5Detail','shadowDetail','healthGrid','events','safety','dataEvidence']) {
 assert.ok(nodes[id].innerHTML.includes('本次读取失败'));
 assert.ok(!nodes[id].innerHTML.includes('OLD_SNAPSHOT'));
}
// Synthetic invalid contract inputs must never become a known position.
for(const position of [
  {symbol:'ETHUSD_PERP',positionAmt:'0'},
  {positionSide:'LONG',positionAmt:'-2'},
  {positionSide:'SHORT',positionAmt:'2'},
  {positionSide:'LONG',positionAmt:'0.5'},
  {positionAmt:'9007199254740993'},
  {positionAmt:'1e-999'},
]) assert.equal(x.positionView({...known,position}).known,false);
assert.equal(x.riskView({...known,position:{positionAmt:'2'},risk_state:'UNKNOWN',protective_stop:{required:true,locked:true,stop_price:50000}}).title,'保护待确认');
assert.notEqual(x.systemView({system:{binance:'PASS',journal:'PASS',v5_collector:'PASS',v5_audit:'PASS',v5_evaluator:'PASS',notification:'CONFIGURED',shadow_observer:'PASS',phase2_shadow:'PASS'},safety:{automatic_trading:false,order_endpoints:false},v5:{freshness:{}},phase2_shadow:{freshness:{}}}).tone,'good');
fs.writeFileSync(__dirname+'/../../artifacts/frontend-self-test.json',JSON.stringify({assertion_count:assertionCount,status:'PASS',scope:'ISOLATED_FRONTEND_ONLY',live_account_calls:0,deployed:false},null,2));
console.log('PASS '+assertionCount+' assertions: explicit BTC units, unknown failures, scoped positions, Beijing time, static research as-of, risk-first DOM, network-only API worker. No live API called.');
