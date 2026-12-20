"""Signing in with Google, sessions, and what nobody can do without one."""
import base64
import hashlib
import json
import time

import auth
import db
import httpx
import pytest
from conftest import balance, signed_in, uid

VERIFIER = "v" * 43
NONCE = "n" * 43


class FakeGoogle:
    def __init__(self):
        self.forms = []
        self.status = 200
        self.claims = {
            "iss": "https://accounts.google.com", "aud": "client-id", "sub": "1001", "nonce": NONCE,
            "email": "a@example.test", "email_verified": True, "exp": time.time() + 3600,
        }
        self.body = None

    async def token(self, form):
        self.forms.append(form)
        if isinstance(self.body, Exception):
            raise self.body
        part = base64.urlsafe_b64encode(json.dumps(self.claims).encode()).decode().rstrip("=")
        return self.status, self.body if self.body is not None else {"id_token": f"head.{part}.sig"}


@pytest.fixture
def google(monkeypatch):
    fake = FakeGoogle()
    monkeypatch.setattr(auth, "_google_token", fake.token)
    return fake


@pytest.fixture
def sign_in(client):
    def run(**changes):
        return client.post("/api/auth/google", json={
            "code": "one-time-code", "code_verifier": VERIFIER, "nonce": NONCE, **changes})
    return run


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def test_sign_in_and_out(client, google, sign_in):
    body = sign_in().json()
    assert body["user"]["email"] == "a@example.test"
    assert body["user"]["is_admin"] is False
    assert client.get("/api/me", headers=bearer(body["token"])).json() == body["user"]
    assert google.forms == [{
        "client_id": "client-id", "client_secret": "google-client-secret",
        "redirect_uri": "https://chart.example.test/", "grant_type": "authorization_code",
        "code": "one-time-code", "code_verifier": VERIFIER,
    }]
    assert client.post("/api/auth/logout", headers=bearer(body["token"])).status_code == 200
    assert client.get("/api/me", headers=bearer(body["token"])).status_code == 401


def test_same_google_account_keeps_its_credits_when_the_address_changes(client, google, sign_in):
    first = sign_in().json()
    google.claims["email"] = "new@example.test"
    second = sign_in().json()
    assert second["user"] == {**first["user"], "email": "new@example.test"}
    assert second["token"] != first["token"]


def test_another_google_account_with_the_same_address_is_someone_else(google, sign_in):
    first = sign_in().json()
    google.claims["sub"] = "2002"
    assert sign_in().json()["user"]["id"] != first["user"]["id"]


@pytest.mark.parametrize("claims", [
    {"aud": "another-app"}, {"aud": ["client-id"]}, {"iss": "https://evil.example"}, {"exp": time.time() - 3600},
    {"nonce": "x" * 43}, {"nonce": None}, {"email_verified": False}, {"email_verified": "true"},
    {"sub": ""}, {"sub": None}, {"email": None}, {"exp": "soon"},
], ids=str)
def test_unacceptable_claims_are_refused(client, google, sign_in, claims):
    google.claims.update(claims)
    res = sign_in()
    assert res.status_code == 400
    assert "token" not in res.json()


@pytest.mark.parametrize("body", [{}, {"id_token": None}, {"id_token": "x"}, {"id_token": "a.!!.b"}, [], "text"], ids=str)
def test_unexpected_answers_from_google_are_refused(google, sign_in, body):
    google.body = body
    assert sign_in().status_code == 400


def test_google_errors(google, sign_in, caplog):
    google.status, google.body = 400, {"error": "invalid_grant"}
    assert sign_in().status_code == 400
    google.status, google.body = 401, {"error": "invalid_client"}
    assert sign_in().status_code == 502
    google.body = httpx.ConnectError("down")
    assert sign_in().status_code == 502
    for secret in ("google-client-secret", "one-time-code", VERIFIER):
        assert secret not in caplog.text


@pytest.mark.parametrize("changes", [
    {"code": ""}, {"code": "x" * 3000}, {"code_verifier": "short"}, {"code_verifier": "v" * 42 + " "}, {"nonce": ""},
], ids=str)
def test_malformed_sign_in_never_reaches_google(google, sign_in, changes):
    assert sign_in(**changes).status_code == 422
    assert google.forms == []


