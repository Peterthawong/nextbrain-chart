"""Where users, orders, credits and the AI cache are stored.

DATABASE_URL set    -> PostgreSQL, the only place real money data may live.
DATABASE_URL empty  -> a SQLite file, for development and tests.

A DATABASE_URL that does not work is an error. It never falls back to SQLite:
credits written to a file on the server would disappear at the next deploy.
For the same reason SQLite is refused while a live Omise key is configured.
"""
from __future__ import annotations

import asyncio
import os
import sqlite3
import threading
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor, wait
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from typing import Any

DEFAULT_DB_PATH = Path(__file__).resolve().parent / "nextbrain_ai.sqlite3"
POOL_SIZE = 5
TIMEOUT_SECONDS = 5.0  # connecting, waiting for a connection, waiting for a lock, running a statement
MIGRATION_LOCK = 7_245_001  # any constant, as long as every server uses the same one

_SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS ai_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    created_at REAL NOT NULL
);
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
);
CREATE INDEX IF NOT EXISTS idx_llm_usage_created_at ON llm_usage(created_at);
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
);
CREATE TABLE IF NOT EXISTS payment_issues (
    issue_key TEXT PRIMARY KEY,
    detail TEXT NOT NULL,
    created_at REAL NOT NULL,
    resolved_at REAL,
    note TEXT
);
CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id);
CREATE TABLE IF NOT EXISTS credit_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    delta INTEGER NOT NULL,
    reason TEXT NOT NULL,
    ref_id TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    expires_at TEXT,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user ON credit_ledger(user_id, created_at);
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    google_sub TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    created_at REAL NOT NULL,
    last_login_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_counters (
    day TEXT NOT NULL,
    counter TEXT NOT NULL,
    used INTEGER NOT NULL,
    PRIMARY KEY (day, counter)
);
CREATE TABLE IF NOT EXISTS ai_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at REAL NOT NULL,
    finished_at REAL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_jobs_pending ON ai_jobs(user_id, cache_key) WHERE status = 'pending';
