"""Isolated display-only candidate; pure input/output, no API, auth, order or files.

This is not wired to production. Completeness must be established by a separately
audited read-only gateway; screenshot prices are never substituted for API data.
"""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any

STOP_TYPES = {'STOP', 'STOP_MARKET'}
TP_TYPES = {'TAKE_PROFIT', 'TAKE_PROFIT_MARKET'}
PLAIN_TYPES = {'LIMIT', 'MARKET'}
TERMINAL = {'CANCELED', 'CANCELLED', 'EXPIRED', 'REJECTED', 'FILLED', 'FINISHED'}
ACTIVE = {'NEW', 'PARTIALLY_FILLED'}


def amount(value: Any) -> Decimal | None:
    if isinstance(value, bool) or not isinstance(value, (str, int, float, Decimal)):
        return None
    if isinstance(value, str) and (not value.strip() or value != value.strip()):
        return None
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else None
    except (InvalidOperation, ValueError):
        return None


def timestamp(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return result.astimezone(timezone.utc) if result.tzinfo is not None else None
    except ValueError:
        return None


def identifier(value: Any) -> str | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int) and value > 0:
        return str(value)
    if isinstance(value, str) and value.isascii() and value.isdigit() and int(value) > 0:
        return str(int(value))
    return None


def evaluate(snapshot: dict[str, Any], *, expected_symbol: str,
             as_of: datetime, max_age_seconds: int) -> dict[str, Any]:
    """Report observed order coverage; never promises execution or alters orders.

    Each source: ok=True, complete=True, scope_symbol, fetched_at (UTC-aware), rows.
    Caller supplies freshness tolerance. No default silently asserts freshness.
    """
    if as_of.tzinfo is None or max_age_seconds <= 0:
        raise ValueError('explicit aware as_of and positive freshness tolerance required')
    result: dict[str, Any] = {'status': 'UNKNOWN', 'required': None, 'locked': None,
        'symbol': expected_symbol, 'position_qty': None, 'stop_orders': [],
        'take_profit_orders': [], 'coverage_qty': None, 'worst_observed_stop': None,
        'source_times': {}, 'reasons': [], 'display_only': True,
        'execution_guaranteed': False, 'automatic_trading': False}
    def reason(text: str) -> None:
        result['reasons'].append(text)
    sources: dict[str, list[dict[str, Any]]] = {}
    for key in ('positions', 'ordinary_orders', 'algo_orders'):
        source = snapshot.get(key)
        if not isinstance(source, dict) or source.get('ok') is not True or source.get('complete') is not True:
            reason(key + ':NOT_COMPLETE')
            continue
        stamp = timestamp(source.get('fetched_at'))
        rows = source.get('rows')
        if source.get('scope_symbol') != expected_symbol or not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            reason(key + ':SCHEMA_OR_SCOPE_INVALID')
            continue
        if stamp is None or not 0 <= (as_of.astimezone(timezone.utc) - stamp).total_seconds() <= max_age_seconds:
            reason(key + ':TIMESTAMP_MISSING_STALE_OR_FUTURE')
            continue
        result['source_times'][key] = stamp.isoformat()
        sources[key] = rows
    positions = []
    for row in sources.get('positions', []):
        qty = amount(row.get('positionAmt'))
        side = row.get('positionSide')
        if row.get('symbol') != expected_symbol or qty is None or side not in {'BOTH', 'LONG', 'SHORT'}:
            reason('positions:ROW_INVALID')
            continue
        if side == 'LONG' and qty < 0 or side == 'SHORT' and qty > 0:
            reason('positions:SIDE_QUANTITY_CONFLICT')
            continue
        if qty != 0:
            positions.append((row, qty))
    if len(positions) > 1:
        reason('positions:MULTIPLE_ACTIVE_LEGS_REQUIRES_PER_LEG_VIEW')
    if result['reasons']:
        return result
    if not positions:
        result.update(status='FLAT_CONFIRMED', required=False, locked=None, position_qty='0', coverage_qty='0')
        return result
    position, signed_qty = positions[0]
    qty = abs(signed_qty)
    result.update(required=True, position_qty=str(qty))
    close_side = 'SELL' if signed_qty > 0 else 'BUY'
    reference = amount(position.get('markPrice'))
    if reference is None or reference <= 0:
        reason('positions:MARK_REFERENCE_UNKNOWN')
        return result
    normalized: dict[tuple[str, str], dict[str, Any]] = {}
    ordinary_ids = {identifier(row.get('orderId')) for row in sources['ordinary_orders']}
    for source_key in ('ordinary_orders', 'algo_orders'):
        is_algo = source_key == 'algo_orders'
        for row in sources[source_key]:
            if is_algo and row.get('algoType') != 'CONDITIONAL':
                reason(source_key + ':ALGO_TYPE_UNKNOWN')
                continue
            status = row.get('algoStatus') if is_algo else row.get('status')
            if status in TERMINAL:
                continue
            if status not in ACTIVE:
                reason(source_key + ':STATUS_UNKNOWN')
                continue
            if is_algo and status == 'PARTIALLY_FILLED':
                # CM remaining-size schema has not been verified. Never treat
                # original algo quantity as the currently outstanding quantity.
                reason(source_key + ':ALGO_REMAINING_QUANTITY_UNVERIFIED')
                continue
            if row.get('symbol') != expected_symbol:
                reason(source_key + ':SYMBOL_MISMATCH')
                continue
            order_side = row.get('positionSide')
            if order_side not in {'LONG', 'SHORT', 'BOTH'}:
                reason(source_key + ':POSITION_SIDE_UNKNOWN')
                continue
            if order_side != position['positionSide']:
                continue
            typ = row.get('orderType') if is_algo else row.get('type', row.get('origType'))
            if typ not in STOP_TYPES | TP_TYPES | PLAIN_TYPES:
                reason(source_key + ':UNSUPPORTED_ORDER_TYPE')
                continue
            if typ in PLAIN_TYPES:
                continue
            if row.get('side') not in {'BUY', 'SELL'}:
                reason(source_key + ':SIDE_UNKNOWN')
                continue
            if row['side'] != close_side:
                continue
            flags = row.get('reduceOnly'), row.get('closePosition')
            if not all(isinstance(flag, bool) for flag in flags):
                reason(source_key + ':BOOLEAN_SCHEMA_INVALID')
                continue
            if not any(flags):
                continue
            if row.get('workingType') != 'MARK_PRICE':
                # CONTRACT_PRICE needs its own fresh contract-price input; the
                # current candidate intentionally has no such verified adapter.
                reason(source_key + ':WORKING_PRICE_REFERENCE_UNVERIFIED')
                continue
            trigger = amount(row.get('triggerPrice') if is_algo else row.get('stopPrice'))
            quantity = qty if flags[1] else amount(row.get('quantity') if is_algo else row.get('origQty'))
            if not is_algo and not flags[1]:
                executed = amount(row.get('executedQty', '0' if status == 'NEW' else None))
                if quantity is None or executed is None or executed < 0 or executed > quantity:
                    reason(source_key + ':EXECUTED_QUANTITY_UNKNOWN')
                    continue
                quantity -= executed
            oid = identifier(row.get('algoId') if is_algo else row.get('orderId'))
            if trigger is None or trigger <= 0 or quantity is None or quantity <= 0 or oid is None:
                reason(source_key + ':PRICE_QUANTITY_OR_ID_INVALID')
                continue
            kind = 'STOP' if typ in STOP_TYPES else 'TAKE_PROFIT'
            adverse = trigger < reference if signed_qty > 0 else trigger > reference
            if kind == 'STOP' and not adverse or kind == 'TAKE_PROFIT' and adverse:
                reason(source_key + ':TRIGGER_DIRECTION_UNCONFIRMED')
                continue
            child_id = identifier(row.get('actualOrderId')) if is_algo else None
            # Parent and already-active child are one exit instruction. A live
            # parent+child pair requires reconciliation, never double counting.
            if child_id is not None and child_id in ordinary_ids:
                reason(source_key + ':PARENT_CHILD_RECONCILIATION_REQUIRED')
                continue
            key = source_key, oid
            item = {'source': source_key, 'id': oid, 'kind': kind, 'type': typ,
                    'trigger_price': str(trigger), 'quantity': str(min(quantity, qty)),
                    'reduce_only': flags[0], 'close_position': flags[1],
                    'working_type': row.get('workingType'), 'price_protect': row.get('priceProtect')}
            if key in normalized and normalized[key] != item:
                reason(source_key + ':CONFLICTING_DUPLICATE_ID')
            normalized[key] = item
    result['stop_orders'] = [row for row in normalized.values() if row['kind'] == 'STOP']
    result['take_profit_orders'] = [row for row in normalized.values() if row['kind'] == 'TAKE_PROFIT']
    if result['reasons']:
        return result
    coverage = min(qty, sum((Decimal(row['quantity']) for row in result['stop_orders']), Decimal(0)))
    stops = [Decimal(row['trigger_price']) for row in result['stop_orders']]
    result.update(coverage_qty=str(coverage), locked=coverage >= qty,
                  status='OBSERVED_STOP_COVERAGE' if coverage >= qty else 'STOP_COVERAGE_NOT_FOUND_OR_PARTIAL')
    if stops:
        # Conservative observed bound, not a unique executable fill price.
        result['worst_observed_stop'] = str(min(stops) if signed_qty > 0 else max(stops))
    return result
