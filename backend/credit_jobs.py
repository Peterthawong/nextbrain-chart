"""Spending and correcting credits.

An answer that costs a credit is a job. Its row is written in the same transaction as the deduction, so a
deduction without an answer is always visible: whatever goes wrong, also when the server dies, the job stays
"pending" and refund_stale() gives the credit back.

    pending  --finish-->  done       the answer is stored
             --refund-->  refunded   the credit is back

Only a pending job can change, and only once, so a credit is never returned twice or for a finished answer.
"""
from __future__ import annotations

import logging
import re
import time
from typing import Any

try:  # imported as package (repo root) or top-level module (cd backend)
    from . import ai_store, db
except ImportError:  # pragma: no cover
    import ai_store
    import db

log = logging.getLogger("nextbrain-credits")

# Longer than any answer may take (main.LLM_TOTAL_SECONDS), or a running job would be given up on.
STALE_SECONDS = 180

MAX_CORRECTION = 600  # ten purchases; more is probably a typing error

STARTED, RUNNING, ANSWERED, NO_CREDIT = "started", "running", "answered", "no_credit"


def _lots(conn: db.Connection, user_id: str) -> list[Any]:
    """What is left of each purchase, the one that expires first on top.

    Every row that uses or returns a credit carries the expiry of its purchase, so the sum per expiry is
    what is left of it.
    """
    return conn.execute(
        """
        SELECT expires_at, SUM(delta) AS remaining
        FROM credit_ledger
        WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)
        GROUP BY expires_at
        ORDER BY (expires_at IS NULL), expires_at
        """,
        (user_id, ai_store._now_iso()),
    ).fetchall()


def _add(conn: db.Connection, user_id: str, delta: int, reason: str, ref: str | None, key: str, expires_at: str | None) -> None:
    conn.execute(
        "INSERT INTO credit_ledger (user_id, delta, reason, ref_id, idempotency_key, expires_at, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (user_id, delta, reason, ref, key, expires_at, time.time()),
    )


def start(user_id: str, cache_key: str, job_id: str, *, answer_ttl: float) -> tuple[str, str]:
    """Take one credit for this question, unless it is being answered or has an answer already.

    Returns (STARTED, job_id), (RUNNING, id of the job to wait for), (ANSWERED, "") or (NO_CREDIT, "").
    """
    with db.connect() as conn:
        conn.begin_exclusive(f"credits:{user_id}")
        # First the job, then the cache: finish() writes both at once, so one of the two must show it.
        running = conn.execute(
            "SELECT id, user_id, created_at FROM ai_jobs WHERE user_id = ? AND cache_key = ? AND status = 'pending'",
            (user_id, cache_key),
        ).fetchone()
        if running:
            if running["created_at"] > time.time() - STALE_SECONDS:
                conn.rollback()
                return RUNNING, running["id"]
            _refund(conn, running["id"], user_id)  # does nothing if the job finished since we looked
        if ai_store.cache_is_fresh(conn, cache_key, answer_ttl):
            conn.commit()  # keeps the refund above, if there was one
            return ANSWERED, ""
        lots = _lots(conn, user_id)
        lot = next((row for row in lots if row["remaining"] > 0), None)
        # A negative sum, from a correction by hand, counts against the other purchases.
        if lot is None or sum(row["remaining"] for row in lots) < 1:
            conn.commit()  # keeps the refund above, if there was one
            return NO_CREDIT, ""
        conn.execute(
            "INSERT INTO ai_jobs (id, user_id, cache_key, status, created_at) VALUES (?, ?, ?, 'pending', ?)",
            (job_id, user_id, cache_key, time.time()),
        )
        _add(conn, user_id, -1, "ai_explain", f"ai_explain:{cache_key}", f"ai_explain:{job_id}", lot["expires_at"])
    return STARTED, job_id


def finish(job_id: str, cache_key: str, answer: dict[str, Any]) -> bool:
    """Store the answer and keep the credit. False when the credit was already given back."""
    with db.connect() as conn:
        if not _close(conn, job_id, "done"):
            conn.rollback()
            return False
        ai_store.cache_put(conn, cache_key, answer)
    return True