"""

# Columns added later, for development databases that already exist.
_SQLITE_COLUMNS = [
    "payment_orders ADD COLUMN qr_image_url TEXT",
    "payment_orders ADD COLUMN checked_at REAL NOT NULL DEFAULT 0",
    "payment_orders ADD COLUMN refund_satang INTEGER",
    "payment_orders ADD COLUMN refund_note TEXT",
    "payment_orders ADD COLUMN refund_started_at REAL",
    "payment_orders ADD COLUMN refund_ref TEXT",
    "payment_orders ADD COLUMN refunded_at REAL",
]

# Applied in order, once each. Never edit an entry that has reached a real database: add a new one.
# COLLATE "C" keeps ISO dates comparing byte by byte, as SQLite does.
POSTGRES_MIGRATIONS: list[str] = [
    """
    CREATE TABLE ai_cache (
        cache_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at DOUBLE PRECISION NOT NULL
    );
    CREATE TABLE llm_usage (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        created_at DOUBLE PRECISION NOT NULL,
        provider TEXT,
        model TEXT,
        symbol TEXT,
        timeframe TEXT,
        mode TEXT,
        last_candle_timestamp TEXT,
        prompt_tokens BIGINT NOT NULL DEFAULT 0,
        candidates_tokens BIGINT NOT NULL DEFAULT 0,
        thinking_tokens BIGINT NOT NULL DEFAULT 0,
        total_tokens BIGINT NOT NULL DEFAULT 0,
        latency_ms DOUBLE PRECISION,
        ok INTEGER NOT NULL DEFAULT 1,
        error TEXT
    );
    CREATE INDEX idx_llm_usage_created_at ON llm_usage(created_at);
    CREATE TABLE payment_orders (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        order_id TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL,
        omise_charge_id TEXT UNIQUE,
        amount_thb INTEGER NOT NULL CHECK (amount_thb > 0),
        credits INTEGER NOT NULL CHECK (credits > 0),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'expired')),
        expires_at TEXT COLLATE "C",
        created_at DOUBLE PRECISION NOT NULL,
        paid_at DOUBLE PRECISION
    );
    CREATE INDEX idx_payment_orders_user ON payment_orders(user_id);
    CREATE TABLE credit_ledger (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        user_id TEXT NOT NULL,
        delta INTEGER NOT NULL CHECK (delta <> 0),
        reason TEXT NOT NULL,
        ref_id TEXT,
        idempotency_key TEXT NOT NULL UNIQUE,
        expires_at TEXT COLLATE "C",
        created_at DOUBLE PRECISION NOT NULL
    );
    CREATE INDEX idx_credit_ledger_user ON credit_ledger(user_id, created_at);
    """,
    """
    CREATE TABLE users (
        id TEXT PRIMARY KEY,
        google_sub TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        created_at DOUBLE PRECISION NOT NULL,
        last_login_at DOUBLE PRECISION NOT NULL
    );
    CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at DOUBLE PRECISION NOT NULL,
        expires_at DOUBLE PRECISION NOT NULL
    );
    CREATE INDEX idx_sessions_user ON sessions(user_id);
    CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);
    """,
    """
    CREATE TABLE usage_counters (
        day TEXT COLLATE "C" NOT NULL,
        counter TEXT NOT NULL,
        used INTEGER NOT NULL CHECK (used >= 0),
        PRIMARY KEY (day, counter)
    );
    """,
    """
    CREATE TABLE ai_jobs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        cache_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'refunded')),
        created_at DOUBLE PRECISION NOT NULL,
        finished_at DOUBLE PRECISION
    );
    CREATE UNIQUE INDEX idx_ai_jobs_pending ON ai_jobs(user_id, cache_key) WHERE status = 'pending';
    CREATE INDEX idx_ai_jobs_created_at ON ai_jobs(created_at);
    """,
    """
    ALTER TABLE payment_orders
        ADD COLUMN qr_image_url TEXT,
        ADD COLUMN checked_at DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN refund_satang INTEGER CHECK (refund_satang > 0 AND refund_satang <= amount_thb * 100),
        ADD COLUMN refund_note TEXT,
        ADD COLUMN refund_started_at DOUBLE PRECISION,
        ADD COLUMN refund_ref TEXT,
        ADD COLUMN refunded_at DOUBLE PRECISION;
    CREATE INDEX idx_payment_orders_pending ON payment_orders(checked_at) WHERE status = 'pending';
    CREATE TABLE payment_issues (
        issue_key TEXT PRIMARY KEY,
        detail TEXT NOT NULL,
        created_at DOUBLE PRECISION NOT NULL,
        resolved_at DOUBLE PRECISION,
        note TEXT
    );
    """,
]


class StoreError(RuntimeError):
    """The database could not do what was asked. The cause is chained for the server log."""


def database_url() -> str:
    return (os.getenv("DATABASE_URL") or "").strip()


def is_postgres() -> bool:
    return bool(database_url())


def _live_payments() -> bool:
    """Only a key Omise marks as test is not live, so an unknown key counts as live."""
    key = (os.getenv("OMISE_SECRET_KEY") or "").strip()
    return bool(key) and not key.startswith("skey_test_")


def get_db_path() -> Path:
    raw = (os.getenv("AI_DB_PATH") or "").strip()
    return Path(raw) if raw else DEFAULT_DB_PATH


class Connection:
    """The few operations ai_store needs, with the same SQL text for both databases."""

    def __init__(self, raw: Any, postgres: bool):
        self._raw = raw
        self._postgres = postgres

    def execute(self, sql: str, params: tuple = ()) -> Any:
        return self._raw.execute(sql.replace("?", "%s") if self._postgres else sql, params)

    def begin_exclusive(self, name: str) -> None:
        """Start a transaction in which nobody else holding `name` can run, on any server."""
        if self._postgres:
            self._raw.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (name,))
        else:
            self._raw.execute("BEGIN IMMEDIATE")

    def commit(self) -> None:
        self._raw.commit()

    def rollback(self) -> None:
        self._raw.rollback()


# --- SQLite ---

_setup_lock = threading.Lock()
_sqlite_ready: set[str] = set()


@contextmanager
def _sqlite() -> Iterator[Connection]:
    path = get_db_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        raw = sqlite3.connect(str(path), timeout=TIMEOUT_SECONDS)
    except (OSError, sqlite3.Error) as exc:
        raise StoreError("SQLite file cannot be opened") from exc
    raw.row_factory = sqlite3.Row
    try:
        key = str(path.resolve())
        with _setup_lock:
            if key not in _sqlite_ready:
                raw.executescript(_SQLITE_SCHEMA)
                known = {row["name"] for row in raw.execute("PRAGMA table_info(payment_orders)")}
                for column in _SQLITE_COLUMNS:
                    if column.split()[3] not in known:
                        raw.execute(f"ALTER TABLE {column}")
                _sqlite_ready.add(key)
        yield Connection(raw, postgres=False)
        raw.commit()
    except sqlite3.Error as exc:
        raise StoreError(f"SQLite: {type(exc).__name__}") from exc
    finally:
        raw.close()


# --- PostgreSQL ---

_pool: Any = None
_pool_url = ""
_migrated_url = ""


def _get_pool(url: str) -> Any:
    global _pool, _pool_url
    with _setup_lock:
        if _pool is None or _pool_url != url:
            from psycopg.rows import dict_row
            from psycopg_pool import ConnectionPool

            if _pool is not None:
                _pool.close()
            ms = int(TIMEOUT_SECONDS * 1000)
            _pool = ConnectionPool(
                url, min_size=0, max_size=POOL_SIZE, timeout=TIMEOUT_SECONDS, open=True,
                reconnect_timeout=TIMEOUT_SECONDS,
                check=ConnectionPool.check_connection,  # a connection may have died while it was idle
                kwargs={
                    "row_factory": dict_row,
                    "connect_timeout": max(2, int(TIMEOUT_SECONDS)),
                    "options": f"-c statement_timeout={ms} -c lock_timeout={ms} "
                               f"-c idle_in_transaction_session_timeout={ms * 4}",
                },
            )
            _pool_url = url
        return _pool


def _migrate(raw: Any) -> None:
    """Bring the schema up to date. Safe when several servers start together."""
    raw.execute("SELECT pg_advisory_xact_lock(%s)", (MIGRATION_LOCK,))
    raw.execute("CREATE TABLE IF NOT EXISTS schema_migrations ("
                "version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())")
    done = raw.execute("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").fetchone()["version"]
    if done > len(POSTGRES_MIGRATIONS):
        raise StoreError(f"Database schema {done} is newer than this code ({len(POSTGRES_MIGRATIONS)})")
    for version, sql in enumerate(POSTGRES_MIGRATIONS[done:], start=done + 1):
        raw.execute(sql)
        raw.execute("INSERT INTO schema_migrations (version) VALUES (%s)", (version,))


@contextmanager
def _postgres(url: str, migrate: bool) -> Iterator[Connection]:
    global _migrated_url
    import psycopg

    if not url.startswith(("postgresql://", "postgres://")):
        raise StoreError("DATABASE_URL must start with postgresql://")
    try:
        # The pool commits when the block ends and rolls back when it raises.
        with _get_pool(url).connection() as raw:
            if migrate and _migrated_url != url:
                _migrate(raw)
                raw.commit()
                _migrated_url = url
            yield Connection(raw, postgres=True)
    except (psycopg.Error, UnicodeError) as exc:
        raise StoreError(f"PostgreSQL: {type(exc).__name__}") from exc


def connect(migrate: bool = True) -> Any:
    """migrate=False never creates or changes PostgreSQL tables."""
    url = database_url()
    if url:
        return _postgres(url, migrate)
    if _live_payments():
        raise StoreError("DATABASE_URL is missing while a live Omise key is configured")
    return _sqlite()


def require_current_schema() -> None:
    """For scripts: raise unless the PostgreSQL schema is the one this code expects. Changes nothing."""
    with connect(migrate=False) as conn:
        found = conn.execute("SELECT MAX(version) AS version FROM schema_migrations").fetchone()["version"]
    if found != len(POSTGRES_MIGRATIONS):
        raise StoreError(f"Database schema is version {found}, this code needs {len(POSTGRES_MIGRATIONS)}")


def close() -> None:
    """Finish what was asked for, such as refunds, then close the pooled connections."""
    global _pool, _pool_url, _migrated_url
    drain()
    with _setup_lock:
        if _pool is not None:
            _pool.close()
        _pool, _pool_url, _migrated_url = None, "", ""


# --- Calling the database from async code ---

# A slow database must only slow down the requests that need it, so no query runs on the event loop.
_threads = ThreadPoolExecutor(max_workers=POOL_SIZE * 2, thread_name_prefix="db")
_pending: set[Future] = set()


def submit(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Future:
    job = _threads.submit(partial(fn, *args, **kwargs))
    _pending.add(job)
    job.add_done_callback(_pending.discard)
    return job


def drain() -> None:
    wait(list(_pending), timeout=TIMEOUT_SECONDS * 4)


async def run(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    """Run a store function in a thread. Once asked for, it finishes even if the request is cancelled."""
    return await asyncio.shield(asyncio.wrap_future(submit(fn, *args, **kwargs)))
