"""Synthetic fixtures only: fictitious quantities/prices, no user account data."""
import copy
import json
import unittest
from datetime import datetime, timezone
from pathlib import Path
from protection_projection_candidate import evaluate

NOW = datetime(2026, 10, 2, 16, 0, tzinfo=timezone.utc)
SYMBOL = 'BTCUSD_PERP'

def source(rows):
    return {'ok': True, 'complete': True, 'scope_symbol': SYMBOL,
            'fetched_at': NOW.isoformat(), 'rows': rows}

def snapshot():
    return {'positions': source([{'symbol': SYMBOL, 'positionAmt': '-60', 'positionSide': 'SHORT', 'markPrice': '100'}]),
            'ordinary_orders': source([]), 'algo_orders': source([
                {'symbol': SYMBOL, 'positionSide': 'SHORT', 'side': 'BUY', 'algoType': 'CONDITIONAL',
                 'orderType': 'STOP_MARKET', 'algoStatus': 'NEW', 'algoId': 7,
                 'workingType': 'MARK_PRICE',
                 'triggerPrice': '120', 'quantity': '60', 'reduceOnly': True, 'closePosition': False},
                {'symbol': SYMBOL, 'positionSide': 'SHORT', 'side': 'BUY', 'algoType': 'CONDITIONAL',
                 'orderType': 'TAKE_PROFIT_MARKET', 'algoStatus': 'NEW', 'algoId': 8,
                 'workingType': 'MARK_PRICE',
                 'triggerPrice': '80', 'quantity': '60', 'reduceOnly': True, 'closePosition': False}])}

def run(s):
    return evaluate(s, expected_symbol=SYMBOL, as_of=NOW, max_age_seconds=120)