@pytest.mark.parametrize("missing", ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI"])
def test_sign_in_is_off_until_fully_configured(client, google, sign_in, monkeypatch, missing):
    assert client.get("/api/auth/config").json() == {
        "google": {"client_id": "client-id", "redirect_uri": "https://chart.example.test/"}}
    monkeypatch.delenv(missing)
    assert client.get("/api/auth/config").json() == {"google": None}
    assert sign_in().status_code == 503
    assert google.forms == []


def test_switching_sign_in_off_stops_sales_but_not_paid_credits(client, omise, buy, explain, llm, monkeypatch):
    buy("user-1")
    sold = len(omise.requests)
    monkeypatch.delenv("GOOGLE_CLIENT_ID")
    assert client.post("/api/billing/create-promptpay", headers=signed_in("user-1")).status_code == 503
    assert len(omise.requests) == sold
    assert explain("user-1").json()["charged_source"] == "credit"


# --- Sessions ---

@pytest.mark.parametrize("header", ["Bearer wrong", "Bearer ", "Bearer", "Basic abc", "", "Bearer \xff"])
@pytest.mark.parametrize("path", ["/api/me", "/api/billing/balance", "/api/ai/quota"])
def test_bad_tokens_are_refused_everywhere(client, path, header):
    res = client.get(path, headers={"Authorization": header.encode("latin-1")})
    assert res.status_code == 401
    assert res.json()["detail"]["code"] == "session_expired"


def test_expired_token_never_falls_back_to_the_free_quota(client, explain, llm, monkeypatch):
    signed_in("user-1")
    now = time.time()
    monkeypatch.setattr(auth.time, "time", lambda: now + auth.SESSION_SECONDS + 1)
    res = explain("user-1")
    assert (res.status_code, res.json()["detail"]["code"]) == (401, "session_expired")
    assert llm.prompts == []


def test_database_does_not_contain_the_token(google, sign_in):
    token = sign_in().json()["token"]
    with db.connect() as conn:
        rows = [dict(r) for r in conn.execute("SELECT * FROM sessions").fetchall()]
    assert rows[0]["token_hash"] == hashlib.sha256(token.encode()).hexdigest()
    assert token not in str(rows)


def test_expired_sessions_are_deleted_at_the_next_sign_in(monkeypatch):
    auth.sign_in("a", "a@example.test")
    now = time.time()
    monkeypatch.setattr(auth.time, "time", lambda: now + auth.SESSION_SECONDS + 1)
    auth.sign_in("b", "b@example.test")
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) AS n FROM sessions").fetchone()["n"] == 1


def test_signing_out_leaves_other_devices_signed_in():
    phone, _ = auth.sign_in("a", "a@example.test")
    laptop, _ = auth.sign_in("a", "a@example.test")
    auth.sign_out(phone)
    assert auth.find_user(phone) is None
    assert auth.find_user(laptop) is not None


# --- Knowing someone's id is worth nothing ---

def everywhere(user_id):
    """Every way the old API accepted an identity."""
    return {"params": {"client_id": user_id, "user_id": user_id},
            "headers": {"X-Client-Id": user_id, "X-User-Id": user_id}}


def test_balance_of_someone_else_cannot_be_read(client, buy):
    buy("victim")
    assert client.get("/api/billing/balance", **everywhere(uid("victim"))).status_code == 401
    request = everywhere(uid("victim"))
    request["headers"].update(signed_in("thief"))
    assert client.get("/api/billing/balance", **request).json()["balance"] == 0


def test_credits_of_someone_else_cannot_be_spent(client, buy, llm, engine_result):
    buy("victim")
    body = {"symbol": "X", "timeframe": "15", "structure": engine_result, "client_id": uid("victim")}
    res = client.post("/api/ai/analyze", json=body, **everywhere(uid("victim"))).json()
    assert (res["charged_source"], res["credit_balance"]) == ("free_quota", 0)
    assert balance("victim") == 60


def test_free_quota_of_a_customer_cannot_be_used_up_by_a_visitor(client, explain, llm, engine_result):
    explain(client_id=uid("victim"))
    explain(client_id=f"user:{uid('victim')}", mode="ict")
    assert client.get("/api/ai/quota", headers=signed_in("victim")).json()["quota_remaining"] == 15


def test_admin_rights_need_the_admin_session(client, explain, llm, monkeypatch, engine_result):
    admin = uid("owner")
    monkeypatch.setenv("ADMIN_USER_IDS", f" {admin} , someone")
    for claimed in (admin, "someone"):
        body = {"symbol": "X", "timeframe": "15", "structure": engine_result, "client_id": claimed}
        res = client.post("/api/ai/analyze", json=body, **everywhere(claimed)).json()
        assert res["is_admin"] is False
        assert res["charged_source"] in ("free_quota", "cache")
    assert client.get("/api/me", headers=signed_in("visitor")).json()["is_admin"] is False
    assert client.get("/api/me", headers=signed_in("owner")).json()["is_admin"] is True
    assert explain("owner", mode="ict").json()["charged_source"] == "admin"


def test_visitors_cannot_buy(client, omise):
    res = client.post("/api/billing/create-promptpay", json={"client_id": "anonymous"}, **everywhere("ip:1.2.3.4"))
    assert (res.status_code, res.json()["detail"]["code"]) == (401, "login_required")
    assert omise.requests == []


def test_credits_follow_the_account_to_another_device(client, buy):
    buy("user-1")
    token, _ = auth.sign_in("google-user-1", "user-1@example.test")
    assert client.get("/api/billing/balance", headers=bearer(token)).json()["balance"] == 60


def test_browser_may_send_the_token_from_our_site(client):
    res = client.options("/api/me", headers={
        "Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization"})
    assert res.status_code == 200
    assert "authorization" in res.headers["access-control-allow-headers"].lower()


def test_free_quota_follows_the_account_and_not_the_browser_id(client, explain, llm):
    explain("user-1", client_id="browser-a")
    for browser in ("browser-a", "browser-b"):
        res = client.get(f"/api/ai/quota?client_id={browser}", headers=signed_in("user-1"))
        assert res.json()["quota_remaining"] == 14
