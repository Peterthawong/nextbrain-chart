"""One question costs one credit, a credit without an answer comes back, and corrections by hand."""
import asyncio
import os
import subprocess
import sys
import time
from pathlib import Path

import ai_store
import credit_jobs
import db
import httpx
import main
import pytest
from conftest import balance, signed_in, spend, uid


def ask_together(engine_result, count, name="user-1", other=None):
    """The same question several times at once: a double click, a second tab, a browser that tries again."""
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test") as c:
            body = {"symbol": "X", "timeframe": "15", "structure": engine_result}
            names = [name] * count + ([other] if other else [])
            return await asyncio.gather(*(
                c.post("/api/ai/analyze", json=body, headers=signed_in(n)) for n in names))
    return asyncio.run(run())


@pytest.fixture
def slow_ai(llm, monkeypatch):
    async def call(*args):
        await asyncio.sleep(0.3)
        return await llm.call(*args)

    monkeypatch.setattr(main, "_call_free_llm", call)
    return llm


def reasons(name):
    return [row["reason"] for row in reversed(ai_store.recent_credit_ledger(uid(name)))]


# --- The same question ---

def test_same_question_at_the_same_time_costs_one_credit(buy, slow_ai, engine_result):
    buy("user-1")
    answers = ask_together(engine_result, 3)
    assert [a.status_code for a in answers] == [200] * 3
    assert {a.json()["analysis"] for a in answers} == {"answer 1"}
    assert sorted(a.json()["charged_source"] for a in answers) == ["cache", "cache", "credit"]
    assert balance("user-1") == 59
    assert len(slow_ai.prompts) == 1


def test_waiting_for_a_question_that_fails(buy, slow_ai, engine_result):
    buy("user-1")
    slow_ai.error = RuntimeError("boom")
    assert [a.status_code for a in ask_together(engine_result, 3)] == [502] * 3
    assert len(slow_ai.prompts) <= 1
    assert balance("user-1") == 60


def test_waiting_ends(buy, engine_result, explain, llm, monkeypatch):
    buy("user-1")
    monkeypatch.setattr(main, "JOB_WAIT_SECONDS", 1)
    monkeypatch.setattr(credit_jobs, "status", lambda job_id: "pending")
    monkeypatch.setattr(credit_jobs, "start", lambda *args, **kwargs: (credit_jobs.RUNNING, "other"))
    assert explain("user-1").status_code == 503
    assert llm.prompts == []


def test_waiting_is_measured_in_time_and_survives_a_database_hiccup(monkeypatch):
    calls = []

    def status(job_id):
        calls.append(1)
        if len(calls) == 1:
            raise db.StoreError("hiccup")
        time.sleep(0.4)  # a slow database must not make the wait longer
        return "pending"

    monkeypatch.setattr(credit_jobs, "status", status)
    monkeypatch.setattr(main, "JOB_WAIT_SECONDS", 1.5)
    began = time.monotonic()
    with pytest.raises(main.HTTPException) as refused:
        asyncio.run(main._wait_for_job("j"))
    assert refused.value.status_code == 503
    assert len(calls) > 1
    assert time.monotonic() - began < 3.5


def test_customers_do_not_wait_for_each_other(buy, slow_ai, engine_result):
    buy("user-1")
    buy("user-2")
    answers = ask_together(engine_result, 1, other="user-2")
    assert [a.json()["charged_source"] for a in answers] == ["credit", "credit"]


def test_last_credit_answers_the_same_question_twice(buy, slow_ai, engine_result):
    buy("user-1")
    credit_jobs.adjust(uid("user-1"), -59, case="test", note="leave one")
    answers = ask_together(engine_result, 2)
    assert sorted(a.json()["charged_source"] for a in answers) == ["cache", "credit"]
    assert balance("user-1") == 0


def test_answer_stored_just_before_the_deduction_is_not_charged(buy, explain, llm, monkeypatch):
    """Another request finished between our look at the cache and the deduction."""
    buy("user-1")
    explain("user-1")
    real, looks = ai_store.cache_get, []

    def too_early(*args, **kwargs):
        looks.append(1)
        return None if len(looks) == 1 else real(*args, **kwargs)

    monkeypatch.setattr(ai_store, "cache_get", too_early)
    assert explain("user-1").json()["charged_source"] == "cache"
    assert balance("user-1") == 59
    assert len(llm.prompts) == 1


def test_question_can_be_asked_again_after_a_failure_or_when_the_answer_is_old(buy):
    buy("user-1")
    user = uid("user-1")
    start = lambda job, ttl=900: credit_jobs.start(user, "q", job, answer_ttl=ttl)[0]  # noqa: E731
    assert start("a") == credit_jobs.STARTED
    assert start("b") == credit_jobs.RUNNING
    credit_jobs.refund("a")
    assert start("c") == credit_jobs.STARTED
    credit_jobs.finish("c", "q", {"analysis": "x"})
    assert start("d") == credit_jobs.ANSWERED
    assert start("e", ttl=-1) == credit_jobs.STARTED
    assert balance("user-1") == 58


