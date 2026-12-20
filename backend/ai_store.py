"""SQLite persistence for V1.0: AI explanation cache + LLM token usage logs.

Cache key (required): f"{symbol}_{timeframe}_{last_candle_timestamp}_{mode}"
"""
from __future__ import annotations

import calendar
import hashlib
import json
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

DEFAULT_DB_PATH = Path(__file__).resolve().parent / "nextbrain_ai.sqlite3"
_SCHEMA_LOCK = threading.Lock()
_SCHEMA_READY: set[str] = set()


def get_db_path() -> Path:
    raw = (os.getenv("AI_DB_PATH") or "").strip()
    return Path(raw) if raw else DEFAULT_DB_PATH


def make_cache_key(*parts: str) -> str:
    """Hash of the exact AI input. JSON encoding keeps ("a_b", "c") and ("a", "b_c") apart."""
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode("utf-8")).hexdigest()


@contextmanager
def _connect() -> Iterator[sqlite3.Connection]:
    path = get_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    try:
        key = str(path.resolve())
        if key not in _SCHEMA_READY:
            with _SCHEMA_LOCK:
                if key not in _SCHEMA_READY:
                    _ensure_schema(conn)
                    _SCHEMA_READY.add(key)
        yield conn
        conn.commit()
    finally:
        conn.close()


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS ai_cache (
            cache_key TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            created_at REAL NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS llm_usage (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at REAL NOT NULL,
            provider TEXT,
            model TEXT,
            symbol TEXT,
            timeframe TEXT,
            mode TEXT,
            last_candle_timestamp TEXT,
            prompt_tokens INTEGER NOT NULL DEFAULT 0,
            candidates_tokens INTEGER NOT NULL DEFAULT 0,
            thinking_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            latency_ms REAL,
            ok INTEGER NOT NULL DEFAULT 1,
            error TEXT
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_llm_usage_created_at ON llm_usage(created_at)"
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS payment_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id TEXT NOT NULL UNIQUE,
            user_id TEXT NOT NULL,
            omise_charge_id TEXT UNIQUE,
            amount_thb INTEGER NOT NULL DEFAULT 99,
            credits INTEGER NOT NULL DEFAULT 60,
            status TEXT NOT NULL DEFAULT 'pending',
            expires_at TEXT,
            created_at REAL NOT NULL,
            paid_at REAL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id)"
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS credit_ledger (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            delta INTEGER NOT NULL,
            reason TEXT NOT NULL,
            ref_id TEXT,
            idempotency_key TEXT NOT NULL UNIQUE,
            expires_at TEXT,
            created_at REAL NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_credit_ledger_user ON credit_ledger(user_id, created_at)"
    )
    conn.commit()


def cache_get(cache_key: str, ttl_seconds: float | None = None) -> dict[str, Any] | None:
    now = time.time()
    with _connect() as conn:
        row = conn.execute(
            "SELECT payload_json, created_at FROM ai_cache WHERE cache_key = ?",
            (cache_key,),
        ).fetchone()
        if not row:
            return None
        if ttl_seconds is not None and (now - float(row["created_at"])) > ttl_seconds:
            conn.execute("DELETE FROM ai_cache WHERE cache_key = ?", (cache_key,))
            return None
        try:
            data = json.loads(row["payload_json"])
        except (TypeError, ValueError):
            return None
        return data if isinstance(data, dict) else None


def cache_set(cache_key: str, payload: dict[str, Any]) -> None:
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO ai_cache (cache_key, payload_json, created_at)
            VALUES (?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
                payload_json = excluded.payload_json,
                created_at = excluded.created_at
            """,
            (cache_key, json.dumps(payload, ensure_ascii=False, separators=(",", ":")), time.time()),
        )


def log_llm_usage(
    *,
    provider: str,
    model: str,
    symbol: str,
    timeframe: str,
    mode: str,
    last_candle_timestamp: Any,
    prompt_tokens: int = 0,
    candidates_tokens: int = 0,
    thinking_tokens: int = 0,
    total_tokens: int | None = None,
    latency_ms: float | None = None,
    ok: bool = True,
    error: str | None = None,
) -> None:
    total = total_tokens if total_tokens is not None else (prompt_tokens + candidates_tokens + thinking_tokens)
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO llm_usage (
                created_at, provider, model, symbol, timeframe, mode, last_candle_timestamp,
                prompt_tokens, candidates_tokens, thinking_tokens, total_tokens, latency_ms, ok, error
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                time.time(), provider, model, symbol, timeframe, mode,
                str(last_candle_timestamp), int(prompt_tokens or 0), int(candidates_tokens or 0),
                int(thinking_tokens or 0), int(total or 0),
                float(latency_ms) if latency_ms is not None else None,
                1 if ok else 0, error,
            ),
        )


def recent_llm_usage(limit: int = 50) -> list[dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM llm_usage ORDER BY id DESC LIMIT ?",
            (max(1, int(limit)),),
        ).fetchall()
    return [dict(row) for row in rows]


# ---------------------------------------------------------------------------
# Billing & Credit Ledger
# ---------------------------------------------------------------------------

def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def _now_iso() -> str:
    return _iso(_utc_now())


def _add_months(dt: datetime, months: int) -> datetime:
    month_index = (dt.month - 1) + int(months)
    year = dt.year + month_index // 12
    month = month_index % 12 + 1
    day = min(dt.day, calendar.monthrange(year, month)[1])
    return dt.replace(year=year, month=month, day=day)


def credit_expiry_iso(months: int = 12, now: datetime | None = None) -> str:
    base = now or _utc_now()
    return _iso(_add_months(base, months))


def create_payment_order(
    *,
    order_id: str,
    user_id: str,
    omise_charge_id: str | None,
    amount_thb: int = 99,
    credits: int = 60,
    status: str = "pending",
    expires_at: str | None = None,
) -> dict[str, Any]:
    now = time.time()
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO payment_orders (
                order_id, user_id, omise_charge_id, amount_thb, credits,
                status, expires_at, created_at, paid_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
            """,
            (order_id, user_id, omise_charge_id, int(amount_thb), int(credits), status, expires_at, now),
        )
    return get_order_by_order_id(order_id) or {}


def get_order_by_order_id(order_id: str) -> dict[str, Any] | None:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM payment_orders WHERE order_id = ?", (order_id,)).fetchone()
    return dict(row) if row else None


def get_order_by_charge_id(omise_charge_id: str) -> dict[str, Any] | None:
    with _connect() as conn:
        row = conn.execute(
            "SELECT * FROM payment_orders WHERE omise_charge_id = ?",
            (omise_charge_id,),
        ).fetchone()
    return dict(row) if row else None


def update_order_status_by_charge(omise_charge_id: str, status: str) -> bool:
    if status not in {"pending", "paid", "failed", "expired"}:
        return False
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE payment_orders SET status = ? WHERE omise_charge_id = ? AND status != 'paid'",
            (status, omise_charge_id),
        )
        conn.commit()
        return cur.rowcount > 0


