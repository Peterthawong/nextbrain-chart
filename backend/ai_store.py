"""Credit balances, AI explanation cache and LLM usage log.

db.py decides where this is stored: PostgreSQL in production, SQLite for development.
Cache key: hash of the exact AI input (see make_cache_key).
"""
from __future__ import annotations

import calendar
import hashlib
import json
import time
from datetime import datetime, timezone
from typing import Any

try:  # imported as package (repo root) or top-level module (cd backend)
    from . import db
except ImportError:  # pragma: no cover
    import db


def ping() -> None:
    """Raise db.StoreError unless the database answers and its schema is in place."""
    with db.connect() as conn:
        conn.execute("SELECT COUNT(*) FROM credit_ledger WHERE id < 0").fetchone()


def make_cache_key(*parts: str) -> str:
    """Hash of the exact AI input. JSON encoding keeps ("a_b", "c") and ("a", "b_c") apart."""
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode("utf-8")).hexdigest()


def cache_get(cache_key: str, ttl_seconds: float | None = None) -> dict[str, Any] | None:
    now = time.time()
    with db.connect() as conn:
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


def cache_is_fresh(conn: db.Connection, cache_key: str, ttl_seconds: float) -> bool:
    return conn.execute("SELECT 1 FROM ai_cache WHERE cache_key = ? AND created_at >= ?",
                        (cache_key, time.time() - ttl_seconds)).fetchone() is not None


def cache_put(conn: db.Connection, cache_key: str, payload: dict[str, Any]) -> None:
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


def cache_set(cache_key: str, payload: dict[str, Any]) -> None:
    with db.connect() as conn:
        cache_put(conn, cache_key, payload)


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
    with db.connect() as conn:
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
    with db.connect() as conn:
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


def get_balance(user_id: str) -> int:
    """Sum of all unexpired ledger deltas for this user (never negative)."""
    if not user_id:
        return 0
    now = _now_iso()
    with db.connect() as conn:
        row = conn.execute(
            """
            SELECT COALESCE(SUM(delta), 0) AS balance
            FROM credit_ledger
            WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)
            """,
            (user_id, now),
        ).fetchone()
    return max(0, int(row["balance"] or 0))


def recent_credit_ledger(user_id: str, limit: int = 50) -> list[dict[str, Any]]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT * FROM credit_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?",
            (user_id, max(1, int(limit))),
        ).fetchall()
    return [dict(row) for row in rows]


INTEGRITY_ERRORS = ("paid_without_credits", "credits_without_payment", "refunds_without_deduction", "overspent_purchases")


def integrity_report() -> dict[str, int]:
    """Totals to compare before and after a restore. INTEGRITY_ERRORS must always be 0. Changes nothing."""
    queries = {
        "users": "SELECT COUNT(*) AS n FROM users",
        "orders": "SELECT COUNT(*) AS n FROM payment_orders",
        "paid_orders": "SELECT COUNT(*) AS n FROM payment_orders WHERE status = 'paid'",
        "paid_thb": "SELECT COALESCE(SUM(amount_thb), 0) AS n FROM payment_orders WHERE status = 'paid'",
        "ledger_rows": "SELECT COUNT(*) AS n FROM credit_ledger",
        "ledger_sum": "SELECT COALESCE(SUM(delta), 0) AS n FROM credit_ledger",
        "open_payment_issues": "SELECT COUNT(*) AS n FROM payment_issues WHERE resolved_at IS NULL",
        "refunds_to_transfer": "SELECT COUNT(*) AS n FROM payment_orders WHERE refund_satang IS NOT NULL AND refunded_at IS NULL",
        "unfinished_jobs": "SELECT COUNT(*) AS n FROM ai_jobs WHERE status = 'pending'",
        "last_ledger_id": "SELECT COALESCE(MAX(id), 0) AS n FROM credit_ledger",
        "paid_without_credits": """
            SELECT COUNT(*) AS n FROM payment_orders o WHERE o.status = 'paid' AND NOT EXISTS (
                SELECT 1 FROM credit_ledger l
                WHERE l.idempotency_key = 'purchase:' || o.order_id
                  AND l.delta = o.credits AND l.user_id = o.user_id)""",
        "credits_without_payment": """
            SELECT COUNT(*) AS n FROM credit_ledger l WHERE l.reason = 'purchase' AND NOT EXISTS (
                SELECT 1 FROM payment_orders o WHERE o.order_id = l.ref_id AND o.status = 'paid')""",
        "refunds_without_deduction": """
            SELECT COUNT(*) AS n FROM credit_ledger r WHERE r.reason = 'refund_error' AND NOT EXISTS (
                SELECT 1 FROM credit_ledger l WHERE l.user_id = r.user_id AND l.delta = -1
                  AND l.idempotency_key = REPLACE(r.idempotency_key, 'refund_error:', 'ai_explain:'))""",
        "overspent_purchases": """
            SELECT COUNT(*) AS n FROM (
                SELECT user_id FROM credit_ledger GROUP BY user_id, expires_at HAVING SUM(delta) < 0) AS negative""",
    }
    with db.connect(migrate=False) as conn:
        return {name: int(conn.execute(sql).fetchone()["n"]) for name, sql in queries.items()}
