"""From a QR code to credits, with everything that can go wrong in between."""
import asyncio
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import ai_store
import billing
import credit_jobs
import db
import httpx
import main
import orders
import pytest
from conftest import balance, charge_of, purchase, signed_in, spend, uid


def checkout(client, name="buyer"):
    return client.post("/api/billing/create-promptpay", headers=signed_in(name))


def look(client, order, name="buyer"):
    return client.get(f"/api/billing/orders/{order['order_id']}", headers=signed_in(name))


def issues():
    return [issue["issue_key"] for issue in orders.open_issues()]


def age(order, seconds, column="created_at"):
    with db.connect() as conn:
        conn.execute(f"UPDATE payment_orders SET {column} = {column} - ? WHERE order_id = ?", (seconds, order["order_id"]))


def expire(order):
    with db.connect() as conn:
        conn.execute("UPDATE payment_orders SET expires_at = '2020-01-01T00:00:00+00:00' WHERE order_id = ?", (order["order_id"],))


# --- The QR code ---

def test_order_tells_omise_who_it_is_for_without_personal_data(client, omise):
    order = checkout(client).json()
    assert (order["status"], order["amount_thb"], order["credits"]) == ("pending", 99, 60)
    assert order["qr_image_url"] == omise.qr
    assert set(order) == {"order_id", "status", "amount_thb", "credits", "validity_months", "qr_image_url", "expires_at"}
    charge = omise.charges[charge_of(order)]
    assert (charge["amount"], charge["currency"], charge["source"]["type"]) == (9900, "THB", "promptpay")
    assert charge["metadata"] == {"order_id": order["order_id"], "user_id": uid("buyer"), "credits": "60"}
    assert "example.test" not in json.dumps(charge)
    left = billing._parse_iso_utc(order["expires_at"]) - billing._now()
    assert 13 * 60 < left.total_seconds() <= 15 * 60


def test_order_is_stored_before_omise_is_asked(client, omise, monkeypatch):
    seen = []
    real = omise.request

    async def look_first(method, path, data=None):
        seen.append(orders.get(data["metadata[order_id]"])["status"])
        return await real(method, path, data)

    monkeypatch.setattr(billing, "_omise_request", look_first)
    assert checkout(client).status_code == 200
    assert seen == ["pending"]


def test_pressing_again_gives_the_same_qr_code(client, omise):
    first = checkout(client).json()
    assert [checkout(client).json() for _ in range(9)] == [first] * 9
    assert len(omise.created()) == 1
    assert checkout(client, "other").json()["order_id"] != first["order_id"]


def test_pressing_twice_at_once_gives_the_same_qr_code(omise, monkeypatch):
    real = omise.request

    async def slow(*args, **kwargs):
        await asyncio.sleep(0.3)
        return await real(*args, **kwargs)

    monkeypatch.setattr(billing, "_omise_request", slow)

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test") as c:
            return await asyncio.gather(*(c.post("/api/billing/create-promptpay", headers=signed_in("buyer")) for _ in range(4)))

    answers = asyncio.run(run())
    assert [a.status_code for a in answers] == [200] * 4
    assert len({a.json()["order_id"] for a in answers}) == 1
    assert len(omise.created()) == 1


def test_new_qr_code_when_the_old_one_is_nearly_over_or_paid(client, omise, webhook):
    first = checkout(client).json()
    expire(first)
    second = checkout(client).json()
    assert second["order_id"] != first["order_id"]
    omise.pay(charge_of(second))
    webhook(charge_of(second))
    assert checkout(client).json()["order_id"] not in (first["order_id"], second["order_id"])


def test_customer_can_try_again_at_once_after_a_failure(client, omise):
    omise.down = True
    res = checkout(client)
    assert (res.status_code, res.json()["detail"]) == (502, billing.OMISE_UNAVAILABLE)
    omise.down = False
    assert checkout(client).status_code == 200


@pytest.mark.parametrize("url", [
    "http://api.omise.co/qr.svg", "https://evil.example/qr.svg", "https://omise.co.evil.example/qr.svg",
    "https://evilomise.co/qr.svg", "javascript:alert(1)", "", None, 5])
def test_only_a_qr_code_from_omise_is_shown(client, omise, url):
    omise.qr = url
    assert checkout(client).status_code == 502


