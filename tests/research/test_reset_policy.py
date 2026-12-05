import unittest
from reset_policy import B, M, WARMUP, ResetContract, ceil_bar, complete_bar, minute_available


class ContractTests(unittest.TestCase):
    def fresh(self, start=0):
        p = ResetContract(preserved_ledger=('cash-kept', 'all-fees-kept'))
        p.recover(start, minute_available(start))
        return p

    def warm(self, p, n=180):
        for i in range(n):
            t = p.aligned_start + i * B
            p.bar(t, t + B + M, p.epoch)

    def test_complete(self):
        ts = [i*M for i in range(240)]
        self.assertTrue(complete_bar(ts, [t+M-1 for t in ts]))

    def test_partial_bucket(self):
        self.assertFalse(complete_bar([i*M for i in range(239)], [i*M+M-1 for i in range(239)]))

    def test_quarantined_close(self):
        ts = [i*M for i in range(240)]; cs=[t+M-1 for t in ts]; cs[-1]-=100
        self.assertFalse(complete_bar(ts, cs))

    def test_duplicate(self):
        ts=[i*M for i in range(240)]; ts[1]=0
        self.assertFalse(complete_bar(ts, [t+M-1 for t in ts]))

    def test_unaligned_bucket(self):
        ts=[(i+1)*M for i in range(240)]
        self.assertFalse(complete_bar(ts, [t+M-1 for t in ts]))

    def test_recovery_alignment(self):
        self.assertEqual(self.fresh(5*60*M).aligned_start, 2*B)

    def test_exact_boundary_not_skipped(self):
        self.assertEqual(ceil_bar(B),B)

    def test_future_recovery_rejected(self):
        with self.assertRaises(ValueError):ResetContract().recover(0,M)

    def test_gap_cannot_be_known_at_open(self):
        with self.assertRaises(ValueError):ResetContract().gap(0,0,False)

    def test_timestamps_strict(self):
        for x in (True, -1, M+.5, '60000'):
            with self.subTest(x=x), self.assertRaises(ValueError):minute_available(x)

    def test_not_179(self):
        p=self.fresh(); self.warm(p,179)
        self.assertFalse(p.execution_permitted(p.gate))

    def test_exact_180_gate(self):
        p=self.fresh(); self.warm(p)
        self.assertFalse(p.execution_permitted(p.gate-1))
        self.assertTrue(p.execution_permitted(p.gate))
        self.assertEqual(p.gate,180*B+17*M)

    def test_no_extra_181(self):
        p=self.fresh(); self.warm(p)
        self.assertEqual(p.bars,180)
        self.assertTrue(p.diagnostic_ready())

    def test_skip_bar_abort(self):
        p=self.fresh()
        with self.assertRaises(ValueError):p.bar(B,2*B+M,p.epoch)

    def test_bar_too_early_abort(self):
        p=self.fresh()
        with self.assertRaises(ValueError):p.bar(0,B,p.epoch)

    def test_repeat_abort(self):
        p=self.fresh();p.bar(0,B+M,p.epoch)
        with self.assertRaises(ValueError):p.bar(0,B+M,p.epoch)

    def test_partial_bar_after_recovery_abort(self):
        p=self.fresh(M)
        with self.assertRaises(ValueError):p.bar(0,B+M,p.epoch)

    def test_gap_clears_pending_and_state_not_capital(self):
        p=self.fresh(); self.warm(p,2);p.pending=['unexpired'];p.signal_memory={'armed':1,'used':2}
        p.gap(2*B,2*B+2*M,False)
        self.assertEqual((p.bars,p.pending,p.signal_memory),(0,[],{}))
        self.assertEqual(p.preserved_ledger,('cash-kept','all-fees-kept'))

    def test_second_gap_restarts_warmup(self):
        p=self.fresh();self.warm(p,5);p.gap(5*B,5*B+2*M,False)
        p.recover(6*B,6*B+2*M);self.warm(p,179)
        self.assertFalse(p.execution_permitted(p.gate))

    def test_short_segment_stays_visible_warmup_only(self):
        p=self.fresh();self.warm(p,30)
        self.assertFalse(p.diagnostic_ready());self.assertEqual(p.bars,30)

    def test_held_unknown_sticky(self):
        p=self.fresh();p.gap(B,B+2*M,True);p.recover(2*B,2*B+2*M);self.warm(p)
        self.assertTrue(p.diagnostic_ready())
        self.assertFalse(p.execution_permitted(p.gate))
        self.assertEqual(p.economic_status,'NOT_ADJUDICABLE')
        self.assertEqual(p.gaps[0]['status'],'UNADJUDICABLE_ACTIVE_GAP')

    def test_later_flat_cannot_restore_unknown(self):
        p=self.fresh();p.gap(B,B+2*M,True);p.gap(2*B,2*B+2*M,False)
        self.assertEqual(p.economic_status,'NOT_ADJUDICABLE')

    def test_no_retroactive_gap(self):
        p=self.fresh();self.warm(p,3)
        with self.assertRaises(ValueError):p.gap(B,B+2*M,False)

    def test_four_books_same_gate_and_no_prices(self):
        ps=[self.fresh(5*60*M) for _ in range(4)]
        for p in ps:self.warm(p)
        self.assertEqual(len({p.gate for p in ps}),1)
        self.assertTrue(all(p.preserved_ledger==('cash-kept','all-fees-kept') for p in ps))

    def test_old_epoch_callback_cannot_revive_state(self):
        p=self.fresh();old=p.epoch;p.gap(B,B+2*M,False);p.recover(2*B,2*B+2*M)
        self.assertFalse(p.bar(0,B+M,old));self.assertEqual(p.bars,0)

    def test_future_epoch_abort(self):
        p=self.fresh()
        with self.assertRaises(ValueError):p.bar(0,B+M,p.epoch+1)

    def test_gap_after_warmup_before_due_cancels(self):
        p=self.fresh();self.warm(p);p.pending=['last-warm-bar-intent']
        p.gap(180*B+5*M,180*B+7*M,False)
        self.assertFalse(p.execution_permitted(180*B+17*M));self.assertEqual(p.pending,[])


if __name__=='__main__':unittest.main(verbosity=2)
