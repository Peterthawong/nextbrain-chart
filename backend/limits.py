"""How much may be used: the daily free AI quota, and how often an endpoint may be called.

Free quota    counted in the database, so a restart does not reset it. A free answer needs room in every
              counter that applies, and is refused when the database cannot be reached.
Rate limits   counted in this process. Enough to stop a flood from one address or account.
"""
from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import logging
import os
import threading
import time
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Any

from fastapi import Depends, HTTPException, Request

try:  # imported as package (repo root) or top-level module (cd backend)
    from . import db
except ImportError:  # pragma: no cover
    import db

log = logging.getLogger("nextbrain-limits")

QUOTA_TZ = timezone(timedelta(hours=7))
FREE_PER_PERSON = 15
EVERYONE = "everyone"
LLM_USAGE_DAYS = 90  # as promised in the privacy policy
PURGE_EVERY_SECONDS = 3600


@lru_cache
def _warn_once(message: str) -> None:
    log.error(message)


# --- Whose request is it ---

def client_ip(request: Request) -> str:
    """Address to count by. IPv6 is cut to /64, the part one subscriber gets.

    CLIENT_IP_HEADER names a header that the proxy in front of us always overwrites. X-Forwarded-For is not
    one: proxies append to it, so the caller can put anything in front. Without the setting we count the
    address that is connected to us, which behind a proxy is the proxy.
    """
    candidates = [request.client.host if request.client else ""]
    header = (os.getenv("CLIENT_IP_HEADER") or "").strip()
    if header:
        values = request.headers.getlist(header)
        if len(values) == 1:
            candidates.insert(0, values[0].strip())
        else:
            _warn_once(f"A request had no single {header} header. Check CLIENT_IP_HEADER, see docs/LIMITS.md")
    for value in candidates:
        try:
            address = ipaddress.ip_address(value)
        except ValueError:
            continue
        if address.version == 6:
            if address.ipv4_mapped:
                return str(address.ipv4_mapped)
            return str(ipaddress.ip_network((int(address), 64), strict=False))
        return str(address)
    return "unknown"


# --- Daily free quota ---

def _setting(name: str, default: int) -> int:
    """A value we cannot read, such as "off", means 0: these settings limit what we spend."""
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        return max(0, int(raw))
    except ValueError:
        _warn_once(f"{name} is not a whole number, so no free answers are given")
        return 0


def free_counters(request: Request, client_id: str | None, user: dict[str, Any] | None) -> dict[str, int]:
    """The counters a free answer takes from, with their daily limits.

    A visitor's browser id is only a claim: changing it gives a new personal counter but not a new address.
    Accounts are not counted by address, because many people can share one.
    """
    if user:
        counters = {f"user:{user['id']}": FREE_PER_PERSON}
    else:
        ip = client_ip(request)
        claimed = (client_id or request.headers.get("x-client-id") or "").strip()
        person = hashlib.sha256(claimed.encode("utf-8", "surrogatepass")).hexdigest()[:32] if claimed else ip
        counters = {f"client:{person}": FREE_PER_PERSON, f"ip:{ip}": _setting("FREE_QUOTA_PER_IP", 60)}
    return {**counters, EVERYONE: _setting("FREE_QUOTA_TOTAL", 500)}


def _today() -> str:
    return datetime.fromtimestamp(time.time(), QUOTA_TZ).strftime("%Y-%m-%d")


def _used(conn: db.Connection, day: str, counters: dict[str, int]) -> dict[str, int]:
    marks = ", ".join("?" * len(counters))
    rows = conn.execute(
        f"SELECT counter, used FROM usage_counters WHERE day = ? AND counter IN ({marks})", (day, *counters),
    ).fetchall()
    return {**dict.fromkeys(counters, 0), **{row["counter"]: row["used"] for row in rows}}


def _full(counters: dict[str, int], used: dict[str, int]) -> str | None:
    return next((name for name, limit in counters.items() if used[name] >= limit), None)


def free_state(counters: dict[str, int]) -> tuple[int, str | None]:
    """(answers left today, the counter that is full if none are left)"""
    with db.connect() as conn:
        used = _used(conn, _today(), counters)
    return max(0, min(limit - used[name] for name, limit in counters.items())), _full(counters, used)


