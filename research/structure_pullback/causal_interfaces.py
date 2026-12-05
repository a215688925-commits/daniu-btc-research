"""Synthetic/pre-registration interfaces only. No historical replay or orders."""
from dataclasses import dataclass
from decimal import Decimal as D, ROUND_CEILING, ROUND_FLOOR
from typing import Sequence

BAR_MS = 4 * 60 * 60 * 1000
MINUTE_MS = 60000


@dataclass(frozen=True)
class Bar:
    start_ms: int
    open: D
    high: D
    low: D
    close: D

    @property
    def close_ms(self):return self.start_ms + BAR_MS - 1

    @property
    def available_ms(self):return self.start_ms + BAR_MS + MINUTE_MS


@dataclass(frozen=True)
class Pivot:
    kind: str
    price: D
    center_start_ms: int
    confirmed_close_ms: int
    available_ms: int


@dataclass(frozen=True)
class Structure:
    regime: str
    highs: tuple[Pivot, ...]
    lows: tuple[Pivot, ...]
    effective_ms: int


def positive(x):
    x = D(str(x))
    if not x.is_finite() or x <= 0:raise ValueError('Positive finite price required')
    return x


def validate_bar(x: Bar):
    if x.start_ms % BAR_MS:raise ValueError('Not a complete UTC 4h bar')
    o, h, l, c = map(positive, (x.open, x.high, x.low, x.close))
    if h < max(o, c) or l > min(o, c) or l > h:raise ValueError('Invalid OHLC')


def confirmed_pivots(bars: Sequence[Bar], asof_ms: int):
    """Two bars left/right; availability follows rightmost bar plus delivery."""
    known = [x for x in bars if x.available_ms <= asof_ms]
    for x in known:validate_bar(x)
    if any(b.start_ms != a.start_ms + BAR_MS for a,b in zip(known,known[1:])):
        raise ValueError('Gap/order in known bars')
    pivots, ambiguous = [], []
    for i in range(2, len(known) - 2):
        center = known[i]
        neighbors = known[i-2:i] + known[i+1:i+3]
        high = all(center.high > x.high for x in neighbors)
        low = all(center.low < x.low for x in neighbors)
        if high and low:
            ambiguous.append(center.start_ms);continue
        if high or low:
            pivots.append(Pivot('H' if high else 'L', center.high if high else center.low,
                                center.start_ms, known[i+2].close_ms, known[i+2].available_ms))
    return pivots, ambiguous


def structural_snapshot(pivots: Sequence[Pivot], asof_ms: int):
    """Forward-only extremum replacement; historical published events persist."""
    known = [x for x in pivots if x.available_ms <= asof_ms]
    if any(b.available_ms <= a.available_ms for a,b in zip(known,known[1:])):
        raise ValueError('Pivot confirmation order/duplicate')
    swings = []
    for p in known:
        positive(p.price)
        if p.kind not in ('H','L') or p.confirmed_close_ms != p.center_start_ms + 3 * BAR_MS - 1 or p.available_ms != p.confirmed_close_ms + 1 + MINUTE_MS:
            raise ValueError('Invalid pivot confirmation latency')
        if swings and swings[-1].kind == p.kind:
            better = p.price > swings[-1].price if p.kind == 'H' else p.price < swings[-1].price
            if better:swings[-1] = p
        else:swings.append(p)
    latest = swings[-4:]
    highs = tuple(x for x in latest if x.kind == 'H')
    lows = tuple(x for x in latest if x.kind == 'L')
    effective = max((x.available_ms for x in latest), default=0)
    if len(highs) != 2 or len(lows) != 2:return Structure('UNKNOWN', highs, lows, effective)
    bull = highs[1].price > highs[0].price and lows[1].price > lows[0].price
    bear = highs[1].price < highs[0].price and lows[1].price < lows[0].price
    return Structure('BULL' if bull else 'BEAR' if bear else 'NEUTRAL', highs, lows, effective)


def check_snapshot(bar, previous, structure, asof_ms):
    validate_bar(bar)
    if bar.available_ms > asof_ms or structure.effective_ms > bar.available_ms:
        raise ValueError('Snapshot not yet known at this bar')
    if previous is not None:
        validate_bar(previous)
        if previous.start_ms + BAR_MS != bar.start_ms:raise ValueError('Missing previous bar')


def intent(side, bar, level, stop, key):
    available = bar.available_ms
    due = (available + 15 * MINUTE_MS) // MINUTE_MS * MINUTE_MS + MINUTE_MS
    return {'status':'SIMULATED_INTENT','side':side,'key':key,'signal_close_ms':bar.close_ms,
            'available_ms':available,'due_ms':due,'expires_ms':available + 60 * MINUTE_MS,
            'trigger_level_spot':level,'stop_spot':stop,'automatic_trading':False}


