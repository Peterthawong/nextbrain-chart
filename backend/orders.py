"""Payment orders in the database: buying credits, problems that need a person, and money given back.

An order is stored before Omise is asked for a QR code, and its id travels with the charge. So every payment
can be traced to an order, also when our server stops half way or a backup is older than the payment.
"""
from __future__ import annotations

import time
import uuid
from datetime import datetime, timedelta
from typing import Any

try:  # imported as package (repo root) or top-level module (cd backend)
    from . import ai_store, credit_jobs, db
except ImportError:  # pragma: no cover
    import ai_store
    import credit_jobs
    import db

CREATING_SECONDS = 40  # how long another request may still be busy asking Omise
REUSE_MIN_SECONDS = 120  # a QR code with less time left than this is not shown again


def _iso_in(seconds: float) -> str:
    return ai_store._iso(ai_store._utc_now() + timedelta(seconds=seconds))


def _insert(conn: db.Connection, order_id: str, user_id: str, charge_id: str | None, amount_thb: int, credits: int,
            expires_at: str | None) -> None:
    conn.execute(
        "INSERT INTO payment_orders (order_id, user_id, omise_charge_id, amount_thb, credits, status, expires_at, "
        "created_at, checked_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, 0)",
        (order_id, user_id, charge_id, amount_thb, credits, expires_at, time.time()),
    )


def open_order(user_id: str, *, amount_thb: int, credits: int, ttl_seconds: int) -> tuple[dict[str, Any], bool]:
    """The order this customer can pay now: (order, is_new). Pressing the button again gives the same one."""
    with db.connect() as conn:
        conn.begin_exclusive(f"checkout:{user_id}")
        row = conn.execute(
            "SELECT * FROM payment_orders WHERE user_id = ? AND status = 'pending' AND amount_thb = ? AND credits = ? "
            "AND ((qr_image_url IS NOT NULL AND expires_at > ?) OR (qr_image_url IS NULL AND created_at > ?)) "
            "ORDER BY created_at DESC LIMIT 1",
            (user_id, amount_thb, credits, _iso_in(REUSE_MIN_SECONDS), time.time() - CREATING_SECONDS),
        ).fetchone()
        if row:
            conn.rollback()
            return dict(row), False
        order_id = f"ord_{uuid.uuid4().hex[:24]}"
        _insert(conn, order_id, user_id, None, amount_thb, credits, _iso_in(ttl_seconds))
    return get(order_id) or {}, True


def restore(order_id: str, user_id: str, charge_id: str, *, amount_thb: int, credits: int) -> bool:
    """Write an order again that Omise knows and we do not, for an account that exists."""
    with db.connect() as conn:
        conn.begin_exclusive(f"checkout:{user_id}")
        if not conn.execute("SELECT 1 FROM users WHERE id = ?", (user_id,)).fetchone():
            return False
        if not conn.execute("SELECT 1 FROM payment_orders WHERE order_id = ?", (order_id,)).fetchone():
            _insert(conn, order_id, user_id, charge_id, amount_thb, credits, None)
    return True


def get(order_id: str) -> dict[str, Any] | None:
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM payment_orders WHERE order_id = ?", (order_id,)).fetchone()
    return dict(row) if row else None


def by_charge(charge_id: str) -> dict[str, Any] | None:
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM payment_orders WHERE omise_charge_id = ?", (charge_id,)).fetchone()
    return dict(row) if row else None


def attach_charge(order_id: str, charge_id: str, *, qr_image_url: str, expires_at: str) -> None:
    with db.connect() as conn:
        conn.execute("UPDATE payment_orders SET omise_charge_id = ?, qr_image_url = ?, expires_at = ? WHERE order_id = ?",
                     (charge_id, qr_image_url, expires_at, order_id))


def close_unpaid(order_id: str, status: str) -> None:
    """failed or expired. A paid order stays paid, and a closed one can still become paid."""
    with db.connect() as conn:
        conn.execute("UPDATE payment_orders SET status = ? WHERE order_id = ? AND status = 'pending'", (status, order_id))


def claim_check(order_id: str, every_seconds: float) -> bool:
    """True for one caller per period, across all servers: that one asks Omise."""
    now = time.time()
    with db.connect() as conn:
        return conn.execute("UPDATE payment_orders SET checked_at = ? WHERE order_id = ? AND checked_at <= ?",
                            (now, order_id, now - every_seconds)).rowcount == 1


def waiting(*, not_checked_for: float, limit: int = 20) -> list[dict[str, Any]]:
    """Orders that have a QR code and no outcome yet, the one checked longest ago first."""
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT * FROM payment_orders WHERE status = 'pending' AND omise_charge_id IS NOT NULL AND checked_at <= ? "
            "ORDER BY checked_at LIMIT ?", (time.time() - not_checked_for, limit)).fetchall()
    return [dict(row) for row in rows]


def close_abandoned(older_than: float) -> None:
    """Orders for which Omise never gave us a QR code: nobody can have paid them."""
    with db.connect() as conn:
        conn.execute("UPDATE payment_orders SET status = 'failed' WHERE status = 'pending' AND omise_charge_id IS NULL "
                     "AND created_at < ?", (time.time() - older_than,))