def get_balance(user_id: str) -> int:
    """Sum of all unexpired ledger deltas for this user (never negative)."""
    if not user_id:
        return 0
    now = _now_iso()
    with _connect() as conn:
        row = conn.execute(
            """
            SELECT COALESCE(SUM(delta), 0) AS balance
            FROM credit_ledger
            WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)
            """,
            (user_id, now),
        ).fetchone()
    return max(0, int(row["balance"] or 0))


def deduct_credit(user_id: str, ref_id: str | None, idempotency_key: str) -> bool:
    """Atomically deduct 1 credit only when the unexpired balance is at least 1.

    Idempotent: calling again with the same idempotency_key returns True without deducting twice.
    """
    if not user_id or not idempotency_key:
        return False
    now_iso = _now_iso()
    with _connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            "SELECT user_id, delta FROM credit_ledger WHERE idempotency_key = ?",
            (idempotency_key,),
        ).fetchone()
        if existing:
            conn.rollback()
            return existing["user_id"] == user_id and int(existing["delta"]) < 0

        row = conn.execute(
            """
            SELECT COALESCE(SUM(delta), 0) AS balance
            FROM credit_ledger
            WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)
            """,
            (user_id, now_iso),
        ).fetchone()
        if int(row["balance"] or 0) < 1:
            conn.rollback()
            return False

        # Align the debit's expiry with the earliest-expiring active credit lot so expired
        # purchases do not leave dangling negative entries against a future purchase.
        expiry_row = conn.execute(
            """
            SELECT MIN(expires_at) AS expires_at
            FROM credit_ledger
            WHERE user_id = ? AND delta > 0 AND expires_at IS NOT NULL AND expires_at > ?
            """,
            (user_id, now_iso),
        ).fetchone()
        expires_at = expiry_row["expires_at"] if expiry_row else None
        conn.execute(
            """
            INSERT INTO credit_ledger (
                user_id, delta, reason, ref_id, idempotency_key, expires_at, created_at
            ) VALUES (?, -1, 'ai_explain', ?, ?, ?, ?)
            """,
            (user_id, ref_id, idempotency_key, expires_at, time.time()),
        )
        conn.commit()
        return True


