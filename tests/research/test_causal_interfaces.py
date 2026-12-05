"""Synthetic causal and cost checks only; no market data or performance."""
from decimal import Decimal as D
import unittest
from causal_interfaces import (Bar,Pivot,BAR_MS,MINUTE_MS,confirmed_pivots,
 structural_snapshot,LongPullback,ShortRetest,execution_gate,mapped_stop,
 linear_planned_unit_loss,linear_pnl,linear_funding,portfolio_budgets,
 advance_exit_reference,close_exit,exit_minute,equal_volatility_diagnostic,active_risk_budget)


def bar(i,o,c,h=None,l=None):
    o,c=D(str(o)),D(str(c))
    return Bar(i*BAR_MS,o,D(str(h)) if h is not None else max(o,c)+1,
               D(str(l)) if l is not None else min(o,c)-1,c)


def pivot(kind,price,i):
    return Pivot(kind,D(str(price)),i*BAR_MS,(i+3)*BAR_MS-1,(i+3)*BAR_MS+MINUTE_MS)


def bull():
    return structural_snapshot([pivot('L',90,1),pivot('H',120,4),pivot('L',100,7),pivot('H',130,10)],20*BAR_MS)


def bear():
    return structural_snapshot([pivot('H',130,1),pivot('L',110,4),pivot('H',120,7),pivot('L',100,10)],20*BAR_MS)


class PivotTests(unittest.TestCase):
    def setUp(self):
        self.bars=[bar(0,100,100,105,90),bar(1,101,101,110,91),
                   bar(2,102,102,120,95),bar(3,103,103,115,93),bar(4,102,102,110,92)]

    def test_pivot_requires_two_closed_right_bars_plus_delivery(self):
        self.assertEqual(confirmed_pivots(self.bars,5*BAR_MS)[0],[])
        events,_=confirmed_pivots(self.bars,5*BAR_MS+MINUTE_MS)
        self.assertEqual(len(events),1);p=events[0]
        self.assertEqual(p.kind,'H')
        self.assertEqual(p.confirmed_close_ms-self.bars[2].close_ms,2*BAR_MS)

    def test_appending_or_mutating_future_candles_cannot_change_known_pivots(self):
        now=5*BAR_MS+MINUTE_MS
        self.assertEqual(confirmed_pivots(self.bars,now),confirmed_pivots(self.bars+[bar(5,100,100,10000,1)],now))

    def test_tied_extreme_is_not_a_pivot(self):
        self.bars[1]=bar(1,101,101,120,91)
        self.assertEqual(confirmed_pivots(self.bars,5*BAR_MS+MINUTE_MS)[0],[])

    def test_same_bar_high_and_low_is_ambiguous_not_an_ordered_pair(self):
        self.bars[2]=bar(2,102,102,200,1)
        events,ambiguous=confirmed_pivots(self.bars,5*BAR_MS+MINUTE_MS)
        self.assertEqual(events,[]);self.assertEqual(ambiguous,[2*BAR_MS])

    def test_gapped_known_bars_fail(self):
        with self.assertRaises(ValueError):confirmed_pivots(self.bars[:2]+self.bars[3:],10*BAR_MS)

    def test_same_kind_replacement_does_not_revise_earlier_snapshot(self):
        events=[pivot('H',110,0),pivot('H',120,3),pivot('L',90,6),pivot('H',130,9),pivot('L',100,12)]
        early=structural_snapshot(events,3*BAR_MS+MINUTE_MS)
        late=structural_snapshot(events,20*BAR_MS)
        self.assertEqual(early.highs[0].price,D(110));self.assertEqual(late.regime,'BULL')
        self.assertEqual(events[0].price,D(110))

    def test_fake_early_confirmation_is_rejected(self):
        wrong=Pivot('H',D(120),2*BAR_MS,4*BAR_MS-1,4*BAR_MS+MINUTE_MS)
        with self.assertRaises(ValueError):structural_snapshot([wrong],10*BAR_MS)

    def test_rising_or_falling_both_pairs_defines_structure(self):
        self.assertEqual(bull().regime,'BULL');self.assertEqual(bear().regime,'BEAR')
        neutral=structural_snapshot([pivot('L',90,1),pivot('H',120,4),pivot('L',100,7),pivot('H',120,10)],20*BAR_MS)
        self.assertEqual(neutral.regime,'NEUTRAL')


