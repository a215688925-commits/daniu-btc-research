// Isolated request lifecycle regression tests. All requests and clocks are simulated.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('frontend/dashboard/static/app.js', 'utf8');
let checks = 0;
function check(value, message) { checks++; assert.ok(value, message); }
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
const response = data => ({status:200, ok:true, json:async () => data});

function harness() {
  let now=0, nextTimer=0;
  const timers=new Map(), nodes={}, events={}, documentEvents={}, requests=[], renders=[];
  const schedule = (fn, delay, interval=false) => {
    const id=++nextTimer; timers.set(id,{fn,at:now+delay,delay,interval}); return id;
  };
  const node = id => nodes[id] ||= {
    innerHTML:'', textContent:'', className:'', disabled:false, value:'', listeners:{},
    addEventListener(name, fn) { this.listeners[name]=fn; },
    setAttribute(){}, removeAttribute(){},
    classList:{values:new Set(), add(x){this.values.add(x);}, remove(x){this.values.delete(x);},
      contains(x){return this.values.has(x);}, toggle(x,on){on?this.add(x):this.remove(x);}}
  };
  const context={module:{exports:{}},console,AbortController,performance:{now:()=>now},
    setTimeout:(fn,ms)=>schedule(fn,ms),clearTimeout:id=>timers.delete(id),
    setInterval:(fn,ms)=>schedule(fn,ms,true),clearInterval:id=>timers.delete(id),
    navigator:{onLine:true}, window:{scrollTo(){},addEventListener:(name,fn)=>events[name]=fn},
    fetch:(url,options)=>{const result=deferred();requests.push({url,options,...result});return result.promise;}};
  vm.runInNewContext(source,context);
  context.document={visibilityState:'visible',getElementById:node,querySelectorAll:()=>[],addEventListener:(name,fn)=>documentEvents[name]=fn};
  context.renderSnapshot=(data,receivedAt)=>renders.push({data,receivedAt});
  let clears=0; context.clearSnapshot=()=>{clears++;};
  const run=code=>vm.runInNewContext(code,context);
  async function tick(ms) {
    const target=now+ms;
    while (true) {
      const next=[...timers.entries()].filter(([,t])=>t.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];
      if (!next) break;
      const [id,t]=next;now=t.at;
      if(t.interval)t.at+=t.delay;else timers.delete(id);
      t.fn();await flush();
    }
    now=target;await flush();
  }
  return {context,node,events,documentEvents,requests,renders,run,tick,timers,clearCount:()=>clears};
}

