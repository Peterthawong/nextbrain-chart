"""Behaviour while SQLite is really locked, not just while one function is patched."""
import sqlite3

import ai_store
import main
import pytest


@pytest.fixture
def db(monkeypatch):
    """Short lock timeout, plus a switch that holds an exclusive lock from another connection."""
    connect = sqlite3.connect
    monkeypatch.setattr(ai_store.sqlite3, "connect", lambda path, timeout: connect(path, timeout=0.01))
    ai_store.get_balance("anyone")  # create the schema first
    holder = connect(ai_store.get_db_path(), isolation_level=None, check_same_thread=False)

    class Lock:
        def on(self):
            holder.execute("BEGIN EXCLUSIVE")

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
    res = explain()
    assert res.status_code == 200
    assert res.json()["analysis"] == "answer 1"
    assert res.json()["credit_balance"] is None
    db.off()
    assert ai_store.get_balance("user-1") == 59


def test_nothing_is_charged_when_the_database_is_locked_beforehand(client, explain, llm, engine_result, db):
    db.on()
    res = explain()
    assert res.status_code == 503
    assert isinstance(res.json()["detail"], str)
    assert llm.prompts == []
    db.off()
    assert client.get("/api/ai/quota?client_id=user-1").json()["quota_remaining"] == 15


def test_failed_refund_is_logged_for_follow_up(explain, llm, buy, db, monkeypatch, caplog):
    buy("user-1")
    llm.error = RuntimeError("boom")
    lock_during_ai_call(monkeypatch, llm, db)
    assert explain().status_code == 502
    db.off()
    record, = [r for r in caplog.records if r.levelname == "CRITICAL"]
    assert "user-1" in record.getMessage()