class SetupTests(unittest.TestCase):
    def test_long_cannot_arm_on_same_close_that_confirms_trend(self):
        e=LongPullback();b=bar(12,125,120,126,110)
        self.assertEqual(e.on_bar(b,bar(11,124,125),bull(),b.available_ms)['status'],'WAIT_CONFIRMATION_LAG')

    def test_long_pullback_then_reclaim_previous_high_has_known_stop(self):
        e=LongPullback();a=bar(13,125,120,126,110);b=bar(14,120,128,129,109)
        self.assertEqual(e.on_bar(a,bar(12,124,125),bull(),a.available_ms)['status'],'ARMED_PULLBACK')
        signal=e.on_bar(b,a,bull(),b.available_ms)
        self.assertEqual(signal['status'],'SIMULATED_INTENT');self.assertEqual(signal['stop_spot'],D('108.99'))
        self.assertEqual(signal['trigger_level_spot'],D(126));self.assertEqual(signal['due_ms'],15*BAR_MS+17*MINUTE_MS)

    def test_long_wick_equal_to_structural_low_invalidates_before_trigger(self):
        e=LongPullback();a=bar(13,125,120,126,110);e.on_bar(a,bar(12,124,125),bull(),a.available_ms)
        b=bar(14,120,128,129,100)
        self.assertEqual(e.on_bar(b,a,bull(),b.available_ms)['status'],'INVALIDATED_SUPPORT_OR_BEAR')

    def test_long_six_bar_expiry_does_not_rearm_same_high(self):
        e=LongPullback();prev=bar(13,125,120,126,110)
        e.on_bar(prev,bar(12,124,125),bull(),prev.available_ms)
        for i in range(14,20):
            b=bar(i,120,119,121,105);r=e.on_bar(b,prev,bull(),b.available_ms);prev=b
        self.assertEqual(r['status'],'EXPIRED_PULLBACK')
        b=bar(20,119,118,120,105)
        self.assertEqual(e.on_bar(b,prev,bull(),b.available_ms)['status'],'CYCLE_ALREADY_USED')

    def test_future_structure_and_skipped_state_bars_are_rejected(self):
        e=LongPullback();a=bar(11,125,120,126,110)
        with self.assertRaises(ValueError):e.on_bar(a,bar(10,124,125),bull(),a.available_ms)
        a=bar(13,125,120,126,110);e.on_bar(a,bar(12,124,125),bull(),a.available_ms)
        with self.assertRaises(ValueError):e.on_bar(bar(15,120,128,129,109),bar(14,120,120),bull(),16*BAR_MS)

    def test_short_requires_breakdown_retest_failure_and_later_trigger(self):
        e=ShortRetest();a=bar(13,108,104,109,103);b=bar(14,108,106,112,105);c=bar(15,106,103,109,102)
        self.assertEqual(e.on_bar(a,bar(12,110,108),bear(),a.available_ms)['status'],'BREAKDOWN_RECOGNIZED')
        self.assertEqual(e.on_bar(b,a,bear(),b.available_ms)['status'],'RETEST_FAILURE_CONFIRMED')
        r=e.on_bar(c,b,bear(),c.available_ms)
        self.assertEqual(r['side'],'SHORT');self.assertEqual(r['stop_spot'],D('112.01'))
        self.assertEqual(r['trigger_level_spot'],D(105))

    def test_downtrend_alone_does_not_create_a_short(self):
        e=ShortRetest();a=bar(13,108,104,109,103);e.on_bar(a,bar(12,110,108),bear(),a.available_ms)
        prev=a
        for i in range(14,20):
            b=bar(i,105,104,108,102);r=e.on_bar(b,prev,bear(),b.available_ms);prev=b
            self.assertNotEqual(r['status'],'SIMULATED_INTENT')
        self.assertEqual(r['status'],'EXPIRED_RETEST')

    def test_short_recovery_equal_to_broken_support_invalidates(self):
        e=ShortRetest();a=bar(13,108,104,109,103);e.on_bar(a,bar(12,110,108),bear(),a.available_ms)
        b=bar(14,108,110,112,105)
        self.assertEqual(e.on_bar(b,a,bear(),b.available_ms)['status'],'INVALIDATED_RETEST')

    def test_short_trigger_must_arrive_in_two_subsequent_bars(self):
        e=ShortRetest();a=bar(13,108,104,109,103);b=bar(14,108,106,112,105)
        e.on_bar(a,bar(12,110,108),bear(),a.available_ms);e.on_bar(b,a,bear(),b.available_ms)
        c=bar(15,107,106,109,105);e.on_bar(c,b,bear(),c.available_ms)
        d=bar(16,107,106,109,105)
        self.assertEqual(e.on_bar(d,c,bear(),d.available_ms)['status'],'EXPIRED_SHORT_TRIGGER')


