"""Veytrix MT5 bridge.

Runs on a Windows PC with the MetaTrader 5 terminal installed.
The Veytrix API calls this bridge to log in with an MT5 account, to read trade
history, and to set break even on open positions when TP1 is hit. The password
is kept in memory only and is never written to disk or logged.

Setup:
    pip install MetaTrader5
    python bridge.py

Environment:
    MT5_BRIDGE_PORT   Listen port (default 8765).
    MT5_BRIDGE_TOKEN  Optional shared secret. When set, every request must send
                      "Authorization: Bearer <token>".
"""

from __future__ import annotations

import json
import math
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

try:
    import MetaTrader5 as mt5
except ImportError:  # pragma: no cover - shown at runtime on non-Windows hosts
    mt5 = None  # type: ignore[assignment]

LOCK = threading.Lock()
CONNECTED_AT: str | None = None

# Deal / position constants (MetaQuotes values, not exported as names in all versions).
DEAL_TYPE_BUY = 0
DEAL_ENTRY_IN = 0
DEAL_ENTRY_OUT = 1
DEAL_ENTRY_INOUT = 2
DEAL_ENTRY_OUT_BY = 3
DEAL_REASON_SL = 4
DEAL_REASON_TP = 5
DEAL_REASON_SO = 6
POSITION_TYPE_BUY = 0
POSITION_TYPE_SELL = 1
TRADE_ACTION_SLTP = 6
TRADE_RETCODE_PLACED = 10008
TRADE_RETCODE_DONE = 10009

# Open setups that the bridge watches for a TP1 hit. When price reaches TP1 on
# an open position, the bridge moves that position's stop loss to entry.
WATCH_LOCK = threading.RLock()
WATCHES: dict[str, dict[str, Any]] = {}
WATCH_STOP = threading.Event()
WATCH_THREAD: threading.Thread | None = None


