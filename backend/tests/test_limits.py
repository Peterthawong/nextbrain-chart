"""The free AI quota, its ceilings, who counts as whom, and rate limits."""
import asyncio
import threading
from concurrent.futures import ThreadPoolExecutor

import ai_store
import auth
import credit_jobs
import db
import httpx
import limits
import main
import orders
import pytest
from conftest import charge_of, signed_in, uid

HEADER = "CF-Connecting-IP"


@pytest.fixture
def ask(client, engine_result, llm, monkeypatch):
    """A question nobody asked before, from a given browser and address."""
    monkeypatch.setenv("CLIENT_IP_HEADER", HEADER)
    start = engine_result["last_candle_timestamp"]
    count = iter(range(1, 10_000))

    def run(browser="b", ip="203.0.113.1", name=None, **headers):
        return client.post("/api/ai/analyze", headers={HEADER: ip, **headers, **(signed_in(name) if name else {})}, json={
            "symbol": "X", "timeframe": "15", "client_id": browser,
            "structure": {**engine_result, "last_candle_timestamp": start + next(count) * 900_000}})
    return run


def counters():
    with db.connect() as conn:
        return {row["counter"]: row["used"] for row in conn.execute("SELECT counter, used FROM usage_counters").fetchall()}


# --- Ceilings ---

def test_new_browser_ids_stop_at_the_address_limit(ask, llm, monkeypatch):
    monkeypatch.setenv("FREE_QUOTA_PER_IP", "3")
    assert [ask(browser=f"b{i}").status_code for i in range(5)] == [200, 200, 200, 429, 429]
    assert len(llm.prompts) == 3
    detail = ask(browser="another").json()["detail"]
    assert (detail["code"], detail["quota_remaining"]) == ("quota_exhausted", 0)
    assert "เครือข่าย" in detail["message"]
    assert ask(browser="b0", ip="203.0.113.2").status_code == 200


def test_signing_in_gives_a_quota_of_its_own_on_a_crowded_network(ask, monkeypatch):
    monkeypatch.setenv("FREE_QUOTA_PER_IP", "0")
    assert ask().status_code == 429
    assert ask(name="user-1").json()["charged_source"] == "free_quota"


def test_everyone_together_stops_at_the_total(ask, llm, buy, monkeypatch, caplog):
    monkeypatch.setenv("FREE_QUOTA_TOTAL", "2")
    buy("customer")
    assert ask(ip="203.0.113.1").status_code == 200
    assert ask(name="user-1").status_code == 200
    assert "FREE_QUOTA_TOTAL reached" in caplog.text
    for refused in (ask(browser="new", ip="203.0.113.9"), ask(name="user-2")):
        assert refused.status_code == 429
        assert "ทั้งระบบ" in refused.json()["detail"]["message"]
    paid = ask(name="customer").json()
    assert (paid["charged_source"], paid["credit_balance"]) == ("credit", 59)
    assert len(llm.prompts) == 3


def test_quota_shows_what_can_really_be_used(client, ask, monkeypatch):
    monkeypatch.setenv("FREE_QUOTA_PER_IP", "4")
    ask(browser="a")
    quota = client.get("/api/ai/quota?client_id=b", headers={HEADER: "203.0.113.1"}).json()
    assert (quota["quota_remaining"], quota["quota_limit"], quota["quota_message"]) == (3, 15, None)
    monkeypatch.setenv("FREE_QUOTA_PER_IP", "1")
    quota = client.get("/api/ai/quota?client_id=b", headers={HEADER: "203.0.113.1"}).json()
    assert quota["quota_remaining"] == 0
    assert "เครือข่าย" in quota["quota_message"]


def test_top_up_is_only_suggested_while_it_is_possible(monkeypatch):
    for open_, expected in (("true", True), ("false", False)):
        monkeypatch.setenv("BILLING_CHECKOUT_ENABLED", open_)
        assert ("เติมเครดิต" in main._quota_message("client:x")) is expected


