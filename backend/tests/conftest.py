"""Shared fixtures: temporary database, fake Omise and fake LLM. Nothing here calls an outside service.

Every test runs on SQLite. With TEST_DATABASE_URL set it runs again on PostgreSQL, as CI does.
All data in that database is deleted, so its name must end in "_test".
"""
import base64
import hashlib
import hmac
import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

os.environ["FRONTEND_ORIGIN"] = "http://localhost:5173"  # read once, when main is imported

import ai_store  # noqa: E402
import auth  # noqa: E402
import billing  # noqa: E402
import credit_jobs  # noqa: E402
import db  # noqa: E402
import limits  # noqa: E402
import main  # noqa: E402
import orders  # noqa: E402

WEBHOOK_SECRET = b"test-webhook-secret-not-a-real-one"


class FakeOmise:
    """In-memory stand-in for the Omise calls used by billing.py."""

    def __init__(self):
        self.charges = {}
        self.requests = []
        self.down = False
        self.qr = "https://api.omise.co/charges/x/qr.svg"

    async def request(self, method, path, data=None):
        self.requests.append((method, path))
        if self.down:
            raise billing.BillingError(billing.OMISE_UNAVAILABLE)
        if method == "POST" and path == "/charges":
            charge_id = f"chrg_test_{len(self.charges) + 1}"
            self.charges[charge_id] = {
                "id": charge_id, "paid": False, "status": "pending", "amount": int(data["amount"]),
                "currency": data["currency"], "expires_at": data["expires_at"], "refunded_amount": 0,
                "metadata": {k[9:-1]: v for k, v in data.items() if k.startswith("metadata[")},
                "source": {"type": data["source[type]"], "scannable_code": {"image": {"download_uri": self.qr}}},
            }
            return self.charges[charge_id]
        if path.startswith("/charges?"):
            query = dict(parse_qsl(path.split("?")[1]))
            start = int(query["offset"])
            return {"data": list(self.charges.values())[start:start + int(query["limit"])]}
        charge_id = path.rsplit("/", 1)[1]
        if charge_id not in self.charges:
            raise billing.BillingError("charge was not found")
        return self.charges[charge_id]

    def pay(self, charge_id, **overrides):
        self.charges[charge_id].update({"paid": True, "status": "successful", **overrides})

    def created(self):
        return [r for r in self.requests if r == ("POST", "/charges")]


class FakeLLM:
    def __init__(self):
        self.prompts = []
        self.error = None

    async def call(self, system_prompt, user_content, ctx):
        self.prompts.append(user_content)
        if self.error:
            raise self.error
        return json.dumps({"analysis": f"answer {len(self.prompts)}", "suggestions": []}), {"total_tokens": 1}


TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL", "")
if TEST_DATABASE_URL and not urlsplit(TEST_DATABASE_URL).path.endswith("_test"):
    raise RuntimeError('TEST_DATABASE_URL must name a database ending in "_test": the tests delete everything in it')


def empty_postgres():
    import psycopg
    with psycopg.connect(TEST_DATABASE_URL, autocommit=True) as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")


def pytest_generate_tests(metafunc):
    """Tests marked "postgres" or "sqlite" run on that database only, the rest on both."""
    only = {m.name for m in metafunc.definition.iter_markers()} & {"postgres", "sqlite"}
    kinds = [k for k in ("sqlite", "postgres") if not only or k in only]
    if not TEST_DATABASE_URL:
        kinds = [pytest.param(k, marks=pytest.mark.skip(reason="TEST_DATABASE_URL is not set"))
                 if k == "postgres" and only else k for k in kinds if k != "postgres" or only]
    metafunc.parametrize("database", kinds, indirect=True)


@pytest.fixture
def database(request, monkeypatch, tmp_path):
    monkeypatch.setenv("AI_DB_PATH", str(tmp_path / "test.sqlite3"))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    if request.param == "postgres":
        empty_postgres()
        monkeypatch.setenv("DATABASE_URL", TEST_DATABASE_URL)
    yield request.param
    db.close()


_tokens = {}


def signed_in(name):
    """Request headers of a customer who signed in, once per test."""
    if name not in _tokens:
        _tokens[name] = auth.sign_in(f"google-{name}", f"{name}@example.test")[0]
    return {"Authorization": f"Bearer {_tokens[name]}"}


def uid(name):
    signed_in(name)
    return auth.find_user(_tokens[name])["id"]


def balance(name):
    return ai_store.get_balance(uid(name))


def charge_of(order):
    return orders.get(order["order_id"])["omise_charge_id"]