# --- Answers that never come ---

def test_server_that_dies_during_an_answer(buy, monkeypatch):
    buy("user-1")
    assert spend(uid("user-1"), "job")  # ... and nothing more is heard of it
    assert balance("user-1") == 59
    assert credit_jobs.refund_stale() == 0
    monkeypatch.setattr(credit_jobs, "STALE_SECONDS", 0)
    assert credit_jobs.refund_stale() == 1
    assert balance("user-1") == 60
    assert reasons("user-1") == ["purchase", "ai_explain", "refund_error"]


def test_customer_need_not_wait_for_housekeeping(buy, explain, llm, engine_result, monkeypatch):
    """Asking again after a crash gives the lost credit back first, which may be the last one."""
    buy("user-1")
    credit_jobs.adjust(uid("user-1"), -59, case="test", note="leave one")
    real = credit_jobs.finish
    monkeypatch.setattr(credit_jobs, "finish", lambda *args: False)
    explain("user-1")
    monkeypatch.setattr(credit_jobs, "finish", real)
    assert balance("user-1") == 0
    monkeypatch.setattr(credit_jobs, "STALE_SECONDS", 0)
    res = explain("user-1").json()
    assert (res["charged_source"], res["credit_balance"]) == ("credit", 0)
    assert reasons("user-1")[-3:] == ["ai_explain", "refund_error", "ai_explain"]


def test_finish_and_refund_cannot_both_happen():
    ai_store.create_payment_order(order_id="o", user_id="u", omise_charge_id="c")
    ai_store.mark_order_paid_and_grant_credits("c")
    spend("u", "a")
    assert credit_jobs.finish("a", "q", {"analysis": "x"}) is True
    assert credit_jobs.refund("a") is False
    spend("u", "b")
    assert credit_jobs.refund("b") is True
    assert credit_jobs.finish("b", "other", {"analysis": "x"}) is False
    assert ai_store.cache_get("other") is None
    assert ai_store.get_balance("u") == 59


@pytest.mark.postgres
def test_answer_that_arrives_while_its_job_is_given_up(buy, monkeypatch):
    """Two servers: one starts the question again because the job looks dead, just as the other finishes it."""
    buy("user-1")
    user, real = uid("user-1"), credit_jobs._refund
    assert credit_jobs.start(user, "q", "first", answer_ttl=900)[0] == credit_jobs.STARTED

    def finished_first(*args):
        assert credit_jobs.finish("first", "q", {"analysis": "x"})
        return real(*args)

    monkeypatch.setattr(credit_jobs, "STALE_SECONDS", 0)
    monkeypatch.setattr(credit_jobs, "_refund", finished_first)
    assert credit_jobs.start(user, "q", "second", answer_ttl=900)[0] == credit_jobs.ANSWERED
    assert balance("user-1") == 59


def test_late_answer_is_not_reported_as_charged(buy, explain, llm, monkeypatch, caplog):
    buy("user-1")
    real = credit_jobs.finish

    def given_back_first(job_id, *args):
        credit_jobs.refund(job_id)
        return real(job_id, *args)

    monkeypatch.setattr(credit_jobs, "finish", given_back_first)
    res = explain("user-1").json()
    assert (res["analysis"], res["charged_source"], res["credit_balance"]) == ("answer 1", "refunded", 60)
    assert "already given back" in caplog.text


def test_one_broken_job_does_not_stop_the_others(buy, monkeypatch, caplog):
    buy("user-1")
    with db.connect() as conn:  # a job whose deduction is missing
        conn.execute("INSERT INTO ai_jobs (id, user_id, cache_key, status, created_at) VALUES ('broken', 'x', 'x', 'pending', 0)")
    spend(uid("user-1"), "good")
    monkeypatch.setattr(credit_jobs, "STALE_SECONDS", 0)
    assert credit_jobs.refund_stale() == 1
    assert balance("user-1") == 60
    assert "broken" in caplog.text


def test_stuck_provider_is_given_up_before_the_job_is(buy, explain, monkeypatch):
    buy("user-1")

    async def too_slow(*args):
        await asyncio.sleep(2)
        return '{"analysis": "late"}', {}

    monkeypatch.setattr(main, "_call_free_llm", too_slow)
    monkeypatch.setattr(main, "LLM_TOTAL_SECONDS", 0.1)
    assert explain("user-1").status_code == 502
    assert balance("user-1") == 60


