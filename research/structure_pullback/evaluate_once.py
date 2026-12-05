"""Exactly one frozen four-book development evaluation; exclusive run guard."""
import bisect,csv,datetime as dt,hashlib,json,math,statistics
from dataclasses import asdict,is_dataclass
from decimal import Decimal as D
from pathlib import Path
from causal_interfaces import BAR_MS,MINUTE_MS,advance_exit_reference,close_exit,equal_volatility_diagnostic
from spot_source_audit import load_sources,aggregate_complete_bars,price
from signal_stream import build_events
from spot_ledger import Book

ROOT=Path(__file__).resolve().parent
CODE_FILES=['causal_interfaces.py','spot_source_audit.py','signal_stream.py','spot_ledger.py','evaluate_once.py','independent_audit.py','test_causal_interfaces.py','test_spot_evaluation.py']

def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def utc(t):return dt.datetime.fromtimestamp(t/1000,dt.timezone.utc).isoformat()
def serial(x):
    if isinstance(x,D):return str(x)
    if is_dataclass(x):return {k:serial(v) for k,v in asdict(x).items()}
    if isinstance(x,dict):return {k:serial(v) for k,v in x.items()}
    if isinstance(x,(tuple,list)):return [serial(v) for v in x]
    return x
def write_json(path,value):
    with path.open('x',encoding='utf-8') as f:json.dump(serial(value),f,indent=2,ensure_ascii=False)
def write_ndjson(path,values):
    with path.open('x',encoding='utf-8') as f:
        for row in values:f.write(json.dumps(serial(row),ensure_ascii=False)+'\n')

def deliver(event,books,pending,start):
    result=event['result'];bar=event['bar']
    for b in books:
        if b.position:
            for p in event['pivots']:
                if p.available_ms>b.position.entry_ms:
                    b.position.exit_reference=advance_exit_reference('LONG',b.position.exit_reference,p,event['available_ms'])
            if close_exit('LONG',bar.close,b.position.exit_reference) and b.exit_due is None:
                b.exit_due={'signal_close_ms':bar.close_ms,'available_ms':bar.available_ms,'due_ms':bar.available_ms+16*MINUTE_MS,'expires_ms':bar.available_ms+60*MINUTE_MS,'reference':b.position.exit_reference}
        if result['status']=='SIMULATED_INTENT' and result['due_ms']>=start and b.name in ('all_active','hybrid_50_50'):
            if b.position or b.exit_due:
                b.gates.append({'time_ms':event['available_ms'],'signal_close_ms':result['signal_close_ms'],'key':result['key'],'status':'BLOCK_HELD_AT_DELIVERY'})
            else:
                if b.name in pending:raise AssertionError('Overlapping entry intent')
                pending[b.name]=result