@pytest.mark.parametrize("raw,expected", [("", 500), ("7", 7), ("-1", 0), ("off", 0)])
def test_settings(monkeypatch, raw, expected):
    monkeypatch.setenv("FREE_QUOTA_TOTAL", raw)
    assert limits._setting("FREE_QUOTA_TOTAL", 500) == expected


def test_parallel_requests_cannot_exceed_a_limit():
    wanted = {"client:a": 15, "ip:1": 5, limits.EVERYONE: 500}
    with ThreadPoolExecutor(16) as pool:
        days = list(pool.map(lambda _: limits.free_reserve(wanted), range(16)))
    assert len([d for d in days if d]) == 5
    assert counters() == {"client:a": 5, "ip:1": 5, limits.EVERYONE: 5}


def test_refused_request_takes_from_no_counter():
    assert limits.free_reserve({"client:a": 15, "ip:1": 0, limits.EVERYONE: 500}) is None
    assert counters() == {}


# --- Giving back ---

@pytest.mark.parametrize("failures,total", [
    ([(429, "rate_limited")], 0),
    ([(None, "timeout")], 1),
    ([(None, "empty_response")], 1),
    ([(None, "timeout"), (500, "http_500")], 1),
    ([(402, "http_402"), (500, "http_500")], 0),
], ids=str)
def test_failed_answer_only_counts_against_the_total_when_it_may_cost_us(explain, monkeypatch, failures, total):
    calls = iter(failures)

    async def fail(*args):
        status, code = next(calls)
        raise main.LLMCallError("p", "m", code, status_code=status)

    monkeypatch.setattr(main, "_call_deepseek_llm", fail)
    monkeypatch.setattr(main, "_call_anthropic_llm", fail)
    if len(failures) == 2:
        monkeypatch.setenv("ANTHROPIC_API_KEY", "x")
    assert explain().status_code == 502
    assert next(calls, None) is None
    used = counters()
    assert used.pop(limits.EVERYONE) == total
    assert set(used.values()) == {0}


def test_useless_answers_cannot_be_repeated_past_the_total(ask, llm, monkeypatch):
    monkeypatch.setenv("FREE_QUOTA_TOTAL", "3")
    llm.error = RuntimeError("answered, but unusable")
    assert [ask().status_code for _ in range(5)] == [502, 502, 502, 429, 429]


def test_unknown_result_of_counting_never_raises_the_ceiling(monkeypatch, explain, llm):
    limits.free_reserve({limits.EVERYONE: 500})

    def lose_connection(wanted):
        raise db.StoreError("connection lost")

    monkeypatch.setattr(limits, "free_reserve", lose_connection)
    assert explain().status_code == 503
    db.drain()
    assert counters() == {limits.EVERYONE: 1}
    assert llm.prompts == []


def test_answer_that_fails_after_midnight_is_given_back_to_the_day_it_was_taken_from(monkeypatch):
    wanted = {"client:a": 15, limits.EVERYONE: 500}
    monkeypatch.setattr(limits, "_today", lambda: "2026-12-20")
    day = limits.free_reserve(wanted)
    monkeypatch.setattr(limits, "_today", lambda: "2026-12-21")
    limits.free_reserve(wanted)
    limits.free_release(wanted, day)
    assert limits.free_state(wanted)[0] == 14
    limits.free_release(wanted, day)  # never below zero
    with db.connect() as conn:
        assert {r["used"] for r in conn.execute("SELECT used FROM usage_counters WHERE day = '2026-12-20'").fetchall()} == {0}


def test_request_cancelled_while_counting_gives_it_back(monkeypatch):
    entered, release, reserve = threading.Event(), threading.Event(), limits.free_reserve

    def slow(wanted):
        entered.set()
        release.wait(10)
        return reserve(wanted)

    monkeypatch.setattr(limits, "free_reserve", slow)

    async def run():
        job = asyncio.create_task(main._reserve_free({"client:a": 15, limits.EVERYONE: 500}))
        while not entered.is_set():
            await asyncio.sleep(0.01)
        job.cancel()
        await asyncio.gather(job, return_exceptions=True)
        release.set()

    asyncio.run(run())
    db.drain()
    assert set(counters().values()) == {0}


