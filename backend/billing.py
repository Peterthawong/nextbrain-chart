"""Billing & PromptPay top-up via Omise (Opn Payments).

Plan: 99 THB / 60 credits, credits valid for 12 months.
Endpoints (mounted into backend.main):
    GET  /api/billing/balance
    POST /api/billing/create-promptpay
    POST /api/webhooks/omise
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Body, HTTPException, Request
from pydantic import BaseModel, Field

try:  # imported as package (repo root) or top-level module (cd backend)
    from . import ai_store, db
except ImportError:  # pragma: no cover
    import ai_store
    import db

log = logging.getLogger("nextbrain-billing")

PLAN_AMOUNT_THB = 99
PLAN_AMOUNT_SATANG = 9900
PLAN_CREDITS = 60
PLAN_VALIDITY_MONTHS = 12
OMISE_TIMEOUT_SECONDS = 30.0
DEFAULT_OMISE_API_BASE = "https://api.omise.co"
PROMPTPAY_ORDER_TTL_MINUTES = 15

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


def money_is_safe_here() -> bool:
    """Real payments need PostgreSQL: a SQLite file on the server is lost at the next deploy.

    Only a key Omise marks as test may be used without it, so an unknown key counts as real.
    """
    return db.is_postgres() or omise_config()["secret_key"].startswith("skey_test_")


def admin_user_ids() -> set[str]:
    """Comma-separated owner/family user_ids from env ADMIN_USER_IDS (bypass AI deductions)."""
    raw = _env("ADMIN_USER_IDS")
    return {part.strip() for part in raw.split(",") if part.strip()}


def is_admin_user(user_id: str | None) -> bool:
    return bool(user_id) and str(user_id).strip() in admin_user_ids()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def resolve_user_id(
    request: Request,
    *,
    client_id: str | None = None,
    user_id: str | None = None,
) -> str:
    raw = (
        user_id
        or client_id
        or request.headers.get("x-user-id")
        or request.headers.get("x-client-id")
        or ""
    )
    # PostgreSQL cannot store NUL or half a surrogate pair.
    raw = raw.replace("\x00", "").encode("utf-8", "ignore").decode().strip()
    if raw:
        return raw[:128]
    forwarded = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    host = forwarded or (request.client.host if request.client else "unknown")
    return f"ip:{host}"


class CreatePromptPayRequest(BaseModel):
    client_id: str | None = Field(default=None, max_length=128)
    user_id: str | None = Field(default=None, max_length=128)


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
        raise BillingError("ติดต่อ Omise ไม่ได้ กรุณาลองใหม่อีกครั้ง") from None

    try:
        payload: Any = upstream.json()
    except ValueError:
        payload = None
    if upstream.status_code >= 400:
        log.warning("Omise API returned HTTP %s for %s", upstream.status_code, path)
        detail = None
        if isinstance(payload, dict):
            detail = payload.get("message") or payload.get("code")
        raise BillingError(str(detail or f"Omise API ข้อผิดพลาด (HTTP {upstream.status_code})"))
    if not isinstance(payload, dict):
        raise BillingError("Omise ส่งข้อมูลกลับมาไม่ถูกต้อง")
    return payload


def _extract_qr(charge: dict[str, Any], source: dict[str, Any]) -> tuple[str, Any]:
    """Pull PromptPay QR from charge.source.scannable_code.image.download_uri (fallback to source response)."""
    charge_source = charge.get("source") if isinstance(charge.get("source"), dict) else {}
    scannable = None
    for obj in (charge_source, source, charge):
        if isinstance(obj, dict) and isinstance(obj.get("scannable_code"), dict):
            scannable = obj.get("scannable_code")
            break
    qr_url = ""
    if isinstance(scannable, dict):
        image = scannable.get("image")
        if isinstance(image, dict):
            qr_url = image.get("download_uri") or image.get("uri") or ""
    if not qr_url:
        qr_url = (
            charge_source.get("qr_image_url")
            or source.get("qr_image_url")
            or charge.get("qr_image_url")
            or ""
        )
    return str(qr_url or ""), scannable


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


def _normalize_expires_at(*candidates: Any, now: datetime | None = None) -> str:
    """Return ISO-8601 UTC expiry that never exceeds now + 24 hours."""
    base = now or _now()
    max_expiry = base + timedelta(hours=24)
    for candidate in candidates:
        dt = _parse_iso_utc(candidate)
        if dt is None:
            continue
        if dt > max_expiry:
            dt = max_expiry
        if dt <= base:
            continue
        return _iso(dt)
    return _iso(base + timedelta(minutes=PROMPTPAY_ORDER_TTL_MINUTES))


async def create_promptpay_order(user_id: str) -> dict[str, Any]:
    """Create Omise PromptPay source + charge and persist a pending payment order."""
    if not omise_configured():
        raise BillingNotConfiguredError(
            "ระบบเติมเครดิตยังไม่ได้ตั้งค่า OMISE_SECRET_KEY บนเซิร์ฟเวอร์ — กรุณาติดต่อผู้ดูแลระบบ"
        )
    if not user_id:
        raise BillingError("ไม่พบรหัสผู้ใช้สำหรับการเติมเครดิต")
    if not money_is_safe_here():
        log.error("Checkout refused: a live Omise key needs DATABASE_URL")
        raise BillingNotConfiguredError("ระบบเติมเครดิตยังไม่พร้อมให้บริการ")
    await db.run(ai_store.ping)  # no QR code if the order cannot be stored

    # Omise amount is in the smallest currency unit (satang): 99 THB = 9900.
    source = await _omise_request(
        "POST",
        "/sources",
        data={
            "type": "promptpay",       # source[type] = promptpay
            "amount": str(PLAN_AMOUNT_SATANG),
            "currency": "THB",
        },
    )
    source_id = str(source.get("id") or "")
    if not source_id:
        raise BillingError("Omise ไม่ได้ส่ง source id กลับมา")

    charge = await _omise_request(
        "POST",
        "/charges",
        data={
            "amount": str(PLAN_AMOUNT_SATANG),
            "currency": "THB",
            "source": source_id,
            "description": "NextBrain Chart — 60 credits (12 months)",
        },
    )
    charge_id = str(charge.get("id") or "")
    if not charge_id:
        raise BillingError("Omise ไม่ได้ส่ง charge id กลับมา")

    qr_url, scannable = _extract_qr(charge, source)
    expires_at = _normalize_expires_at(
        source.get("expires_at"),
        charge.get("expires_at"),
        now=_now(),
    )
    order_id = f"ord_{uuid.uuid4().hex[:24]}"
    await db.run(
        ai_store.create_payment_order,
        order_id=order_id,
        user_id=user_id,
        omise_charge_id=charge_id,
        amount_thb=PLAN_AMOUNT_THB,
        credits=PLAN_CREDITS,
        status="pending",
        expires_at=expires_at,
    )

    return {
        "order_id": order_id,
        "user_id": user_id,
        "omise_charge_id": charge_id,
        "charge_id": charge_id,
        "amount_thb": PLAN_AMOUNT_THB,
        "amount_satang": PLAN_AMOUNT_SATANG,
        "credits": PLAN_CREDITS,
        "validity_months": PLAN_VALIDITY_MONTHS,
        "status": "pending",
        "qr_image_url": qr_url,
        "scannable_code": scannable,
        "expires_at": expires_at,
    }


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
    """Handle Omise `charge.complete` event after server-side verification."""
    if not isinstance(payload, dict):
        return {"received": True, "processed": False, "reason": "invalid_payload"}

    event_key = str(payload.get("key") or payload.get("type") or "")
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    if event_key != "charge.complete":
        return {"received": True, "ignored": True, "event": event_key or "unknown"}

    charge_id = str(data.get("id") or data.get("charge_id") or payload.get("charge_id") or "")
    if not charge_id:
        return {"received": True, "processed": False, "reason": "missing_charge_id"}

    # Pull the latest charge directly from Omise — never trust webhook body alone.
    charge = await fetch_charge(charge_id)
    charged_id = str(charge.get("id") or "")
    if charged_id and charged_id != charge_id:
        return {"received": True, "processed": False, "reason": "charge_id_mismatch"}

    order = await db.run(ai_store.get_order_by_charge_id, charge_id)
    if not order:
        return {"received": True, "processed": False, "paid": False, "credited": False, "reason": "order_not_found"}

    paid = charge.get("paid") is True and charge.get("status") == "successful"
    if not paid:
        status = str(charge.get("status") or "")
        if status in {"failed", "expired"}:
            await db.run(ai_store.update_order_status_by_charge, charge_id, status)
        return {"received": True, "paid": False, "credited": False, "status": status or "unknown"}

    # Verify the verified Omise charge amount/currency matches our local order.
    try:
        charge_amount = int(charge.get("amount"))
    except (TypeError, ValueError):
        charge_amount = -1
    expected_amount = int(order.get("amount_thb") or PLAN_AMOUNT_THB) * 100
    charge_currency = str(charge.get("currency") or "").upper()
    if charge_amount != expected_amount or (charge_currency and charge_currency != "THB"):
        return {
            "received": True,
            "paid": True,
            "credited": False,
            "reason": "amount_mismatch",
            "order_id": order["order_id"],
        }

    credited = await db.run(
        ai_store.mark_order_paid_and_grant_credits,
        charge_id,
        validity_months=PLAN_VALIDITY_MONTHS,
    )
    balance = await db.run(ai_store.get_balance, order["user_id"])
    return {
        "received": True,
        "paid": True,
        "credited": bool(credited),
        "order_id": order["order_id"],
        "user_id": order["user_id"],
        "credit_balance": balance,
    }


@router.get("/api/billing/balance")
async def billing_balance(
    request: Request,
    client_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    uid = resolve_user_id(request, client_id=client_id, user_id=user_id)
    balance = await db.run(ai_store.get_balance, uid)
    return {
        "user_id": uid,
        "balance": balance,
        "credit_balance": balance,
        "credits": balance,
        "is_admin": is_admin_user(uid),
    }


@router.post("/api/billing/create-promptpay")
async def billing_create_promptpay(
    request: Request,
    body: CreatePromptPayRequest | None = Body(default=None),
) -> dict[str, Any]:
    if not checkout_enabled():
        raise HTTPException(status_code=503, detail="ระบบเติมเครดิตยังไม่เปิดให้บริการ")
    uid = resolve_user_id(
        request,
        client_id=body.client_id if body else None,
        user_id=body.user_id if body else None,
    )
    try:
        return await create_promptpay_order(uid)
    except BillingNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    except BillingError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None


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
