"""Chart marks: bot trades (from MT5 deal history) and liquidity-sweep signals.

Standard mark shape returned to the frontend:
    {id, time(ms UTC), type, label, title, tooltip, group, price, details:[[label, value], ...]}
type: entry_buy | entry_sell | exit_tp | exit_sl | exit_manual | sweep_bsl | sweep_ssl
group: "trades" | "sweeps"
"""
import json
import os
import threading
import time as _time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

import MetaTrader5 as mt5

import config

SIGNALS_FILE = Path(os.environ.get("SIGNALS_FILE", Path(__file__).with_name("signals.json")))
_SIGNALS_LOCK = threading.Lock()

# MT5 constants (numeric fallbacks keep this importable against a minimal fake module)
_DEAL_BUY, _DEAL_SELL = 0, 1
_ENTRY_IN, _ENTRY_OUT, _ENTRY_INOUT, _ENTRY_OUT_BY = 0, 1, 2, 3
_REASON_SL, _REASON_TP = 4, 5


def demo_enabled() -> bool:
    return os.environ.get("DEMO_MARKS", "").strip().lower() in ("1", "true", "yes", "on")


def _money(x: float) -> str:
    return f"{x:+.2f} $"


# ------------------------------------------------------------------ trades
def get_mt5_trade_marks(symbol: str, days: int = 7, *, lock: threading.Lock,
                        offset_fn: Callable[[str], float]) -> list[dict]:
    """Deals of the last `days` days for `symbol`. `lock` = the shared MT5 lock;
    `offset_fn(symbol)` = broker-clock offset in seconds (called with the lock held)."""
    with lock:
        off = offset_fn(symbol)
        # MT5 takes naive "server time" datetimes (treated as UTC): now_utc + offset
        end = datetime.fromtimestamp(_time.time() + off, tz=timezone.utc) + timedelta(days=1)
        start = end - timedelta(days=days + 1)
        deals = mt5.history_deals_get(start, end)
    if deals is None:
        return []

    marks = []
    for d in deals:
        if d.symbol != symbol or d.type not in (_DEAL_BUY, _DEAL_SELL):
            continue  # skips balance/credit rows and other symbols
        msc = getattr(d, "time_msc", 0) or d.time * 1000
        t_ms = int(msc - off * 1000)
        side = "BUY" if d.type == _DEAL_BUY else "SELL"
        net = float(d.profit) + float(getattr(d, "commission", 0)) + float(getattr(d, "swap", 0)) \
            + float(getattr(d, "fee", 0))
        comment = getattr(d, "comment", "") or ""
        magic = getattr(d, "magic", 0)

        if d.entry == _ENTRY_IN:
            mtype = "entry_buy" if d.type == _DEAL_BUY else "entry_sell"
            label = "B" if d.type == _DEAL_BUY else "S"
            title = f"Entry {side} {d.volume:g} @ {d.price:g}"
        else:
            if d.reason == _REASON_TP:
                mtype, label, kind = "exit_tp", "TP", "Take Profit"
            elif d.reason == _REASON_SL:
                mtype, label, kind = "exit_sl", "SL", "Stop Loss"
            else:
                mtype, label, kind = "exit_manual", "X", "Close"
            title = f"{kind} {d.volume:g} @ {d.price:g} ({_money(net)})"

        details = [["Price", f"{d.price:g}"], ["Lot", f"{d.volume:g}"]]
        if d.entry != _ENTRY_IN:
            details.append(["P/L", _money(net)])
        details += [["Magic", str(magic)], ["Ticket", str(d.ticket)]]
        if comment:
            details.append(["Comment", comment])
        marks.append({
            "id": f"deal_{d.ticket}", "time": t_ms, "type": mtype, "label": label,
            "title": title, "tooltip": title + (f" · {comment}" if comment else ""),
            "group": "trades", "price": float(d.price), "details": details,
        })
    return sorted(marks, key=lambda m: m["time"])