def run():
    freeze=json.loads((ROOT/'CODE_FREEZE_20261002.json').read_text(encoding='utf-8'))
    for name,digest in freeze['code_sha256'].items():
        if sha(ROOT/name)!=digest:raise ValueError('Frozen code changed: '+name)
    for name,digest in freeze['input_sha256'].items():
        if sha(ROOT/name)!=digest:raise ValueError('Frozen input changed: '+name)
    tests=json.loads((ROOT/'BOUNDARY_TEST_RECEIPT_20261002.json').read_text())
    if not tests['success']:raise ValueError('Tests not passed')
    write_json(ROOT/'RUN_STARTED_20261002.json',{'started_utc':dt.datetime.now(dt.timezone.utc).isoformat(),'code_freeze_sha256':sha(ROOT/'CODE_FREEZE_20261002.json'),'authorized_run_number':1,'portfolios':4,'parameter_searches':0,'performance_years':[2022],'production':False})
    audit,data=load_sources(ROOT);saved=json.loads((ROOT/'SPOT_SOURCE_AUDIT_20261002.json').read_text())
    if audit['window']!=saved['window'] or audit['months']!=saved['months']:raise ValueError('Source/window changed')
    w=audit['window'];start=w['start_ms'];end=w['end_exclusive_ms'];bars=aggregate_complete_bars(data,w)
    events,pivots,ambiguous=build_events(bars)
    write_ndjson(ROOT/'COMMON_SIGNAL_TRACE_20261002.ndjson',events)
    books=[Book('full_btc',0,2600,0),Book('all_active',2600,0,0),Book('hybrid_50_50',1300,1300,0),Book('static_50_50',0,1300,1300)]
    first=bisect.bisect_left(data['time'],start);last=bisect.bisect_left(data['time'],end)
    if data['time'][first]!=start:raise ValueError('Missing common entry quote')
    first_open=price(data['open'][first]);pending={};cursor=0
    for b in books:b.initialize_core(first_open,start)
    stats={b.name:{'peak':D(2600),'peak_time':start,'max_dd':D(0),'dd_peak_ms':start,'dd_trough_ms':start,'exposure_sum':D(0),'active_exposure_sum':D(0),'close_position_minutes':0,'fullminute_position_minutes':0,'possible_position_minutes':0,'daily':[],'last_daily_equity':D(2600)} for b in books}
    count=0
    for i in range(first,last):
        t=data['time'][i]
        if t!=start+count*MINUTE_MS:raise ValueError('Gap in frozen common run')
        while cursor<len(events) and events[cursor]['available_ms']<=t:
            deliver(events[cursor],books,pending,start);cursor+=1
        o,h,l,c=(price(data[f][i]) for f in ('open','high','low','close'))
        for b in books:
            before=bool(b.position)
            # At-open gap/structure exits happen before entries. Later minute
            # extrema are read only after the entry/open-exit decisions.
            opening_exit=b.process_exit(t,o,o,o)
            intent=pending.get(b.name)
            if intent is not None and t>=intent['due_ms']:
                b.enter(intent,o,t);del pending[b.name]
            after_open=bool(b.position)
            intraminute_exit=b.process_exit(t,o,h,l)
            s=stats[b.name];eq=b.equity(c);exposure=b.btc_notional(c)/eq
            s['exposure_sum']+=exposure
            s['active_exposure_sum']+=(b.position.quantity*c/eq if b.position else D(0))
            s['close_position_minutes']+=bool(b.position)
            # Entry at open is known; an intraminute stop time is only bounded.
            s['fullminute_position_minutes']+=bool(after_open and intraminute_exit is None)
            s['possible_position_minutes']+=bool(after_open or (before and opening_exit is None))
            if eq>s['peak']:s['peak']=eq;s['peak_time']=t
            dd=1-eq/s['peak']
            if dd>s['max_dd']:s['max_dd']=dd;s['dd_peak_ms']=s['peak_time'];s['dd_trough_ms']=t
            if (t+MINUTE_MS)%86400000==0 or i==last-1:
                daily={'end_ms':t+MINUTE_MS,'equity':eq,'return':eq/s['last_daily_equity']-1,'cash_active':b.cash,'cash_core':b.core_cash,'cash_idle':b.idle_cash,'core_btc':b.core_qty,'active_btc':b.position.quantity if b.position else D(0),'close_price':c}
                s['daily'].append(daily);s['last_daily_equity']=eq
        count+=1
        if count%100000==0:print(json.dumps({'processed_minutes':count,'total_minutes':last-first}),flush=True)
    mark=price(data['close'][last-1]);summary={};full=books[0].equity(mark)
    full_daily=[x['return'] for x in stats['full_btc']['daily']]
    static_daily=[x['return'] for x in stats['static_50_50']['daily']]
    for b in books:
        s=stats[b.name];eq=b.equity(mark);net=eq-2600;core_mtm=b.core_qty*mark-b.core_cost
        unrl=b.unrealized(mark);attributed=core_mtm+b.realized+unrl
        if abs(attributed-net)>D('0.00000000000000000001'):raise AssertionError('Attribution fails')
        closed=b.closed;wins=[x['net_pnl'] for x in closed if x['net_pnl']>0];losses=[x['net_pnl'] for x in closed if x['net_pnl']<0]
        daily=[x['return'] for x in s['daily']];diag=equal_volatility_diagnostic(daily,static_daily)
        if diag['status']=='EX_POST_STATISTICAL_ONLY':
            scale=diag['scale'];scaled=[float(x)*scale for x in daily];curve=1.;peak=1.;dd=0.
            for r in scaled:curve*=1+r;peak=max(peak,curve);dd=max(dd,1-curve/peak)
            diag.update(scaled_daily_compound_return=curve-1,scaled_daily_max_drawdown=dd,actual_executable_portfolio=False)
        positive=list(zip(daily,full_daily));positive=[(a,f) for a,f in positive if f>0]
        upside=float(sum((a for a,f in positive),D(0))/sum((f for a,f in positive),D(0))) if positive else None
        years={}
        # No reset/top-up at a year boundary; year changes use prior MTM.
        baseline=D(2600)
        for year in sorted(set(dt.datetime.fromtimestamp(x['end_ms']/1000-.001,dt.timezone.utc).year for x in s['daily'])):
            subset=[x for x in s['daily'] if dt.datetime.fromtimestamp(x['end_ms']/1000-.001,dt.timezone.utc).year==year]
            ystart=int(dt.datetime(year,1,1,tzinfo=dt.timezone.utc).timestamp()*1000);yend_expected=int(dt.datetime(year+1,1,1,tzinfo=dt.timezone.utc).timestamp()*1000)
            yend=subset[-1]['equity'];years[str(year)]={'start_equity':baseline,'end_equity':yend,'net_pnl':yend-baseline,'net_return':yend/baseline-1,'partial_year':start>ystart or end<yend_expected};baseline=yend
        rs=[x['net_R'] for x in closed];streak=maxstreak=0
        for x in closed:streak=streak+1 if x['net_pnl']<0 else 0;maxstreak=max(maxstreak,streak)
        returns_float=[float(x) for x in daily];vol=statistics.stdev(returns_float) if len(daily)>1 else 0
        summary[b.name]={'initial_usdt':2600,'terminal_equity':eq,'net_pnl':net,'net_return':net/D(2600),'cagr':float((eq/D(2600))**(D('365.25')/ (D(end-start)/D(86400000)))-1),'max_drawdown_1m_close':s['max_dd'],'dd_peak_ms':s['dd_peak_ms'],'dd_trough_ms':s['dd_trough_ms'],'entries':b.entries,'closed_trades':len(closed),'open_positions':int(b.position is not None),'active_realized_net_pnl':b.realized,'active_open_net_unrealized_pnl':unrl,'core_mtm_after_initial_fee':core_mtm,'core_btc':b.core_qty,'active_btc':b.position.quantity if b.position else D(0),'cash_active':b.cash,'cash_core':b.core_cash,'cash_idle':b.idle_cash,'attribution_check_difference':net-attributed,'fees_quote_equivalent':b.fees,'turnover_usdt':b.turnover,'turnover_initial_equity_multiple':b.turnover/D(2600),'slippage_cost':b.slippage_cost,'mean_close_btc_exposure':s['exposure_sum']/count,'mean_close_active_exposure_of_total':s['active_exposure_sum']/count,'active_time_exposure_lower':D(s['fullminute_position_minutes'])/count,'active_time_exposure_upper':D(s['possible_position_minutes'])/count,'upside_daily_capture_ratio':upside,'positive_btc_days':len(positive),'terminal_equity_gap_vs_full_btc':eq-full,'win_rate':D(len(wins))/len(closed) if closed else None,'mean_net_R':sum(rs,D(0))/len(rs) if rs else None,'profit_factor':sum(wins,D(0))/-sum(losses,D(0)) if losses else None,'worst_losing_streak':maxstreak,'average_closed_holding_minutes':sum((D(x['exit_ms']-x['entry_ms'])/MINUTE_MS for x in closed),D(0))/len(closed) if closed else None,'daily_sharpe_zero_cash_rate':statistics.mean(returns_float)/vol*math.sqrt(365.25) if vol else None,'yearly':years,'equal_volatility_diagnostic':diag,'gate_counts':{k:sum(x['status']==k for x in b.gates) for k in sorted(set(x['status'] for x in b.gates))}}
        write_ndjson(ROOT/(b.name+'_TRANSACTIONS.ndjson'),b.transactions);write_ndjson(ROOT/(b.name+'_CLOSED_TRADES.ndjson'),b.closed);write_ndjson(ROOT/(b.name+'_GATES.ndjson'),b.gates);write_ndjson(ROOT/(b.name+'_DAILY_EQUITY.ndjson'),s['daily'])
        if b.position:write_json(ROOT/(b.name+'_OPEN_POSITION.json'),b.position)
    delivered=[x for x in events if start-16*MINUTE_MS<=x['available_ms']<end]
    statuses={k:sum(x['result']['status']==k for x in delivered) for k in sorted(set(x['result']['status'] for x in delivered))}
    result={'completed_utc':dt.datetime.now(dt.timezone.utc).isoformat(),'status':'ONE_FROZEN_DEVELOPMENT_EVALUATION_COMPLETE','symbol':'BTCUSDT','market':'SPOT','initial_usdt':2600,'start_utc':utc(start),'end_exclusive_utc':utc(end),'warmup_start_utc':utc(w['warmup_start_ms']),'warmup_4h_bars':180,'evaluated_minutes':count,'common_window':w,'signal_status_counts':statuses,'raw_confirmed_pivots':len(pivots),'ambiguous_pivots_dropped':len(ambiguous),'last_mark_price':mark,'portfolios':summary,'formal_eligible':False,'historical_rules_verified':False,'fee_asset_model':'USDT-equivalent quote fee; actual base/quote asset and historical promotions not verified','usdt_usd':1,'idle_yield':0,'no_backfill':True,'current_market_max_qty_applied':True,'min_notional_historical_avg_price_filter_verified':False,'2021_performance':'NOT_EVALUATED_OUTSIDE_SELECTED_CONTIGUOUS_WINDOW','validation_2023':'NOT_OPENED','holdout_2024_2025':'NOT_OPENED','short_backup':'NOT_FROZEN_NOT_EVALUATED','eth':'NOT_EVALUATED','production_authorized':False,'maximum_drawdown_definition':'UTC minute close marks including initial equity; no assertion of full intraminute worst equity','development_not_new_oos':True,'same_cost_static_benchmark':True,'parameter_searches':0,'historical_evaluations':1}
    write_json(ROOT/'RESULT_20261002.json',result)
    print(json.dumps(serial({'status':result['status'],'start_utc':result['start_utc'],'portfolios':summary}),ensure_ascii=False,indent=2),flush=True)

if __name__=='__main__':run()
