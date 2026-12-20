"""Billing & PromptPay top-up via Omise (Opn Payments).

Plan: 99 THB / 60 credits, credits valid for 12 months.
Endpoints (mounted into backend.main):
    GET  /api/billing/balance
    POST /api/billing/create-promptpay
    GET  /api/billing/orders/{order_id}
    POST /api/webhooks/omise

Omise does not promise to repeat a webhook. So a payment is noticed in three ways, and settle() is the one
place where it leads to credits: the webhook, the customer's page asking for its order, and reconcile().
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote, urlencode, urlsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, Path, Request

try:  # imported as package (repo root) or top-level module (cd backend)
    from . import ai_store, auth, db, limits, orders
except ImportError:  # pragma: no cover
    import ai_store
    import auth
    import db
    import limits
    import orders

log = logging.getLogger("nextbrain-billing")

PLAN_AMOUNT_THB = 99
PLAN_AMOUNT_SATANG = 9900
PLAN_CREDITS = 60
PLAN_VALIDITY_MONTHS = 12
OMISE_TIMEOUT_SECONDS = 20.0
DEFAULT_OMISE_API_BASE = "https://api.omise.co"
PROMPTPAY_ORDER_TTL_MINUTES = 15
WEBHOOK_MAX_AGE_SECONDS = 300
CHECK_ORDER_SECONDS = 10  # how often we ask Omise about an order that a customer is looking at
RECONCILE_DAYS = 3
OMISE_UNAVAILABLE = "ระบบชำระเงินขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง"

router = APIRouter()


class BillingError(RuntimeError):
    """User-safe billing error."""


class BillingNotConfiguredError(BillingError):
    pass


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def omise_config() -> dict[str, str]:
    """Read Omise credentials from backend env only (never sent to the browser)."""
    return {
        "secret_key": _env("OMISE_SECRET_KEY"),
        "public_key": _env("OMISE_PUBLIC_KEY"),
        "webhook_secret": _env("OMISE_WEBHOOK_SECRET"),
        "api_base": (_env("OMISE_API_BASE") or DEFAULT_OMISE_API_BASE).rstrip("/"),
    }


def omise_configured() -> bool:
    cfg = omise_config()
    return bool(cfg["secret_key"])


def checkout_enabled() -> bool:
    """New orders stay closed until BILLING_CHECKOUT_ENABLED=true. Webhooks are not affected."""
    return _env("BILLING_CHECKOUT_ENABLED").lower() == "true"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


async def _omise_request(method: str, path: str, *, data: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg = omise_config()
    secret = cfg["secret_key"]
    if not secret:
        raise BillingNotConfiguredError("ระบบเติมเครดิตยังไม่ได้ตั้งค่า OMISE_SECRET_KEY บนเซิร์ฟเวอร์")
    url = f"{cfg['api_base']}{path}"
    try:
        async with httpx.AsyncClient(timeout=OMISE_TIMEOUT_SECONDS, auth=(secret, "")) as client:
            if method.upper() == "GET":
                upstream = await client.get(url, headers={"Accept": "application/json"})
            else:
                upstream = await client.post(
                    url,
                    data=data or {},
                    headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
                )
    except httpx.HTTPError as exc:
        log.warning("Omise network error (%s)", type(exc).__name__)
        raise BillingError(OMISE_UNAVAILABLE) from None

    try:
        payload: Any = upstream.json()
    except ValueError:
        payload = None
    if upstream.status_code >= 400:
        code = payload.get("code") if isinstance(payload, dict) else None
        log.error("Omise API returned HTTP %s (%s) for %s", upstream.status_code, code, path.split("?")[0])
        raise BillingError(OMISE_UNAVAILABLE)
    if not isinstance(payload, dict):
        raise BillingError(OMISE_UNAVAILABLE)
    return payload


def _qr_image_url(charge: dict[str, Any]) -> str:
    """The QR picture of a PromptPay charge. Only from Omise over https: it decides where the money goes."""
    node: Any = charge
    for key in ("source", "scannable_code", "image", "download_uri"):
        node = node.get(key) if isinstance(node, dict) else None
    url = urlsplit(node) if isinstance(node, str) else None
    host = (url.hostname or "") if url else ""
    return node if url and url.scheme == "https" and (host == "omise.co" or host.endswith(".omise.co")) else ""


def _parse_iso_utc(value: Any) -> datetime | None:
    if not value:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        if text.endswith(("Z", "z")):
            text = text[:-1] + "+00:00"
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _public_order(order: dict[str, Any]) -> dict[str, Any]:
    expires_at = _parse_iso_utc(order["expires_at"])
    payable = order["status"] == "pending" and expires_at is not None and expires_at > _now()
    return {
        "order_id": order["order_id"],
        "status": order["status"],
        "amount_thb": order["amount_thb"],
        "credits": order["credits"],
        "validity_months": PLAN_VALIDITY_MONTHS,
        "qr_image_url": order["qr_image_url"] if payable else None,
        "expires_at": order["expires_at"],
    }


async def create_promptpay_order(user_id: str) -> dict[str, Any]:
    """The QR code this customer can pay: a new one, or the one that is still open."""
    if not omise_configured():
        raise BillingNotConfiguredError("ระบบเติมเครดิตยังไม่พร้อมให้บริการ")
    order, is_new = await db.run(
        orders.open_order, user_id, amount_thb=PLAN_AMOUNT_THB, credits=PLAN_CREDITS,
        ttl_seconds=PROMPTPAY_ORDER_TTL_MINUTES * 60)
    if is_new:
        try:
            limits.CHECKOUT.check(user_id)
            order = await _ask_for_qr(order)
        except (BillingError, HTTPException):
            await db.run(orders.close_unpaid, order["order_id"], "failed")  # the customer may try again at once
            raise
    for _ in range(40):  # a second tab or click: the first one is still asking Omise
        if order.get("qr_image_url"):
            return _public_order(order)
        await asyncio.sleep(0.5)
        order = await db.run(orders.get, order["order_id"]) or {}
        if order.get("status") != "pending":
            break
    raise BillingError(OMISE_UNAVAILABLE)


async def _ask_for_qr(order: dict[str, Any]) -> dict[str, Any]:
    charge = await _omise_request("POST", "/charges", data={
        "amount": str(order["amount_thb"] * 100),  # satang
        "currency": "THB",
        "source[type]": "promptpay",
        "expires_at": _parse_iso_utc(order["expires_at"]).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "description": f"NextBrain Chart - {order['credits']} credits ({PLAN_VALIDITY_MONTHS} months)",
        # Enough to find or rebuild the order from Omise alone. No name or e-mail address.
        "metadata[order_id]": order["order_id"],
        "metadata[user_id]": order["user_id"],
        "metadata[credits]": str(order["credits"]),
    })
    charge_id, qr_url = str(charge.get("id") or ""), _qr_image_url(charge)
    if not charge_id or not qr_url:
        log.error("Omise charge for order %s has no id or no usable QR code", order["order_id"])
        raise BillingError(OMISE_UNAVAILABLE)
    expires_at = _parse_iso_utc(charge.get("expires_at"))
    expires_at = _iso(expires_at) if expires_at else order["expires_at"]
    await db.run(orders.attach_charge, order["order_id"], charge_id, qr_image_url=qr_url, expires_at=expires_at)
    log.info("Order %s: QR code created, charge %s", order["order_id"], charge_id)
    return {**order, "omise_charge_id": charge_id, "qr_image_url": qr_url, "expires_at": expires_at}


# ---------------------------------------------------------------------------
# From a charge to credits
# ---------------------------------------------------------------------------

async def _needs_a_person(key: str, detail: str) -> None:
    """Kept in the database until resolved with scripts/payments.py, and logged once."""
    if await db.run(orders.report_issue, key, detail):
        log.critical("Payment needs a person: %s: %s", key, detail)


async def settle(charge: dict[str, Any]) -> str:
    """Act on a charge as Omise reports it, and say how it ended: granted, already_paid, pending, failed,
    expired, or review when a person has to look. Safe to repeat.

    Only for a charge that we fetched from Omise ourselves, never for the body of a webhook.
    """
    charge_id = str(charge.get("id") or "")
    if not charge_id:
        log.error("Omise sent a charge without an id")
        return "review"
    metadata = charge.get("metadata") if isinstance(charge.get("metadata"), dict) else {}
    order_id = str(metadata.get("order_id") or "")
    status = str(charge.get("status") or "")
    paid = charge.get("paid") is True and status == "successful"
    order = await db.run(orders.by_charge, charge_id)
    if order is None and order_id:
        # We stopped before the charge was stored with its order.
        order = await db.run(orders.get, order_id)
        if order and order["omise_charge_id"]:
            if paid:
                await _needs_a_person(f"second-charge:{charge_id}", f"order {order_id} already has charge {order['omise_charge_id']}")
            return "review"

    if status == "reversed" or charge.get("refunded_amount"):
        await _needs_a_person(f"money-back:{charge_id}", f"Omise returned money or reversed the charge, order {order_id or 'unknown'}")
        return "review"
    if not paid:
        if order and status in {"failed", "expired"}:
            await db.run(orders.close_unpaid, order["order_id"], status)
        return status if status in {"failed", "expired"} else "pending"

    right_price = (charge.get("amount"), str(charge.get("currency") or "").upper()) == (
        (order["amount_thb"] if order else PLAN_AMOUNT_THB) * 100, "THB")
    if not right_price:
        await _needs_a_person(f"amount:{charge_id}", f"paid {charge.get('amount')} {charge.get('currency')}, order {order_id or 'unknown'}")
        return "review"
    if order is None:
        # Paid, but not in our database: a backup older than the payment was restored.
        known_plan = order_id.startswith("ord_") and str(metadata.get("credits")) == str(PLAN_CREDITS)
        if not known_plan or not await db.run(
            orders.restore, order_id, str(metadata.get("user_id") or ""), charge_id,
            amount_thb=PLAN_AMOUNT_THB, credits=PLAN_CREDITS,
        ):
            await _needs_a_person(f"no-order:{charge_id}", f"paid, but order {order_id or 'unknown'} or its account does not exist here")
            return "review"
        log.warning("Order %s was rebuilt from Omise", order_id)
        order = {"order_id": order_id}
    if await db.run(orders.grant, order["order_id"], charge_id, validity_months=PLAN_VALIDITY_MONTHS):
        log.info("Order %s: paid, credits added, charge %s", order["order_id"], charge_id)
        return "granted"
    return "already_paid"


async def check_order(order: dict[str, Any]) -> str:
    """Ask Omise how this order stands."""
    outcome = await settle(await fetch_charge(order["omise_charge_id"]))
    expires_at = _parse_iso_utc(order["expires_at"])
    if outcome == "pending" and expires_at and expires_at + timedelta(hours=1) < _now():
        await db.run(orders.close_unpaid, order["order_id"], "expired")  # reconcile() still finds a late payment
        return "expired"
    return outcome


async def check_waiting_orders() -> None:
    """Every minute: orders without an outcome, for customers who closed the page and webhooks that got lost."""
    if not omise_configured():
        return
    await db.run(orders.close_abandoned, 15 * 60)
    for order in await db.run(orders.waiting, not_checked_for=55):
        if not await db.run(orders.claim_check, order["order_id"], 55):
            continue  # another server has it
        try:
            if await check_order(order) == "granted":
                log.warning("Order %s was paid, but no webhook told us", order["order_id"])
        except (BillingError, db.StoreError) as exc:
            log.warning("Order %s could not be checked: %s", order["order_id"], type(exc).__name__)


async def reconcile(days: float = RECONCILE_DAYS) -> dict[str, int]:
    """Go through every charge at Omise of the last days and settle the paid ones. Returns a count per outcome."""
    if not omise_configured():
        return {}
    counts: dict[str, int] = {}
    since, offset, size = _now() - timedelta(days=days), 0, 100
    while True:
        page = await _omise_request("GET", "/charges?" + urlencode({
            "from": since.strftime("%Y-%m-%dT%H:%M:%SZ"), "limit": size, "offset": offset, "order": "chronological"}))
        charges = page.get("data")
        if not isinstance(charges, list):
            raise BillingError(OMISE_UNAVAILABLE)
        for charge in charges:
            outcome = await settle(charge) if isinstance(charge, dict) else "review"
            counts[outcome] = counts.get(outcome, 0) + 1
        offset += len(charges)
        if len(charges) < size:
            return counts


# ---------------------------------------------------------------------------
# Omise webhook signature verification (per Omise docs)
# ---------------------------------------------------------------------------

def _webhook_secret_bytes() -> bytes:
    secret_b64 = _env("OMISE_WEBHOOK_SECRET")
    if not secret_b64:
        raise BillingNotConfiguredError("ระบบเว็บฮุกยังไม่ได้ตั้งค่า OMISE_WEBHOOK_SECRET บนเซิร์ฟเวอร์")
    try:
        return base64.b64decode(secret_b64.strip(), validate=True)
    except (binascii.Error, ValueError):
        # Tolerate omitted base64 padding in copied env values.
        try:
            padded = secret_b64.strip() + "=" * (-len(secret_b64.strip()) % 4)
            return base64.b64decode(padded, validate=True)
        except (binascii.Error, ValueError):
            raise BillingNotConfiguredError("OMISE_WEBHOOK_SECRET ไม่ใช่ base64 ที่ถูกต้อง") from None


def verify_omise_signature(
    raw_body: bytes,
    signature_header: str | None,
    timestamp_header: str | None,
    *,
    secret_b64: str | None = None,
) -> bool:
    """Verify `Omise-Signature: <hex>[,<hex>...]` against f"{timestamp}.{raw_body}"."""
    if not signature_header or not timestamp_header:
        return False
    if not timestamp_header.isdecimal() or abs(time.time() - int(timestamp_header)) > WEBHOOK_MAX_AGE_SECONDS:
        return False  # somebody repeats an old message; we find missed payments ourselves
    try:
        body_text = raw_body.decode("utf-8")
    except (UnicodeDecodeError, AttributeError):
        return False
    if secret_b64 is None:
        secret_bytes = _webhook_secret_bytes()
    else:
        try:
            secret_bytes = base64.b64decode(secret_b64.strip(), validate=True)
        except (binascii.Error, ValueError):
            return False
    signed_payload = f"{timestamp_header}.{body_text}".encode("utf-8")
    expected = hmac.new(secret_bytes, signed_payload, hashlib.sha256).hexdigest()
    candidates = [part.strip() for part in str(signature_header).split(",") if part.strip()]
    # Supports multiple signatures during Omise webhook secret rotation.
    return any(hmac.compare_digest(expected, candidate.lower()) for candidate in candidates)


async def fetch_charge(charge_id: str) -> dict[str, Any]:
    """Always verify webhook payloads by re-fetching the latest charge from Omise API."""
    if not charge_id:
        raise BillingError("ไม่พบ charge id")
    return await _omise_request("GET", f"/charges/{quote(charge_id, safe='')}")


async def process_omise_webhook(payload: dict[str, Any]) -> dict[str, Any]:
    """The message only tells us where to look. What happened is read from Omise."""
    event = str(payload.get("key") or "")
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    object_id = str(data.get("id") or "")
    if event.startswith(("refund.", "dispute.")):
        await _needs_a_person(f"{event}:{object_id}", f"Omise reports {event}, charge {str(data.get('charge') or 'unknown')[:60]}")
        return {"received": True, "credited": False, "outcome": "review"}
    if event not in {"charge.complete", "charge.expire", "charge.reverse", "charge.update"} or not object_id:
        return {"received": True, "credited": False, "outcome": "ignored"}
    charge = await fetch_charge(object_id)
    if charge.get("id") != object_id:
        raise BillingError(OMISE_UNAVAILABLE)
    outcome = await settle(charge)
    return {"received": True, "credited": outcome == "granted", "outcome": outcome}


@router.get("/api/billing/balance")
async def billing_balance(user: dict[str, Any] = Depends(auth.require_user)) -> dict[str, Any]:
    balance = await db.run(ai_store.get_balance, user["id"])
    return {
        "user_id": user["id"],
        "balance": balance,
        "credit_balance": balance,
        "credits": balance,
        "is_admin": user["is_admin"],
    }


def _require_checkout() -> None:
    if not checkout_enabled() or auth.google_config() is None:
        raise HTTPException(status_code=503, detail="ระบบเติมเครดิตยังไม่เปิดให้บริการ")


@router.post("/api/billing/create-promptpay", dependencies=[Depends(_require_checkout)])
async def billing_create_promptpay(user: dict[str, Any] = Depends(auth.require_user)) -> dict[str, Any]:
    try:
        return await create_promptpay_order(user["id"])
    except BillingNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    except BillingError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None


@router.get("/api/billing/orders/{order_id}")
async def billing_order(order_id: str = Path(pattern=r"^ord_[0-9a-f]{24}$"), user: dict[str, Any] = Depends(auth.require_user)) -> dict[str, Any]:
    """How this order of the signed-in customer stands. Asks Omise when we have not heard from it."""
    order = await db.run(orders.get, order_id)
    if not order or order["user_id"] != user["id"]:
        raise HTTPException(status_code=404, detail="ไม่พบรายการนี้")
    if order["status"] != "paid" and order["omise_charge_id"] and await db.run(orders.claim_check, order_id, CHECK_ORDER_SECONDS):
        try:
            await check_order(order)
            order = await db.run(orders.get, order_id)
        except BillingError:
            pass  # show what we know
    return {**_public_order(order), "balance": await db.run(ai_store.get_balance, user["id"])}


@router.post("/api/webhooks/omise")
async def billing_omise_webhook(request: Request) -> dict[str, Any]:
    """Verify Omise-Signature HMAC-SHA256 on the raw body before processing charge.complete."""
    raw_body = await request.body()
    signature = request.headers.get("omise-signature")
    timestamp = request.headers.get("omise-signature-timestamp")
    if not signature or not timestamp:
        raise HTTPException(
            status_code=401,
            detail="Missing Omise-Signature or Omise-Signature-Timestamp header",
        )
    try:
        valid = verify_omise_signature(raw_body, signature, timestamp)
    except BillingNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    if not valid:
        raise HTTPException(status_code=401, detail="Invalid Omise webhook signature")

    try:
        payload = json.loads(raw_body.decode("utf-8") or "{}")
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=400, detail="Invalid webhook JSON payload") from None
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid webhook payload")

    try:
        return await process_omise_webhook(payload)
    except BillingNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    except BillingError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None