# ------------------------------------------------------------------ signals
def _to_ms(v: Any) -> int:
    """epoch seconds / epoch ms / ISO-8601 string -> epoch ms (UTC)."""
    if isinstance(v, (int, float)):
        return int(v * 1000) if v < 1e11 else int(v)
    dt = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def _read_signals() -> list[dict]:
    try:
        data = json.loads(SIGNALS_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return []  # missing/corrupt file must never take the endpoint down


def _signal_to_mark(s: dict) -> dict | None:
    side = str(s.get("side", "")).lower()
    if side not in ("bsl", "ssl"):
        return None
    try:
        t = _to_ms(s["time"])
    except (KeyError, ValueError, TypeError):
        return None
    name = "BSL Sweep (high swept)" if side == "bsl" else "SSL Sweep (low swept)"
    price = s.get("price")
    title = name + (f" @ {price:g}" if isinstance(price, (int, float)) else "")
    details = [["Side", side.upper()]]
    if price is not None:
        details.append(["Level", str(price)])
    if s.get("timeframe"):
        details.append(["Timeframe", str(s["timeframe"])])
    if s.get("source"):
        details.append(["Source", str(s["source"])])
    if s.get("note"):
        details.append(["Note", str(s["note"])])
    return {
        "id": str(s.get("id") or f"sig_{side}_{t}"), "time": t, "type": f"sweep_{side}",
        "label": side.upper(), "title": title,
        "tooltip": title + (f" · {s['note']}" if s.get("note") else ""),
        "group": "sweeps", "price": price if isinstance(price, (int, float)) else None,
        "details": details,
    }


def get_signal_marks(symbol: str, timeframe: str, *, anchor_ms: int | None = None) -> list[dict]:
    """Sweeps for `symbol` from signals.json. Signals are shown on every timeframe (a sweep
    found on H1 is still relevant on M5); `timeframe` is kept for future per-TF filtering.
    With DEMO_MARKS=1 also returns sample marks placed relative to `anchor_ms` (last bar)."""
    out = []
    want = symbol.lower()
    for s in _read_signals():
        if str(s.get("symbol", "")).lower() == want:
            m = _signal_to_mark(s)
            if m:
                out.append(m)
    if demo_enabled():
        out += _demo_marks(symbol, timeframe, anchor_ms)
    return sorted(out, key=lambda m: m["time"])


def _demo_marks(symbol: str, timeframe: str, anchor_ms: int | None) -> list[dict]:
    try:
        step = config.TIMEFRAMES[config.normalize_timeframe(timeframe)][1] * 1000
    except ValueError:
        step = 900_000
    base = anchor_ms if anchor_ms is not None else int(_time.time() * 1000)
    spec = [  # (bars back, type, label, text, group)
        (30, "sweep_bsl", "BSL", "DEMO BSL sweep", "sweeps"),
        (20, "sweep_ssl", "SSL", "DEMO SSL sweep", "sweeps"),
        (14, "entry_buy", "B", "DEMO entry BUY", "trades"),
        (6, "exit_tp", "TP", "DEMO take profit", "trades"),
        (3, "entry_sell", "S", "DEMO entry SELL", "trades"),
        (1, "exit_sl", "SL", "DEMO stop loss", "trades"),
    ]
    return [{
        "id": f"demo_{symbol}_{typ}", "time": base - back * step, "type": typ, "label": lab,
        "title": txt, "tooltip": f"{txt} · {symbol}", "group": grp, "price": None,
        "details": [["Demo", "generated by DEMO_MARKS=1"]],
    } for back, typ, lab, txt, grp in spec]


def save_signals(items: list[dict]) -> list[dict]:
    """Upsert by id into signals.json (atomic write). Returns the stored records."""
    saved = []
    for raw in items:
        rec = dict(raw)
        rec["id"] = str(rec.get("id") or f"sig_{uuid.uuid4().hex[:12]}")
        rec["time"] = _to_ms(rec["time"])
        rec["side"] = str(rec["side"]).lower()
        saved.append(rec)
    with _SIGNALS_LOCK:
        current = {str(s.get("id")): s for s in _read_signals() if s.get("id")}
        for rec in saved:
            current[rec["id"]] = rec
        tmp = SIGNALS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(list(current.values()), indent=2), encoding="utf-8")
        os.replace(tmp, SIGNALS_FILE)
    return saved
