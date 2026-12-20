"""Refuse oversized request bodies before they are parsed or held in memory."""
from __future__ import annotations

from starlette.responses import JSONResponse

MAX_BODY_BYTES = 1_000_000
MAX_WEBHOOK_BYTES = 256_000
WEBHOOK_PREFIX = "/api/webhooks/"


class BodySizeLimitMiddleware:
    """Counts the bytes actually received, so a missing or false Content-Length does not help."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in {"GET", "HEAD", "OPTIONS"}:
            await self.app(scope, receive, send)
            return

        limit = MAX_WEBHOOK_BYTES if scope["path"].startswith(WEBHOOK_PREFIX) else MAX_BODY_BYTES
        declared = dict(scope["headers"]).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            await self._refuse(scope, receive, send)
            return

        chunks, size, more = [], 0, True
        while more:
            message = await receive()
            if message["type"] != "http.request":  # the client went away
                return
            chunk = message.get("body", b"")
            size += len(chunk)
            if size > limit:
                await self._refuse(scope, receive, send)
                return
            chunks.append(chunk)
            more = message.get("more_body", False)

        body = b"".join(chunks)
        delivered = False

        async def replay():
            nonlocal delivered
            if delivered:
                return await receive()
            delivered = True
            return {"type": "http.request", "body": body, "more_body": False}

        await self.app(scope, replay, send)

    @staticmethod
    async def _refuse(scope, receive, send):
        response = JSONResponse({"detail": "ข้อมูลที่ส่งมามีขนาดใหญ่เกินไป"}, status_code=413)
        await response(scope, receive, send)