def test_quota_survives_a_restart_and_starts_again_the_next_day(monkeypatch):
    wanted = {"client:a": 1, limits.EVERYONE: 500}
    assert limits.free_reserve(wanted)
    db.close()
    assert limits.free_reserve(wanted) is None
    monkeypatch.setattr(limits, "_today", lambda: "2999-01-01")
    assert limits.free_reserve(wanted)


# --- Addresses ---

class Caller:
    """Just enough of a request."""
    def __init__(self, peer, *values):
        self.client = type("Client", (), {"host": peer}) if peer else None
        self.headers = httpx.Headers([(HEADER, v) for v in values])
        self.headers.getlist = self.headers.get_list


@pytest.mark.parametrize("values,expected", [
    (["198.51.100.7"], "198.51.100.7"),
    (["2001:db8:1:2:aaaa::1"], "2001:db8:1:2::/64"),
    (["2001:db8:1:2:bbbb::9"], "2001:db8:1:2::/64"),
    (["::ffff:198.51.100.7"], "198.51.100.7"),
    ([], "10.0.0.1"),
    (["198.51.100.7, 1.2.3.4"], "10.0.0.1"),
    (["198.51.100.7", "1.2.3.4"], "10.0.0.1"),
    (["not an address"], "10.0.0.1"),
])
def test_address_from_the_configured_header(monkeypatch, values, expected):
    monkeypatch.setenv("CLIENT_IP_HEADER", HEADER)
    assert limits.client_ip(Caller("10.0.0.1", *values)) == expected


def test_no_header_is_believed_unless_configured():
    assert limits.client_ip(Caller("10.0.0.1", "198.51.100.7")) == "10.0.0.1"
    assert limits.client_ip(Caller(None)) == "unknown"


def test_made_up_forwarding_headers_do_not_help(ask, monkeypatch):
    monkeypatch.setenv("FREE_QUOTA_PER_IP", "1")
    assert ask(browser="a").status_code == 200
    for i, name in enumerate(["X-Forwarded-For", "X-Real-IP", "True-Client-IP", "Forwarded"]):
        assert ask(browser=f"b{i}", **{name: f"198.51.100.{i}"}).status_code == 429


@pytest.mark.parametrize("browser", ["\x00", "\ud800", "x" * 5000, "ip:1", limits.EVERYONE])
def test_any_browser_id_is_only_a_label(browser):
    wanted = limits.free_counters(Caller("10.0.0.1"), browser, None)
    assert len(wanted) == 3
    assert limits.free_reserve(wanted)


# --- Deleting ---

def test_purge_deletes_only_what_is_old(monkeypatch):
    now = 1_800_000_000.0
    monkeypatch.setattr(limits.time, "time", lambda: now)
    wanted = {"ip:203.0.113.1": 60, limits.EVERYONE: 500}
    auth.sign_in("a", "a@example.test")
    ai_store.log_llm_usage(provider="p", model="m", symbol="X", timeframe="15", mode="smc", last_candle_timestamp=1)
    days = []
    for back in (0, 1, 2, 30):
        monkeypatch.setattr(limits.time, "time", lambda back=back: now - back * 86400)
        days.append(limits.free_reserve(wanted))
    monkeypatch.setattr(limits.time, "time", lambda: now)

    with db.connect() as conn:
        for job, state in (("done", "done"), ("stuck", "pending")):
            conn.execute("INSERT INTO ai_jobs (id, user_id, cache_key, status, created_at) VALUES (?, 'u', ?, ?, ?)",
                         (job, job, state, now))

    def left(sql):
        with db.connect() as conn:
            return [tuple(dict(r).values())[0] for r in conn.execute(sql).fetchall()]

    limits.purge()
    assert left("SELECT DISTINCT day FROM usage_counters ORDER BY day") == sorted(days[:2])
    assert left("SELECT COUNT(*) AS n FROM sessions") == [1]
    assert left("SELECT COUNT(*) AS n FROM llm_usage") == [1]
    later = now + 91 * 86400
    monkeypatch.setattr(limits.time, "time", lambda: later)
    limits.purge()
    for table in ("usage_counters", "sessions", "llm_usage"):
        assert left(f"SELECT COUNT(*) AS n FROM {table}") == [0]
    assert left("SELECT id FROM ai_jobs") == ["stuck"]  # still owed to the customer