def test_checkout_needs_omise_configuration(client, omise, monkeypatch):
    monkeypatch.delenv("OMISE_SECRET_KEY")
    assert checkout(client).status_code == 503
    assert omise.requests == []


def test_omise_errors_are_not_shown_to_customers(client, monkeypatch, caplog):
    async def refuse(self, url, **kwargs):
        return httpx.Response(401, json={"code": "authentication_failure", "message": "secret details"})

    monkeypatch.setattr(httpx.AsyncClient, "post", refuse)
    res = checkout(client)
    assert (res.status_code, res.json()["detail"]) == (502, billing.OMISE_UNAVAILABLE)
    assert "authentication_failure" in caplog.text
    assert "secret details" not in caplog.text
    assert "skey_test" not in caplog.text


# --- Paid: the webhook ---

def test_paid_order_grants_60_credits_once(client, omise, webhook):
    order = checkout(client).json()
    omise.pay(charge_of(order))
    with ThreadPoolExecutor(8) as pool:
        answers = [r.json() for r in pool.map(lambda _: webhook(charge_of(order)), range(8))]
    assert [a["credited"] for a in answers].count(True) == 1
    assert {a["outcome"] for a in answers} == {"granted", "already_paid"}
    assert balance("buyer") == 60


def test_unpaid_charge_grants_nothing(client, omise, webhook):
    order = checkout(client).json()
    assert webhook(charge_of(order)).json() == {"received": True, "credited": False, "outcome": "pending"}
    assert balance("buyer") == 0


@pytest.mark.parametrize("changes", [
    {"amount": 100}, {"amount": "9900"}, {"amount": None}, {"currency": "USD"}, {"currency": None},
    {"refunded_amount": 9900}, {"status": "reversed"},
], ids=str)
def test_suspicious_payment_waits_for_a_person(client, omise, webhook, caplog, changes):
    order = checkout(client).json()
    omise.pay(charge_of(order), **changes)
    for _ in range(3):
        assert webhook(charge_of(order)).json() == {"received": True, "credited": False, "outcome": "review"}
    assert balance("buyer") == 0
    assert len(issues()) == 1
    assert len([r for r in caplog.records if r.levelname == "CRITICAL"]) == 1


@pytest.mark.parametrize("changes", [{"paid": "true"}, {"paid": 1}, {"status": "pending"}, {"status": None}], ids=str)
def test_half_paid_is_not_paid(client, omise, webhook, changes):
    order = checkout(client).json()
    omise.pay(charge_of(order), **changes)
    assert webhook(charge_of(order)).json()["credited"] is False
    assert balance("buyer") == 0


def test_charge_with_another_id_is_not_believed(client, omise, webhook):
    order = checkout(client).json()
    charge_id = charge_of(order)
    omise.pay(charge_id)
    omise.charges[charge_id] = {**omise.charges[charge_id], "id": None}
    assert webhook(charge_id).status_code == 502
    assert balance("buyer") == 0


@pytest.mark.parametrize("age_seconds,code", [(0, 200), (290, 200), (310, 401), (-310, 401)])
def test_old_webhooks_are_refused(client, omise, webhook, age_seconds, code):
    order = checkout(client).json()
    before = len(omise.requests)
    assert webhook(charge_of(order), timestamp=str(int(time.time()) - age_seconds)).status_code == code
    assert len(omise.requests) == before + (code == 200)


@pytest.mark.parametrize("timestamp", ["soon", "-5", "1.5", "²"])
def test_strange_timestamps_are_refused(client, timestamp):
    res = client.post("/api/webhooks/omise", content=b"{}", headers={
        "omise-signature": "00", "omise-signature-timestamp": timestamp.encode("latin-1")})
    assert res.status_code == 401


def test_bad_signature_is_rejected_before_calling_omise(client, omise, webhook):
    order = checkout(client).json()
    omise.pay(charge_of(order))
    before = len(omise.requests)
    assert webhook(charge_of(order), secret=b"wrong").status_code == 401
    assert client.post("/api/webhooks/omise", content=b"{}").status_code == 401
    assert len(omise.requests) == before
    assert balance("buyer") == 0


def test_webhook_fails_closed_without_a_secret(webhook, monkeypatch):
    monkeypatch.delenv("OMISE_WEBHOOK_SECRET")
    assert webhook("chrg_test_1").status_code == 503


def test_webhook_fails_when_omise_cannot_confirm(omise, webhook):
    assert webhook("chrg_test_typo").status_code == 502