def refund_credit(user_id: str, ref_id: str | None, idempotency_key: str) -> bool:
    """Refund 1 credit after an LLM failure (idempotent)."""
    if not user_id or not idempotency_key:
        return False
    with _connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            "SELECT user_id, delta FROM credit_ledger WHERE idempotency_key = ?",
            (idempotency_key,),
        ).fetchone()
        if existing:
            conn.rollback()
            return existing["user_id"] == user_id and int(existing["delta"]) > 0

        orig = conn.execute(
            """
            SELECT expires_at FROM credit_ledger
            WHERE user_id = ? AND ref_id = ? AND delta < 0
            ORDER BY id DESC LIMIT 1
            """,
            (user_id, ref_id),
        ).fetchone()
        expires_at = orig["expires_at"] if orig else None
        conn.execute(
            """
            INSERT INTO credit_ledger (
                user_id, delta, reason, ref_id, idempotency_key, expires_at, created_at
            ) VALUES (?, 1, 'refund_error', ?, ?, ?, ?)
            """,
            (user_id, ref_id, idempotency_key, expires_at, time.time()),
        )
        conn.commit()
        return True


def mark_order_paid_and_grant_credits(
    omise_charge_id: str,
    *,
    validity_months: int = 12,
) -> bool:
    """Atomically mark an order paid and grant its credits once (idempotent)."""
    if not omise_charge_id:
        return False
    now = time.time()
    with _connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        order = conn.execute(
            "SELECT * FROM payment_orders WHERE omise_charge_id = ?",
            (omise_charge_id,),
        ).fetchone()
        if not order:
            conn.rollback()
            return False

        ledger_key = f"purchase:{order['order_id']}"
        existing = conn.execute(
            "SELECT id FROM credit_ledger WHERE idempotency_key = ?",
            (ledger_key,),
        ).fetchone()

        if order["status"] != "paid":
            conn.execute(
                "UPDATE payment_orders SET status = 'paid', paid_at = ? WHERE id = ?",
                (now, order["id"]),
            )
        if not existing:
            conn.execute(
                """
                INSERT INTO credit_ledger (
                    user_id, delta, reason, ref_id, idempotency_key, expires_at, created_at
                ) VALUES (?, ?, 'purchase', ?, ?, ?, ?)
                """,
                (
                    order["user_id"],
                    int(order["credits"]),
                    order["order_id"],
                    ledger_key,
                    credit_expiry_iso(validity_months),
                    now,
                ),
            )
        conn.commit()
        return True


def recent_credit_ledger(user_id: str, limit: int = 50) -> list[dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM credit_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?",
            (user_id, max(1, int(limit))),
        ).fetchall()
    return [dict(row) for row in rows]