class LongPullback:
    """One pullback cycle per confirmed latest high, six subsequent bars."""
    def __init__(self, spot_tick=D('.01')):
        self.tick=spot_tick;self.used=set();self.armed=None;self.last_start=None

    def on_bar(self, bar, previous, structure, asof_ms):
        check_snapshot(bar,previous,structure,asof_ms)
        if self.last_start is not None and bar.start_ms != self.last_start + BAR_MS:raise ValueError('Gap/repeated/past bar')
        self.last_start=bar.start_ms
        if self.armed:
            if previous is None:raise ValueError('Previous bar required for trigger')
            p=self.armed
            if structure.regime=='BEAR' or bar.low<=p['support']:
                self.armed=None;return {'status':'INVALIDATED_SUPPORT_OR_BEAR'}
            age=(bar.start_ms-p['start'])//BAR_MS
            p['minimum']=min(p['minimum'],bar.low)
            if 1<=age<=6 and bar.close>previous.high and bar.close>bar.open:
                stop=( (p['minimum']-self.tick)/self.tick ).to_integral_value(rounding=ROUND_FLOOR)*self.tick
                self.armed=None
                return intent('LONG',bar,previous.high,stop,p['key'])
            if age>=6:self.armed=None;return {'status':'EXPIRED_PULLBACK'}
            return {'status':'ARMED_PULLBACK'}
        if structure.regime!='BULL':return {'status':'WAIT_STRUCTURE'}
        if bar.available_ms<=structure.effective_ms:return {'status':'WAIT_CONFIRMATION_LAG'}
        key=structure.highs[-1].center_start_ms
        if key in self.used:return {'status':'CYCLE_ALREADY_USED'}
        if bar.low<=structure.lows[-1].price:
            self.used.add(key);return {'status':'INVALIDATED_SUPPORT'}
        if previous is not None and bar.close<previous.close:
            self.used.add(key);self.armed={'key':key,'support':structure.lows[-1].price,'start':bar.start_ms,'minimum':bar.low}
            return {'status':'ARMED_PULLBACK'}
        return {'status':'WATCH_PULLBACK'}


class ShortRetest:
    """Separate breakdown/retest-failure module, not a mirrored long rule."""
    def __init__(self, spot_tick=D('.01')):
        self.tick=spot_tick;self.used=set();self.cycle=None;self.last_start=None

    def on_bar(self,bar,previous,structure,asof_ms):
        check_snapshot(bar,previous,structure,asof_ms)
        if self.last_start is not None and bar.start_ms!=self.last_start+BAR_MS:raise ValueError('Gap/repeated/past bar')
        self.last_start=bar.start_ms
        if self.cycle:
            p=self.cycle
            if structure.regime=='BULL' or bar.high>=p['ceiling'] or bar.close>=p['level']:
                self.cycle=None;return {'status':'INVALIDATED_RETEST'}
            if p['phase']=='RETEST':
                age=(bar.start_ms-p['break_start'])//BAR_MS
                if 1<=age<=6 and bar.high>=p['level'] and bar.close<bar.open:
                    p.update(phase='TRIGGER',failure_start=bar.start_ms,failure_low=bar.low,peak=bar.high)
                    return {'status':'RETEST_FAILURE_CONFIRMED'}
                if age>=6:self.cycle=None;return {'status':'EXPIRED_RETEST'}
                return {'status':'WAIT_RETEST'}
            age=(bar.start_ms-p['failure_start'])//BAR_MS
            p['peak']=max(p['peak'],bar.high)
            if 1<=age<=2 and bar.close<p['failure_low'] and bar.close<bar.open:
                stop=((p['peak']+self.tick)/self.tick).to_integral_value(rounding=ROUND_CEILING)*self.tick
                self.cycle=None
                return intent('SHORT',bar,p['failure_low'],stop,p['key'])
            if age>=2:self.cycle=None;return {'status':'EXPIRED_SHORT_TRIGGER'}
            return {'status':'WAIT_SHORT_TRIGGER'}
        if structure.regime!='BEAR':return {'status':'WAIT_STRUCTURE'}
        if bar.available_ms<=structure.effective_ms:return {'status':'WAIT_CONFIRMATION_LAG'}
        key=structure.lows[-1].center_start_ms
        if key in self.used:return {'status':'CYCLE_ALREADY_USED'}
        ceiling=structure.highs[-1].price;level=structure.lows[-2].price
        if bar.high>=ceiling:self.used.add(key);return {'status':'INVALIDATED_CEILING'}
        if bar.close<level:
            self.used.add(key);self.cycle={'key':key,'ceiling':ceiling,'level':level,'break_start':bar.start_ms,'phase':'RETEST'}
            return {'status':'BREAKDOWN_RECOGNIZED'}
        return {'status':'WATCH_BREAKDOWN'}


