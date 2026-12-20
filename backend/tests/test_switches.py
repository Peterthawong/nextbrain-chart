"""Features that stay off until someone turns them on."""
import main
from fastapi.testclient import TestClient


def test_checkout_is_closed_by_default(client, omise, monkeypatch):
    monkeypatch.delenv("BILLING_CHECKOUT_ENABLED")
    res = client.post("/api/billing/create-promptpay", json={"client_id": "buyer"})
    assert res.status_code == 503
    assert "ยังไม่เปิด" in res.json()["detail"]
    assert omise.requests == []


def test_webhook_still_works_while_checkout_is_closed(client, omise, webhook, monkeypatch):
    order = client.post("/api/billing/create-promptpay", json={"client_id": "buyer"}).json()
    omise.pay(order["charge_id"])
    monkeypatch.setenv("BILLING_CHECKOUT_ENABLED", "false")
    assert webhook(order["charge_id"]).json()["credited"] is True


def test_ctrader_is_closed_by_default(client):
    assert client.post("/api/ctrader/token", json={"code": "abc"}).status_code == 404


def test_ctrader_code_length_is_limited_when_enabled(client, monkeypatch):
    monkeypatch.setenv("CTRADER_ENABLED", "true")
    assert client.post("/api/ctrader/token", json={"code": "x" * 5000}).status_code == 422


def test_api_docs_are_closed_by_default(client):
    assert [client.get(p).status_code for p in ("/docs", "/redoc", "/openapi.json")] == [404] * 3


def test_api_docs_can_be_opened_for_development(monkeypatch):
    monkeypatch.setenv("API_DOCS_ENABLED", "true")
    dev = TestClient(main.create_app())
    assert dev.get("/openapi.json").status_code == 200


def test_health_does_not_describe_the_configuration(client):
    assert client.get("/health").json() == {"status": "ok"}
