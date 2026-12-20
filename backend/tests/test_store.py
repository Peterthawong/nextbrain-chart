"""Where money data is stored, and what both databases must guarantee."""
import os
from concurrent.futures import ThreadPoolExecutor

import ai_store
import db
import pytest
from conftest import balance, signed_in


def grant(user_id, credits=60, order="ord_1"):
    ai_store.create_payment_order(order_id=order, user_id=user_id, omise_charge_id=f"chrg_{order}", credits=credits)
    assert ai_store.mark_order_paid_and_grant_credits(f"chrg_{order}")


def in_parallel(fn, count):
    with ThreadPoolExecutor(count) as pool:
        return list(pool.map(fn, range(count)))


def test_parallel_requests_cannot_spend_more_than_the_balance():
    grant("u", credits=5)
    assert in_parallel(lambda i: ai_store.deduct_credit("u", "ref", f"key-{i}"), 16).count(True) == 5
    assert ai_store.get_balance("u") == 0


def test_same_key_is_charged_once():
    grant("u")
    assert all(in_parallel(lambda _: ai_store.deduct_credit("u", "ref", "one-key"), 8))
    assert ai_store.get_balance("u") == 59


def test_same_key_is_refunded_once():
    grant("u")
    ai_store.deduct_credit("u", "ref", "one-key")
    assert all(in_parallel(lambda _: ai_store.refund_credit("u", "one-key", "refund-key"), 8))
    assert ai_store.get_balance("u") == 60


def test_parallel_payment_notices_grant_once():
    ai_store.create_payment_order(order_id="o", user_id="u", omise_charge_id="c")
    assert all(in_parallel(lambda _: ai_store.mark_order_paid_and_grant_credits("c"), 8))
    assert ai_store.get_balance("u") == 60


def test_paid_order_cannot_become_failed():
    grant("u")
    assert ai_store.update_order_status_by_charge("chrg_ord_1", "failed") is False
    assert ai_store.get_order_by_order_id("ord_1")["status"] == "paid"


def test_expired_credits_are_not_counted():
    ai_store.create_payment_order(order_id="o", user_id="u", omise_charge_id="c")
    ai_store.mark_order_paid_and_grant_credits("c", validity_months=-1)
    assert ai_store.get_balance("u") == 0
    assert ai_store.deduct_credit("u", "ref", "key") is False


def set_expiry(order, expires_at):
    with db.connect() as conn:
        conn.execute("UPDATE credit_ledger SET expires_at = ? WHERE ref_id = ?", (expires_at, order))


def test_spent_credits_do_not_come_back_when_the_first_purchase_expires(monkeypatch):
    grant("u", credits=3, order="a")
    set_expiry("a", "2027-01-01T00:00:00+00:00")
    grant("u", credits=3, order="b")
    set_expiry("b", "2027-07-01T00:00:00+00:00")
    monkeypatch.setattr(ai_store, "_now_iso", lambda: "2026-12-20T00:00:00+00:00")
    assert all(ai_store.deduct_credit("u", "ref", f"key-{i}") for i in range(5))
    assert ai_store.get_balance("u") == 1
    monkeypatch.setattr(ai_store, "_now_iso", lambda: "2027-01-02T00:00:00+00:00")
    assert ai_store.get_balance("u") == 1


def test_credits_without_expiry_are_used_last(monkeypatch):
    grant("u", credits=1, order="a")
    set_expiry("a", None)
    grant("u", credits=1, order="b")
    assert ai_store.deduct_credit("u", "ref", "key-1")
    assert ai_store.recent_credit_ledger("u")[0]["expires_at"] is not None
    assert ai_store.deduct_credit("u", "ref", "key-2")
    assert ai_store.recent_credit_ledger("u")[0]["expires_at"] is None
    assert ai_store.get_balance("u") == 0


def test_a_negative_correction_counts_against_every_purchase():
    """For example support taking credits back by hand, without an expiry date."""
    grant("u", credits=10)
    with db.connect() as conn:
        conn.execute("INSERT INTO credit_ledger (user_id, delta, reason, idempotency_key, created_at) "
                     "VALUES ('u', -9, 'correction', 'c', 0)")
    assert in_parallel(lambda i: ai_store.deduct_credit("u", "ref", f"key-{i}"), 8).count(True) == 1
    assert ai_store.integrity_report()["ledger_sum"] == 0


def test_refund_goes_back_to_the_purchase_it_came_from():
    """Both requests share a ref_id, as two requests for the same chart do."""
    grant("u", credits=1, order="a")
    set_expiry("a", "2090-01-01T00:00:00+00:00")
    grant("u", credits=1, order="b")
    set_expiry("b", "2091-01-01T00:00:00+00:00")
    ai_store.deduct_credit("u", "ref", "key-1")
    ai_store.deduct_credit("u", "ref", "key-2")
    assert ai_store.refund_credit("u", "key-1", "refund-1")
    assert ai_store.recent_credit_ledger("u")[0]["expires_at"].startswith("2090")


def test_nothing_is_refunded_without_a_deduction():
    grant("u")
    assert ai_store.refund_credit("u", "never-charged", "refund") is False
    ai_store.deduct_credit("u", "ref", "key-1")
    assert ai_store.refund_credit("someone-else", "key-1", "refund") is False
    assert (ai_store.get_balance("u"), ai_store.get_balance("someone-else")) == (59, 0)


