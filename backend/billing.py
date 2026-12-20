"""Billing & PromptPay top-up via Omise (Opn Payments).

Plan: 99 THB / 60 credits, credits valid for 12 months.
Endpoints (mounted into backend.main):
    GET  /api/billing/balance
    POST /api/billing/create-promptpay
    POST /api/webhooks/omise
"""
from __future__ import annotations

import logging
import os
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Body, HTTPException, Request
from pydantic import BaseModel, Field

try:  # imported as package (repo root) or top-level module (cd backend)
    from . import ai_store
except ImportError:  # pragma: no cover
    import ai_store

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
        "api_base": (_env("OMISE_API_BASE") or DEFAULT_OMISE_API_BASE).rstrip("/"),
    }


def omise_configured() -> bool:
    cfg = omise_config()
    return bool(cfg["secret_key"])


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
    ).strip()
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


def _extract_qr(source: dict[str, Any]) -> tuple[str, Any]:
    scannable = source.get("scannable_code")
    qr_url = source.get("qr_image_url") or ""
    if not qr_url and isinstance(scannable, dict):
        image = scannable.get("image")
        if isinstance(image, dict):
            qr_url = image.get("download_uri") or image.get("uri") or ""
    return str(qr_url or ""), scannable


async def create_promptpay_order(user_id: str) -> dict[str, Any]:
    """Create Omise PromptPay source + charge and persist a pending payment order."""
    if not omise_configured():
        raise BillingNotConfiguredError(
            "ระบบเติมเครดิตยังไม่ได้ตั้งค่า OMISE_SECRET_KEY บนเซิร์ฟเวอร์ — กรุณาติดต่อผู้ดูแลระบบ"
        )
    if not user_id:
        raise BillingError("ไม่พบรหัสผู้ใช้สำหรับการเติมเครดิต")

    source = await _omise_request(
        "POST",
        "/sources",
        data={"type": "promptpay", "amount": str(PLAN_AMOUNT_SATANG), "currency": "thb"},
    )
    source_id = str(source.get("id") or "")
    if not source_id:
        raise BillingError("Omise ไม่ได้ส่ง source id กลับมา")

    charge = await _omise_request(
        "POST",
        "/charges",
        data={
            "amount": str(PLAN_AMOUNT_SATANG),
            "currency": "thb",
            "source": source_id,
            "description": "NextBrain Chart — 60 credits (12 months)",
        },
    )
    charge_id = str(charge.get("id") or "")
    if not charge_id:
        raise BillingError("Omise ไม่ได้ส่ง charge id กลับมา")

    qr_url, scannable = _extract_qr(source)
    expires_at = (
        source.get("expires_at")
        or charge.get("expires_at")
        or _iso(_now() + timedelta(minutes=PROMPTPAY_ORDER_TTL_MINUTES))
    )
    order_id = f"ord_{uuid.uuid4().hex[:24]}"
    ai_store.create_payment_order(
        order_id=order_id,
        user_id=user_id,
        omise_charge_id=charge_id,
        amount_thb=PLAN_AMOUNT_THB,
        credits=PLAN_CREDITS,
        status="pending",
        expires_at=str(expires_at),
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
        "expires_at": str(expires_at),
    }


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

    paid = charge.get("paid") is True and charge.get("status") == "successful"
    if not paid:
        status = str(charge.get("status") or "")
        if status in {"failed", "expired"}:
            ai_store.update_order_status_by_charge(charge_id, status)
        return {"received": True, "paid": False, "credited": False, "status": status or "unknown"}

    credited = ai_store.mark_order_paid_and_grant_credits(
        charge_id,
        validity_months=PLAN_VALIDITY_MONTHS,
    )
    order = ai_store.get_order_by_charge_id(charge_id)
    balance = ai_store.get_balance(order["user_id"]) if order else None
    return {
        "received": True,
        "paid": True,
        "credited": bool(credited),
        "order_id": order["order_id"] if order else None,
        "user_id": order["user_id"] if order else None,
        "credit_balance": balance,
    }


@router.get("/api/billing/balance")
async def billing_balance(
    request: Request,
    client_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    uid = resolve_user_id(request, client_id=client_id, user_id=user_id)
    balance = ai_store.get_balance(uid)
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
async def billing_omise_webhook(
    payload: dict[str, Any] = Body(default_factory=dict),
) -> dict[str, Any]:
    try:
        return await process_omise_webhook(payload)
    except BillingNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    except BillingError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None
