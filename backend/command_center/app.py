from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import pathlib
import time
from datetime import datetime, timezone
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

ROOT = pathlib.Path(__file__).resolve().parent
# Static UI: local overrides in ./static (icons, manifest), otherwise the shared dashboard UI in ../../frontend.
SHARED_STATIC = ROOT.parent.parent / "frontend" / "dashboard" / "static"
DATA = ROOT / "data"
EVENTS = DATA / "events.jsonl"
MONITOR_STATE = DATA / "monitor_state.json"
OBSERVER_DIR = DATA / "shadow_observer"


def load_env(path: pathlib.Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for raw in path.read_text(encoding="utf-8").splitlines():
        raw = raw.strip()
        if not raw or raw.startswith("#") or "=" not in raw:
            continue
        k, v = raw.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out
APP_ENV = load_env(ROOT / ".env")


def cfg(key: str, default: str = "") -> str:
    """Process environment wins over the local .env file; nothing is hard-coded."""
    return os.environ.get(key) or APP_ENV.get(key, default)


# Optional data directories written by the research collectors (all relative to ./data by default).
V5_ROOT = pathlib.Path(cfg("V5_DATA_DIR", str(DATA / "v5")))
PHASE2_V1_ROOT = pathlib.Path(cfg("PHASE2_V1_DIR", str(DATA / "phase2_v1")))
PHASE2_ROOT = pathlib.Path(cfg("PHASE2_DIR", str(DATA / "phase2_minimal")))
USER = cfg("DASHBOARD_USER", "admin")
PASSWORD = cfg("DASHBOARD_PASSWORD")
SESSION_SECRET = cfg("SESSION_SECRET")
NTFY_BASE = cfg("NTFY_BASE", "https://ntfy.sh").rstrip("/")
NTFY_TOPIC = cfg("NTFY_TOPIC")
# Read-only market/account gateway and decision journal are separate services you run yourself.
BINANCE_TOKEN = cfg("GATEWAY_TOKEN")
JOURNAL_TOKEN = cfg("JOURNAL_TOKEN")
BINANCE = cfg("GATEWAY_BASE", "http://127.0.0.1:8001").rstrip("/")
JOURNAL = cfg("JOURNAL_BASE", "http://127.0.0.1:8002").rstrip("/")
SESSION_MAX_AGE = 60 * 60 * 24 * 30

app = FastAPI(title="Daniu BTC Command Center", version="0.2.0", docs_url=None, redoc_url=None, openapi_url=None)
monitor_task: asyncio.Task | None = None
login_failures: dict[str, list[float]] = {}


class LoginBody(BaseModel):
    username: str
    password: str


def utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def read_json(path: pathlib.Path) -> dict[str, Any] | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
def session_value(ts: int) -> str:
    body = f"{USER}:{ts}"
    sig = hmac.new(SESSION_SECRET.encode(), body.encode(), hashlib.sha256).hexdigest()
    return f"{ts}.{sig}"


def session_ok(request: Request) -> bool:
    raw = request.cookies.get("btc_cc_session", "")
    try:
        ts_s, sig = raw.split(".", 1)
        ts = int(ts_s)
    except Exception:
        return False
    if ts > int(time.time()) + 60 or int(time.time()) - ts > SESSION_MAX_AGE:
        return False
    expected = session_value(ts).split(".", 1)[1]
    return hmac.compare_digest(sig, expected)


def require_auth(request: Request) -> None:
    if not session_ok(request):
        raise HTTPException(status_code=401, detail="AUTH_REQUIRED")


def append_event(kind: str, level: str, message: str, data: dict[str, Any] | None = None) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    row = {"at": utc_iso(), "kind": kind, "level": level, "message": message, "data": data or {}}
    with EVENTS.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")


def recent_events(limit: int = 30) -> list[dict[str, Any]]:
    if not EVENTS.exists():
        return []
    lines = EVENTS.read_text(encoding="utf-8").splitlines()[-limit:]
    out = []
    for line in reversed(lines):
        try:
            out.append(json.loads(line))
        except Exception:
            pass
    return out
async def api_get(client: httpx.AsyncClient, base: str, path: str, token: str | None = None) -> tuple[bool, Any]:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    try:
        r = await client.get(base + path, headers=headers, timeout=8)
        if r.status_code == 200:
            return True, r.json()
        return False, {"status_code": r.status_code, "detail": r.text[:160]}
    except Exception as exc:
        return False, {"error": type(exc).__name__, "detail": str(exc)[:160]}


def as_float(value: Any) -> float | None:
    try:
        return float(value)
    except Exception:
        return None


def protective_stop(position: dict[str, Any] | None, orders: list[dict[str, Any]]) -> dict[str, Any]:
    if not position:
        return {"required": False, "locked": True, "stop_price": None, "coverage_qty": 0.0, "orders": []}
    qty = abs(as_float(position.get("positionAmt")) or 0.0)
    if qty == 0:
        return {"required": False, "locked": True, "stop_price": None, "coverage_qty": 0.0, "orders": []}
    close_side = "SELL" if float(position.get("positionAmt", 0)) > 0 else "BUY"
    matches, covered = [], 0.0
    for order in orders or []:
        typ = str(order.get("type") or order.get("origType") or "").upper()
        stop = as_float(order.get("stopPrice")) or 0.0
        closing = bool(order.get("reduceOnly")) or bool(order.get("closePosition"))
        if order.get("side") != close_side or "STOP" not in typ or stop <= 0 or not closing:
            continue
        oqty = qty if bool(order.get("closePosition")) else abs(as_float(order.get("origQty")) or 0.0)
        covered += oqty
        matches.append({"order_id": order.get("orderId"), "stop_price": stop, "coverage_qty": oqty})
    locked = covered + 1e-9 >= qty
    stops = [x["stop_price"] for x in matches]
    return {"required": True, "locked": locked, "stop_price": min(stops) if stops else None,
            "coverage_qty": covered, "position_qty": qty, "orders": matches}
def risk_increasing_orders(position: dict[str, Any] | None, orders: list[dict[str, Any]]) -> list[dict[str, Any]]:
    side = (position or {}).get("positionSide")
    out = []
    for order in orders or []:
        if bool(order.get("reduceOnly")) or bool(order.get("closePosition")):
            continue
        o_side = str(order.get("side") or "").upper()
        increases = (side == "LONG" and o_side == "BUY") or (side == "SHORT" and o_side == "SELL") or not position
        if increases:
            out.append({k: order.get(k) for k in ("orderId", "type", "side", "price", "stopPrice", "origQty", "status")})
    return out


def decision_age_minutes(latest: dict[str, Any] | None) -> float | None:
    if not latest or not latest.get("created_at"):
        return None
    raw = str(latest["created_at"])
    try:
        d = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
        return round((datetime.now(timezone.utc) - d).total_seconds() / 60, 1)
    except Exception:
        return None


def market_view(market: dict[str, Any], position: dict[str, Any] | None) -> dict[str, Any]:
    tfs = market.get("timeframes") or {}
    price = as_float((position or {}).get("markPrice"))
    if price is None:
        live = (tfs.get("15m") or {}).get("liveBar") or {}
        price = as_float(live.get("close")) or as_float((tfs.get("15m") or {}).get("lastClose"))
    rows = {}
    for tf in ("15m", "1h", "4h", "1d"):
        x = tfs.get(tf) or {}
        rows[tf] = {k: x.get(k) for k in (
            "lastClose", "ema20", "ema50", "ema200", "rsi14", "atr14",
            "high20", "low20", "volumeRatio20", "structure", "aboveEma200")}
    structures = [rows[x].get("structure") for x in ("15m", "1h", "4h")]
    if structures.count("BULLISH") >= 2:
        regime_hint = "BULLISH_ALIGNMENT"
    elif structures.count("BEARISH") >= 2:
        regime_hint = "BEARISH_ALIGNMENT"
    else:
        regime_hint = "MIXED"
    return {"price": price, "timeframes": rows, "regime_hint": regime_hint,
            "regime_note": "DISPLAY_HINT_NOT_V1_2_REGIME_ENGINE"}


def evidence_freshness(value: Any, max_age_seconds: int) -> dict[str, Any]:
    """Display-only freshness policy; never changes frozen research validity."""
    try:
        stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if stamp.tzinfo is None:
            raise ValueError("timestamp requires timezone")
        seconds = (datetime.now(timezone.utc) - stamp).total_seconds()
        if seconds < -60:
            return {"at": value, "status": "FUTURE_TIMESTAMP", "age_seconds": None, "max_age_seconds": max_age_seconds}
        seconds = max(0, seconds)
        return {"at": value, "status": "FRESH" if seconds <= max_age_seconds else "STALE", "age_seconds": seconds, "max_age_seconds": max_age_seconds}
    except (ValueError, TypeError, OverflowError):
        return {"at": None, "status": "UNKNOWN", "age_seconds": None, "max_age_seconds": max_age_seconds}


def v5_view() -> dict[str, Any]:
    health = read_json(V5_ROOT / "health.json") or {}
    audit = read_json(V5_ROOT / "AUDIT.json") or {}
    state = read_json(V5_ROOT / "state.json") or {}
    derived = read_json(V5_ROOT / "derived" / "summary.json") or {}
    cp = derived.get("checkpoints") or {}
    a = cp.get("A") or {"status": "UNKNOWN"}
    return {
        "health": health.get("status", "UNKNOWN"),
        "audit": audit.get("status", "UNKNOWN"),
        "evaluator": derived.get("status", "UNKNOWN"),
        "capture_count": audit.get("capture_count", state.get("sequence")),
        "sequence": state.get("sequence"),
        "last_capture_at": health.get("last_capture_at") or state.get("last_capture_at"),
        "freshness": {
            "capture": evidence_freshness(health.get("last_capture_at") or state.get("last_capture_at"), 180),
            "audit": evidence_freshness(audit.get("generated_at_utc"), 1200),
            "derived_watermark": evidence_freshness(derived.get("last_raw_observed_at_utc"), 93600),
        },
        "checkpoints": {key: {field: value.get(field) for field in ("status", "threshold", "b1_current", "b1_at_checkpoint", "b2_at_checkpoint") if field in value} for key, value in cp.items() if isinstance(value, dict)},
        "complete_24h_count": derived.get("complete_24h_count"),
        "pending_count": derived.get("pending_count"),
        "audit_errors": audit.get("errors") or [],
        "b1_samples": derived.get("b1_sample_count"), "b2_samples": derived.get("b2_sample_count"),
        "checkpoint": f"A {a.get('b1_current', derived.get('b1_sample_count', '?'))}/{a.get('threshold', 30)} · {a.get('status', 'UNKNOWN')}",
        "point_metrics": derived.get("point_metrics") or {},
        "production_change": audit.get("production_change", derived.get("production_change", "NO_PRODUCTION_CHANGE")),
    }
def _last_json_line(path: pathlib.Path) -> dict[str, Any] | None:
    try:
        with path.open("rb") as handle:
            handle.seek(0, os.SEEK_END)
            end = handle.tell()
            if end <= 0:
                return None
            pos = end
            data = b""
            while pos > 0 and b"\n" not in data.lstrip(b"\n"):
                step = min(4096, pos)
                pos -= step
                handle.seek(pos)
                data = handle.read(step) + data
            lines = [line for line in data.splitlines() if line.strip()]
            return json.loads(lines[-1]) if lines else None
    except Exception:
        return None


def phase2_v1_view() -> dict[str, Any]:
    health = read_json(PHASE2_V1_ROOT / "data" / "health.json") or {}
    derived = read_json(PHASE2_V1_ROOT / "data" / "derived" / "summary.json") or {}
    state = read_json(PHASE2_V1_ROOT / "data" / "state.json") or {}
    latest = None
    boundary = state.get("last_boundary_ms")
    if isinstance(boundary, int):
        dt = datetime.fromtimestamp(boundary / 1000, timezone.utc)
        capture = read_json(PHASE2_V1_ROOT / "data" / "captures" / dt.strftime("%Y/%m/%d") / f"{boundary}.json")
        if capture:
            latest = {"boundary_utc": capture.get("boundary_utc"), "reference_price": capture.get("reference_price"),
                      "sources": {key: (value or {}).get("state") for key, value in (capture.get("sources") or {}).items()}}
    return {"health": health.get("status", "PAUSED_FAIL_CLOSED"), "capture_count": derived.get("capture_count", state.get("sequence", 0)),
            "complete_24h_count": derived.get("complete_24h_count", 0), "checkpoints": derived.get("checkpoints") or {},
            "latest": latest, "archive_status": "SEALED_FAILED_PROSPECTIVE_CONTINUITY"}


def phase2_view() -> dict[str, Any]:
    protocol = read_json(PHASE2_ROOT / "protocol.json") or {}
    health = read_json(PHASE2_ROOT / "derived" / "health.json") or {}
    summary = read_json(PHASE2_ROOT / "derived" / "summary.json") or {}
    latest_row = _last_json_line(PHASE2_ROOT / "derived" / "grid.ndjson")
    latest = None
    if latest_row:
        latest = {"boundary_utc": latest_row.get("boundary_utc"), "reference_price": latest_row.get("reference_price"),
                  "sources": {key: (value or {}).get("state") for key, value in (latest_row.get("sources") or {}).items()}}
    status = health.get("status") or ("WAITING_GENESIS" if protocol.get("status") == "FROZEN_PROSPECTIVE" else "NOT_STARTED")
    return {"health": status, "experiment_id": protocol.get("experiment_id"),
            "first_eligible_boundary_utc": protocol.get("first_eligible_boundary_utc"),
            "capture_count": summary.get("grid_count", 0), "complete_24h_count": summary.get("mature_24h_count", 0),
            "pending_count": max(0, int(summary.get("grid_count", 0) or 0) - int(summary.get("mature_24h_count", 0) or 0)),
            "checkpoints": summary.get("checkpoints") or {}, "latest": latest,
            "freshness": {"evaluation": evidence_freshness(health.get("checked_at_utc"), 5400), "grid_watermark": evidence_freshness((latest or {}).get("boundary_utc"), 6300)},
            "sources": summary.get("sources") or {},
            "linked_v5_events": summary.get("linked_v5_events") or {}, "raw_copy_bytes": summary.get("raw_copy_bytes", 0),
            "automatic_trading": False, "shadow_notifications": False, "production_change": "NO_PRODUCTION_CHANGE"}


def record_shadow_observer(analysis: dict[str, Any], latest: dict[str, Any] | None, summary: dict[str, Any] | None) -> dict[str, Any]:
    market = analysis.get("market") or {}
    tfs = market.get("timeframes") or {}
    live15 = (tfs.get("15m") or {}).get("liveBar") or {}
    boundary = live15.get("openTime")
    if not isinstance(boundary, int):
        return {"status":"WAITING_15M_BOUNDARY","count":0}
    OBSERVER_DIR.mkdir(parents=True, exist_ok=True)
    target = OBSERVER_DIR / f"{boundary}.json"
    required = {
        "markPrice": market.get("markPrice") is not None,
        "openInterest": bool(market.get("openInterest")),
        "exchangeInfo": bool(market.get("exchangeInfo")),
        "tf15": bool(tfs.get("15m")), "tf1h": bool(tfs.get("1h")),
        "tf4h": bool(tfs.get("4h")), "tf1d": bool(tfs.get("1d")),
    }
    payload = {
        "schema":"daniu-v1.2-shadow-observer/v1",
        "mode":"OBSERVE_ONLY_NO_SIGNAL_NO_TRADING",
        "production_change":"NO_PRODUCTION_CHANGE",
        "boundary_15m_open_ms":boundary, "observed_at_utc":utc_iso(),
        "data_complete":all(required.values()), "required_fields":required,
        "market":market, "account":analysis.get("account") or {},
        "positions":analysis.get("positions") or [], "openOrders":analysis.get("openOrders") or [],
        "latest_journal":latest,
        "review_7d":None if not summary else {k:summary.get(k) for k in ("tradeCount","consecutiveStrategyLosses","lossStreakConfirmed")},
    }
    canonical=json.dumps(payload,sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()
    payload["input_sha256"]=hashlib.sha256(canonical).hexdigest()
    if not target.exists():
        tmp=target.with_suffix('.tmp'); tmp.write_text(json.dumps(payload,sort_keys=True,separators=(",",":"),ensure_ascii=False)+'\n',encoding='utf-8'); os.replace(tmp,target)
    files=list(OBSERVER_DIR.glob('*.json'))
    return {"status":"PASS" if payload["data_complete"] else "INCOMPLETE_DATA", "count":len(files), "last_boundary_ms":boundary, "input_sha256":payload["input_sha256"]}

async def build_dashboard() -> dict[str, Any]:
    async with httpx.AsyncClient() as client:
        bh, ba, jh, jl, js = await asyncio.gather(
            api_get(client, BINANCE, "/health"),
            api_get(client, BINANCE, "/analysis/context", BINANCE_TOKEN),
            api_get(client, JOURNAL, "/health"),
            api_get(client, JOURNAL, "/decisions/latest", JOURNAL_TOKEN),
            api_get(client, JOURNAL, "/review/summary?days=7", JOURNAL_TOKEN),
        )
    binance_ok, binance_health = bh
    analysis_ok, analysis = ba
    journal_ok, journal_health = jh
    latest_ok, latest = jl
    summary_ok, summary = js
    if not analysis_ok:
        analysis = {}
    if not latest_ok:
        latest = None
    if not summary_ok:
        summary = None
    positions = analysis.get("positions") or []
    position = positions[0] if positions else None
    orders = analysis.get("openOrders") or []
    stop = protective_stop(position, orders)
    risk_orders = risk_increasing_orders(position, orders)
    risk_alerts = []
    if stop["required"] and not stop["locked"]:
        risk_alerts.append("RISK_NOT_LOCKED")
    if risk_orders:
        risk_alerts.append("PENDING_RISK_INCREASING_ORDER")
    if risk_orders and stop["required"] and not stop["locked"]:
        risk_alerts.append("PENDING_ADD_WHILE_RISK_NOT_LOCKED")
    age = decision_age_minutes(latest)
    latest_risk = (latest or {}).get("risk_state")
    risk_state = "RISK_NOT_LOCKED" if stop["required"] and not stop["locked"] else (latest_risk or "PASS")
    decision = (latest or {}).get("decision", "NO_DECISION")
    opportunity = {
        "decision": decision,
        "status": "READY_FOR_REVIEW" if decision == "SETUP_READY" else decision,
        "direction_bias": (latest or {}).get("direction_bias"),
        "strategy": (latest or {}).get("strategy"),
        "planned_entry": (latest or {}).get("planned_entry"),
        "planned_stop": (latest or {}).get("planned_stop"),
        "risk_state": latest_risk,
        "reason": (latest or {}).get("reason"),
        "decision_id": (latest or {}).get("id"),
        "created_at": (latest or {}).get("created_at"),
        "age_minutes": age,
        "stale": age is None or age > 60,
        "source": "V1.2_JOURNAL_LATEST_NOT_LIVE_SIGNAL_ENGINE",
    }
    observer = record_shadow_observer(analysis, latest, summary)
    v5 = v5_view()
    phase2 = phase2_view()
    phase2_v1 = phase2_v1_view()
    system = {
        "binance": "PASS" if binance_ok and analysis_ok else "FAIL",
        "journal": "PASS" if journal_ok else "FAIL",
        "v5_collector": v5["health"],
        "v5_audit": v5["audit"],
        "v5_evaluator": v5.get("evaluator", "UNKNOWN"),
        "notification": "CONFIGURED" if NTFY_TOPIC else "DISABLED",
        "shadow_observer": observer.get("status", "UNKNOWN"),
        "phase2_shadow": phase2.get("health", "UNKNOWN"),
    }
    return {
        "generated_at": utc_iso(),
        "version": "0.2.0",
        "system": system,
        "account": analysis.get("account") or {},
        "position": position,
        "open_order_count": len(orders),
        "protective_stop": stop,
        "risk_increasing_orders": risk_orders,
        "risk_alerts": risk_alerts,
        "risk_state": risk_state,
        "market": market_view(analysis.get("market") or {}, position),
        "opportunity": opportunity,
        "v5": v5,
        "shadow_observer": observer,
        "phase2_shadow": phase2,
        "phase2_v1_archive": phase2_v1,
        "review_7d": summary,
        "events": recent_events(20),
        "safety": {
            "automatic_trading": False,
            "order_endpoints": False,
            "binance_mode": (binance_health or {}).get("mode") if isinstance(binance_health, dict) else None,
            "production_change": "NO_PRODUCTION_CHANGE",
        },
    }


async def send_ntfy(title: str, message: str, priority: str = "default", tags: str = "chart_with_upwards_trend") -> bool:
    if not NTFY_TOPIC:
        return False
    url = f"{NTFY_BASE}/{NTFY_TOPIC}"
    headers = {"Title": title, "Priority": priority, "Tags": tags}
    try:
        async with httpx.AsyncClient() as client:
            r = await client.post(url, content=message.encode("utf-8"), headers=headers, timeout=8)
        return 200 <= r.status_code < 300
    except Exception:
        return False


def load_monitor_state() -> dict[str, Any]:
    return read_json(MONITOR_STATE) or {}


def save_monitor_state(state: dict[str, Any]) -> None:
    tmp = MONITOR_STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, MONITOR_STATE)
def position_signature(position: dict[str, Any] | None, account_confirmed: bool) -> str:
    if not account_confirmed:
        return "ACCOUNT_UNCONFIRMED"
    if not position:
        return "FLAT"
    return "|".join(str(position.get(k, "")) for k in ("positionSide", "positionAmt", "entryPrice"))


async def monitor_loop() -> None:
    await asyncio.sleep(2)
    while True:
        try:
            dash = await build_dashboard()
            old = load_monitor_state()
            account_confirmed = (dash.get("system") or {}).get("binance") == "PASS"
            previous_position = old.get("last_confirmed_position")
            if previous_position is None and (old.get("system") or {}).get("binance") == "PASS":
                previous_position = old.get("position")
            cur = {
                "initialized": True,
                "position": position_signature(dash.get("position"), account_confirmed),
                "decision_id": (dash.get("opportunity") or {}).get("decision_id"),
                "decision": (dash.get("opportunity") or {}).get("decision"),
                "risk_state": dash.get("risk_state"),
                "risk_alerts": dash.get("risk_alerts") or [],
                "v5_audit": (dash.get("v5") or {}).get("audit"),
                "system": dash.get("system"),
            }
            cur["last_confirmed_position"] = cur["position"] if account_confirmed else previous_position
            if not old.get("initialized"):
                append_event("MONITOR_BASELINE", "INFO", "Command Center monitor baseline established", cur)
                if "PENDING_ADD_WHILE_RISK_NOT_LOCKED" in cur["risk_alerts"]:
                    append_event("PENDING_ADD_WHILE_RISK_NOT_LOCKED", "CRITICAL", "Risk-increasing order exists while current position is not fully protected")
                    await send_ntfy("BTC Critical Risk", "Risk-increasing order exists while the current position has no full exchange protective stop.", "max", "rotating_light")
            else:
                if account_confirmed and previous_position is not None and cur["position"] != previous_position:
                    append_event("POSITION_STATE", "INFO", f"Position changed: {previous_position} -> {cur['position']}")
                    await send_ntfy("BTC Position Changed", f"{previous_position} -> {cur['position']}", "high", "moneybag")
                if cur["decision_id"] != old.get("decision_id") and cur["decision_id"] is not None:
                    decision = str(cur["decision"])
                    append_event("V1_2_DECISION", "INFO", f"New V1.2 Journal decision #{cur['decision_id']}: {decision}")
                    if decision == "SETUP_READY":
                        await send_ntfy("BTC Opportunity", f"V1.2 SETUP_READY · Decision #{cur['decision_id']} · Open Command Center to review.", "high", "bell")
                    elif decision == "WAIT_FOR_CONFIRMATION":
                        await send_ntfy("BTC Watch", f"WAIT_FOR_CONFIRMATION · Decision #{cur['decision_id']}", "default", "eyes")
                if cur["risk_state"] != old.get("risk_state") and cur["risk_state"] == "RISK_NOT_LOCKED":
                    append_event("RISK_NOT_LOCKED", "CRITICAL", "Open position has no detected full exchange protective stop")
                    await send_ntfy("BTC RISK_NOT_LOCKED", "Open position detected without a full exchange protective stop. Review immediately.", "max", "rotating_light")
                if "PENDING_ADD_WHILE_RISK_NOT_LOCKED" in cur["risk_alerts"] and "PENDING_ADD_WHILE_RISK_NOT_LOCKED" not in (old.get("risk_alerts") or []):
                    append_event("PENDING_ADD_WHILE_RISK_NOT_LOCKED", "CRITICAL", "Risk-increasing order exists while current position is not fully protected")
                    await send_ntfy("BTC Critical Risk", "Risk-increasing order exists while the current position has no full exchange protective stop.", "max", "rotating_light")
                if cur["v5_audit"] != old.get("v5_audit") and cur["v5_audit"] != "PASS":
                    append_event("V5_AUDIT", "CRITICAL", f"V5 audit changed to {cur['v5_audit']}")
                    await send_ntfy("BTC V5 Audit Alert", f"V5 audit = {cur['v5_audit']}", "high", "warning")
                old_system = old.get("system") or {}
                for name, status in (cur.get("system") or {}).items():
                    if status == "FAIL" and old_system.get(name) != "FAIL":
                        append_event("SYSTEM_FAIL", "CRITICAL", f"{name} changed to FAIL")
                        await send_ntfy("BTC System Alert", f"{name} changed to FAIL", "high", "warning")
            save_monitor_state(cur)
        except Exception as exc:
            append_event("MONITOR_ERROR", "ERROR", f"{type(exc).__name__}: {str(exc)[:160]}")
        await asyncio.sleep(30)
@app.on_event("startup")
async def startup() -> None:
    global monitor_task
    DATA.mkdir(parents=True, exist_ok=True)
    if not PASSWORD or not SESSION_SECRET:
        raise RuntimeError("dashboard credentials are not configured")
    monitor_task = asyncio.create_task(monitor_loop())


@app.on_event("shutdown")
async def shutdown() -> None:
    if monitor_task:
        monitor_task.cancel()


@app.get("/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "service": "btc-command-center", "version": "0.2.0",
            "automatic_trading": False, "order_endpoints": False}


@app.post("/api/login")
async def login(body: LoginBody, response: Response, request: Request) -> dict[str, Any]:
    ip = request.client.host if request.client else "unknown"
    now = time.time()
    recent = [x for x in login_failures.get(ip, []) if now - x < 60]
    login_failures[ip] = recent
    if len(recent) >= 5:
        raise HTTPException(status_code=429, detail="TOO_MANY_ATTEMPTS")
    good_user = hmac.compare_digest(body.username, USER)
    good_pass = hmac.compare_digest(body.password, PASSWORD)
    if not (good_user and good_pass):
        recent.append(now); login_failures[ip] = recent
        raise HTTPException(status_code=401, detail="INVALID_CREDENTIALS")
    login_failures.pop(ip, None)
    ts = int(time.time())
    response.set_cookie("btc_cc_session", session_value(ts), max_age=SESSION_MAX_AGE,
                        httponly=True, secure=(request.headers.get("x-forwarded-proto", "").lower() == "https"), samesite="strict", path="/")
    return {"ok": True}


@app.post("/api/logout")
async def logout(response: Response) -> dict[str, Any]:
    response.delete_cookie("btc_cc_session", path="/")
    return {"ok": True}


@app.get("/api/session")
async def session(request: Request) -> dict[str, Any]:
    return {"authenticated": session_ok(request), "user": USER if session_ok(request) else None}
@app.get("/api/dashboard")
async def dashboard(request: Request) -> dict[str, Any]:
    require_auth(request)
    return await build_dashboard()


@app.get("/api/events")
async def events(request: Request, limit: int = 50) -> dict[str, Any]:
    require_auth(request)
    limit = max(1, min(limit, 200))
    return {"events": recent_events(limit)}


@app.post("/api/notification/test")
async def notification_test(request: Request) -> dict[str, Any]:
    require_auth(request)
    ok = await send_ntfy("BTC Command Center", "Notification channel test passed.", "default", "white_check_mark")
    append_event("NOTIFICATION_TEST", "INFO" if ok else "ERROR", f"ntfy test {'passed' if ok else 'failed'}")
    return {"ok": ok}


def asset(name: str) -> pathlib.Path:
    local = ROOT / "static" / name
    return local if local.exists() else SHARED_STATIC / name


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(asset("index.html"))


@app.get("/app.js")
async def javascript() -> FileResponse:
    return FileResponse(asset("app.js"), media_type="application/javascript")


@app.get("/style.css")
async def stylesheet() -> FileResponse:
    return FileResponse(asset("style.css"), media_type="text/css")


@app.get("/manifest.webmanifest")
async def manifest() -> FileResponse:
    return FileResponse(asset("manifest.webmanifest"), media_type="application/manifest+json")


@app.get("/sw.js")
async def service_worker() -> FileResponse:
    return FileResponse(asset("sw.js"), media_type="application/javascript", headers={"Service-Worker-Allowed": "/"})


@app.get("/icon-192.png")
async def icon_192() -> FileResponse:
    return FileResponse(asset("icon-192.png"), media_type="image/png")


@app.get("/icon-512.png")
async def icon_512() -> FileResponse:
    return FileResponse(asset("icon-512.png"), media_type="image/png")


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})

@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    response.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
    return response
