"""Payment rules that must never regress."""
from concurrent.futures import ThreadPoolExecutor

import ai_store


def order_for(client, user_id="buyer"):
    res = client.post("/api/billing/create-promptpay", json={"client_id": user_id})
    assert res.status_code == 200
    return res.json()


def test_paid_order_grants_60_credits(client, omise, webhook):
    order = order_for(client)
    assert (order["amount_thb"], order["credits"]) == (99, 60)
    assert ai_store.get_balance("buyer") == 0
    omise.pay(order["charge_id"])
    assert webhook(order["charge_id"]).json()["credited"] is True
    assert ai_store.get_balance("buyer") == 60


def test_repeated_webhooks_grant_credits_once(client, omise, webhook):
    order = order_for(client)
    omise.pay(order["charge_id"])
    with ThreadPoolExecutor(8) as pool:
        codes = [r.status_code for r in pool.map(lambda _: webhook(order["charge_id"]), range(8))]
    assert codes == [200] * 8
    assert ai_store.get_balance("buyer") == 60


def test_unpaid_charge_grants_nothing(client, omise, webhook):
    order = order_for(client)
    assert webhook(order["charge_id"]).json()["credited"] is False
    assert ai_store.get_balance("buyer") == 0


def test_wrong_amount_grants_nothing(client, omise, webhook):
    order = order_for(client)
    omise.pay(order["charge_id"], amount=100)
    assert webhook(order["charge_id"]).json()["reason"] == "amount_mismatch"
    assert ai_store.get_balance("buyer") == 0


def test_wrong_currency_grants_nothing(client, omise, webhook):
    order = order_for(client)
    omise.pay(order["charge_id"], currency="USD")
    assert webhook(order["charge_id"]).json()["credited"] is False
    assert ai_store.get_balance("buyer") == 0


def test_missing_currency_grants_nothing(client, omise, webhook):
    order = order_for(client)
    omise.pay(order["charge_id"], currency=None)
    assert webhook(order["charge_id"]).json()["credited"] is False
    assert ai_store.get_balance("buyer") == 0


def test_bad_signature_is_rejected_before_calling_omise(client, omise, webhook):
    order = order_for(client)
    omise.pay(order["charge_id"])
    before = len(omise.requests)
    assert webhook(order["charge_id"], secret=b"wrong").status_code == 401
    assert len(omise.requests) == before
    assert ai_store.get_balance("buyer") == 0


def test_missing_signature_headers_are_rejected(client):
    assert client.post("/api/webhooks/omise", content=b"{}").status_code == 401


def test_webhook_fails_closed_without_a_secret(webhook, monkeypatch):
    monkeypatch.delenv("OMISE_WEBHOOK_SECRET")
    assert webhook("chrg_test_1").status_code == 503


def test_checkout_needs_omise_configuration(client, omise, monkeypatch):
    monkeypatch.delenv("OMISE_SECRET_KEY")
    assert client.post("/api/billing/create-promptpay", json={"client_id": "buyer"}).status_code == 503
    assert omise.requests == []


def test_charge_without_an_order_grants_nothing(omise, webhook):
    omise.charges["chrg_test_orphan"] = {"id": "chrg_test_orphan", "paid": True, "status": "successful",
                                         "amount": 9900, "currency": "THB"}
    body = webhook("chrg_test_orphan").json()
    assert (body["credited"], body["reason"]) == (False, "order_not_found")


def test_charge_unknown_to_omise_grants_nothing(omise, webhook):
    assert webhook("chrg_test_typo").status_code == 502


def test_balance_endpoint(client, buy):
    buy("buyer")
    assert client.get("/api/billing/balance?client_id=buyer").json()["balance"] == 60