def test_time_limits_fit_together():
    assert main.JOB_WAIT_SECONDS < 60  # frontend timeout
    assert main.LLM_TOTAL_SECONDS + 4 * db.TIMEOUT_SECONDS < credit_jobs.STALE_SECONDS


def test_free_and_admin_answers_make_no_job(explain, llm, monkeypatch):
    explain("user-1")
    monkeypatch.setenv("ADMIN_USER_IDS", uid("owner"))
    assert explain("owner", mode="ict").json()["charged_source"] == "admin"
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) AS n FROM ai_jobs").fetchone()["n"] == 0


# --- Corrections by hand ---

def test_correction_counts_once(buy):
    buy("user-1")
    user = uid("user-1")
    assert credit_jobs.adjust(user, 5, case="T-1", note="sorry") is True
    assert credit_jobs.adjust(user, 5, case="T-1", note="sorry") is False
    assert credit_jobs.adjust(user, 5, case="t-1", note="sorry") is False  # the same ticket
    assert balance("user-1") == 65
    for other_user, change in ((user, 6), (user, -5), ("someone", 5)):
        with pytest.raises(ValueError):
            credit_jobs.adjust(other_user, change, case="T-1", note="sorry")
    assert credit_jobs.adjust(user, 1, case="T-12", note="another case") is True
    row = ai_store.recent_credit_ledger(user)[0]
    assert (row["reason"], row["ref_id"]) == ("correction", "T-12: another case")
    assert row["expires_at"] > "2027"


def test_removed_credits_do_not_eat_into_the_next_purchase(buy, monkeypatch):
    user = uid("user-1")
    credit_jobs.adjust(user, 3, case="first", note="x", validity_months=1)
    credit_jobs.adjust(user, 3, case="second", note="x", validity_months=24)
    credit_jobs.adjust(user, -4, case="minus", note="x")
    assert balance("user-1") == 2
    monkeypatch.setattr(ai_store, "_now_iso", lambda: ai_store.credit_expiry_iso(2))
    assert balance("user-1") == 2
    if db.is_postgres():
        assert ai_store.integrity_report()["overspent_purchases"] == 0


@pytest.mark.parametrize("change", [
    {"delta": 0}, {"delta": -61}, {"delta": 6000}, {"case": "a"}, {"case": "a%b-c"}, {"case": "a_b_c"}, {"note": " "},
], ids=str)
def test_impossible_corrections(buy, change):
    buy("user-1")
    wanted = {"delta": 1, "case": "T-1", "note": "x", **change}
    with pytest.raises(ValueError):
        credit_jobs.adjust(uid("user-1"), wanted.pop("delta"), **wanted)
    assert balance("user-1") == 60


@pytest.mark.postgres
def test_correction_script(buy):
    buy("user-1")
    script = Path(__file__).resolve().parents[1] / "scripts" / "adjust_credits.py"

    def run(*extra, user="user-1@example.test", change="-10"):
        return subprocess.run([sys.executable, script, "--user", user, "--change", change, "--case", "T-9",
                               "--note", "double payment", *extra], env=os.environ, capture_output=True, text=True, timeout=60)

    assert "Nothing was changed" in run().stdout
    assert balance("user-1") == 60
    assert "Balance 50" in run("--apply").stdout
    assert "already done" in run("--apply").stdout
    assert balance("user-1") == 50
    for bad in (run(user="nobody"), run("--apply", change="-99")):
        assert bad.returncode != 0
        assert "Traceback" not in bad.stderr
    assert balance("user-1") == 50


@pytest.mark.postgres
def test_correction_script_never_changes_the_schema(buy):
    buy("user-1")
    with db.connect() as conn:
        conn.execute("DELETE FROM schema_migrations WHERE version = ?", (len(db.POSTGRES_MIGRATIONS),))
        conn.execute("DROP TABLE ai_jobs")
    script = Path(__file__).resolve().parents[1] / "scripts" / "adjust_credits.py"
    res = subprocess.run([sys.executable, script, "--user", uid("user-1"), "--change", "1", "--case", "T-1", "--note", "x"],
                         env=os.environ, capture_output=True, text=True, timeout=60)
    assert res.returncode != 0
    assert "version" in res.stderr and "Traceback" not in res.stderr
    with db.connect(migrate=False) as conn:
        assert conn.execute("SELECT to_regclass('ai_jobs') AS t").fetchone()["t"] is None


def test_report_finds_a_refund_without_a_deduction():
    with db.connect() as conn:
        conn.execute("INSERT INTO credit_ledger (user_id, delta, reason, idempotency_key, created_at) "
                     "VALUES ('u', 1, 'refund_error', 'refund_error:x', 0)")
    assert ai_store.integrity_report()["refunds_without_deduction"] == 1