def test_housekeeping_runs_at_start_and_survives_errors(monkeypatch):
    calls = []

    def failing(name):
        async def run():
            calls.append(name)
            raise db.StoreError("down")
        return run

    monkeypatch.setattr(main, "HOUSEKEEPING", [(1, "a", failing("a")), (3, "b", failing("b"))])
    monkeypatch.setattr(main, "HOUSEKEEPING_SECONDS", 0.01)

    async def run():
        async with main._lifespan(main.app):
            await asyncio.sleep(0.2)

    asyncio.run(run())
    assert calls[:6] == ["a", "b", "a", "a", "a", "b"]


def test_housekeeping_does_every_job(monkeypatch, omise):
    done = []
    monkeypatch.setattr(credit_jobs, "refund_stale", lambda: done.append("refund"))
    monkeypatch.setattr(limits, "purge", lambda: done.append("purge"))
    omise.charges["x"] = {"id": "x", "paid": False, "status": "pending"}

    async def run():
        async with main._lifespan(main.app):
            await asyncio.sleep(0.3)

    asyncio.run(run())
    assert done == ["refund", "purge"]
    assert [path.split("?")[0] for _, path in omise.requests] == ["/charges"]


# --- Rate limits ---

def test_rate_limit_by_key_and_period(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(limits, "_clock", lambda: now[0])
    limit = limits.RateLimit(2, 60)
    limit.check("a")
    limit.check("a")
    with pytest.raises(main.HTTPException) as refused:
        limit.check("a")
    assert refused.value.status_code == 429
    assert 1 <= int(refused.value.headers["Retry-After"]) <= 61
    limit.check("b")
    now[0] += 60
    limit.check("a")
    assert list(limit._counts) == ["a"]  # old keys are forgotten


def test_checkout_is_limited_per_account(client, omise):
    def new_qr():
        res = client.post("/api/billing/create-promptpay", headers=signed_in("buyer"))
        if res.status_code == 200:
            orders.close_unpaid(res.json()["order_id"], "expired")
        return res.status_code

    assert [new_qr() for _ in range(6)] == [200] * 5 + [429]
    assert client.post("/api/billing/create-promptpay", headers=signed_in("other")).status_code == 200


@pytest.mark.parametrize("limit,method,path", [
    (limits.SIGN_IN, "POST", "/api/auth/google"),
    (limits.ENGINE, "POST", "/api/smc/analyze"),
    (limits.ANY, "GET", "/api/me"),
    (limits.ANY, "GET", "/api/ai/quota"),
])
def test_limited_endpoints(client, monkeypatch, limit, method, path):
    monkeypatch.setattr(limit, "limit", 0)
    res = client.request(method, path, json={}, headers={"Origin": "http://localhost:5173"})
    assert (res.status_code, res.json()["detail"]["code"]) == (429, "rate_limited")
    assert res.headers["access-control-allow-origin"] == "http://localhost:5173"  # or the browser hides the message


def test_explanations_are_limited_even_from_the_cache(explain, llm):
    codes = [explain().status_code for _ in range(21)]
    assert codes == [200] * 20 + [429]
    assert len(llm.prompts) == 1
    assert explain("user-1").status_code == 200


def test_omise_and_health_checks_are_never_limited(client, omise, webhook, monkeypatch):
    order = client.post("/api/billing/create-promptpay", headers=signed_in("buyer")).json()
    omise.pay(charge_of(order))
    monkeypatch.setattr(limits.ANY, "limit", 0)
    assert webhook(charge_of(order)).json()["credited"] is True
    assert client.get("/health").status_code == 200
    assert ai_store.get_balance(uid("buyer")) == 60