@pytest.mark.parametrize("event,expected", [
    ({"key": "dispute.create", "data": {"id": "dspt_1", "charge": "chrg_1"}}, ["dispute.create:dspt_1"]),
    ({"key": "refund.create", "data": {"id": "rfnd_1"}}, ["refund.create:rfnd_1"]),
    ({"key": "customer.create", "data": {"id": "cust_1"}}, []),
    ({"key": None, "data": "x"}, []), ({}, []),
], ids=str)
def test_other_events(omise, webhook, event, expected):
    assert webhook("", body=json.dumps(event).encode()).status_code == 200
    assert issues() == expected
    assert omise.requests == []


# --- Paid: the page asks for its order ---

def test_page_sees_the_payment_without_any_webhook(client, omise):
    order = checkout(client).json()
    assert look(client, order).json()["status"] == "pending"
    omise.pay(charge_of(order))
    age(order, 60, "checked_at")
    seen = look(client, order).json()
    assert (seen["status"], seen["balance"], seen["qr_image_url"]) == ("paid", 60, None)


def test_omise_is_not_asked_every_time_the_page_looks(client, omise):
    order = checkout(client).json()
    before = len(omise.requests)
    for _ in range(5):
        assert look(client, order).json()["status"] == "pending"
    assert len(omise.requests) == before + 1


def test_page_shows_what_we_know_when_omise_is_down(client, omise):
    order = checkout(client).json()
    omise.down = True
    assert look(client, order).json()["status"] == "pending"


def test_other_credits_do_not_look_like_this_payment(client, omise):
    order = checkout(client).json()
    purchase(uid("buyer"), order="another")
    seen = look(client, order).json()
    assert (seen["status"], seen["balance"]) == ("pending", 60)


def test_orders_are_private(client, omise):
    order = checkout(client).json()
    assert look(client, order, "stranger").status_code == 404
    assert client.get(f"/api/billing/orders/{order['order_id']}").status_code == 401
    assert client.get("/api/billing/orders/ord_" + "0" * 24, headers=signed_in("buyer")).status_code == 404
    assert client.get("/api/billing/orders/x%00y", headers=signed_in("buyer")).status_code == 422


def test_qr_code_disappears_when_its_time_is_over(client, omise):
    order = checkout(client).json()
    expire(order)
    assert look(client, order).json()["qr_image_url"] is None


# --- Paid: nobody told us ---

def test_customer_who_closed_the_page_gets_the_credits(client, omise, caplog):
    order = checkout(client).json()
    omise.pay(charge_of(order))
    asyncio.run(billing.check_waiting_orders())
    assert balance("buyer") == 60
    assert "no webhook told us" in caplog.text
    before = len(omise.requests)
    asyncio.run(billing.check_waiting_orders())
    assert len(omise.requests) == before


def test_one_unreadable_charge_does_not_stop_the_others(client, omise):
    first, second = checkout(client).json(), checkout(client, "other").json()
    del omise.charges[charge_of(first)]
    omise.pay(charge_of(second))
    asyncio.run(billing.check_waiting_orders())
    assert balance("other") == 60


def test_unpaid_orders_are_closed_and_a_late_payment_still_counts(client, omise, webhook):
    order = checkout(client).json()
    expire(order)
    asyncio.run(billing.check_waiting_orders())
    assert orders.get(order["order_id"])["status"] == "expired"
    omise.pay(charge_of(order))
    assert asyncio.run(billing.reconcile())["granted"] == 1
    assert (orders.get(order["order_id"])["status"], balance("buyer")) == ("paid", 60)


def test_server_that_stopped_before_storing_the_charge(client, omise, monkeypatch):
    """Omise made the charge, we never wrote it down. Its metadata leads back to the order."""
    def stop(*args, **kwargs):
        raise db.StoreError("gone")

    monkeypatch.setattr(orders, "attach_charge", stop)
    assert checkout(client).status_code == 503
    charge, = omise.charges.values()
    omise.pay(charge["id"])
    assert asyncio.run(billing.reconcile()) == {"granted": 1}
    assert asyncio.run(billing.reconcile()) == {"already_paid": 1}
    assert balance("buyer") == 60
    assert charge_of(charge["metadata"]) == charge["id"]


