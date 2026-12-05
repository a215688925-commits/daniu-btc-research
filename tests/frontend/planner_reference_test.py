"""Independent Decimal oracle for manual BTCUSD_PERP simulations.

No network, account, application startup, historical replay or file writes.
Node only loads planner.js and receives fictitious JSON through stdin.
Reference PnL uses the algebraic price-difference form, independently of the
planner's inverse-price subtraction. Classification/floors have no epsilon.
"""
from __future__ import annotations

import json
from decimal import Decimal, localcontext
from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[2]
D = Decimal


def fixture(**patch):
    return {
        "symbol": "BTCUSD_PERP", "direction": "LONG",
        "stage": "LIVE_VALIDATION", "regime": "NEUTRAL_REGIME",
        "quantity": "10", "contract_size_usd": "100", "equity_btc": "0.5",
        "entry_price": "40000", "stop_price": "36000",
        "current_open_risk_btc": "0", **patch,
    }


def calculate_many(inputs):
    script = """
const fs = require('node:fs');
const {calculate} = require('./frontend/workbench/planner.js');
const inputs = JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(inputs.map(calculate)));
"""
    process = subprocess.run(
        ["node", "-e", script], cwd=ROOT, input=json.dumps(inputs),
        capture_output=True, text=True, timeout=15, check=True,
    )
    return json.loads(process.stdout)