def grant(order_id: str, charge_id: str, *, validity_months: int = 12) -> bool:
    """Mark the order paid and add its credits. True the first time, False when that was already done."""
    with db.connect() as conn:
        order = conn.execute("SELECT * FROM payment_orders WHERE order_id = ?", (order_id,)).fetchone()
        if not order:
            return False
        user_id = order["user_id"]
        conn.begin_exclusive(f"credits:{user_id}")
        key = f"purchase:{order_id}"
        if conn.execute("SELECT 1 FROM credit_ledger WHERE idempotency_key = ?", (key,)).fetchone():
            conn.rollback()
            return False
        conn.execute("UPDATE payment_orders SET status = 'paid', paid_at = ?, omise_charge_id = ? WHERE order_id = ?",
                     (time.time(), charge_id, order_id))
        # The expiry also identifies the purchase (see credit_jobs), so no two of a customer may share one.
        expires_at = ai_store.credit_expiry_iso(validity_months)
        while conn.execute("SELECT 1 FROM credit_ledger WHERE user_id = ? AND expires_at = ?", (user_id, expires_at)).fetchone():
            expires_at = ai_store._iso(datetime.fromisoformat(expires_at) + timedelta(seconds=1))
        credit_jobs._add(conn, user_id, int(order["credits"]), "purchase", order_id, key, expires_at)
    return True


# --- Problems that need a person ---

def report_issue(key: str, detail: str) -> bool:
    """Remember a payment problem until somebody resolves it. True when it is new."""
    with db.connect() as conn:
        return conn.execute("INSERT INTO payment_issues (issue_key, detail, created_at) VALUES (?, ?, ?) "
                            "ON CONFLICT (issue_key) DO NOTHING", (key, detail[:500], time.time())).rowcount == 1


def open_issues() -> list[dict[str, Any]]:
    with db.connect() as conn:
        rows = conn.execute("SELECT * FROM payment_issues WHERE resolved_at IS NULL ORDER BY created_at").fetchall()
    return [dict(row) for row in rows]


def resolve_issue(key: str, note: str) -> bool:
    if not note.strip():
        raise ValueError("a note is required")
    with db.connect() as conn:
        return conn.execute("UPDATE payment_issues SET resolved_at = ?, note = ? WHERE issue_key = ? AND resolved_at IS NULL",
                            (time.time(), note.strip()[:500], key)).rowcount == 1


# --- Money given back ---
# Omise cannot return PromptPay payments, so the owner transfers the money. First the credits are taken away and
# the amount is fixed (start_refund), then the transfer is made, then it is recorded (finish_refund).

def refund_offer(order_id: str, *, full: bool = False) -> dict[str, Any]:
    """What would be given back now: the unused share of the price, or all of it."""
    with db.connect() as conn:
        return _offer(conn, order_id, full)


def _offer(conn: db.Connection, order_id: str, full: bool) -> dict[str, Any]:
    order = conn.execute("SELECT * FROM payment_orders WHERE order_id = ?", (order_id,)).fetchone()
    if not order:
        raise ValueError("there is no such order")
    if order["status"] != "paid":
        raise ValueError(f"the order is {order['status']}, not paid")
    if order["refund_satang"] is not None:
        raise ValueError("this order was already refunded")
    bought = conn.execute("SELECT expires_at FROM credit_ledger WHERE idempotency_key = ?",
                          (f"purchase:{order_id}",)).fetchone()
    if not bought:
        raise ValueError("the credits of this order are missing in the ledger")
    left = next((int(lot["remaining"]) for lot in credit_jobs._lots(conn, order["user_id"])
                 if lot["expires_at"] == bought["expires_at"]), 0)
    credits = min(max(left, 0), int(order["credits"]))
    price = int(order["amount_thb"]) * 100
    return {
        "order_id": order_id, "user_id": order["user_id"], "credits_bought": int(order["credits"]),
        "credits_left": credits, "expires_at": bought["expires_at"],
        # Rounded up to a satang, in the customer's favour.
        "satang": price if full else -(-price * credits // int(order["credits"])),
    }


def start_refund(order_id: str, *, full: bool = False, note: str) -> dict[str, Any]:
    """Take the unused credits of this order away and fix the amount to transfer."""
    if not note.strip():
        raise ValueError("a note is required")
    order = get(order_id)
    if not order:
        raise ValueError("there is no such order")
    with db.connect() as conn:
        conn.begin_exclusive(f"credits:{order['user_id']}")
        if conn.execute("SELECT 1 FROM ai_jobs WHERE user_id = ? AND status = 'pending'", (order["user_id"],)).fetchone():
            raise ValueError("the customer is waiting for an answer right now, try again in five minutes")
        offer = _offer(conn, order_id, full)
        if offer["satang"] <= 0:
            raise ValueError("nothing is left to refund")
        conn.execute("UPDATE payment_orders SET refund_satang = ?, refund_note = ?, refund_started_at = ? WHERE order_id = ?",
                     (offer["satang"], note.strip()[:500], time.time(), order_id))
        if offer["credits_left"]:
            credit_jobs._add(conn, offer["user_id"], -offer["credits_left"], "purchase_refund", order_id,
                             f"purchase_refund:{order_id}", offer["expires_at"])
    return offer


def finish_refund(order_id: str, transfer_ref: str) -> bool:
    """Record the bank transfer. False when there is no refund waiting for one."""
    if not transfer_ref.strip():
        raise ValueError("the reference of the transfer is required")
    with db.connect() as conn:
        return conn.execute(
            "UPDATE payment_orders SET refund_ref = ?, refunded_at = ? "
            "WHERE order_id = ? AND refund_satang IS NOT NULL AND refunded_at IS NULL",
            (transfer_ref.strip()[:100], time.time(), order_id)).rowcount == 1