def test_order_that_never_got_a_qr_code_is_closed(client, omise, monkeypatch):
    order, _ = orders.open_order(uid("buyer"), amount_thb=99, credits=60, ttl_seconds=900)
    asyncio.run(billing.check_waiting_orders())
    assert orders.get(order["order_id"])["status"] == "pending"
    age(order, 3600)
    asyncio.run(billing.check_waiting_orders())
    assert orders.get(order["order_id"])["status"] == "failed"


def test_payments_after_the_backup_come_back(client, omise):
    """The database is older than the payments: one order is missing, another is still unpaid in it."""
    old, new = checkout(client).json(), checkout(client, "other").json()
    for order in (old, new):
        omise.pay(charge_of(order))
    with db.connect() as conn:
        conn.execute("DELETE FROM payment_orders WHERE order_id = ?", (new["order_id"],))
    assert asyncio.run(billing.reconcile(30)) == {"granted": 2}
    assert asyncio.run(billing.reconcile(30)) == {"already_paid": 2}
    assert (balance("buyer"), balance("other")) == (60, 60)
    report = ai_store.integrity_report()
    assert [report[name] for name in ai_store.INTEGRITY_ERRORS] == [0] * 4


@pytest.mark.parametrize("metadata", [
    None, {}, {"order_id": "ord_x"}, {"order_id": "ord_x", "credits": "60", "user_id": "usr_gone"},
    {"order_id": "ord_x", "credits": "6000", "user_id": "BUYER"}, {"order_id": "other_x", "credits": "60", "user_id": "BUYER"},
], ids=str)
def test_payment_without_a_known_customer_waits_for_a_person(omise, webhook, metadata):
    if metadata and metadata.get("user_id") == "BUYER":
        metadata = {**metadata, "user_id": uid("buyer")}
    omise.charges["chrg_x"] = {"id": "chrg_x", "paid": True, "status": "successful", "amount": 9900, "currency": "THB",
                               "metadata": metadata}
    assert webhook("chrg_x").json()["outcome"] == "review"
    assert asyncio.run(billing.reconcile()) == {"review": 1}
    assert issues() == ["no-order:chrg_x"]
    assert balance("buyer") == 0


def test_second_charge_of_an_order_waits_for_a_person(client, omise):
    order = checkout(client).json()
    omise.charges["chrg_copy"] = {**omise.charges[charge_of(order)], "id": "chrg_copy"}
    omise.pay(charge_of(order))
    omise.pay("chrg_copy")
    assert asyncio.run(billing.reconcile()) == {"granted": 1, "review": 1}
    assert balance("buyer") == 60
    assert issues() == ["second-charge:chrg_copy"]


def test_reconcile_reads_every_page(omise):
    for i in range(250):
        omise.charges[f"c{i}"] = {"id": f"c{i}", "paid": False, "status": "expired"}
    assert asyncio.run(billing.reconcile()) == {"expired": 250}
    assert len(omise.requests) == 3


def test_nothing_happens_without_omise(omise, monkeypatch):
    monkeypatch.delenv("OMISE_SECRET_KEY")
    asyncio.run(billing.check_waiting_orders())
    assert asyncio.run(billing.reconcile()) == {}
    assert omise.requests == []


# --- Money given back ---

def use(name, count):
    for i in range(count):
        assert spend(uid(name), f"used-{i}")
        assert credit_jobs.finish(f"used-{i}", f"question-used-{i}", {"analysis": "x"})


def test_unused_share_of_the_price_is_given_back(buy):
    order = buy("buyer")["order_id"]
    use("buyer", 20)
    offer = orders.refund_offer(order)
    assert (offer["credits_left"], offer["satang"]) == (40, 6600)
    assert balance("buyer") == 40  # only asked
    assert orders.start_refund(order, note="asked by mail") == offer
    assert balance("buyer") == 0
    with pytest.raises(ValueError):
        orders.start_refund(order, note="again")
    assert ai_store.integrity_report()["refunds_to_transfer"] == 1
    assert orders.finish_refund(order, "BANK-1") is True
    assert orders.finish_refund(order, "BANK-1") is False
    report = ai_store.integrity_report()
    assert report["refunds_to_transfer"] == 0
    assert [report[name] for name in ai_store.INTEGRITY_ERRORS] == [0] * 4