def free_reserve(counters: dict[str, int]) -> str | None:
    """Take one from every counter, or from none. Returns the day it was counted on, or None when one is full."""
    day = _today()
    with db.connect() as conn:
        conn.begin_exclusive("free-quota")
        used = _used(conn, day, counters)
        if _full(counters, used):
            conn.rollback()
            return None
        for name in counters:
            conn.execute(
                "INSERT INTO usage_counters (day, counter, used) VALUES (?, ?, 1) "
                "ON CONFLICT (day, counter) DO UPDATE SET used = usage_counters.used + 1",
                (day, name),
            )
    if used[EVERYONE] + 1 == counters[EVERYONE]:
        log.warning("FREE_QUOTA_TOTAL reached: no more free answers on %s", day)
    return day


def free_release(counters: Iterable[str], day: str) -> None:
    """Give back what free_reserve() took."""
    with db.connect() as conn:
        for name in counters:
            conn.execute("UPDATE usage_counters SET used = used - 1 WHERE day = ? AND counter = ? AND used > 0",
                         (day, name))


def free_reset_at() -> str:
    tomorrow = datetime.fromtimestamp(time.time(), QUOTA_TZ) + timedelta(days=1)
    return tomorrow.replace(hour=0, minute=0, second=0, microsecond=0).isoformat()


# --- Deleting what is no longer needed ---

def purge() -> None:
    """Counters contain addresses: keep yesterday, for a request that runs past midnight, and nothing older."""
    now = time.time()
    yesterday = datetime.fromtimestamp(now - 24 * 3600, QUOTA_TZ).strftime("%Y-%m-%d")
    with db.connect() as conn:
        conn.execute("DELETE FROM usage_counters WHERE day < ?", (yesterday,))
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        conn.execute("DELETE FROM llm_usage WHERE created_at < ?", (now - LLM_USAGE_DAYS * 24 * 3600,))


async def purge_forever() -> None:
    while True:
        try:
            await db.run(purge)
        except Exception:  # noqa: BLE001 - try again next time
            log.exception("Deleting old data failed")
        await asyncio.sleep(PURGE_EVERY_SECONDS)


# --- Rate limits ---

_clock = time.monotonic

class RateLimit:
    """At most `limit` calls per `seconds` for each key. Forgets every key when the next period starts."""

    def __init__(self, limit: int, seconds: int):
        self.limit, self.seconds = limit, seconds
        self._lock = threading.Lock()
        self._period, self._counts = -1, {}

    def check(self, key: str) -> None:
        now = _clock()
        with self._lock:
            period = int(now // self.seconds)
            if period != self._period:
                self._period, self._counts = period, {}
            count = self._counts.get(key, 0)
            if count < self.limit:
                self._counts[key] = count + 1
                return
        raise HTTPException(
            status_code=429,
            detail={"code": "rate_limited", "message": "ส่งคำขอถี่เกินไป กรุณารอสักครู่แล้วลองใหม่"},
            headers={"Retry-After": str(int(self.seconds - now % self.seconds) + 1)},
        )

    def reset(self) -> None:
        self._period = -1


# Many people can share one address on a mobile network, so limits by address are generous.
ANY = RateLimit(600, 60)  # by address
SIGN_IN = RateLimit(30, 600)  # by address
ENGINE = RateLimit(60, 60)  # by address
EXPLAIN = RateLimit(20, 60)  # by account, or by address for visitors
CHECKOUT = RateLimit(5, 600)  # by account
ALL_LIMITS = (ANY, SIGN_IN, ENGINE, EXPLAIN, CHECKOUT)

# Omise must always get through: a refused notice could delay credits that were paid for.
UNLIMITED_PATHS = {"/health", "/api/webhooks/omise"}


async def limit_any(request: Request) -> None:
    if request.url.path not in UNLIMITED_PATHS:
        ANY.check(client_ip(request))


def by_address(limit: RateLimit) -> Any:
    async def check(request: Request) -> None:
        limit.check(client_ip(request))
    return Depends(check)