def purchase(user_id, credits=60, order="ord_1", months=12):
    """A paid order straight in the database, without Omise."""
    with db.connect() as conn:
        orders._insert(conn, order, user_id, f"chrg_{order}", 99, credits, None)
    return orders.grant(order, f"chrg_{order}", validity_months=months)


def spend(user_id, key):
    """Start an answer that costs one credit. False when it was not charged."""
    return credit_jobs.start(user_id, f"question-{key}", key, answer_ttl=900)[0] == credit_jobs.STARTED


@pytest.fixture(autouse=True)
def isolated_env(database, monkeypatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "client-id")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "google-client-secret")
    monkeypatch.setenv("GOOGLE_REDIRECT_URI", "https://chart.example.test/")
    monkeypatch.setenv("OMISE_SECRET_KEY", "skey_test_fake_key_for_tests")
    monkeypatch.setenv("OMISE_API_BASE", "http://127.0.0.1:1")  # a test without the fake must not reach Omise
    monkeypatch.setenv("OMISE_WEBHOOK_SECRET", base64.b64encode(WEBHOOK_SECRET).decode())
    monkeypatch.setenv("DEEPSEEK_API_KEY", "fake-key-for-tests")
    monkeypatch.setenv("BILLING_CHECKOUT_ENABLED", "true")
    # A developer's backend/.env must not change the result.
    for name in ("ADMIN_USER_IDS", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GEMINI_ENABLED", "FREE_AI_PROVIDER",
                 "AI_PROVIDER", "CTRADER_ENABLED", "API_DOCS_ENABLED",
                 "CLIENT_IP_HEADER", "FREE_QUOTA_PER_IP", "FREE_QUOTA_TOTAL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(limits, "_clock", lambda: 1000.0)  # no new period in the middle of a test
    for limit in limits.ALL_LIMITS:
        limit.reset()
    _tokens.clear()
    yield


@pytest.fixture
def omise(monkeypatch):
    fake = FakeOmise()
    monkeypatch.setattr(billing, "_omise_request", fake.request)
    return fake


@pytest.fixture
def llm(monkeypatch):
    fake = FakeLLM()
    monkeypatch.setattr(main, "_call_free_llm", fake.call)
    return fake


@pytest.fixture
def client():
    return TestClient(main.app, raise_server_exceptions=False)


@pytest.fixture
def webhook(client):
    def send(charge_id, *, secret=WEBHOOK_SECRET, timestamp=None, body=None):
        raw = body if body is not None else json.dumps({"key": "charge.complete", "data": {"id": charge_id}}).encode()
        ts = timestamp or str(int(time.time()))
        signature = hmac.new(secret, ts.encode() + b"." + raw, hashlib.sha256).hexdigest()
        return client.post("/api/webhooks/omise", content=raw, headers={
            "omise-signature": signature, "omise-signature-timestamp": ts,
        })
    return send


@pytest.fixture
def buy(client, omise, webhook):
    """Sign in, create an order, mark it paid at the fake Omise and deliver the webhook."""
    def run(name):
        order = client.post("/api/billing/create-promptpay", headers=signed_in(name)).json()
        charge_id = charge_of(order)
        omise.pay(charge_id)
        assert webhook(charge_id).json()["credited"] is True
        return order
    return run


def make_candles(count=300, base=100.0, step_ms=900_000):
    """Deterministic zig-zag series with swings, gaps and sweeps."""
    import math
    out, close = [], base
    for i in range(count):
        open_ = close
        close = base + 8 * math.sin(i / 6) + 3 * math.sin(i / 1.7)
        wick = 0.6 + (i % 5) * 0.2
        out.append({
            "time": 1_760_000_000_000 + i * step_ms,
            "open": open_, "high": max(open_, close) + wick,
            "low": min(open_, close) - wick, "close": close, "volume": 10.0,
        })
    return out


@pytest.fixture
def candles():
    return make_candles()


@pytest.fixture
def engine_result(client, candles):
    """Exactly what the browser receives from the engine and posts back for an explanation."""
    res = client.post("/api/smc/analyze", json={"symbol": "binance:BTCUSDT", "timeframe": "15", "candles": candles})
    assert res.status_code == 200
    return res.json()


@pytest.fixture
def explain(client, engine_result):
    def run(name=None, structure=None, **extra):
        """Ask as a signed-in customer, or as a visitor when no name is given."""
        data = structure if structure is not None else engine_result
        return client.post("/api/ai/analyze", headers=signed_in(name) if name else {}, json={
            "symbol": "binance:BTCUSDT", "timeframe": "15", "mode": "smc",
            "structure": data, "last_candle_timestamp": data.get("last_candle_timestamp"),
            "client_id": "visitor-1", **extra,
        })
    return run