def refund(job_id: str) -> bool:
    """Give the credit of an unfinished job back. False when there is no such job or it is closed."""
    with db.connect() as conn:
        job = conn.execute("SELECT user_id FROM ai_jobs WHERE id = ?", (job_id,)).fetchone()
        if not job:
            return False
        conn.begin_exclusive(f"credits:{job['user_id']}")
        return _refund(conn, job_id, job["user_id"])


def _close(conn: db.Connection, job_id: str, status: str) -> bool:
    return conn.execute("UPDATE ai_jobs SET status = ?, finished_at = ? WHERE id = ? AND status = 'pending'",
                        (status, time.time(), job_id)).rowcount == 1


def _refund(conn: db.Connection, job_id: str, user_id: str) -> bool:
    if not _close(conn, job_id, "refunded"):
        return False
    debit = conn.execute("SELECT ref_id, expires_at FROM credit_ledger WHERE idempotency_key = ?",
                         (f"ai_explain:{job_id}",)).fetchone()
    _add(conn, user_id, 1, "refund_error", debit["ref_id"], f"refund_error:{job_id}", debit["expires_at"])
    return True


def status(job_id: str) -> str | None:
    with db.connect() as conn:
        row = conn.execute("SELECT status FROM ai_jobs WHERE id = ?", (job_id,)).fetchone()
    return row["status"] if row else None


def refund_stale() -> int:
    """Give back every credit whose job can no longer finish. Returns how many."""
    with db.connect() as conn:
        jobs = conn.execute("SELECT id, user_id FROM ai_jobs WHERE status = 'pending' AND created_at <= ? ORDER BY created_at",
                            (time.time() - STALE_SECONDS,)).fetchall()
    count = 0
    for job in jobs:
        try:
            given_back = refund(job["id"])
        except Exception:  # noqa: BLE001 - the others must not wait for this one
            log.exception("Credit could not be given back, trying again later: user=%s job=%s", job["user_id"], job["id"])
            continue
        if given_back:
            count += 1
            log.warning("Credit of an unfinished answer given back: user=%s job=%s", job["user_id"], job["id"])
    return count


def adjust(user_id: str, delta: int, *, case: str, note: str, validity_months: int = 12) -> bool:
    """Add or remove credits by hand. `case` names the reason, such as a ticket, and counts only once.

    Returns False when this case was already done. Raises ValueError when it cannot be done as asked.
    """
    if delta == 0 or abs(delta) > MAX_CORRECTION:
        raise ValueError(f"the change must be between 1 and {MAX_CORRECTION}, or the same below zero")
    case = case.upper()  # ticket-12 and TICKET-12 are the same
    if not re.fullmatch(r"[A-Za-z0-9-]{3,40}", case):
        raise ValueError("the case must be 3-40 letters, digits or dashes")
    if not note.strip():
        raise ValueError("a note is required")
    with db.connect() as conn:
        conn.begin_exclusive(f"case:{case}")
        if db.is_postgres():  # SQLite has one lock for everything
            conn.begin_exclusive(f"credits:{user_id}")
        before = conn.execute(
            "SELECT user_id, SUM(delta) AS delta FROM credit_ledger WHERE idempotency_key LIKE ? GROUP BY user_id",
            (f"correction:{case}:%",)).fetchall()
        if before:
            conn.rollback()
            if len(before) == 1 and before[0]["user_id"] == user_id and before[0]["delta"] == delta:
                return False
            raise ValueError(f"case {case} was already used for a different change")
        if delta > 0:
            parts = [(delta, ai_store.credit_expiry_iso(validity_months))]
        else:
            # Take them from the purchases themselves. A row without expiry would outlive them and eat into
            # the next purchase.
            lots = _lots(conn, user_id)
            if sum(row["remaining"] for row in lots) < -delta:
                raise ValueError("the customer does not have that many credits")
            parts, left = [], -delta
            for row in lots:
                take = min(left, max(0, int(row["remaining"])))
                if take:
                    parts.append((-take, row["expires_at"]))
                    left -= take
        for i, (part, expires_at) in enumerate(parts):
            _add(conn, user_id, part, "correction", f"{case}: {note.strip()}"[:500], f"correction:{case}:{i}", expires_at)
    return True