class CostExitTests(unittest.TestCase):
    def signal(self):
        e=LongPullback();a=bar(13,125,120,126,110);b=bar(14,120,128,129,109)
        e.on_bar(a,bar(12,124,125),bull(),a.available_ms)
        return e.on_bar(b,a,bull(),b.available_ms)

    def test_execution_uses_visible_quote_exact_due_and_expiry(self):
        s=self.signal()
        self.assertEqual(execution_gate(s,s['due_ms'],D(127)),'SIMULATED_GATE_PASS')
        self.assertEqual(execution_gate(s,s['due_ms'],D(126)),'WAIT_CONFIRMATION_LOST')
        self.assertEqual(execution_gate(s,s['due_ms']+MINUTE_MS,D(127)),'WAIT_EXECUTION_GAP')
        self.assertEqual(execution_gate(s,s['expires_ms'],D(127)),'WAIT_EXPIRED')

    def test_entry_basis_maps_stop_without_using_future_basis(self):
        self.assertEqual(mapped_stop(D(90),D(100),D(102),D('.1'),'LONG'),D('91.8'))
        self.assertEqual(mapped_stop(D(110),D(100),D(102),D('.1'),'SHORT'),D('112.2'))

    def test_linear_pnl_fees_and_signed_funding_are_not_inverse_coinm(self):
        self.assertEqual(linear_pnl(D('.1'),D(100),D(110)),D(1))
        self.assertEqual(linear_pnl(D('-.1'),D(100),D(110)),D(-1))
        self.assertEqual(linear_planned_unit_loss('LONG',100,90,D('.001')),D('10.19'))
        self.assertEqual(linear_planned_unit_loss('SHORT',100,110,D('.001')),D('10.21'))
        self.assertEqual(linear_funding(D('-.1'),100,D('.01')),D('.1'))
        self.assertEqual(linear_funding(D('-.1'),100,D('-.01')),D('-.1'))

    def test_hybrid_active_budget_is_half_and_core_has_no_loss_guarantee(self):
        self.assertEqual(portfolio_budgets(2600,False)['planned_active_loss_budget_usdt'],D('6.5'))
        h=portfolio_budgets(2600,True)
        self.assertEqual(h['planned_active_loss_budget_usdt'],D('3.25'))
        self.assertFalse(h['whole_account_max_loss_guaranteed'])

    def test_later_core_gains_do_not_implicitly_rebalance_active_risk(self):
        self.assertEqual(active_risk_budget(D(1300)),D('3.25'))
        self.assertEqual(active_risk_budget(D(1200)),D('3.00'))

    def test_structural_exit_reference_never_widens_and_waits_for_confirmation(self):
        p=pivot('L',105,10)
        with self.assertRaises(ValueError):advance_exit_reference('LONG',100,p,p.available_ms-1)
        self.assertEqual(advance_exit_reference('LONG',100,p,p.available_ms),D(105))
        self.assertEqual(advance_exit_reference('LONG',110,p,p.available_ms),D(110))
        self.assertEqual(advance_exit_reference('SHORT',120,pivot('H',115,10),p.available_ms),D(115))
        self.assertFalse(close_exit('LONG',105,105));self.assertTrue(close_exit('LONG',104,105))

    def test_short_open_gap_and_due_exit_are_resolved_before_later_extrema(self):
        r=exit_minute('SHORT',120,125,119,110,True,D('.1'))
        self.assertEqual(r['reason'],'GAP_STOP');self.assertEqual(r['price'],D('120.1'))
        r=exit_minute('SHORT',100,120,99,110,True,D('.1'))
        self.assertEqual(r['reason'],'STRUCTURE_EXIT');self.assertEqual(r['price'],D('100.1'))

    def test_equal_volatility_statistic_is_not_a_ratio_or_leverage_choice(self):
        x=equal_volatility_diagnostic([.02,-.02,.02,-.02],[.01,-.01,.01,-.01])
        self.assertAlmostEqual(x['scale'],.5)
        self.assertFalse(x['trading_rule']);self.assertFalse(x['leverage_recommendation'])

    def test_flat_cash_cannot_be_given_fake_risk_normalized_returns(self):
        x=equal_volatility_diagnostic([0,0,0],[.01,-.01,0])
        self.assertEqual(x['status'],'NOT_MATCHABLE')


if __name__=='__main__':unittest.main()