def iso_from_seconds(seconds: Any) -> str | None:
    try:
        value = float(seconds)
    except (TypeError, ValueError):
        return None
    if value <= 0:
        return None
    return datetime.fromtimestamp(value, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def account_payload(info: Any) -> dict[str, Any]:
    return {
        "login": str(getattr(info, "login", "")),
        "name": getattr(info, "name", "") or "",
        "server": getattr(info, "server", "") or "",
        "company": getattr(info, "company", "") or "",
        "currency": getattr(info, "currency", "") or "",
        "balance": getattr(info, "balance", None),
        "equity": getattr(info, "equity", None),
        "marginFree": getattr(info, "margin_free", None),
        "leverage": getattr(info, "leverage", None),
        "connectedAt": CONNECTED_AT,
    }


def mt5_error() -> str:
    try:
        code, message = mt5.last_error()  # type: ignore[union-attr]
        return f"{message} (code {code})"
    except Exception:  # noqa: BLE001
        return "Unknown MT5 error"


def is_connected() -> bool:
    if mt5 is None:
        return False
    try:
        return mt5.account_info() is not None
    except Exception:  # noqa: BLE001
        return False


def current_account() -> dict[str, Any] | None:
    if not is_connected():
        return None
    info = mt5.account_info()  # type: ignore[union-attr]
    return account_payload(info) if info is not None else None


def do_connect(payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    global CONNECTED_AT
    if mt5 is None:
        return 503, {
            "ok": False,
            "error": "MetaTrader5 is not installed. Run: pip install MetaTrader5 on Windows.",
        }
    login_raw = str(payload.get("login", "")).strip()
    password = str(payload.get("password", ""))
    server = str(payload.get("server", "")).strip()
    if not login_raw.isdigit():
        return 400, {"ok": False, "error": "Login must be your MT5 account number."}
    if not server:
        return 400, {"ok": False, "error": "Server is required."}
    if not password:
        return 400, {"ok": False, "error": "Password is required."}

    with LOCK:
        try:
            mt5.shutdown()  # type: ignore[union-attr]
        except Exception:  # noqa: BLE001
            pass
        started = mt5.initialize(  # type: ignore[union-attr]
            login=int(login_raw),
            password=password,
            server=server,
            timeout=60_000,
        )
        if not started:
            return 401, {
                "ok": False,
                "error": f"MT5 login failed. Check the login, server and password. {mt5_error()}",
            }
        info = mt5.account_info()  # type: ignore[union-attr]
        if info is None:
            try:
                mt5.shutdown()  # type: ignore[union-attr]
            except Exception:  # noqa: BLE001
                pass
            return 401, {
                "ok": False,
                "error": f"MT5 did not return account data. {mt5_error()}",
            }
        CONNECTED_AT = datetime.now(tz=timezone.utc).isoformat().replace("+00:00", "Z")
        start_watcher()
        return 200, {
            "ok": True,
            "message": f"Connected to MT5 account {info.login} on {info.server}.",
            "account": account_payload(info),
        }


def do_disconnect() -> tuple[int, dict[str, Any]]:
    global CONNECTED_AT
    if mt5 is not None:
        with LOCK:
            try:
                mt5.shutdown()  # type: ignore[union-attr]
            except Exception:  # noqa: BLE001
                pass
    CONNECTED_AT = None
    stop_watcher()
    return 200, {"ok": True, "message": "Disconnected."}


def _time_range(days: int) -> tuple[datetime, datetime]:
    now = datetime.now(tz=timezone.utc)
    return now - timedelta(days=days), now + timedelta(days=1)


def _trade_from_deals(
    deals: list[Any],
    orders: dict[int, Any],
) -> dict[str, Any] | None:
    if not deals:
        return None
    deals = sorted(deals, key=lambda d: getattr(d, "time", 0))
    opening = [d for d in deals if getattr(d, "entry", DEAL_ENTRY_OUT) in (DEAL_ENTRY_IN, DEAL_ENTRY_INOUT)]
    closing = [d for d in deals if getattr(d, "entry", DEAL_ENTRY_IN) in (DEAL_ENTRY_OUT, DEAL_ENTRY_OUT_BY)]
    first = opening[0] if opening else deals[0]
    position_id = getattr(first, "position_id", 0)
    symbol = getattr(first, "symbol", "") or ""
    if not symbol or not position_id:
        return None

    def weighted_price(rows: list[Any]) -> float | None:
        total_volume = 0.0
        total_value = 0.0
        for row in rows:
            volume = float(getattr(row, "volume", 0) or 0)
            price = float(getattr(row, "price", 0) or 0)
            if volume > 0 and price > 0:
                total_volume += volume
                total_value += volume * price
        return round(total_value / total_volume, 8) if total_volume > 0 else None

    entry = weighted_price(opening or [first])
    if entry is None:
        return None
    volume = sum(float(getattr(d, "volume", 0) or 0) for d in (opening or [first]))
    closed = bool(closing)
    close_price = weighted_price(closing) if closed else None
    opened_at = iso_from_seconds(getattr(first, "time", 0))
    closed_at = (
        iso_from_seconds(max(getattr(d, "time", 0) for d in closing)) if closed else None
    )
    profit = round(
        sum(
            float(getattr(d, "profit", 0) or 0)
            + float(getattr(d, "commission", 0) or 0)
            + float(getattr(d, "swap", 0) or 0)
            + float(getattr(d, "fee", 0) or 0)
            for d in deals
        ),
        2,
    )
    is_buy = getattr(first, "type", DEAL_TYPE_BUY) == DEAL_TYPE_BUY
    outcome = "open"
    if closed:
        closing_reason = getattr(closing[-1], "reason", None) if closing else None
        if abs(profit) < 0.01:
            outcome = "break_even"
        elif closing_reason == DEAL_REASON_TP:
            outcome = "tp"
        elif closing_reason == DEAL_REASON_SL:
            outcome = "sl" if profit < 0 else "tp"
        elif closing_reason == DEAL_REASON_SO:
            outcome = "tp" if profit > 0 else "sl"
        else:
            outcome = "tp" if profit > 0 else "sl"

    order = orders.get(int(position_id), None)
    stop_loss = float(getattr(order, "sl", 0) or 0) if order is not None else 0.0
    take_profit = float(getattr(order, "tp", 0) or 0) if order is not None else 0.0
    comment = (getattr(first, "comment", "") or "").strip()

    return {
        "id": str(position_id),
        "ticket": int(position_id),
        "symbol": symbol,
        "direction": "bullish" if is_buy else "bearish",
        "entry": entry,
        "openPrice": entry,
        "closePrice": close_price,
        "openTime": opened_at,
        "openedAt": opened_at,
        "closeTime": closed_at,
        "closedAt": closed_at,
        "outcome": outcome,
        "volume": round(volume, 4),
        "profit": profit,
        "stopLoss": stop_loss,
        "takeProfit": take_profit,
        "comment": comment,
        "timeframe": "MT5",
    }



def _to_float(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _norm_symbol(value: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())


def _symbol_matches(position_symbol: str, signal_symbol: str) -> bool:
    """Match XAUUSD with broker suffixes such as XAUUSDm or XAUUSD.a."""
    a = _norm_symbol(position_symbol)
    b = _norm_symbol(signal_symbol)
    if not a or not b:
        return False
    if a == b:
        return True
    if len(a) >= 4 and len(b) >= 4:
        return a.startswith(b) or b.startswith(a)
    return False


def _round_price(symbol: str, price: float) -> float:
    digits = 5
    if mt5 is not None and hasattr(mt5, "symbol_info"):
        try:
            info = mt5.symbol_info(symbol)  # type: ignore[union-attr]
            if info is not None and getattr(info, "digits", None) is not None:
                digits = int(info.digits)
        except Exception:  # noqa: BLE001
            pass
    return round(float(price), max(0, min(10, digits)))


def _now_iso() -> str:
    return datetime.now(tz=timezone.utc).isoformat().replace("+00:00", "Z")


def _apply_break_even(position: Any, entry: float) -> dict[str, Any]:
    """Move one open position's stop loss to entry through TRADE_ACTION_SLTP."""
    ticket = int(getattr(position, "ticket", 0) or 0)
    symbol = str(getattr(position, "symbol", "") or "")
    is_buy = getattr(position, "type", POSITION_TYPE_BUY) == POSITION_TYPE_BUY
    old_sl = _to_float(getattr(position, "sl", 0))
    action: dict[str, Any] = {
        "ticket": ticket,
        "symbol": symbol,
        "status": "failed",
        "oldSl": old_sl,
        "newSl": None,
        "message": "",
    }
    if not ticket or not symbol:
        action["message"] = "Position has no ticket or symbol."
        return action

    new_sl = _round_price(symbol, entry)
    action["newSl"] = new_sl
    eps = max(abs(new_sl) * 1e-7, 1e-9)
    if old_sl > 0 and ((is_buy and old_sl >= new_sl - eps) or ((not is_buy) and old_sl <= new_sl + eps)):
        action["status"] = "already"
        action["message"] = "Stop loss is already at break even or better."
        return action

    price_current = _to_float(getattr(position, "price_current", 0))
    if price_current > 0:
        if is_buy and price_current <= new_sl:
            action["status"] = "skipped"
            action["message"] = "Current price is not above entry. Stop loss is unchanged."
            return action
        if not is_buy and price_current >= new_sl:
            action["status"] = "skipped"
            action["message"] = "Current price is not below entry. Stop loss is unchanged."
            return action

    if not hasattr(mt5, "order_send"):
        action["message"] = "This MetaTrader5 package cannot send orders."
        return action

    request = {
        "action": TRADE_ACTION_SLTP,
        "symbol": symbol,
        "position": ticket,
        "sl": new_sl,
        "tp": _to_float(getattr(position, "tp", 0)),
        "comment": "Veytrix break even",
    }
    try:
        result = mt5.order_send(request)  # type: ignore[union-attr]
    except Exception as error:  # noqa: BLE001
        action["message"] = f"Break-even order failed: {error}"
        return action
    if result is None:
        action["message"] = f"Break-even order failed: {mt5_error()}"
        return action
    retcode = int(getattr(result, "retcode", 0) or 0)
    if retcode in (TRADE_RETCODE_DONE, TRADE_RETCODE_PLACED):
        action["status"] = "moved"
        action["message"] = f"Stop loss moved from {old_sl} to {new_sl}."
        return action
    comment = str(getattr(result, "comment", "") or "").strip()
    action["message"] = f"Broker rejected the SL change (code {retcode}{': ' + comment if comment else ''})."
    return action


def _position_direction(position: Any) -> str:
    return "bullish" if getattr(position, "type", POSITION_TYPE_BUY) == POSITION_TYPE_BUY else "bearish"


def do_break_even(payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """Set stop loss to entry on every open position matching symbol and side."""
    if mt5 is None:
        return 503, {"ok": False, "error": "MetaTrader5 is not installed."}
    if not is_connected():
        return 409, {"ok": False, "error": "No MT5 account is logged in."}
    symbol = str(payload.get("symbol", "")).strip()
    direction = str(payload.get("direction", "")).strip().lower()
    entry = _to_float(payload.get("entry"))
    if not symbol:
        return 400, {"ok": False, "error": "Symbol is required."}
    if direction not in ("bullish", "bearish"):
        return 400, {"ok": False, "error": "Direction must be bullish or bearish."}
    if entry <= 0:
        return 400, {"ok": False, "error": "Entry price must be greater than zero."}

    lock = LOCK
    with lock:
        try:
            positions = list(mt5.positions_get() or [])  # type: ignore[union-attr]
        except Exception as error:  # noqa: BLE001
            return 500, {"ok": False, "error": f"MT5 positions read failed: {error}"}
        actions: list[dict[str, Any]] = []
        for position in positions:
            if not _symbol_matches(str(getattr(position, "symbol", "") or ""), symbol):
                continue
            if _position_direction(position) != direction:
                continue
            actions.append(_apply_break_even(position, entry))

    moved = sum(1 for action in actions if action["status"] == "moved")
    already = sum(1 for action in actions if action["status"] == "already")
    skipped = sum(1 for action in actions if action["status"] == "skipped")
    failed = sum(1 for action in actions if action["status"] == "failed")
    if not actions:
        message = f"No open MT5 position matches {symbol} ({direction})."
    elif moved:
        message = f"Break even set on {moved} MT5 position{'' if moved == 1 else 's'} for {symbol}."
        if already or skipped or failed:
            message += f" {already} already set, {skipped} skipped, {failed} failed."
    elif already and not failed:
        message = f"Stop loss on {symbol} is already at break even or better."
    elif failed:
        first = next((a for a in actions if a["status"] == "failed"), None)
        message = (first or {}).get("message") or "Break-even change failed."
    else:
        message = f"No break-even change was needed for {symbol}."
    return 200, {"ok": True, "moved": moved, "actions": actions, "message": message}


def _parse_expiry(value: Any) -> float | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return None


def _watch_key(symbol: str, direction: str, entry: float, tp1: float) -> str:
    return f"{_norm_symbol(symbol)}|{direction}|{round(entry, 6)}|{round(tp1, 6)}"


def register_watches(items: list[Any]) -> int:
    """Add or refresh TP1 watches. A triggered watch keeps its result."""
    now = time.time()
    with WATCH_LOCK:
        for key in [k for k, v in WATCHES.items() if v["expiresAt"] <= now]:
            WATCHES.pop(key, None)
        for raw in items:
            if not isinstance(raw, dict):
                continue
            symbol = str(raw.get("symbol", "")).strip()
            direction = str(raw.get("direction", "")).strip().lower()
            entry = _to_float(raw.get("entry"))
            tp1 = _to_float(raw.get("takeProfit1", raw.get("tp1")))
            if not symbol or direction not in ("bullish", "bearish") or entry <= 0 or tp1 <= 0:
                continue
            if direction == "bullish" and tp1 <= entry:
                continue
            if direction == "bearish" and tp1 >= entry:
                continue
            expires = _parse_expiry(raw.get("expiresAt")) or (now + 24 * 3600)
            key = _watch_key(symbol, direction, entry, tp1)
            existing = WATCHES.get(key)
            if existing is not None:
                existing["expiresAt"] = max(existing["expiresAt"], expires)
                continue
            WATCHES[key] = {
                "key": key,
                "symbol": symbol,
                "direction": direction,
                "entry": entry,
                "takeProfit1": tp1,
                "createdAt": _now_iso(),
                "expiresAt": expires,
                "triggered": False,
                "triggeredAt": None,
                "attempts": 0,
                "action": None,
            }
        return len(WATCHES)


def list_watches() -> list[dict[str, Any]]:
    now = time.time()
    with WATCH_LOCK:
        return [
            {
                "key": watch["key"],
                "symbol": watch["symbol"],
                "direction": watch["direction"],
                "entry": watch["entry"],
                "takeProfit1": watch["takeProfit1"],
                "triggered": watch["triggered"],
                "triggeredAt": watch["triggeredAt"],
                "attempts": watch["attempts"],
                "action": watch["action"],
                "expiresAt": datetime.fromtimestamp(watch["expiresAt"], tz=timezone.utc).isoformat().replace("+00:00", "Z"),
            }
            for watch in WATCHES.values()
            if watch["expiresAt"] > now
        ]


def unregister_watches(key: str | None = None) -> int:
    with WATCH_LOCK:
        if key:
            WATCHES.pop(key, None)
        else:
            WATCHES.clear()
        return len(WATCHES)


def _watch_loop() -> None:
    """Check open positions every 2 seconds for a TP1 hit, then set break even."""
    while not WATCH_STOP.is_set():
        if WATCH_STOP.wait(2.0):
            break
        if mt5 is None or not is_connected():
            continue
        now = time.time()
        with WATCH_LOCK:
            for key in [k for k, v in WATCHES.items() if v["expiresAt"] <= now]:
                WATCHES.pop(key, None)
            watches = [w for w in WATCHES.values() if not w["triggered"]]
        if not watches:
            continue

        with LOCK:
            try:
                positions = list(mt5.positions_get() or [])  # type: ignore[union-attr]
            except Exception:  # noqa: BLE001
                continue
            for watch in watches:
                for position in positions:
                    if not _symbol_matches(str(getattr(position, "symbol", "") or ""), watch["symbol"]):
                        continue
                    if _position_direction(position) != watch["direction"]:
                        continue
                    price = _to_float(getattr(position, "price_current", 0))
                    if price <= 0:
                        continue
                    reached = (
                        price >= watch["takeProfit1"]
                        if watch["direction"] == "bullish"
                        else price <= watch["takeProfit1"]
                    )
                    if not reached:
                        continue
                    action = _apply_break_even(position, watch["entry"])
                    with WATCH_LOCK:
                        watch["attempts"] += 1
                        watch["action"] = action
                        if action["status"] in ("moved", "already") or watch["attempts"] >= 3:
                            watch["triggered"] = True
                            watch["triggeredAt"] = _now_iso()
                    print(
                        f"[bridge] TP1 watch {watch['symbol']} {watch['direction']}: "
                        f"ticket {action['ticket']} -> {action['status']} {action.get('message', '')}",
                        flush=True,
                    )


def start_watcher() -> None:
    global WATCH_THREAD
    WATCH_STOP.clear()
    if WATCH_THREAD is not None and WATCH_THREAD.is_alive():
        return
    WATCH_THREAD = threading.Thread(target=_watch_loop, name="veytrix-break-even", daemon=True)
    WATCH_THREAD.start()


def stop_watcher() -> None:
    WATCH_STOP.set()
    with WATCH_LOCK:
        WATCHES.clear()


def do_history(days: int) -> tuple[int, dict[str, Any]]:
    if mt5 is None:
        return 503, {"ok": False, "error": "MetaTrader5 is not installed."}
    if not is_connected():
        return 409, {"ok": False, "error": "No MT5 account is logged in."}
    days = max(1, min(days, 365 * 5))
    date_from, date_to = _time_range(days)
    with LOCK:
        try:
            deals = list(mt5.history_deals_get(date_from, date_to) or [])  # type: ignore[union-attr]
            order_rows = list(mt5.history_orders_get(date_from, date_to) or [])  # type: ignore[union-attr]
            open_positions = list(mt5.positions_get() or [])  # type: ignore[union-attr]
        except Exception as error:  # noqa: BLE001
            return 500, {"ok": False, "error": f"MT5 history read failed: {error}"}

    orders: dict[int, Any] = {}
    for order in order_rows:
        pid = int(getattr(order, "position_id", 0) or 0)
        if pid and (pid not in orders or getattr(order, "time_setup", 0) < getattr(orders[pid], "time_setup", 0)):
            orders[pid] = order

    grouped: dict[int, list[Any]] = {}
    for deal in deals:
        pid = int(getattr(deal, "position_id", 0) or 0)
        if pid:
            grouped.setdefault(pid, []).append(deal)

    rows: list[dict[str, Any]] = []
    seen: set[int] = set()
    for pid, position_deals in grouped.items():
        row = _trade_from_deals(position_deals, orders)
        if row is not None:
            rows.append(row)
            seen.add(pid)

    for position in open_positions:
        pid = int(getattr(position, "ticket", 0) or 0)
        if not pid or pid in seen:
            continue
        opened_at = iso_from_seconds(getattr(position, "time", 0))
        entry = float(getattr(position, "price_open", 0) or 0)
        if not opened_at or entry <= 0:
            continue
        rows.append(
            {
                "id": str(pid),
                "ticket": pid,
                "symbol": getattr(position, "symbol", "") or "",
                "direction": "bullish"
                if getattr(position, "type", POSITION_TYPE_BUY) == POSITION_TYPE_BUY
                else "bearish",
                "entry": entry,
                "openPrice": entry,
                "closePrice": None,
                "openTime": opened_at,
                "openedAt": opened_at,
                "closeTime": None,
                "closedAt": None,
                "outcome": "open",
                "volume": float(getattr(position, "volume", 0) or 0),
                "profit": float(getattr(position, "profit", 0) or 0),
                "stopLoss": float(getattr(position, "sl", 0) or 0),
                "takeProfit": float(getattr(position, "tp", 0) or 0),
                "comment": (getattr(position, "comment", "") or "").strip(),
                "timeframe": "MT5",
            }
        )

    rows.sort(key=lambda r: r.get("openTime") or "", reverse=True)
    return 200, {"ok": True, "trades": rows}


TRADE_ACTION_DEAL = 1
ORDER_TYPE_BUY = 0
ORDER_TYPE_SELL = 1
ORDER_FILLING_FOK = 0
ORDER_FILLING_IOC = 1
ORDER_FILLING_RETURN = 2
ORDER_TIME_GTC = 0
TRADE_RETCODE_INVALID_FILL = 10030

# Market order used by Veytrix auto trading.
def _resolve_symbol(symbol: str) -> str | None:
    """Find the broker symbol, allowing suffixes such as XAUUSDm or XAUUSD.a."""
    if mt5 is None or not symbol:
        return None
    wanted = _norm_symbol(symbol)
    try:
        if mt5.symbol_select(symbol, True):
            return symbol
    except Exception:  # noqa: BLE001
        pass
    try:
        symbols = mt5.symbols_get() or []
    except Exception:  # noqa: BLE001
        return None
    candidates: list[str] = []
    for item in symbols:
        name = str(getattr(item, "name", "") or "")
        if not name:
            continue
        norm = _norm_symbol(name)
        if norm == wanted:
            return name
        if len(norm) >= 4 and len(wanted) >= 4 and norm.startswith(wanted):
            candidates.append(name)
    for name in sorted(candidates, key=len):
        try:
            if mt5.symbol_select(name, True):
                return name
        except Exception:  # noqa: BLE001
            continue
    return None


def _symbol_payload(info: Any) -> dict[str, Any]:
    return {
        "symbol": getattr(info, "name", ""),
        "digits": int(getattr(info, "digits", 0) or 0),
        "point": float(getattr(info, "point", 0) or 0),
        "tickSize": float(getattr(info, "trade_tick_size", 0) or 0),
        "tickValue": float(getattr(info, "trade_tick_value", 0) or 0),
        "contractSize": float(getattr(info, "trade_contract_size", 0) or 0),
        "volumeMin": float(getattr(info, "volume_min", 0) or 0),
        "volumeMax": float(getattr(info, "volume_max", 0) or 0),
        "volumeStep": float(getattr(info, "volume_step", 0) or 0),
        "timeframe": "MT5",
    }


def _volume_for_risk(
    info: Any,
    balance: float,
    risk_percent: float,
    entry: float,
    stop: float,
    max_lot: float,
) -> tuple[float | None, str]:
    """Lot size that risks risk_percent of balance over the stop distance."""
    step = float(getattr(info, "volume_step", 0) or 0) or 0.01
    vmin = float(getattr(info, "volume_min", 0) or 0) or step
    vmax = float(getattr(info, "volume_max", 0) or 0) or 100.0
    tick_value = float(getattr(info, "trade_tick_value", 0) or 0)
    tick_size = float(getattr(info, "trade_tick_size", 0) or 0) or float(getattr(info, "point", 0) or 0)
    distance = abs(entry - stop)
    if distance <= 0:
        return None, "Stop distance is zero."
    if tick_value <= 0 or tick_size <= 0:
        return None, "The broker gives no tick value for this symbol. Set a lot size instead."
    loss_per_lot = distance / tick_size * tick_value
    if loss_per_lot <= 0:
        return None, "Could not compute the risk per lot for this symbol."
    risk_money = max(balance, 0.0) * max(risk_percent, 0.0) / 100.0
    if risk_money <= 0:
        return None, "Balance or risk percent is too small to size a trade."
    raw = risk_money / loss_per_lot
    volume = float(math.floor(raw / step) * step)
    cap = vmax
    if max_lot > 0:
        cap = min(cap, max_lot)
    volume = min(volume, cap)
    if volume < vmin:
        return None, (
            f"The risk of {risk_percent}% needs {raw:.2f} lots, below the broker minimum "
            f"of {vmin} lots."
        )
    return round(volume, 2), ""


def do_trade(payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """Place one market order with a stop loss and an optional take profit."""
    if mt5 is None:
        return 503, {
            "ok": False,
            "error": "MetaTrader5 is not installed. Run: pip install MetaTrader5 on Windows.",
        }
    if not is_connected():
        return 409, {"ok": False, "error": "No MT5 account is logged in."}

    symbol_in = str(payload.get("symbol", "")).strip()
    if not symbol_in:
        return 400, {"ok": False, "error": "Symbol is required."}
    direction = str(payload.get("direction", "")).strip().lower()
    if direction in ("bullish", "buy", "long"):
        is_buy = True
    elif direction in ("bearish", "sell", "short"):
        is_buy = False
    else:
        return 400, {"ok": False, "error": "Direction must be bullish or bearish."}

    stop = _to_float(payload.get("stopLoss"))
    if stop <= 0:
        return 400, {"ok": False, "error": "A stop loss is required."}

    with LOCK:
        symbol = _resolve_symbol(symbol_in)
        if not symbol:
            return 400, {
                "ok": False,
                "error": f"Symbol {symbol_in} is not in the MT5 terminal.",
            }
        info = mt5.symbol_info(symbol)  # type: ignore[union-attr]
        tick = mt5.symbol_info_tick(symbol)  # type: ignore[union-attr]
        if info is None or tick is None:
            return 503, {
                "ok": False,
                "error": f"MT5 gave no price for {symbol}. {mt5_error()}",
            }
        price = _to_float(getattr(tick, "ask" if is_buy else "bid", 0))
        if price <= 0:
            return 503, {"ok": False, "error": f"No current price for {symbol}."}
        if is_buy and stop >= price:
            return 400, {"ok": False, "error": "Stop loss must be below the price for a buy."}
        if not is_buy and stop <= price:
            return 400, {"ok": False, "error": "Stop loss must be above the price for a sell."}

        take = _to_float(payload.get("takeProfit"))
        if take > 0:
            if is_buy and take <= price:
                take = 0.0
            if not is_buy and take >= price:
                take = 0.0

        risk_percent = _to_float(payload.get("riskPercent"))
        max_lot = _to_float(payload.get("maxLot"))
        volume = _to_float(payload.get("volume"))
        if volume <= 0:
            if risk_percent <= 0:
                return 400, {"ok": False, "error": "Send a lot size or a risk percent."}
            account = current_account()
            balance = float((account or {}).get("balance") or 0)
            volume, sizing_error = _volume_for_risk(
                info, balance, risk_percent, price, stop, max_lot
            )
            if volume is None:
                return 400, {"ok": False, "error": sizing_error}

        magic = int(payload.get("magic") or 770077)
        comment = str(payload.get("comment") or "Veytrix")[:26]
        request: dict[str, Any] = {
            "action": TRADE_ACTION_DEAL,
            "symbol": symbol,
            "volume": float(volume),
            "type": ORDER_TYPE_BUY if is_buy else ORDER_TYPE_SELL,
            "price": _round_price(symbol, price),
            "sl": _round_price(symbol, stop),
            "tp": _round_price(symbol, take) if take > 0 else 0.0,
            "deviation": 20,
            "magic": magic,
            "comment": comment,
            "type_time": ORDER_TIME_GTC,
        }

        filling_modes = [ORDER_FILLING_IOC, ORDER_FILLING_FOK, ORDER_FILLING_RETURN]
        result = None
        attempts: list[str] = []
        for mode in filling_modes:
            request["type_filling"] = mode
            try:
                result = mt5.order_send(request)  # type: ignore[union-attr]
            except Exception as error:  # noqa: BLE001
                attempts.append(str(error))
                result = None
                break
            retcode = int(getattr(result, "retcode", 0) or 0) if result is not None else 0
            if retcode in (TRADE_RETCODE_DONE, TRADE_RETCODE_PLACED):
                break
            attempts.append(str(getattr(result, "comment", "") or retcode))
            if retcode != TRADE_RETCODE_INVALID_FILL:
                break

    if result is None:
        return 502, {
            "ok": False,
            "error": f"MT5 did not answer the order. {mt5_error()}",
        }
    retcode = int(getattr(result, "retcode", 0) or 0)
    if retcode not in (TRADE_RETCODE_DONE, TRADE_RETCODE_PLACED):
        comment_text = str(getattr(result, "comment", "") or "").strip()
        return 400, {
            "ok": False,
            "retcode": retcode,
            "error": f"MT5 rejected the order {symbol}. {comment_text or '; '.join(attempts)}".strip(),
        }

    filled_price = _to_float(getattr(result, "price", 0)) or price
    filled_volume = _to_float(getattr(result, "volume", 0)) or float(volume)
    ticket = int(getattr(result, "order", 0) or 0) or int(getattr(result, "deal", 0) or 0)
    if take > 0:
        try:
            register_watches(
                [
                    {
                        "symbol": symbol,
                        "direction": "bullish" if is_buy else "bearish",
                        "entry": filled_price,
                        "takeProfit1": take,
                        "expiresAt": (
                            datetime.now(tz=timezone.utc) + timedelta(hours=8)
                        ).isoformat().replace("+00:00", "Z"),
                    }
                ]
            )
        except Exception:  # noqa: BLE001
            pass

    return 200, {
        "ok": True,
        "symbol": symbol,
        "side": "buy" if is_buy else "sell",
        "ticket": ticket,
        "volume": round(filled_volume, 2),
        "price": filled_price,
        "stopLoss": _round_price(symbol, stop),
        "takeProfit": _round_price(symbol, take) if take > 0 else 0.0,
        "retcode": retcode,
        "message": (
            f"{('Buy' if is_buy else 'Sell')} {round(filled_volume, 2)} lots {symbol} "
            f"at {filled_price} placed on MT5."
        ),
    }


def do_positions() -> tuple[int, dict[str, Any]]:
    if mt5 is None:
        return 503, {"ok": False, "error": "MetaTrader5 is not installed."}
    if not is_connected():
        return 409, {"ok": False, "error": "No MT5 account is logged in."}
    positions = mt5.positions_get() or []  # type: ignore[union-attr]
    rows = []
    for position in positions:
        rows.append(
            {
                "ticket": int(getattr(position, "ticket", 0) or 0),
                "symbol": getattr(position, "symbol", "") or "",
                "direction": _position_direction(position),
                "volume": float(getattr(position, "volume", 0) or 0),
                "entry": float(getattr(position, "price_open", 0) or 0),
                "stopLoss": float(getattr(position, "sl", 0) or 0),
                "takeProfit": float(getattr(position, "tp", 0) or 0),
                "profit": float(getattr(position, "profit", 0) or 0),
                "comment": (getattr(position, "comment", "") or "").strip(),
            }
        )
    return 200, {"ok": True, "positions": rows}


class Handler(BaseHTTPRequestHandler):
    server_version = "VeytrixMt5Bridge/1.0"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Do not log request bodies or headers. Keep a short line for each call.
        print(f"[bridge] {self.address_string()} {format % args}", flush=True)

    def _send(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        token = os.environ.get("MT5_BRIDGE_TOKEN", "").strip()
        if not token:
            return True
        header = self.headers.get("Authorization", "")
        return header == f"Bearer {token}"

    def _route(self, method: str) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        if path == "/health" and method == "GET":
            self._send(
                200,
                {
                    "ok": True,
                    "service": "veytrix-mt5-bridge",
                    "mt5Installed": mt5 is not None,
                    "connected": is_connected(),
                },
            )
            return
        if not self._authorized():
            self._send(401, {"ok": False, "error": "Bridge token is not valid."})
            return

        if path == "/status" and method == "GET":
            account = current_account()
            self._send(200, {"ok": True, "connected": account is not None, "account": account})
            return

        if path == "/connect" and method == "POST":
            try:
                length = int(self.headers.get("Content-Length", "0") or 0)
                payload = json.loads(self.rfile.read(length) or b"{}")
                if not isinstance(payload, dict):
                    raise ValueError("Body must be a JSON object.")
            except Exception:  # noqa: BLE001
                self._send(400, {"ok": False, "error": "Invalid JSON body."})
                return
            status, body = do_connect(payload)
            self._send(status, body)
            return

        if path == "/disconnect" and method == "POST":
            status, body = do_disconnect()
            self._send(status, body)
            return

        if path == "/break-even" and method == "POST":
            try:
                length = int(self.headers.get("Content-Length", "0") or 0)
                payload = json.loads(self.rfile.read(length) or b"{}")
                if not isinstance(payload, dict):
                    raise ValueError("Body must be a JSON object.")
            except Exception:  # noqa: BLE001
                self._send(400, {"ok": False, "error": "Invalid JSON body."})
                return
            status, body = do_break_even(payload)
            self._send(status, body)
            return

        if path == "/watch" and method == "GET":
            self._send(200, {"ok": True, "connected": is_connected(), "watches": list_watches()})
            return

        if path == "/watch" and method == "POST":
            try:
                length = int(self.headers.get("Content-Length", "0") or 0)
                payload = json.loads(self.rfile.read(length) or b"{}")
                if not isinstance(payload, dict):
                    raise ValueError("Body must be a JSON object.")
            except Exception:  # noqa: BLE001
                self._send(400, {"ok": False, "error": "Invalid JSON body."})
                return
            items = payload.get("watches")
            if not isinstance(items, list):
                self._send(400, {"ok": False, "error": "watches must be a list."})
                return
            if not is_connected():
                self._send(409, {"ok": False, "error": "No MT5 account is logged in."})
                return
            active = register_watches(items)
            self._send(200, {"ok": True, "active": active, "watches": list_watches()})
            return

        if path == "/unwatch" and method == "POST":
            try:
                length = int(self.headers.get("Content-Length", "0") or 0)
                payload = json.loads(self.rfile.read(length) or b"{}")
                if not isinstance(payload, dict):
                    payload = {}
            except Exception:  # noqa: BLE001
                payload = {}
            key = payload.get("key") if isinstance(payload.get("key"), str) else None
            self._send(200, {"ok": True, "active": unregister_watches(key)})
            return

        if path == "/trade" and method == "POST":
            try:
                length = int(self.headers.get("Content-Length", "0") or 0)
                payload = json.loads(self.rfile.read(length) or b"{}")
                if not isinstance(payload, dict):
                    raise ValueError("Body must be a JSON object.")
            except Exception:  # noqa: BLE001
                self._send(400, {"ok": False, "error": "Invalid JSON body."})
                return
            status, body = do_trade(payload)
            self._send(status, body)
            return

        if path == "/positions" and method == "GET":
            status, body = do_positions()
            self._send(status, body)
            return

        if path == "/symbol" and method == "GET":
            query = parse_qs(parsed.query)
            name = str((query.get("name") or [""])[0])
            symbol = _resolve_symbol(name)
            info = mt5.symbol_info(symbol) if (mt5 is not None and symbol) else None
            if info is None:
                self._send(404, {"ok": False, "error": f"Symbol {name} not found."})
                return
            self._send(200, {"ok": True, "symbol": _symbol_payload(info)})
            return

        if path == "/history" and method == "GET":
            query = parse_qs(parsed.query)
            try:
                days = int((query.get("days") or ["1095"])[0])
            except ValueError:
                days = 1095
            status, body = do_history(days)
            self._send(status, body)
            return

        self._send(404, {"ok": False, "error": "Not found."})

    def do_GET(self) -> None:  # noqa: N802
        self._route("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._route("POST")


def main() -> None:
    port = int(os.environ.get("MT5_BRIDGE_PORT", "8765"))
    host = os.environ.get("MT5_BRIDGE_HOST", "0.0.0.0")
    server = ThreadingHTTPServer((host, port), Handler)
    print(f"[bridge] Veytrix MT5 bridge listening on http://{host}:{port}", flush=True)
    print(f"[bridge] MetaTrader5 package: {'installed' if mt5 is not None else 'NOT installed'}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        do_disconnect()
        server.server_close()


if __name__ == "__main__":
    main()