async function main() {
  const t=harness();
  await t.run('refresh()');
  check(t.requests.length===0,'inactive session never fetches dashboard');
  t.run('setupPwa(); showDashboard()');
  check(t.requests.length===1,'initial active session reads once');
  check(t.requests[0].url==='/api/dashboard' && t.requests[0].options.credentials==='same-origin','original same-origin dashboard route retained');
  check(t.requests[0].options.signal instanceof AbortSignal,'fetch receives abort signal');
  await t.run('refresh()');
  check(t.requests.length===1,'in-flight request excludes overlap');
  t.requests[0].resolve(response({id:'first'}));await flush();
  check(t.renders.length===1 && !t.node('refresh').disabled,'successful read renders and releases button');
  await t.run('refresh()');t.events.online();
  t.context.document.visibilityState='hidden';t.context.document.visibilityState='visible';
  t.documentEvents.visibilitychange?.();
  check(t.requests.length===1,'manual, online and visibility events cannot bypass page request budget');
  await t.tick(59999);await t.run('refresh()');
  check(t.requests.length===1,'manual refresh respects full 60 second interval');
  await t.tick(1);
  check(t.requests.length===2,'scheduled read occurs at 60 seconds');
  await t.tick(12000);
  check(t.requests[1].options.signal.aborted,'hanging network request is aborted at timeout');
  check(!t.node('refresh').disabled,'timeout releases refresh lock');
  check(t.node('dashboard').classList.contains('stale-view'),'timeout marks current state unavailable');
  for(const id of ['tradePosition','riskDetail','decisionStatus','decisionDetail','review','marketTable','regime','v5Detail','shadowDetail','healthGrid','events','safety','dataEvidence']) {
    check(t.node(id).innerHTML.includes('未确认'),`timeout clears stale detail ${id}`);
  }
  await t.run('refresh()');t.events.online();
  check(t.requests.length===2,'timeout and reconnect do not trigger immediate retry');
  await t.tick(48000);
  check(t.requests.length===3,'polling recovers on next budgeted interval');
  t.requests[2].resolve(response({id:'recovered'}));await flush();
  check(t.renders.at(-1).data.id==='recovered','next successful batch can render');

  const body=harness();body.run('showDashboard()');
  body.requests[0].resolve({status:200,ok:true,json:()=>new Promise(()=>{})});await flush();await body.tick(12000);
  check(body.requests[0].options.signal.aborted && !body.node('refresh').disabled,'timeout includes stalled JSON body');

  for(const late of ['success','401','network']) {
    const race=harness();race.run('showDashboard()');const old=race.requests[0];
    race.run('showLogin(); showDashboard()');
    check(old.options.signal.aborted,`${late}: logout aborts prior request`);
    check(race.requests.length===2,`${late}: new login can read while old request settles`);
    if(late==='success')old.resolve(response({id:'old'}));
    else if(late==='401')old.resolve({status:401,ok:false,json:async()=>({})});
    else old.reject(new Error('late network failure'));
    await flush();
    check(race.renders.length===0,`${late}: invalidated response does not render`);
    check(race.node('refresh').disabled,`${late}: old finally cannot unlock newer in-flight read`);
    check(!race.node('dashboard').classList.contains('hidden'),`${late}: old auth/network result cannot hide new session`);
    race.requests[1].resolve(response({id:'new'}));await flush();
    check(race.renders.length===1 && race.renders[0].data.id==='new',`${late}: new session renders its own response only`);
  }

  const session=harness();session.run('showDashboard()');
  session.requests[0].resolve(response({id:'old-session'}));await flush();
  for(const id of ['accountSummary','accountTimes','tradePosition','riskDetail','decisionStatus','decisionDetail','review','marketTable','regime','v5Detail','shadowDetail','shadowV1Archive','healthGrid','events','safety','dataEvidence'])session.node(id).innerHTML='OLD_PRIVATE_SNAPSHOT';
  session.node('positionMain').textContent='OLD_POSITION';session.node('price').textContent='$50000';
  session.run('showLogin(); showDashboard()');
  for(const id of ['accountSummary','accountTimes','tradePosition','riskDetail','decisionStatus','decisionDetail','review','marketTable','regime','v5Detail','shadowDetail','shadowV1Archive','healthGrid','events','safety','dataEvidence'])check(!session.node(id).innerHTML.includes('OLD_PRIVATE_SNAPSHOT') && session.node(id).innerHTML.includes('当前会话'),`new session clears prior DOM ${id}`);
  check(session.node('positionMain').textContent==='数据待确认' && session.node('price').textContent==='—','new session hides previous summary and quote before initial read');
  check(session.node('simulationBanner').classList.contains('hidden'),'new session clears old simulation marker until its own payload arrives');

  const hidden=harness();hidden.run('showDashboard()');hidden.requests[0].resolve(response({id:'ok'}));await flush();
  hidden.context.document.visibilityState='hidden';await hidden.tick(60000);
  check(hidden.requests.length===1,'hidden document skips scheduled read');
  hidden.context.document.visibilityState='visible';hidden.documentEvents.visibilitychange?.();await flush();
  check(hidden.requests.length===1,'restoring visibility does not fetch immediately');
  await hidden.tick(60000);check(hidden.requests.length===2,'visible document resumes at scheduled batch');
  hidden.run('showLogin()');await flush();await hidden.tick(180000);
  check(hidden.requests.length===2 && hidden.clearCount()>=2,'logout clears snapshot and stops future polling');

  const auth=harness();auth.run('boot()');
  check(auth.requests[0].url==='/api/session','boot retains original session endpoint');
  auth.node('username').value='fixture';auth.node('password').value='fixture';
  const login=auth.node('loginForm').listeners.submit({preventDefault(){}});
  check(auth.requests[1].url==='/api/login' && auth.requests[1].options.method==='POST','login retains original endpoint and method');
  auth.requests[1].resolve(response({ok:true}));await login;await flush();
  check(auth.requests[2].url==='/api/dashboard','successful login starts current dashboard session');
  auth.requests[0].resolve(response({authenticated:false}));await flush();
  check(!auth.node('dashboard').classList.contains('hidden'),'late startup session response cannot undo successful login');
  auth.requests[2].resolve(response({id:'logged-in'}));await flush();
  const notification=auth.node('testNotify').listeners.click();
  check(auth.requests[3].url==='/api/notification/test','notification route unchanged, request simulated');
  auth.run('showLogin(); showDashboard()');
  auth.requests[3].resolve({status:401,ok:false,json:async()=>({})});await notification;await flush();
  check(!auth.node('dashboard').classList.contains('hidden'),'old notification AUTH response cannot log out new session');

  const invalid=harness();invalid.run('showDashboard()');
  invalid.requests[0].resolve({status:503,ok:false,json:async()=>({})});await flush();
  check(invalid.renders.length===0 && invalid.node('dataError').textContent.includes('下一批'),'HTTP errors fail closed without immediate retry wording');
  await invalid.tick(60000);
  invalid.requests[1].resolve({status:200,ok:true,json:async()=>{throw new Error('bad JSON');}});await flush();
  check(invalid.renders.length===0 && !invalid.node('refresh').disabled,'invalid JSON fails closed and releases lock');
  await invalid.tick(60000);invalid.requests[2].resolve({status:401,ok:false,json:async()=>({})});await flush();
  check(invalid.node('dashboard').classList.contains('hidden'),'current-session AUTH returns to login');
  check(invalid.requests.every(r=>r.url==='/api/dashboard'),'lifecycle tests introduce no new endpoint');
  console.log(`PASS ${checks} request lifecycle assertions; simulated fetch/time only, no account/API/backend calls.`);
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