def reference(v):
    with localcontext() as ctx:
        ctx.prec = 100
        q, c, equity, entry, stop, existing = (
            D(str(v[k])) for k in ("quantity", "contract_size_usd", "equity_btc",
                                  "entry_price", "stop_price", "current_open_risk_btc")
        )
        direction = D(1) if v["direction"] == "LONG" else D(-1)

        def pnl(exit_price):
            return direction * q * c * (exit_price - entry) / (entry * exit_price)

        single_rate = D("0.005") if v["stage"] == "LIVE_VALIDATION" else D("0.0075")
        total_budget = D("0.0135") * equity
        budget = min(single_rate * equity, max(D(0), total_budget - existing))
        ceiling = D(2) if v["stage"] == "NORMAL" and v["regime"] == "BULL_REGIME_CONFIRMED" else D(1)
        risk = -pnl(stop)
        target = D(str(v["target_price"])) if v.get("target_price") not in (None, "") else None
        return {
            "risk": risk, "budget": budget, "total_budget": total_budget,
            "leverage": q * c / (equity * entry),
            # Cross products avoid first rounding a repeating unit-risk decimal.
            "max_risk": int((budget * entry * stop) // (c * abs(stop - entry))),
            "max_leverage": int((ceiling * equity * entry) // c),
            "within_risk": (q * c * abs(stop - entry) <= budget * entry * stop
                            and q * c * abs(stop - entry) <= (total_budget - existing) * entry * stop),
            "reward": pnl(target) if target is not None else None,
            "rr": abs(target - entry) * stop / (target * abs(stop - entry)) if target is not None else None,
            "scenarios": [
                (bps, fill, -pnl(fill))
                for bps in (0, 10, 25)
                for fill in [stop * (D(1) - direction * D(bps) / D(10000))]
            ],
        }


class PlannerReferenceTests(unittest.TestCase):
    def assert_decimal_close(self, observed, expected):
        # Tolerance is only for displaying a Number, never for gate decisions.
        difference = abs(D(str(observed)) - expected)
        self.assertLessEqual(difference, max(abs(expected) * D("1e-12"), D("1e-18")))

    def test_long_short_asymmetry_and_bitcoin_units(self):
        cases = [fixture(target_price="48000"),
                 fixture(direction="SHORT", stop_price="44000", target_price="32000")]
        results = calculate_many(cases)
        for case, result in zip(cases, results):
            with self.subTest(direction=case["direction"]):
                expected = reference(case)
                self.assertTrue(result["ok"])
                self.assert_decimal_close(result["quantity"]["risk_btc"], expected["risk"])
                self.assert_decimal_close(result["quantity"]["effective_leverage"], expected["leverage"])
                self.assert_decimal_close(result["target"]["reward_btc"], expected["reward"])
                self.assert_decimal_close(result["target"]["rr"], expected["rr"])
                self.assertEqual(result["quantity"]["within_risk_budget"], expected["within_risk"])
                self.assertEqual(result["limits"]["max_contracts_risk"], expected["max_risk"])
                self.assertEqual(result["limits"]["max_contracts_leverage"], expected["max_leverage"])
        self.assertNotEqual(reference(cases[0])["risk"], reference(cases[1])["risk"])
        # Identical dollar moves need not have identical BTC R:R.
        self.assertEqual(reference(cases[0])["rr"], D("1.5"))
        self.assertEqual(reference(cases[1])["rr"], D("2.75"))

    def test_adverse_slippage_fill_direction_and_loss(self):
        cases = [fixture(), fixture(direction="SHORT", stop_price="44000")]
        for case, result in zip(cases, calculate_many(cases)):
            last_loss = D(-1)
            for observed, (bps, fill, risk) in zip(result["scenarios"], reference(case)["scenarios"]):
                with self.subTest(direction=case["direction"], bps=bps):
                    self.assertEqual(observed["slippage_bps"], bps)
                    self.assert_decimal_close(observed["fill_price"], fill)
                    self.assert_decimal_close(observed["risk_btc"], risk)
                    self.assertGreater(risk, last_loss)
                    last_loss = risk

    def test_target_conversion_exact_two_r_and_floor_boundary(self):
        # LONG T = 1 / (1/E - R*abs(1/E-1/S)); E=100,S=80,R=2 -> T=200.
        case = fixture(quantity="1", equity_btc="100", entry_price="100", stop_price="80", target_price="200")
        result = calculate_many([case])[0]
        expected = reference(case)
        self.assertEqual(expected["rr"], D(2))
        self.assertTrue(result["target"]["has_2r_reference"])
        self.assertEqual(result["limits"]["max_contracts_risk"], expected["max_risk"])

    def test_target_conversion_exact_minimum_rr(self):
        case = fixture(quantity="1", equity_btc="100", entry_price="100", stop_price="90", target_price="125")
        result = calculate_many([case])[0]
        self.assertEqual(reference(case)["rr"], D("1.8"))
        self.assertTrue(result["target"]["meets_minimum_rr"])
        self.assertFalse(result["target"]["has_2r_reference"])

    def test_decimal_input_just_below_budget_boundary_never_rounds_into_permission(self):
        case = fixture(quantity="3", entry_price="40000", stop_price="32000", equity_btc="0.37499999999999999")
        result = calculate_many([case])[0]
        expected = reference(case)
        self.assertEqual(expected["max_risk"], 2)
        self.assertFalse(expected["within_risk"])
        # Refusing unsupported precision is also safe; accepting it must honor it.
        if result["ok"]:
            self.assertEqual(result["limits"]["max_contracts_risk"], expected["max_risk"])
            self.assertFalse(result["quantity"]["within_risk_budget"])
        else:
            self.assertIn(result["status"], ("INVALID_INPUT", "CALCULATION_UNAVAILABLE"))

    def test_zero_and_exhausted_budget(self):
        cases = [fixture(quantity="0", target_price="48000"),
                 fixture(current_open_risk_btc="0.00675"),
                 fixture(current_open_risk_btc="0.00676")]
        for case, result in zip(cases, calculate_many(cases)):
            expected = reference(case)
            self.assertTrue(result["ok"])
            self.assert_decimal_close(result["quantity"]["risk_btc"], expected["risk"])
            self.assertEqual(result["limits"]["max_contracts_risk"], expected["max_risk"])
            self.assertEqual(result["quantity"]["within_risk_budget"], expected["within_risk"])
            if case["quantity"] == "0":
                self.assertEqual(result["target"]["reward_btc"], 0)
                self.assert_decimal_close(result["target"]["rr"], D("1.5"))

    def test_number_input_just_below_budget_boundary(self):
        case = fixture(quantity="3", entry_price="40000", stop_price="32000", equity_btc=0.37499999999999994)
        result = calculate_many([case])[0]
        expected = reference(case)
        self.assertEqual(expected["max_risk"], 2)
        if result["ok"]:
            self.assertEqual(result["limits"]["max_contracts_risk"], 2)
            self.assertFalse(result["quantity"]["within_risk_budget"])

    def test_invalid_direction_stop_target_and_unknown_face_value(self):
        patches = [{"direction": "BUY"}, {"direction": "SHORT"},
                   {"stop_price": "40000"}, {"target_price": "39000"},
                   {"contract_size_usd": None}, {"contract_size_usd": ""},
                   {"contract_size_usd": "UNKNOWN"}, {"contract_size_usd": "0"},
                   {"symbol": "BTCUSDT"}, {"quantity": "0.5"}]
        for patch, result in zip(patches, calculate_many([fixture(**patch) for patch in patches])):
            with self.subTest(patch=patch):
                self.assertFalse(result["ok"])
                self.assertIsNone(result["quantity"])
                self.assertIsNone(result["limits"])

    def test_no_metadata_default_and_simulation_scope(self):
        missing = fixture()
        del missing["contract_size_usd"]
        result = calculate_many([missing])[0]
        self.assertFalse(result["ok"])
        for result in calculate_many([fixture(), fixture(quantity="0"), missing]):
            self.assertTrue(result["simulation_only"])
            self.assertEqual(result["authorization"], "NO_TRADE_AUTHORIZATION")
            self.assertNotIn("liquidation_price", result)
            self.assertNotIn("executable_contracts", result)


if __name__ == "__main__":
    unittest.main(verbosity=2)