class ProjectionTest(unittest.TestCase):
    def test_algo_sl_tp_separate(self):
        r = run(snapshot())
        self.assertEqual(r['status'], 'OBSERVED_STOP_COVERAGE')
        self.assertEqual(len(r['stop_orders']), 1)
        self.assertEqual(len(r['take_profit_orders']), 1)
        self.assertEqual(r['coverage_qty'], '60')
        self.assertFalse(r['execution_guaranteed'])

    def test_tp_only_never_protection(self):
        s=snapshot();s['algo_orders']['rows'].pop(0)
        r=run(s);self.assertFalse(r['locked']);self.assertEqual(r['coverage_qty'],'0')

    def test_ordinary_legacy(self):
        s=snapshot();s['algo_orders']['rows']=[]
        s['ordinary_orders']['rows']=[{'symbol':SYMBOL,'positionSide':'SHORT','side':'BUY','type':'STOP_MARKET','status':'NEW','orderId':9,'stopPrice':'120','origQty':'60','reduceOnly':True,'closePosition':False,'workingType':'MARK_PRICE'}]
        self.assertTrue(run(s)['locked'])

    def test_missing_sources_unknown(self):
        for key in ('positions','ordinary_orders','algo_orders'):
            with self.subTest(key=key):
                s=snapshot();del s[key];r=run(s);self.assertEqual(r['status'],'UNKNOWN');self.assertIsNone(r['locked']);self.assertIsNone(r['coverage_qty'])

    def test_failed_query_unknown(self):
        s=snapshot();s['algo_orders']['ok']=False;self.assertIsNone(run(s)['locked'])

    def test_partial_query_unknown(self):
        s=snapshot();s['algo_orders']['complete']=False;self.assertIsNone(run(s)['locked'])

    def test_missing_rows_unknown(self):
        s=snapshot();del s['algo_orders']['rows'];self.assertIsNone(run(s)['locked'])

    def test_stale_future_naive_times_unknown(self):
        for stamp in ('2026-10-02T15:00:00Z','2026-10-02T17:00:00Z','2026-10-02T16:00:00','bad'):
            with self.subTest(stamp=stamp):
                s=snapshot();s['algo_orders']['fetched_at']=stamp;self.assertIsNone(run(s)['locked'])

    def test_symbol_source_mismatch_unknown(self):
        s=snapshot();s['algo_orders']['scope_symbol']='BTCUSDT';self.assertIsNone(run(s)['locked'])

    def test_symbol_row_mismatch_unknown(self):
        s=snapshot();s['algo_orders']['rows'][0]['symbol']='BTCUSDT';self.assertIsNone(run(s)['locked'])

    def test_other_hedge_leg_never_covers_short(self):
        s=snapshot();s['algo_orders']['rows'][0]['positionSide']='LONG';self.assertFalse(run(s)['locked'])

    def test_missing_hedge_leg_unknown(self):
        s=snapshot();del s['algo_orders']['rows'][0]['positionSide'];self.assertIsNone(run(s)['locked'])

    def test_wrong_close_side_never_covers_short(self):
        s=snapshot();s['algo_orders']['rows'][0]['side']='SELL';self.assertFalse(run(s)['locked'])

    def test_canceled_expired_not_active(self):
        for state in ('CANCELED','EXPIRED','FILLED'):
            with self.subTest(state=state):
                s=snapshot();s['algo_orders']['rows'][0]['algoStatus']=state;self.assertFalse(run(s)['locked'])

    def test_unknown_status_unknown(self):
        s=snapshot();s['algo_orders']['rows'][0]['algoStatus']='SOMETHING';self.assertIsNone(run(s)['locked'])

    def test_strict_boolean_false_is_not_true(self):
        for flag in ('false','true',0,1,None,[],{}):
            with self.subTest(flag=flag):
                s=snapshot();s['algo_orders']['rows'][0]['reduceOnly']=flag;self.assertIsNone(run(s)['locked'])

    def test_true_false_flags_allow_nonprotective(self):
        s=snapshot();s['algo_orders']['rows'][0]['reduceOnly']=False;self.assertFalse(run(s)['locked'])

    def test_close_position_uses_position_not_missing_qty(self):
        s=snapshot();s['algo_orders']['rows'][0]['closePosition']=True;del s['algo_orders']['rows'][0]['quantity'];self.assertTrue(run(s)['locked'])

    def test_bad_quantity_unknown(self):
        for qty in (' ',[],[60],-30,'NaN','Infinity',True):
            with self.subTest(qty=qty):
                s=snapshot();s['algo_orders']['rows'][0]['quantity']=qty;self.assertIsNone(run(s)['locked'])

    def test_trigger_wrong_side_unknown(self):
        s=snapshot();s['algo_orders']['rows'][0]['triggerPrice']='80';self.assertIsNone(run(s)['locked'])

    def test_missing_id_unknown(self):
        s=snapshot();del s['algo_orders']['rows'][0]['algoId'];self.assertIsNone(run(s)['locked'])

    def test_duplicate_same_id_only_counts_once(self):
        s=snapshot();s['algo_orders']['rows'][0]['quantity']='30';s['algo_orders']['rows'].append(copy.deepcopy(s['algo_orders']['rows'][0]));r=run(s)
        self.assertFalse(r['locked']);self.assertEqual(r['coverage_qty'],'30')

    def test_conflicting_duplicate_unknown(self):
        s=snapshot();dup=copy.deepcopy(s['algo_orders']['rows'][0]);dup['triggerPrice']='125';s['algo_orders']['rows'].append(dup);self.assertIsNone(run(s)['locked'])

    def test_parent_child_overlap_unknown_not_double_counted(self):
        s=snapshot();s['algo_orders']['rows'][0]['actualOrderId']='9';s['ordinary_orders']['rows']=[{'symbol':SYMBOL,'positionSide':'SHORT','side':'BUY','type':'STOP_MARKET','status':'NEW','orderId':9,'stopPrice':'120','origQty':'60','reduceOnly':True,'closePosition':False,'workingType':'MARK_PRICE'}]
        self.assertIsNone(run(s)['locked'])

    def test_short_two_stops_bound_max_not_min(self):
        s=snapshot();s['algo_orders']['rows'][0]['quantity']='30';other=copy.deepcopy(s['algo_orders']['rows'][0]);other.update(algoId=10,triggerPrice='130');s['algo_orders']['rows'].append(other);r=run(s)
        self.assertTrue(r['locked']);self.assertEqual(r['worst_observed_stop'],'130')

    def test_long_two_stops_bound_min(self):
        s=snapshot();p=s['positions']['rows'][0];p.update(positionAmt='60',positionSide='LONG')
        s['algo_orders']['rows']=[{**s['algo_orders']['rows'][0],'positionSide':'LONG','side':'SELL','triggerPrice':'95','quantity':'30'},{**s['algo_orders']['rows'][0],'algoId':10,'positionSide':'LONG','side':'SELL','triggerPrice':'90','quantity':'30'}]
        r=run(s);self.assertTrue(r['locked']);self.assertEqual(r['worst_observed_stop'],'90')

    def test_no_stops_complete_is_known_partial(self):
        s=snapshot();s['algo_orders']['rows']=[];r=run(s);self.assertFalse(r['locked']);self.assertEqual(r['coverage_qty'],'0')

    def test_explicit_zero_position_is_flat_only_when_complete(self):
        s=snapshot();s['positions']['rows'][0]['positionAmt']='0';self.assertEqual(run(s)['status'],'FLAT_CONFIRMED')

    def test_bad_position_not_flat(self):
        s=snapshot();s['positions']['rows'][0]['positionAmt']=' ';self.assertEqual(run(s)['status'],'UNKNOWN')

    def test_multiple_active_legs_no_first_row_guess(self):
        s=snapshot();s['positions']['rows'].append({**s['positions']['rows'][0],'positionAmt':'20','positionSide':'LONG'});self.assertEqual(run(s)['status'],'UNKNOWN')

    def test_position_sign_conflict_unknown(self):
        s=snapshot();s['positions']['rows'][0]['positionAmt']='60';self.assertEqual(run(s)['status'],'UNKNOWN')

    def test_one_way_both_matches_both(self):
        s=snapshot();s['positions']['rows'][0]['positionSide']='BOTH'
        for row in s['algo_orders']['rows']:row['positionSide']='BOTH'
        self.assertTrue(run(s)['locked'])

    def test_unsupported_trailing_is_unknown(self):
        s=snapshot();s['algo_orders']['rows'][0]['orderType']='TRAILING_STOP_MARKET';self.assertIsNone(run(s)['locked'])

    def test_missing_algo_type_unknown(self):
        s=snapshot();del s['algo_orders']['rows'][0]['algoType'];self.assertIsNone(run(s)['locked'])

    def test_partial_filled_ordinary_uses_remaining(self):
        s=snapshot();s['algo_orders']['rows']=[];s['ordinary_orders']['rows']=[{'symbol':SYMBOL,'positionSide':'SHORT','side':'BUY','type':'STOP','status':'PARTIALLY_FILLED','orderId':9,'stopPrice':'120','origQty':'60','executedQty':'40','reduceOnly':True,'closePosition':False,'workingType':'MARK_PRICE'}]
        r=run(s);self.assertFalse(r['locked']);self.assertEqual(r['coverage_qty'],'20')

    def test_no_input_mutation(self):
        s=snapshot();before=copy.deepcopy(s);run(s);self.assertEqual(s,before)

    def test_contract_price_cannot_borrow_mark_reference(self):
        s=snapshot();s['algo_orders']['rows'][0]['workingType']='CONTRACT_PRICE';r=run(s)
        self.assertIsNone(r['locked']);self.assertIn('algo_orders:WORKING_PRICE_REFERENCE_UNVERIFIED',r['reasons'])

    def test_algo_partial_original_quantity_is_not_remaining(self):
        s=snapshot();s['algo_orders']['rows'][0]['algoStatus']='PARTIALLY_FILLED';r=run(s)
        self.assertIsNone(r['locked']);self.assertIn('algo_orders:ALGO_REMAINING_QUANTITY_UNVERIFIED',r['reasons'])

if __name__=='__main__':
    suite=unittest.defaultTestLoader.loadTestsFromTestCase(ProjectionTest)
    result=unittest.TextTestRunner(verbosity=1).run(suite)
    receipt={'tests':result.testsRun,'passed':result.wasSuccessful(),'failures':len(result.failures),'errors':len(result.errors),'scope':'PURE_LOCAL_CANDIDATE_ONLY','live_account_queried':False,'server_deployed':False}
    Path(__file__).with_name('PROTECTION_PROJECTION_CANDIDATE_TEST_RECEIPT.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
    raise SystemExit(0 if result.wasSuccessful() else 1)