@pytest.mark.parametrize("used,full,satang,left", [(0, False, 9900, 60), (1, False, 9735, 59), (59, False, 165, 1), (20, True, 9900, 40), (60, True, 9900, 0)])
def test_refund_amounts(buy, used, full, satang, left):
    order = buy("buyer")["order_id"]
    use("buyer", used)
    offer = orders.start_refund(order, full=full, note="x")
    assert (offer["satang"], offer["credits_left"], balance("buyer")) == (satang, left, 0)


def test_refund_of_a_second_payment_leaves_the_first_alone(buy):
    buy("buyer")
    second = buy("buyer")["order_id"]
    use("buyer", 5)
    assert orders.start_refund(second, full=True, note="paid twice")["credits_left"] == 60
    assert balance("buyer") == 55


def test_purchases_in_the_same_second_stay_apart(monkeypatch):
    monkeypatch.setattr(ai_store, "credit_expiry_iso", lambda months: "2090-01-01T00:00:00+00:00")
    for order in ("a", "b", "c"):
        purchase("u", order=order)
    assert len({row["expires_at"] for row in ai_store.recent_credit_ledger("u")}) == 3


def test_impossible_refunds(buy, client, omise):
    order = buy("buyer")["order_id"]
    unpaid = checkout(client, "other").json()["order_id"]
    for wrong, note in ((unpaid, "x"), ("ord_none", "x"), (order, " ")):
        with pytest.raises(ValueError):
            orders.start_refund(wrong, note=note)
    use("buyer", 59)
    spend(uid("buyer"), "still running")
    with pytest.raises(ValueError, match="waiting"):
        orders.start_refund(order, note="x")
    credit_jobs.finish("still running", "q", {"analysis": "x"})
    with pytest.raises(ValueError, match="nothing"):
        orders.start_refund(order, note="x")
    assert orders.finish_refund(order, "BANK-1") is False


def test_refund_and_spending_at_the_same_time(buy):
    order = buy("buyer")["order_id"]
    user = uid("buyer")

    def act(i):
        if i == 8:
            try:
                return orders.start_refund(order, note="x")["credits_left"]
            except ValueError:
                return None
        return spend(user, f"job-{i}")

    with ThreadPoolExecutor(16) as pool:
        results = list(pool.map(act, range(16)))
    assert ai_store.get_balance(user) >= 0
    assert ai_store.integrity_report()["overspent_purchases"] == 0
    if results[8] is not None:
        assert ai_store.get_balance(user) == 0


# --- The script ---

@pytest.fixture
def script():
    path = Path(__file__).resolve().parents[1] / "scripts" / "payments.py"

    def run(*args):
        return subprocess.run([sys.executable, path, *args], env=os.environ, capture_output=True, text=True, timeout=60)
    return run


@pytest.mark.postgres
def test_refund_script(buy, script):
    order = buy("buyer")["order_id"]
    use("buyer", 20)
    assert "66.00 THB" in script("refund", order, "--note", "x").stdout
    assert balance("buyer") == 40
    assert "transfer 66.00 THB" in script("refund", order, "--note", "x", "--apply").stdout
    assert balance("buyer") == 0
    listed = script("list").stdout
    assert "Refunds to transfer: 1" in listed and order in listed
    assert "Recorded" in script("refund-done", order, "--ref", "BANK-1").stdout
    assert "Refunds to transfer: 0" in script("list").stdout
    again = script("refund", order, "--note", "x", "--apply")
    assert again.returncode != 0
    assert "already refunded" in again.stderr and "Traceback" not in again.stderr


@pytest.mark.postgres
def test_issue_script(script):
    orders.report_issue("amount:c1", "paid 100 THB")
    assert "amount:c1" in script("list").stdout
    assert "Resolved" in script("resolve", "amount:c1", "--note", "returned").stdout
    assert "no open problem" in script("resolve", "amount:c1", "--note", "x").stdout
    assert orders.report_issue("amount:c1", "again") is False
    assert issues() == []
    assert "Nothing was changed" in script("reconcile", "--days", "30").stdout
    assert script("reconcile", "--apply").returncode != 0  # there is no Omise here


def test_full_refund_happens_once_even_when_no_credits_were_left(buy):
    order = buy("buyer")["order_id"]
    use("buyer", 60)
    assert orders.start_refund(order, full=True, note="x")["satang"] == 9900
    for _ in range(2):
        with pytest.raises(ValueError, match="already"):
            orders.start_refund(order, full=True, note="x")
        orders.finish_refund(order, "BANK-1")