def execution_gate(signal,quote_ms,visible_spot_open):
    """Common spot reference; each execution market must use its own fill."""
    if signal.get('status')!='SIMULATED_INTENT':return 'WAIT_NO_INTENT'
    if quote_ms>=signal['expires_ms']:return 'WAIT_EXPIRED'
    if quote_ms!=signal['due_ms']:return 'WAIT_NOT_DUE' if quote_ms<signal['due_ms'] else 'WAIT_EXECUTION_GAP'
    o=positive(visible_spot_open)
    if signal['side']=='LONG':ok=o>max(signal['trigger_level_spot'],signal['stop_spot'])
    else:ok=o<min(signal['trigger_level_spot'],signal['stop_spot'])
    return 'SIMULATED_GATE_PASS' if ok else 'WAIT_CONFIRMATION_LOST'


def mapped_stop(spot_stop,spot_open,execution_open,tick,side):
    """Entry-time basis only, then fixed; later basis must not widen stops."""
    value=positive(spot_stop)*positive(execution_open)/positive(spot_open)
    rounding=ROUND_FLOOR if side=='LONG' else ROUND_CEILING
    return (value/positive(tick)).to_integral_value(rounding=rounding)*tick


def linear_planned_unit_loss(side,entry,stop_fill,fee_each_leg):
    """USDT-equivalent research costs; fee asset is not an account claim."""
    e,x=positive(entry),positive(stop_fill);fee=D(fee_each_leg)
    if side not in ('LONG','SHORT') or not fee.is_finite() or fee<0:raise ValueError('Invalid side/fee')
    loss=e-x if side=='LONG' else x-e
    if loss<=0:raise ValueError('Invalid stop direction')
    return loss+fee*(e+x)


def linear_pnl(signed_btc,entry,exit_price):
    return D(signed_btc)*(positive(exit_price)-positive(entry))


def linear_funding(signed_btc,mark,actual_rate):
    rate=D(actual_rate)
    if not rate.is_finite():raise ValueError('Invalid actual funding rate')
    return -D(signed_btc)*positive(mark)*rate


def portfolio_budgets(initial_equity_usdt,hybrid):
    """Initial split only, never rebalance later core gains into active risk."""
    equity=positive(initial_equity_usdt);active=equity*D('.5') if hybrid else equity
    return {'active_capital_usdt':active,'planned_active_loss_budget_usdt':active*D('.0025'),
            'core_initial_fraction':D('.5') if hybrid else D(0),
            'whole_account_max_loss_guaranteed':False}


def active_risk_budget(current_active_sleeve_equity):
    return positive(current_active_sleeve_equity)*D('.0025')


def advance_exit_reference(side,current_reference,pivot,asof_ms):
    if pivot.available_ms>asof_ms:raise ValueError('Future pivot cannot tighten exit')
    structural_snapshot([pivot],asof_ms)
    reference=positive(current_reference)
    if side=='LONG' and pivot.kind=='L':return max(reference,pivot.price)
    if side=='SHORT' and pivot.kind=='H':return min(reference,pivot.price)
    return reference


def close_exit(side,closed_price,reference):
    price,ref=positive(closed_price),positive(reference)
    return price<ref if side=='LONG' else price>ref


def exit_minute(side,opening,high,low,stop,daily_exit_due,tick,slip=D('.0005')):
    o,h,l,s=map(positive,(opening,high,low,stop))
    if l>o or h<o or l>h:raise ValueError('Invalid minute bounds')
    gap=o<=s if side=='LONG' else o>=s
    touch=l<=s if side=='LONG' else h>=s
    reason='GAP_STOP' if gap else 'STRUCTURE_EXIT' if daily_exit_due else 'STOP' if touch else 'HOLD'
    if reason=='HOLD':return {'reason':reason}
    reference=o if reason in ('GAP_STOP','STRUCTURE_EXIT') else s
    buying=side=='SHORT';price=reference*(1+slip if buying else 1-slip)
    price=(price/tick).to_integral_value(rounding=ROUND_CEILING if buying else ROUND_FLOOR)*tick
    return {'reason':reason,'price':price,'at_open':reason!='STOP'}


def equal_volatility_diagnostic(candidate_daily_returns,static_daily_returns):
    """Ex-post comparison against fixed static allocation, never a position rule."""
    import statistics
    if len(candidate_daily_returns)!=len(static_daily_returns) or len(static_daily_returns)<2:
        raise ValueError('Comparable daily windows required')
    candidate=statistics.stdev(float(x) for x in candidate_daily_returns)
    static=statistics.stdev(float(x) for x in static_daily_returns)
    if candidate==0 or static==0:
        return {'status':'NOT_MATCHABLE','reason':'ZERO_OBSERVED_VOLATILITY','trading_rule':False}
    return {'status':'EX_POST_STATISTICAL_ONLY','scale':static/candidate,
            'trading_rule':False,'leverage_recommendation':False}
