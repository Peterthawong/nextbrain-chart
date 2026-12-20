"""Behaviour while the database is really locked or gone, not just while one function is patched."""
import asyncio
import os
import sqlite3
import threading
import time

import ai_store
import db as store
import httpx
import main
import pytest
from conftest import balance, signed_in, uid

TABLES = "ai_cache, credit_ledger, payment_orders, sessions, usage_counters, users"


@pytest.fixture
def db(monkeypatch, database):
    """Short timeouts, plus a switch that holds an exclusive lock from another connection."""
    monkeypatch.setattr(store, "TIMEOUT_SECONDS", 0.3)
    ai_store.ping()  # create the schema first
    if database == "postgres":
        import psycopg
        holder = psycopg.connect(os.environ["DATABASE_URL"], autocommit=True)
        begin = ["BEGIN", f"LOCK TABLE {TABLES} IN ACCESS EXCLUSIVE MODE"]
    else:
        holder = sqlite3.connect(store.get_db_path(), isolation_level=None, check_same_thread=False)
        begin = ["BEGIN EXCLUSIVE"]

    class Lock:
        def on(self):
            for sql in begin:
                holder.execute(sql)

        def off(self):
            holder.execute("ROLLBACK")

    yield Lock()
    holder.close()


def lock_during_ai_call(monkeypatch, llm, db):
    call = llm.call

    async def locked_call(*args):
        db.on()
        return await call(*args)

    monkeypatch.setattr(main, "_call_free_llm", locked_call)


def test_paid_answer_is_delivered_when_the_database_locks_afterwards(explain, llm, buy, db, monkeypatch):
    buy("user-1")
    lock_during_ai_call(monkeypatch, llm, db)
    res = explain("user-1")
    assert res.status_code == 200
    assert res.json()["analysis"] == "answer 1"
    assert res.json()["credit_balance"] is None
    db.off()
    assert balance("user-1") == 59


def test_customer_gets_no_answer_when_the_database_is_locked_beforehand(client, explain, llm, engine_result, db):
    signed_in("user-1")
    db.on()
    res = explain("user-1")
    assert res.status_code == 503
    assert isinstance(res.json()["detail"], str)
    assert llm.prompts == []
    db.off()
    assert client.get("/api/ai/quota", headers=signed_in("user-1")).json()["quota_remaining"] == 15


def test_no_free_answers_while_the_quota_cannot_be_counted(client, explain, llm, candles, db):
    """Free answers cost us money. The chart analysis costs nothing and goes on."""
    res = client.post("/api/smc/analyze", json={"symbol": "X", "timeframe": "15", "candles": candles})
    db.on()
    assert explain(structure=res.json()).status_code == 503
    assert client.post("/api/smc/analyze", json={"symbol": "X", "timeframe": "15", "candles": candles}).status_code == 200
    db.off()
    assert llm.prompts == []


def test_free_answer_is_delivered_when_the_database_locks_afterwards(explain, llm, db, monkeypatch):
    lock_during_ai_call(monkeypatch, llm, db)
    res = explain()
    assert (res.status_code, res.json()["analysis"]) == (200, "answer 1")
    assert "quota_remaining" not in res.json()
    db.off()


def test_failed_refund_is_logged_for_follow_up(explain, llm, buy, db, monkeypatch, caplog):
    buy("user-1")
    llm.error = RuntimeError("boom")
    lock_during_ai_call(monkeypatch, llm, db)
    assert explain("user-1").status_code == 502
    db.off()
    record, = [r for r in caplog.records if r.levelname == "CRITICAL"]
    assert uid("user-1") in record.getMessage()


def test_webhook_fails_while_locked_and_works_when_omise_sends_it_again(client, omise, webhook, db):
    order = client.post("/api/billing/create-promptpay", headers=signed_in("buyer")).json()
    omise.pay(order["charge_id"])
    db.on()
    assert webhook(order["charge_id"]).status_code == 503
    db.off()
    assert webhook(order["charge_id"]).json()["credited"] is True
    assert balance("buyer") == 60


def test_no_qr_code_while_the_database_is_locked(client, omise, db):
    signed_in("buyer")
    db.on()
    assert client.post("/api/billing/create-promptpay", headers=signed_in("buyer")).status_code == 503
    db.off()
    assert omise.requests == []


def test_ready_reports_the_database_and_health_does_not(client, db):
    assert client.get("/ready").json() == {"status": "ok"}
    db.on()
    res = client.get("/ready")
    assert res.status_code == 503
    assert list(res.json()) == ["detail"]
    assert client.get("/health").status_code == 200


