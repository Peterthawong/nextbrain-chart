"""Features that stay off until someone turns them on."""
import main
import pytest
from conftest import charge_of, signed_in
from fastapi.testclient import TestClient


def test_checkout_is_closed_by_default(client, omise, monkeypatch):
    monkeypatch.delenv("BILLING_CHECKOUT_ENABLED")
    res = client.post("/api/billing/create-promptpay", headers=signed_in("buyer"))
    assert res.status_code == 503
    assert "ยังไม่เปิด" in res.json()["detail"]
    assert omise.requests == []


def test_webhook_still_works_while_checkout_is_closed(client, omise, webhook, monkeypatch):
    order = client.post("/api/billing/create-promptpay", headers=signed_in("buyer")).json()
    omise.pay(charge_of(order))
    monkeypatch.setenv("BILLING_CHECKOUT_ENABLED", "false")
    assert webhook(charge_of(order)).json()["credited"] is True


@pytest.mark.parametrize("body", [{"code": "abc"}, {}, {"code": "x" * 5000}])
def test_ctrader_is_closed_by_default(client, body):
    assert client.post("/api/ctrader/token", json=body).status_code == 404


@pytest.mark.parametrize("value", ["false", "1", "yes", "on", ""])
def test_only_true_opens_checkout(client, omise, monkeypatch, value):
    monkeypatch.setenv("BILLING_CHECKOUT_ENABLED", value)
    assert client.post("/api/billing/create-promptpay", headers=signed_in("buyer")).status_code == 503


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