def test_integrity_report():
    grant("u")
    ai_store.deduct_credit("u", "ref", "key")
    ai_store.create_payment_order(order_id="unpaid", user_id="u", omise_charge_id="c2")
    assert ai_store.integrity_report() == {
        "users": 0, "orders": 2, "paid_orders": 1, "paid_thb": 99, "ledger_rows": 2, "ledger_sum": 59, "last_ledger_id": 2,
        "paid_without_credits": 0, "credits_without_payment": 0, "users_below_zero": 0,
    }


def test_integrity_report_finds_a_paid_order_without_credits():
    grant("u")
    with db.connect() as conn:
        conn.execute("DELETE FROM credit_ledger")
    assert ai_store.integrity_report()["paid_without_credits"] == 1


@pytest.mark.parametrize("url", ["postgresql://u:secret-password@127.0.0.1:1/x", "mysql://u:secret-password@h/x", "oops"])
@pytest.mark.sqlite
def test_broken_database_url_never_falls_back_to_sqlite(client, monkeypatch, caplog, url):
    monkeypatch.setattr(db, "TIMEOUT_SECONDS", 0.3)
    monkeypatch.setenv("DATABASE_URL", url)
    res = client.get("/ready")
    assert res.status_code == 503
    assert client.get("/api/billing/balance", headers={"Authorization": "Bearer x"}).status_code == 503
    assert not db.get_db_path().exists()
    assert "secret-password" not in res.text + caplog.text


LIVE_KEYS = ["skey_5abc", "fake-key", "skey_tes"]


@pytest.mark.sqlite
@pytest.mark.parametrize("key", LIVE_KEYS)
def test_live_key_cannot_sell_credits_kept_in_sqlite(client, omise, monkeypatch, key):
    signed_in("buyer")
    monkeypatch.setenv("OMISE_SECRET_KEY", key)
    assert client.post("/api/billing/create-promptpay", headers=signed_in("buyer")).status_code == 503
    assert omise.requests == []


@pytest.mark.sqlite
def test_lost_database_url_is_noticed_when_the_key_is_live(client, omise, webhook, llm, explain, monkeypatch):
    """Otherwise Omise gets a 200 for an order nobody can find, and stops telling us about the payment."""
    order = client.post("/api/billing/create-promptpay", headers=signed_in("buyer")).json()
    omise.pay(order["charge_id"])
    monkeypatch.setenv("OMISE_SECRET_KEY", LIVE_KEYS[0])
    assert webhook(order["charge_id"]).status_code == 503
    assert client.get("/ready").status_code == 503
    assert client.get("/api/billing/balance", headers=signed_in("buyer")).status_code == 503
    assert explain("buyer").status_code == 503
    assert llm.prompts == []
    monkeypatch.setenv("OMISE_SECRET_KEY", "skey_test_again")
    assert balance("buyer") == 0


@pytest.mark.postgres
def test_live_key_may_be_used_with_postgres(client, omise, monkeypatch):
    monkeypatch.setenv("OMISE_SECRET_KEY", LIVE_KEYS[0])
    assert client.post("/api/billing/create-promptpay", headers=signed_in("buyer")).status_code == 200


@pytest.mark.postgres
def test_servers_starting_together_create_the_schema_once():
    import psycopg
    from psycopg.rows import dict_row

    def start(_):
        with psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row) as conn:
            db._migrate(conn)

    in_parallel(start, 6)
    with db.connect() as conn:
        versions = [row["version"] for row in conn.execute("SELECT version FROM schema_migrations").fetchall()]
    assert versions == list(range(1, len(db.POSTGRES_MIGRATIONS) + 1))


@pytest.mark.postgres
def test_failed_migration_leaves_nothing_behind(monkeypatch):
    ai_store.ping()
    grant("u")
    db.close()
    good = db.POSTGRES_MIGRATIONS
    monkeypatch.setattr(db, "POSTGRES_MIGRATIONS", [*good, "CREATE TABLE half_done (id INT); SELECT broken"])
    with pytest.raises(db.StoreError):
        ai_store.ping()
    monkeypatch.setattr(db, "POSTGRES_MIGRATIONS", good)
    assert ai_store.get_balance("u") == 60
    with db.connect() as conn:
        assert conn.execute("SELECT to_regclass('half_done') AS t").fetchone()["t"] is None


@pytest.mark.postgres
def test_old_code_refuses_a_newer_schema(monkeypatch):
    ai_store.ping()
    db.close()
    monkeypatch.setattr(db, "POSTGRES_MIGRATIONS", [])
    with pytest.raises(db.StoreError):
        ai_store.ping()


@pytest.mark.postgres
def test_dropped_connections_are_replaced():
    import psycopg
    grant("u")
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as admin:
        admin.execute("SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                      "WHERE datname = current_database() AND pid <> pg_backend_pid()")
    assert ai_store.get_balance("u") == 60


@pytest.mark.postgres
@pytest.mark.parametrize("sql", [
    "INSERT INTO payment_orders (order_id, user_id, amount_thb, credits, created_at) VALUES ('x', 'u', 0, 60, 0)",
    "INSERT INTO payment_orders (order_id, user_id, amount_thb, credits, status, created_at) VALUES ('x', 'u', 99, 60, 'free', 0)",
    "INSERT INTO credit_ledger (user_id, delta, reason, idempotency_key, created_at) VALUES ('u', 0, 'x', 'x', 0)",
])
def test_postgres_rejects_impossible_rows(sql):
    with pytest.raises(db.StoreError), db.connect() as conn:
        conn.execute(sql)
