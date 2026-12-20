"""Orders, credit ledger, AI explanation cache and LLM usage log.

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


def cache_set(cache_key: str, payload: dict[str, Any]) -> None:
    with db.connect() as conn:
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
    with db.connect() as conn:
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
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM payment_orders WHERE order_id = ?", (order_id,)).fetchone()
    return dict(row) if row else None


def get_order_by_charge_id(omise_charge_id: str) -> dict[str, Any] | None:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT * FROM payment_orders WHERE omise_charge_id = ?",
            (omise_charge_id,),
        ).fetchone()
    return dict(row) if row else None


def update_order_status_by_charge(omise_charge_id: str, status: str) -> bool:
    if status not in {"pending", "paid", "failed", "expired"}:
        return False
    with db.connect() as conn:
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


def deduct_credit(user_id: str, ref_id: str | None, idempotency_key: str) -> bool:
    """Atomically deduct 1 credit only when the unexpired balance is at least 1.

    Idempotent: calling again with the same idempotency_key returns True without deducting twice.
    """
    if not user_id or not idempotency_key:
        return False
    now_iso = _now_iso()
    with db.connect() as conn:
        conn.begin_exclusive(f"credits:{user_id}")
        existing = conn.execute(
            "SELECT user_id, delta FROM credit_ledger WHERE idempotency_key = ?",
            (idempotency_key,),
        ).fetchone()
        if existing:
            conn.rollback()
            return existing["user_id"] == user_id and int(existing["delta"]) < 0

        # A deduction and its refund carry the expiry of the purchase they belong to, so the sum per
        # expiry is what is left of that purchase. Use the one that expires first. A negative sum, from
        # a correction by hand, counts against the others.
        lots = conn.execute(
            """
            SELECT expires_at, SUM(delta) AS remaining
            FROM credit_ledger
            WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)
            GROUP BY expires_at
            ORDER BY (expires_at IS NULL), expires_at
            """,
            (user_id, now_iso),
        ).fetchall()
        lot = next((row for row in lots if row["remaining"] > 0), None)
        if lot is None or sum(row["remaining"] for row in lots) < 1:
            conn.rollback()
            return False
        conn.execute(
            """
            INSERT INTO credit_ledger (
                user_id, delta, reason, ref_id, idempotency_key, expires_at, created_at
            ) VALUES (?, -1, 'ai_explain', ?, ?, ?, ?)
            """,
            (user_id, ref_id, idempotency_key, lot["expires_at"], time.time()),
        )
        conn.commit()
        return True


def refund_credit(user_id: str, debit_key: str, idempotency_key: str) -> bool:
    """Undo the deduction made with debit_key (idempotent). False when there is no such deduction."""
    if not user_id or not debit_key or not idempotency_key:
        return False
    with db.connect() as conn:
        conn.begin_exclusive(f"credits:{user_id}")
        existing = conn.execute(
            "SELECT user_id, delta FROM credit_ledger WHERE idempotency_key = ?",
            (idempotency_key,),
        ).fetchone()
        if existing:
            conn.rollback()
            return existing["user_id"] == user_id and int(existing["delta"]) > 0

        debit = conn.execute(
            "SELECT ref_id, expires_at FROM credit_ledger WHERE idempotency_key = ? AND user_id = ? AND delta < 0",
            (debit_key, user_id),
        ).fetchone()
        if not debit:
            conn.rollback()
            return False
        conn.execute(
            """
            INSERT INTO credit_ledger (
                user_id, delta, reason, ref_id, idempotency_key, expires_at, created_at
            ) VALUES (?, 1, 'refund_error', ?, ?, ?, ?)
            """,
            (user_id, debit["ref_id"], idempotency_key, debit["expires_at"], time.time()),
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
    with db.connect() as conn:
        conn.begin_exclusive(f"charge:{omise_charge_id}")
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
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT * FROM credit_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?",
            (user_id, max(1, int(limit))),
        ).fetchall()
    return [dict(row) for row in rows]


def integrity_report() -> dict[str, int]:
    """Totals to compare before and after a restore. The last three must always be 0. Changes nothing."""
    queries = {
        "users": "SELECT COUNT(*) AS n FROM users",
        "orders": "SELECT COUNT(*) AS n FROM payment_orders",
        "paid_orders": "SELECT COUNT(*) AS n FROM payment_orders WHERE status = 'paid'",
        "paid_thb": "SELECT COALESCE(SUM(amount_thb), 0) AS n FROM payment_orders WHERE status = 'paid'",
        "ledger_rows": "SELECT COUNT(*) AS n FROM credit_ledger",
        "ledger_sum": "SELECT COALESCE(SUM(delta), 0) AS n FROM credit_ledger",
        "last_ledger_id": "SELECT COALESCE(MAX(id), 0) AS n FROM credit_ledger",
        "paid_without_credits": """
            SELECT COUNT(*) AS n FROM payment_orders o WHERE o.status = 'paid' AND NOT EXISTS (
                SELECT 1 FROM credit_ledger l
                WHERE l.idempotency_key = 'purchase:' || o.order_id
                  AND l.delta = o.credits AND l.user_id = o.user_id)""",
        "credits_without_payment": """
            SELECT COUNT(*) AS n FROM credit_ledger l WHERE l.reason = 'purchase' AND NOT EXISTS (
                SELECT 1 FROM payment_orders o WHERE o.order_id = l.ref_id AND o.status = 'paid')""",
        "users_below_zero": """
            SELECT COUNT(*) AS n FROM (
                SELECT user_id FROM credit_ledger GROUP BY user_id HAVING SUM(delta) < 0) AS negative""",
    }
    with db.connect(migrate=False) as conn:
        return {name: int(conn.execute(sql).fetchone()["n"]) for name, sql in queries.items()}