def test_slow_database_does_not_stop_other_requests(monkeypatch):
    headers = signed_in("buyer")
    release = threading.Event()
    monkeypatch.setattr(ai_store, "get_balance", lambda user_id: release.wait(10) and 0)

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test") as c:
            slow = asyncio.create_task(c.get("/api/billing/balance", headers=headers))
            await asyncio.sleep(0.05)
            started = time.perf_counter()
            assert (await c.get("/health")).status_code == 200
            assert time.perf_counter() - started < 1
            assert not slow.done()
            release.set()
            assert (await slow).status_code == 200

    asyncio.run(run())


def test_request_cancelled_during_the_deduction_keeps_the_credit(monkeypatch, engine_result, buy, llm):
    """The thread cannot be stopped, so the deduction still commits and must be undone."""
    buy("user-1")
    entered, release = threading.Event(), threading.Event()
    deduct = ai_store.deduct_credit

    def slow_deduct(*args):
        entered.set()
        release.wait(10)
        return deduct(*args)

    monkeypatch.setattr(ai_store, "deduct_credit", slow_deduct)

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test") as c:
            job = asyncio.create_task(c.post("/api/ai/analyze", json={
                "symbol": "X", "timeframe": "15", "structure": engine_result}, headers=signed_in("user-1")))
            while not entered.is_set():
                await asyncio.sleep(0.01)
            job.cancel()
            await asyncio.gather(job, return_exceptions=True)
            assert not release.is_set()  # the cancelled request did not hold up the server
            assert (await c.get("/health")).status_code == 200
            release.set()

    asyncio.run(run())
    store.drain()
    assert [row["reason"] for row in ai_store.recent_credit_ledger(uid("user-1"))] == ["refund_error", "ai_explain", "purchase"]
    assert balance("user-1") == 60
    assert llm.prompts == []


@pytest.mark.parametrize("saved", [True, False], ids=["saved", "not saved"])
def test_connection_lost_while_saving_the_deduction(monkeypatch, explain, buy, llm, saved):
    """The server cannot tell which of the two happened. The customer must have 60 either way."""
    buy("user-1")
    deduct = ai_store.deduct_credit

    def lose_connection(*args):
        if saved:
            deduct(*args)
        raise store.StoreError("connection lost")

    monkeypatch.setattr(ai_store, "deduct_credit", lose_connection)
    assert explain("user-1").status_code == 503
    store.drain()
    assert balance("user-1") == 60
    assert llm.prompts == []


def test_cancelled_refund_does_not_hold_up_the_server(monkeypatch, engine_result, buy):
    buy("user-1")
    release, refund = threading.Event(), ai_store.refund_credit
    monkeypatch.setattr(ai_store, "refund_credit", lambda *args: release.wait(10) and refund(*args))

    async def run():
        started = asyncio.Event()

        async def never_answers(*args):
            started.set()
            await asyncio.Event().wait()

        monkeypatch.setattr(main, "_call_free_llm", never_answers)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test") as c:
            job = asyncio.create_task(c.post("/api/ai/analyze", json={
                "symbol": "X", "timeframe": "15", "structure": engine_result}, headers=signed_in("user-1")))
            await started.wait()
            job.cancel()
            await asyncio.gather(job, return_exceptions=True)
            assert (await c.get("/health")).status_code == 200
            release.set()

    began = time.perf_counter()
    asyncio.run(run())
    assert time.perf_counter() - began < 5
    store.drain()
    assert balance("user-1") == 60


def test_many_cancelled_requests_cannot_block_the_database_threads(monkeypatch, engine_result, buy, llm):
    """Undoing waits for its own deduction in the same small pool, so it must never wait for one still in the queue."""
    buy("user-1")
    count = store.POOL_SIZE * 2 * 4
    release, deduct = threading.Event(), ai_store.deduct_credit
    monkeypatch.setattr(ai_store, "deduct_credit", lambda *args: release.wait(10) and deduct(*args))

    async def run():
        jobs = [asyncio.create_task(main._deduct_credit(uid("user-1"), "ref", f"request-{i}")) for i in range(count)]
        await asyncio.sleep(0.1)
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
        release.set()
        await asyncio.wait_for(store.run(ai_store.ping), 20)

    asyncio.run(run())
    store.drain()
    assert not store._pending
    assert balance("user-1") == 60
    assert len(ai_store.recent_credit_ledger(uid("user-1"), limit=500)) == 1 + 2 * count


def test_deduction_that_cannot_be_confirmed_is_logged_for_follow_up(monkeypatch, explain, buy, caplog):
    """The connection broke and no deduction is visible yet. It may still appear."""
    buy("user-1")

    def lose_connection(*args):
        raise store.StoreError("connection lost")

    monkeypatch.setattr(ai_store, "deduct_credit", lose_connection)
    assert explain("user-1").status_code == 503
    store.drain()
    assert [r for r in caplog.records if r.levelname == "WARNING" and uid("user-1") in r.getMessage()]
