"""Price alerts: JSON-file storage, evaluator and optional Telegram notification.

Storage: backend/alerts.json (override with ALERTS_FILE) - a JSON list; created on first write,
a missing or corrupt file reads as [].
Telegram is used only when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are both set (never hardcoded).
"""
import json
import logging
import os
import threading
import time
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

log = logging.getLogger("mt5-bridge.alerts")

ALERTS_FILE = Path(os.environ.get("ALERTS_FILE") or Path(__file__).with_name("alerts.json"))
CONDITIONS = ("crosses_above", "crosses_below", "enters_zone")
STATUSES = ("active", "triggered", "disabled")

_lock = threading.RLock()
_prev: dict[str, float] = {}  # alert id -> last observed price (crossing needs a previous sample)


def _now_ms() -> int:
    return int(time.time() * 1000)


# ---------------------------------------------------------------- storage
def load() -> list[dict]:
    try:
        data = json.loads(ALERTS_FILE.read_text(encoding="utf-8"))
        return [a for a in data if isinstance(a, dict)] if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _save(items: list[dict]) -> None:
    tmp = ALERTS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, ALERTS_FILE)


def list_alerts(symbol: str | None = None) -> list[dict]:
    with _lock:
        items = load()
    return [a for a in items if symbol is None or a.get("symbol") == symbol]


def _validate(a: dict) -> None:
    """Raise ValueError when the alert's fields are inconsistent."""
    if a.get("condition") not in CONDITIONS:
        raise ValueError(f"condition must be one of {CONDITIONS}")
    if a.get("status") not in STATUSES:
        raise ValueError(f"status must be one of {STATUSES}")
    if not a.get("symbol"):
        raise ValueError("symbol is required")
    if a["condition"] == "enters_zone":
        lo, hi = a.get("zone_low"), a.get("zone_high")
        if lo is None or hi is None:
            raise ValueError("zone_low and zone_high are required for enters_zone")
        if lo > hi:
            raise ValueError("zone_low must be <= zone_high")
    elif a.get("price") is None:
        raise ValueError("price is required")


def create(data: dict) -> dict:
    alert = {
        "id": f"alert_{uuid.uuid4().hex}",
        "symbol": data.get("symbol"),
        "condition": data.get("condition"),
        "price": data.get("price"),
        "zone_low": data.get("zone_low"),
        "zone_high": data.get("zone_high"),
        "note": data.get("note") or "",
        "drawing_id": data.get("drawing_id"),
        "drawing_type": data.get("drawing_type"),
        "status": data.get("status") or "active",
        "created_at": _now_ms(),
        "triggered_at": None,
    }
    if alert["condition"] == "enters_zone":
        alert.pop("price")
    else:
        alert.pop("zone_low"), alert.pop("zone_high")
    _validate(alert)
    with _lock:
        items = load()
        items.append(alert)
        _save(items)
    return alert


def update(alert_id: str, changes: dict) -> dict | None:
    """Patch an alert. Re-activating (status -> active) clears triggered_at and the crossing baseline."""
    with _lock:
        items = load()
        for a in items:
            if a.get("id") == alert_id:
                new = {**a, **{k: v for k, v in changes.items() if v is not None}}
                if new["condition"] == "enters_zone":
                    new.pop("price", None)
                else:
                    new.pop("zone_low", None), new.pop("zone_high", None)
                _validate(new)
                if new["status"] == "active" and (a["status"] != "active" or changes.keys() & {"price", "zone_low", "zone_high", "condition"}):
                    new["triggered_at"] = None
                    _prev.pop(alert_id, None)
                a.clear()
                a.update(new)
                _save(items)
                return dict(a)
    return None


def delete(alert_id: str) -> bool:
    with _lock:
        items = load()
        kept = [a for a in items if a.get("id") != alert_id]
        if len(kept) == len(items):
            return False
        _save(kept)
        _prev.pop(alert_id, None)
        return True


def active_symbols() -> set[str]:
    return {a["symbol"] for a in list_alerts() if a.get("status") == "active"}


# ---------------------------------------------------------------- evaluator
def _hit(a: dict, prev: float, now: float) -> bool:
    c = a["condition"]
    if c == "crosses_above":
        return prev < a["price"] <= now
    if c == "crosses_below":
        return prev > a["price"] >= now
    lo, hi = a["zone_low"], a["zone_high"]
    return not (lo <= prev <= hi) and lo <= now <= hi


def evaluate(prices: dict[str, float]) -> list[dict]:
    """Check active alerts against {symbol: price}; mark hits triggered and return them.

    A crossing needs two samples, so the first price seen for an alert is only a baseline:
    an alert created while price is already beyond the level does not fire immediately.
    """
    fired: list[dict] = []
    with _lock:
        items = load()
        changed = False
        for a in items:
            if a.get("status") != "active" or a.get("symbol") not in prices:
                continue
            now = prices[a["symbol"]]
            prev = _prev.get(a["id"])
            _prev[a["id"]] = now
            if prev is not None and _hit(a, prev, now):
                a["status"] = "triggered"
                a["triggered_at"] = _now_ms()
                a["trigger_price"] = now
                fired.append(dict(a))
                changed = True
        if changed:
            _save(items)
    return fired


def describe(a: dict) -> str:
    cond = {"crosses_above": "crossed above", "crosses_below": "crossed below", "enters_zone": "entered zone"}[a["condition"]]
    level = f'{a["zone_low"]}-{a["zone_high"]}' if a["condition"] == "enters_zone" else a["price"]
    text = f'{a["symbol"]} {cond} {level} (price {a.get("trigger_price")})'
    return f'{text} - {a["note"]}' if a.get("note") else text


# ---------------------------------------------------------------- telegram
def send_telegram(text: str) -> bool:
    """Best effort: returns False (silently) when unconfigured or on any error."""
    token, chat = os.environ.get("TELEGRAM_BOT_TOKEN"), os.environ.get("TELEGRAM_CHAT_ID")
    if not token or not chat:
        return False
    try:
        body = urllib.parse.urlencode({"chat_id": chat, "text": text}).encode()
        req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=body)
        with urllib.request.urlopen(req, timeout=10):
            return True
    except Exception as e:  # never leak the token (it is in the URL) into logs
        log.warning("Telegram send failed: %s", type(e).__name__)
        return False
