import unittest
from decimal import Decimal as D
from causal_interfaces import Bar,BAR_MS,MINUTE_MS,Pivot,Structure
from spot_source_audit import price_integer,price,choose_window,aggregate_complete_bars
from spot_ledger import Book,buy_price,sell_price,STEP,FEE
from signal_stream import build_events
from evaluate_once import deliver

def signal(due=10000000,stop='90',support='85'):
    return {'status':'SIMULATED_INTENT','side':'LONG','key':1,'signal_close_ms':due-17*MINUTE_MS-1,'available_ms':due-16*MINUTE_MS,'due_ms':due,'expires_ms':due+44*MINUTE_MS,'trigger_level_spot':D(95),'stop_spot':D(stop),'entry_structural_reference':D(support)}

class SpotBoundaries(unittest.TestCase):
    def test_decimal_exact(self):
        for p in ('0.01000000','38001.23000000','0.00000001'):
            self.assertEqual(price(price_integer(p)),D(p))
        for p in ('0','-1','NaN','1.000000001'):
            with self.assertRaises(ValueError):price_integer(p)
    def test_window_uses_timestamps_not_prices_longest_earliest(self):
        n=50000;t=[i*MINUTE_MS for i in range(n)];t+=[(n+100+i)*MINUTE_MS for i in range(n)]
        w=choose_window(t);self.assertEqual(w['contiguous_first_index'],0);self.assertEqual(w['start_ms'],180*BAR_MS+17*MINUTE_MS)
    def test_window_warmup_no_short_fallback(self):
        with self.assertRaises(ValueError):choose_window([i*MINUTE_MS for i in range(500)])
    def test_complete_bar_gap_rejected(self):
        data={'time':[i*MINUTE_MS for i in range(240)]}
        data['time'][-1]+=MINUTE_MS
        for f in ('open','high','low','close'):data[f]=[10000000000]*240
        with self.assertRaises(ValueError):aggregate_complete_bars(data,{'warmup_start_ms':0,'contiguous_last_exclusive_index':240})
    def test_active_cost_risk_and_affordability(self):
        b=Book('all_active',2600,0,0);r=b.enter(signal(),D(100),10000000)
        self.assertEqual(r['status'],'SIMULATED_ENTRY');self.assertLessEqual(r['planned_loss'],D('6.5'))
        self.assertEqual(b.cash,D(2600)-r['quantity']*r['entry']*(1+FEE))
    def test_cost_floor_keeps_tight_stop_within_cash(self):
        b=Book('all_active',2600,0,0);r=b.enter(signal(stop='99.99'),D(100),10000000)
        self.assertEqual(r['sizing_constraint'],'RISK');self.assertGreaterEqual(b.cash,0)
        self.assertLess(r['quantity']*r['entry']*(1+FEE),D(2600))
    def test_core_does_not_fund_active_risk(self):
        b=Book('hybrid_50_50',1300,1300,0);b.initialize_core(D(10),0)
        huge=b.equity(D(100000));r=b.enter(signal(),D(100),10000000)
        self.assertGreater(huge,1000000);self.assertEqual(r['planned_budget'],D('3.25'))
    def test_static_and_hybrid_core_equal_and_no_transfers(self):
        h=Book('hybrid_50_50',1300,1300,0);s=Book('static_50_50',0,1300,1300)
        h.initialize_core(D(100),0);s.initialize_core(D(100),0);q=h.core_qty
        h.enter(signal(),D(100),10000000);h.process_exit(10000000,D(100),D(105),D(89))
        self.assertEqual(h.core_qty,q);self.assertEqual(h.core_qty,s.core_qty);self.assertEqual(h.core_cash,s.core_cash)
    def test_gate_ignores_future_minute_extremes(self):
        a=Book('all_active',2600,0,0);b=Book('all_active',2600,0,0)
        a.enter(signal(),D(100),10000000);b.enter(signal(),D(100),10000000)
        self.assertEqual(a.position.quantity,b.position.quantity)
        a.process_exit(10000000,D(100),D(1000),D(1));b.process_exit(10000000,D(100),D(100),D(99))
        self.assertIsNone(a.position);self.assertIsNotNone(b.position)
    def test_same_minute_stop_fee_slip_conservative(self):
        b=Book('all_active',2600,0,0);b.enter(signal(),D(100),10000000)
        r=b.process_exit(10000000,D(100),D(101),D(89));self.assertEqual(r['reason'],'STOP');self.assertEqual(r['exit'],sell_price(D(90)))
        self.assertLess(r['net_pnl'],0);self.assertEqual(b.cash-D(2600),r['net_pnl'])
    def test_gap_worse_than_stop_and_can_exceed_planned_risk(self):
        b=Book('all_active',2600,0,0);b.enter(signal(),D(100),10000000)
        r=b.process_exit(10060000,D(70),D(80),D(60));self.assertEqual(r['reason'],'GAP_STOP');self.assertLess(r['net_pnl'],-r['planned_budget'])
    def test_structure_open_exit_before_later_stop(self):
        b=Book('all_active',2600,0,0);b.enter(signal(),D(100),10000000)
        b.exit_due={'due_ms':10060000,'signal_close_ms':100,'expires_ms':20000000}
        r=b.process_exit(10060000,D(99),D(101),D(80));self.assertEqual(r['reason'],'STRUCTURE_EXIT');self.assertEqual(r['exit'],sell_price(D(99)))
    def test_end_mark_no_fake_sale(self):
        b=Book('all_active',2600,0,0);b.enter(signal(),D(100),10000000);n=len(b.transactions)
        e=b.equity(D(110));self.assertEqual(len(b.transactions),n);self.assertEqual(len(b.closed),0)
        self.assertEqual(e-D(2600),b.unrealized(D(110)))
    def test_entry_due_and_ttl_no_retry(self):
        for delta,status in ((60000,'WAIT_EXECUTION_GAP'),(44*MINUTE_MS,'WAIT_EXPIRED')):
            b=Book('all_active',2600,0,0);self.assertEqual(b.enter(signal(),D(100),10000000+delta)['status'],status)
    def test_minimum_block(self):
        b=Book('all_active',D('.1'),0,0);self.assertEqual(b.enter(signal(),D(100),10000000)['status'],'BLOCK_MINIMUM')
    def test_no_same_close_reentry(self):
        b=Book('all_active',2600,0,0);s=signal();b.last_exit_signal_close_ms=s['signal_close_ms']
        self.assertEqual(b.enter(s,D(100),s['due_ms'])['status'],'BLOCK_SAME_CLOSE_EXIT')
    def test_delivery_ratchet_not_before_available(self):
        b=Book('all_active',2600,0,0);b.enter(signal(),D(100),10000000)
        bar=Bar(3*BAR_MS,D(95),D(100),D(90),D(92));p=Pivot('L',D(93),BAR_MS,bar.close_ms,bar.available_ms)
        event={'bar':bar,'available_ms':bar.available_ms,'pivots':[p],'result':{'status':'WAIT_STRUCTURE'}}
        self.assertEqual(b.position.exit_reference,D(85));deliver(event,[b],{},0)
        self.assertEqual(b.position.exit_reference,D(93));self.assertEqual(b.exit_due['due_ms'],bar.available_ms+16*MINUTE_MS)
    def test_stream_prefix_future_data_does_not_repaint(self):
        bars=[Bar(i*BAR_MS,D(100+i%3),D(110+(i*7)%13),D(80+(i*5)%11),D(100+(i*3)%7)) for i in range(35)]
        prefix=build_events(bars[:25])[0];full=build_events(bars)[0]
        self.assertEqual(prefix,full[:25])

if __name__=='__main__':unittest.main()
