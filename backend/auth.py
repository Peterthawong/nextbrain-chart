"""Sign-in with Google, and the sessions that follow from it.

The browser goes to Google and comes back with a one-time code. It sends us that code together with the
PKCE verifier and nonce it kept to itself, so a code planted or stolen by someone else is useless.
We exchange the code with Google and give the browser a random session token.

Only a session says who is asking. A user id is for display and support, and grants nothing.

    GET  /api/auth/config   POST /api/auth/google   POST /api/auth/logout   GET /api/me
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import time
import uuid
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

try:  # imported as package (repo root) or top-level module (cd backend)
    from . import db, limits
except ImportError:  # pragma: no cover
    import db
    import limits

log = logging.getLogger("nextbrain-auth")

GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_ISSUERS = {"https://accounts.google.com", "accounts.google.com"}
GOOGLE_TIMEOUT_SECONDS = 15.0
CLOCK_SKEW_SECONDS = 60
SESSION_SECONDS = 30 * 24 * 3600

router = APIRouter()


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def google_config() -> dict[str, str] | None:
    """None until all three values are set: sign-in is then switched off."""
    cfg = {
        "client_id": _env("GOOGLE_CLIENT_ID"),
        "client_secret": _env("GOOGLE_CLIENT_SECRET"),
        "redirect_uri": _env("GOOGLE_REDIRECT_URI"),
    }
    return cfg if all(cfg.values()) else None


def admin_user_ids() -> set[str]:
    """ADMIN_USER_IDS: comma-separated ids of accounts that have signed in (usr_...)."""
    return {part.strip() for part in _env("ADMIN_USER_IDS").split(",") if part.strip()}


# --- Users and sessions in the database ---

def _hash(token: str) -> str:
    """The database keeps only this, so reading it does not let anyone sign in. 256 random bits need no salt."""
    return hashlib.sha256(token.encode()).hexdigest()


def sign_in(google_sub: str, email: str) -> tuple[str, float]:
    """Find or create the account of this Google user and start a session: (token, expiry)."""
    now = time.time()
    token = secrets.token_urlsafe(32)
    with db.connect() as conn:
        # google_sub never changes or gets reused. An email address can do both.
        user_id = conn.execute(
            """
            INSERT INTO users (id, google_sub, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (google_sub) DO UPDATE SET email = excluded.email, last_login_at = excluded.last_login_at
            RETURNING id
            """,
            (f"usr_{uuid.uuid4().hex}", google_sub, email, now, now),
        ).fetchone()["id"]
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (_hash(token), user_id, now, now + SESSION_SECONDS),
        )
    return token, now + SESSION_SECONDS


def find_user(token: str) -> dict[str, Any] | None:
    with db.connect() as conn:
        row = conn.execute(
            """
            SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id
            WHERE sessions.token_hash = ? AND sessions.expires_at > ?
            """,
            (_hash(token), time.time()),
        ).fetchone()
    return {"id": row["id"], "email": row["email"], "is_admin": row["id"] in admin_user_ids()} if row else None


def sign_out(token: str) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash(token),))


# --- Who is asking ---

def _unauthorized(code: str, message: str) -> HTTPException:
    return HTTPException(status_code=401, detail={"code": code, "message": message},
                         headers={"WWW-Authenticate": "Bearer"})


def _bearer(request: Request) -> str | None:
    """None when no token was sent. A malformed header is not the same thing, and becomes an unknown token."""
    header = request.headers.get("authorization")
    if header is None:
        return None
    scheme, _, token = header.partition(" ")
    return token.strip() if scheme.lower() == "bearer" else ""


async def optional_user(request: Request) -> dict[str, Any] | None:
    """The signed-in user, or None for a visitor. A token that no longer works is refused, so that
    a customer never silently falls back to the free quota."""
    token = _bearer(request)
    if token is None:
        return None
    user = await db.run(find_user, token)
    if user is None:
        raise _unauthorized("session_expired", "การเข้าสู่ระบบหมดอายุแล้ว กรุณาเข้าสู่ระบบอีกครั้ง")
    return user


async def require_user(user: dict[str, Any] | None = Depends(optional_user)) -> dict[str, Any]:
    if user is None:
        raise _unauthorized("login_required", "กรุณาเข้าสู่ระบบก่อน")
    return user


# --- Google ---

class GoogleSignIn(BaseModel):
    code: str = Field(min_length=1, max_length=2048)
    code_verifier: str = Field(pattern=r"^[A-Za-z0-9._~-]{43,128}$")
    nonce: str = Field(pattern=r"^[A-Za-z0-9_-]{22,128}$")


async def _google_token(form: dict[str, str]) -> tuple[int, Any]:
    """Status and JSON body of Google's answer."""
    async with httpx.AsyncClient(timeout=GOOGLE_TIMEOUT_SECONDS) as client:
        res = await client.post(GOOGLE_TOKEN_URL, data=form, headers={"Accept": "application/json"})
    try:
        return res.status_code, res.json()
    except ValueError:
        return res.status_code, None


def _claims(id_token: Any, *, client_id: str, nonce: str) -> dict[str, Any] | None:
    """The claims of an id_token, or None unless it is for this app, this sign-in and a verified address.

    It must come straight from Google's token endpoint over TLS, which is what proves who issued it
    (OpenID Connect Core 3.1.3.7). Do not use this for a token that arrives any other way.
    """
    try:
        part = id_token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
        valid = (
            claims["iss"] in GOOGLE_ISSUERS
            and claims["aud"] == client_id
            and float(claims["exp"]) > time.time() - CLOCK_SKEW_SECONDS
            and hmac.compare_digest(str(claims["nonce"]).encode(), nonce.encode())
            and claims["email_verified"] is True
            and isinstance(claims["sub"], str) and claims["sub"]
            and isinstance(claims["email"], str) and claims["email"]
        )
    except (AttributeError, IndexError, KeyError, TypeError, ValueError):
        return None
    return claims if valid else None


@router.get("/api/auth/config")
async def auth_config() -> dict[str, Any]:
    cfg = google_config()
    return {"google": {"client_id": cfg["client_id"], "redirect_uri": cfg["redirect_uri"]} if cfg else None}


@router.post("/api/auth/google", dependencies=[limits.by_address(limits.SIGN_IN)])
async def google_sign_in(body: GoogleSignIn) -> dict[str, Any]:
    cfg = google_config()
    if cfg is None:
        raise HTTPException(status_code=503, detail="ยังไม่เปิดให้เข้าสู่ระบบ")
    try:
        status, payload = await _google_token({
            **cfg, "grant_type": "authorization_code", "code": body.code, "code_verifier": body.code_verifier,
        })
    except httpx.HTTPError as exc:
        log.warning("Google sign-in: network error (%s)", type(exc).__name__)
        raise HTTPException(status_code=502, detail="ติดต่อ Google ไม่ได้ กรุณาลองใหม่อีกครั้ง") from None
    payload = payload if isinstance(payload, dict) else {}
    if status != 200:
        # invalid_grant is an old or reused code. Anything else means our configuration is wrong.
        error = str(payload.get("error") or "")[:40]
        log.log(logging.WARNING if error == "invalid_grant" else logging.ERROR,
                "Google sign-in refused: HTTP %s %s", status, error)
        raise HTTPException(status_code=400 if error == "invalid_grant" else 502,
                            detail="เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง")
    claims = _claims(payload.get("id_token"), client_id=cfg["client_id"], nonce=body.nonce)
    if claims is None:
        log.warning("Google sign-in: id_token was not accepted")
        raise HTTPException(status_code=400, detail="เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง")
    token, expires_at = await db.run(sign_in, claims["sub"], claims["email"][:320])
    return {"token": token, "expires_at": expires_at, "user": await db.run(find_user, token)}


@router.get("/api/me")
async def me(user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    return user


@router.post("/api/auth/logout")
async def logout(request: Request) -> dict[str, Any]:
    token = _bearer(request)
    if token:
        await db.run(sign_out, token)
    return {"ok": True}
