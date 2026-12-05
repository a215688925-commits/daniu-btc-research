"""Exact decimal-preserving price encoding and source-only coverage selection."""
import array
import calendar
import csv
import datetime as dt
from decimal import Decimal as D
import hashlib
import io
import json
from pathlib import Path
import zipfile
from causal_interfaces import Bar,BAR_MS,MINUTE_MS

SCALE=100000000


def price_integer(raw):
    value=D(raw)
    scaled=value*SCALE
    if not value.is_finite() or value<=0 or scaled!=scaled.to_integral_value() or scaled>=2**63:
        raise ValueError('Invalid/unrepresentable exact price')
    return int(scaled)


def price(raw_integer):return D(raw_integer)/SCALE


def coverage_runs(times):
    if not times:return []
    runs=[];start=0
    for i in range(1,len(times)):
        if times[i]!=times[i-1]+MINUTE_MS:runs.append((start,i));start=i
    runs.append((start,len(times)))
    return runs


def choose_window(times):
    runs=coverage_runs(times)
    if not runs:raise ValueError('No coverage')
    first,last=max(runs,key=lambda x:(x[1]-x[0],-times[x[0]]))
    first_time=times[first]
    aligned=((first_time+BAR_MS-1)//BAR_MS)*BAR_MS
    warmup_end=aligned+180*BAR_MS
    start=warmup_end+17*MINUTE_MS
    end=times[last-1]+MINUTE_MS
    if start>=end:raise ValueError('No usable window after 180-bar warmup')
    return {'contiguous_first_index':first,'contiguous_last_exclusive_index':last,
            'warmup_start_ms':aligned,'warmup_bars':180,'start_ms':start,'end_exclusive_ms':end,
            'selected_without_prices_or_returns':True,'run_count':len(runs)}


def load_sources(root):
    data_path=Path(root)/'research_data'/'spot1m_v1'
    result={name:array.array('q') for name in ('time','open','high','low','close')}
    months=[];gaps=[];quarantined=[];previous=None;raw_previous=None
    for year in (2021,2022):
        for month in range(1,13):
            tag=f'{year}-{month:02d}';name=f'BTCUSDT-1m-{tag}.zip'
            path=data_path/name;body=path.read_bytes()
            receipt=json.loads((data_path/(name+'.receipt.json')).read_text(encoding='utf-8'))
            expected='https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1m/'+name
            digest=hashlib.sha256(body).hexdigest()
            check=(data_path/(name+'.CHECKSUM')).read_text(encoding='utf-8-sig').split()[0]
            if receipt['url']!=expected or receipt['market']!='SPOT' or receipt['symbol']!='BTCUSDT' or digest!=receipt['sha256'] or digest!=check or digest!=receipt['official_checksum']:
                raise ValueError('Spot fixed source/checksum mismatch')
            start=int(dt.datetime(year,month,1,tzinfo=dt.timezone.utc).timestamp()*1000)
            count=calendar.monthrange(year,month)[1]*1440;end=start+count*MINUTE_MS
            n=0;raw_n=0;first_time=last_time=None
            with zipfile.ZipFile(io.BytesIO(body)) as z:
                if len(z.namelist())!=1 or z.getinfo(z.namelist()[0]).file_size>80*1024*1024:
                    raise ValueError('Unexpected archive shape/expanded cap')
                with z.open(z.namelist()[0]) as stream:
                    for row in csv.reader(io.TextIOWrapper(stream,encoding='utf-8-sig')):
                        if row and not row[0].isdigit():
                            if n:raise ValueError('Interior header')
                            continue
                        if len(row)!=12:raise ValueError('Wrong spot kline width')
                        t=int(row[0])
                        if not start<=t<end or t%MINUTE_MS or not t<=int(row[6])<=t+59999:
                            raise ValueError('Wrong minute timestamp/close outside bucket')
                        if raw_previous is not None and t<=raw_previous:raise ValueError('Duplicate/out-of-order raw minute')
                        raw_previous=t;raw_n+=1
                        if int(row[6])!=t+59999:
                            quarantined.append({'month':tag,'open_ms':t,'source_close_ms':int(row[6]),'reason':'INCOMPLETE_SOURCE_MINUTE_CLOSE'})
                            continue
                        if previous is not None:
                            if t<=previous:raise ValueError('Duplicate/out-of-order minute')
                            if t!=previous+MINUTE_MS:gaps.append({'after_ms':previous,'before_ms':t,'missing_minutes':(t-previous)//MINUTE_MS-1})
                        values=[price_integer(x) for x in row[1:5]]
                        o,h,l,c=values
                        if l>min(o,c) or h<max(o,c) or l>h:raise ValueError('Invalid source OHLC')
                        result['time'].append(t)
                        for field,value in zip(('open','high','low','close'),values):result[field].append(value)
                        previous=t;n+=1;first_time=t if first_time is None else first_time;last_time=t
            months.append({'month':tag,'expected_minutes':count,'raw_records':raw_n,'records':n,'first_ms':first_time,'last_ms':last_time,
                           'sha256':digest,'receipt_sha256':hashlib.sha256((data_path/(name+'.receipt.json')).read_bytes()).hexdigest(),
                           'checksum_file_sha256':hashlib.sha256((data_path/(name+'.CHECKSUM')).read_bytes()).hexdigest()})
    window=choose_window(result['time'])
    source_first=int(dt.datetime(2021,1,1,tzinfo=dt.timezone.utc).timestamp()*1000)
    source_end=int(dt.datetime(2023,1,1,tzinfo=dt.timezone.utc).timestamp()*1000)
    complete=(not gaps and result['time'][0]==source_first and result['time'][-1]+MINUTE_MS==source_end)
    audit={'checked_at_utc':dt.datetime.now(dt.timezone.utc).isoformat(),'symbol':'BTCUSDT','market':'SPOT','source_years':[2021,2022],
           'status':'COMPLETE_SOURCE_COVERAGE' if complete else 'GAPS_RECORDED_COMMON_CONTIGUOUS_WINDOW_SELECTED',
           'expected_minutes':1051200,'records':len(result['time']),'quarantined_incomplete_minutes':quarantined,'gaps':gaps,'months':months,'window':window,
           'current_rules_only':True,'actual_fee_asset_verified':False,'formal_eligible':False,'backfilled_minutes':0}
    return audit,result


def aggregate_complete_bars(data,window):
    import bisect
    first=bisect.bisect_left(data['time'],window['warmup_start_ms'])
    last=window['contiguous_last_exclusive_index'];bars=[]
    for i in range(first,last,240):
        if i+240>last:break
        t=data['time'][i]
        if t%BAR_MS or data['time'][i+239]!=t+239*MINUTE_MS:raise ValueError('Incomplete 4h source bucket')
        bars.append(Bar(t,price(data['open'][i]),price(max(data['high'][i:i+240])),
                        price(min(data['low'][i:i+240])),price(data['close'][i+239])))
    return bars


def main():
    root=Path(__file__).resolve().parent
    audit,data=load_sources(root);bars=aggregate_complete_bars(data,audit['window'])
    audit['selected_complete_4h_bars']=len(bars)
    with (root/'SPOT_SOURCE_AUDIT_20261002.json').open('x',encoding='utf-8') as f:json.dump(audit,f,indent=2)
    print(json.dumps({k:v for k,v in audit.items() if k not in ('months','gaps')},indent=2))
    if audit['gaps']:print('source_gaps='+json.dumps(audit['gaps']))


if __name__=='__main__':main()
