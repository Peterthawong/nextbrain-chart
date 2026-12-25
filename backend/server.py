"""FastAPI bridge between a local MetaTrader 5 terminal and the Vela frontend.

Must run on Windows (the MetaTrader5 package talks to the terminal via IPC).
    uvicorn server:app --host 127.0.0.1 --port 8000      (or start-mt5.bat, which also starts the page)
It only reads: there is no endpoint that sends an order.
"""
import asyncio
import logging
import os
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import MetaTrader5 as mt5
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, field_validator

load_dotenv(Path(__file__).resolve().parent / ".env")  # before config, which reads the environment once

import alerts
import config
import marks

log = logging.getLogger("mt5-bridge")
logging.basicConfig(level=logging.INFO)

# The MetaTrader5 module is not thread-safe: every call goes through this lock,
# and blocking calls run in worker threads so the event loop stays free.
MT5_LOCK = threading.Lock()
RECONNECT_SECONDS = 5


def alerts_disabled() -> bool:
    """MT5_BRIDGE_DISABLE_ALERTS=1 (start-mt5.bat sets it): no alert is checked and no Telegram message is sent.
    Read each time, so a value already in the environment wins over backend/.env (load_dotenv never overrides it)."""
    return os.environ.get("MT5_BRIDGE_DISABLE_ALERTS", "").strip().lower() in ("1", "true", "yes")
_offset_s: float | None = None  # broker server-time offset from UTC, seconds


def _initialize() -> None:
    kwargs = {}
    if config.MT5_PATH:
        kwargs["path"] = config.MT5_PATH
    if config.MT5_LOGIN:
        kwargs.update(login=config.MT5_LOGIN, password=config.MT5_PASSWORD, server=config.MT5_SERVER)
    with MT5_LOCK:
        if not mt5.initialize(**kwargs):
            raise RuntimeError(f"MT5 initialize failed: {mt5.last_error()}")
    log.info("MT5 connected: %s", mt5.terminal_info().name if mt5.terminal_info() else "?")


def _connected() -> bool:
    with MT5_LOCK:
        return mt5.terminal_info() is not None


async def _keep_connected() -> None:
    """Connect again when the terminal was closed, restarted, or opened after this bridge."""
    while True:
        await asyncio.sleep(RECONNECT_SECONDS)
        try:
            if not await asyncio.to_thread(_connected):
                await asyncio.to_thread(_initialize)
        except Exception as e:
            log.warning("waiting for MT5: %s", e)


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        await asyncio.to_thread(_initialize)
    except RuntimeError as e:  # keep serving: the page shows what is wrong, and _keep_connected tries again
        log.warning("%s - open MT5 and log in; trying again every %ss", e, RECONNECT_SECONDS)
    tasks = [asyncio.create_task(_keep_connected())]
    if alerts_disabled():
        log.warning("MT5_BRIDGE_DISABLE_ALERTS is set: alerts are not checked and no Telegram message is sent")
    else:
        tasks.append(asyncio.create_task(_alerts_loop()))
    yield
    for task in tasks:
        task.cancel()
    with MT5_LOCK:
        mt5.shutdown()


app = FastAPI(title="Vela MT5 Bridge", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=list(config.BRIDGE_ORIGINS), allow_methods=["*"], allow_headers=["*"])


LOOPBACK_CLIENTS = {"127.0.0.1", "::1", "localhost"}


def _host_allowed(host: bytes | None, hosts) -> bool:
    """Host is "name" or "name:port"; the loopback names may come with any port, the others exactly as listed."""
    if not host:
        return False
    value = host.decode("latin-1").strip().lower()
    name = value.rsplit(":", 1)[0] if not value.endswith("]") and value.count(":") == 1 else value
    if value.startswith("[") and "]:" in value:
        name = value[: value.index("]") + 1]
    return value in hosts or name in config._LOOPBACK_HOSTS


class OnlyOurSite:
    """Only the owner's computer, and on it only our site, may use the bridge.

    - Another device on the network: refused, unless MT5_ALLOW_LAN is set.
    - A Host other than this computer's names: refused (421). That stops DNS rebinding, where a page's own name now
      points here and it reads /api/... as its own, with no Origin.
    - A foreign Origin: refused (403), by HTTP and WebSocket. CORS alone only hides an answer: a form post still
      arrives, and WebSockets have no CORS at all. The 403 carries CORS headers so our notice can say why.
    - No Origin (the address bar, curl, the bot on this computer) goes on.
    Chrome's private-network preflight from our site gets a yes.
    """

    def __init__(self, app, origins, hosts, allow_lan=False):
        self.app = app
        self.origins = set(origins)
        self.hosts = set(hosts)
        self.allow_lan = allow_lan

    async def _refuse(self, scope, send, status, detail, origin=None):
        if scope["type"] == "websocket":
            return await send({"type": "websocket.close", "code": 1008})
        body = ('{"detail":"%s"}' % detail).encode()
        headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
        if origin is not None:  # nothing to read but the refusal itself
            headers += [(b"access-control-allow-origin", origin), (b"vary", b"Origin")]
        await send({"type": "http.response.start", "status": status, "headers": headers})
        await send({"type": "http.response.body", "body": body})

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        client = (scope.get("client") or ("", 0))[0]
        if not self.allow_lan and client not in LOOPBACK_CLIENTS:
            return await self._refuse(scope, send, 403, "only this computer")
        headers = dict(scope.get("headers") or [])
        if not _host_allowed(headers.get(b"host"), self.hosts):
            return await self._refuse(scope, send, 421, "host not allowed")
        origin = headers.get(b"origin")
        if origin is not None and origin.decode("latin-1") not in self.origins:
            return await self._refuse(scope, send, 403, "origin not allowed", origin)
        if scope["type"] == "http" and scope["method"] == "OPTIONS" and headers.get(b"access-control-request-private-network") == b"true":
            async def send_with_permission(message):
                if message["type"] == "http.response.start":
                    message = {**message, "headers": [*message.get("headers", []), (b"access-control-allow-private-network", b"true")]}
                await send(message)
            # Answered here, so it works the same with an older Starlette, which knows nothing of it.
            rest = [(k, v) for k, v in scope["headers"] if k != b"access-control-request-private-network"]
            return await self.app({**scope, "headers": rest}, receive, send_with_permission)
        return await self.app(scope, receive, send)


app.add_middleware(OnlyOurSite, origins=config.BRIDGE_ORIGINS, hosts=config.BRIDGE_HOSTS, allow_lan=config.BRIDGE_ALLOW_LAN)  # added last: it runs first


# ---------------------------------------------------------------- helpers
def _tf(timeframe: str):
    try:
        key = config.normalize_timeframe(timeframe)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return getattr(mt5, config.TIMEFRAMES[key][0])


def _server_offset(symbol: str) -> float:
    """Seconds to subtract from MT5 timestamps to get real UTC. Call with MT5_LOCK held."""
    global _offset_s
    if config.SERVER_UTC_OFFSET_HOURS is not None:
        return config.SERVER_UTC_OFFSET_HOURS * 3600
    if _offset_s is not None:
        return _offset_s
    tick = mt5.symbol_info_tick(symbol)
    if tick and tick.time:
        raw = tick.time - time.time()
        if abs(raw) < 15 * 3600:  # a fresh tick; a stale (weekend) one would be off by days
            _offset_s = round(raw / 900) * 900  # offsets are multiples of 15 min
            log.info("Detected server UTC offset: %+.2fh", _offset_s / 3600)
            return _offset_s
    log.warning("Cannot detect server UTC offset (market closed?) - assuming 0. "
                "Set MT5_SERVER_UTC_OFFSET_HOURS (see README).")
    return 0.0


def _ensure_symbol(symbol: str) -> None:
    info = mt5.symbol_info(symbol)
    if info is None:
        raise HTTPException(404, f"Unknown symbol {symbol!r}")
    if not info.visible and not mt5.symbol_select(symbol, True):
        raise HTTPException(404, f"Cannot select symbol {symbol!r}")


def _bars(rates, offset: float) -> list[dict]:
    return [
        {
            "time": int((float(r["time"]) - offset) * 1000),  # bar OPEN time, UTC epoch ms
            "open": float(r["open"]), "high": float(r["high"]),
            "low": float(r["low"]), "close": float(r["close"]),
            "volume": float(r["tick_volume"]),
        }
        for r in rates
    ]


def _fetch(symbol: str, timeframe: str, limit: int, from_ms: int | None, to_ms: int | None) -> list[dict]:
    tf = _tf(timeframe)
    limit = max(1, min(limit, config.MAX_HISTORY_BARS))
    with MT5_LOCK:
        _ensure_symbol(symbol)
        off = _server_offset(symbol)

        def to_dt(ms: int) -> datetime:  # MT5 wants naive "server time" treated as UTC
            return datetime.fromtimestamp(ms / 1000 + off, tz=timezone.utc)

        if from_ms is not None and to_ms is not None:
            rates = mt5.copy_rates_range(symbol, tf, to_dt(from_ms), to_dt(to_ms))
        elif to_ms is not None:
            rates = mt5.copy_rates_from(symbol, tf, to_dt(to_ms), limit)
        elif from_ms is not None:
            rates = mt5.copy_rates_range(symbol, tf, to_dt(from_ms), to_dt(int(time.time() * 1000)))
        else:
            rates = mt5.copy_rates_from_pos(symbol, tf, 0, limit)
        if rates is None:
            raise HTTPException(502, f"MT5 error: {mt5.last_error()}")
        bars = _bars(rates, off)
    return bars[-limit:] if len(bars) > limit else bars


def _latest(symbol: str, timeframe: str) -> list[dict]:
    """The last two bars (previous + forming) so a rollover is never missed."""
    tf = _tf(timeframe)
    with MT5_LOCK:
        off = _server_offset(symbol)
        rates = mt5.copy_rates_from_pos(symbol, tf, 0, 2)
        return _bars(rates, off) if rates is not None else []


# ---------------------------------------------------------------- REST
@app.get("/api/health")
async def health():
    def check():
        with MT5_LOCK:
            ti = mt5.terminal_info()
            return {
                "connected": bool(ti and ti.connected), "name": ti.name if ti else None,
                # False while the market is closed and no offset was set: candle times may be hours off
                "clock_known": config.SERVER_UTC_OFFSET_HOURS is not None or _offset_s is not None,
            }
    return await asyncio.to_thread(check)


@app.get("/api/symbols")
async def symbols():
    """What is in the terminal's Market Watch, named as this broker names it, the usual markets first."""
    def read():
        with MT5_LOCK:
            watched = [s for s in (mt5.symbols_get() or []) if s.visible]
            rows = [{"ticker": s.name, "description": s.description or s.name} for s in watched]
            ranked = config.usual_first(rows)
            if ranked:
                _server_offset(ranked[0]["ticker"])  # learn the broker's clock early, for /api/health
            return ranked
    return await asyncio.to_thread(read) or config.DEFAULT_SYMBOLS


@app.get("/api/history")
async def history(
    symbol: str,
    timeframe: str = "60",
    limit: int = Query(1000, ge=1, le=config.MAX_HISTORY_BARS),
    from_ms: int | None = Query(None, alias="from"),
    to_ms: int | None = Query(None, alias="to"),
):
    """Candles sorted ascending, `time` = bar open in UTC epoch milliseconds."""
    return await asyncio.to_thread(_fetch, symbol, timeframe, limit, from_ms, to_ms)


# ---------------------------------------------------------------- WebSocket
@app.websocket("/ws/stream/{symbol}/{timeframe}")
async def stream(ws: WebSocket, symbol: str, timeframe: str):
    await ws.accept()
    try:
        _tf(timeframe)
    except HTTPException as e:
        await ws.close(code=1008, reason=str(e.detail))
        return
    last: dict[int, tuple] = {}
    try:
        while True:
            try:
                bars = await asyncio.to_thread(_latest, symbol, timeframe)
            except Exception as e:  # transient MT5 error: report once, keep going
                log.warning("stream %s/%s: %s", symbol, timeframe, e)
                bars = []
            for b in bars:  # ascending: previous bar first, then the forming one
                sig = (b["open"], b["high"], b["low"], b["close"], b["volume"])
                if last.get(b["time"]) != sig:
                    last[b["time"]] = sig
                    await ws.send_json(b)
            if len(last) > 4:
                for k in sorted(last)[:-2]:
                    del last[k]
            await asyncio.sleep(config.STREAM_POLL_SECONDS)
    except (WebSocketDisconnect, RuntimeError):
        pass


# ---------------------------------------------------------------- Marks
class SignalIn(BaseModel):
    symbol: str
    side: str  # "bsl" (high swept) | "ssl" (low swept)
    time: int | float | str  # epoch s / epoch ms / ISO-8601
    id: str | None = None
    price: float | None = None
    timeframe: str | None = None
    source: str | None = None
    note: str | None = None

    @field_validator("side")
    @classmethod
    def _side(cls, v: str) -> str:
        v = v.lower()
        if v not in ("bsl", "ssl"):
            raise ValueError("side must be 'bsl' or 'ssl'")
        return v

    @field_validator("time")
    @classmethod
    def _time(cls, v):
        marks._to_ms(v)  # raises ValueError -> 422
        return v


def _marks(symbol: str, timeframe: str, days: int) -> list[dict]:
    _tf(timeframe)  # validate
    anchor = None
    if marks.demo_enabled():
        try:
            last = _latest(symbol, timeframe)
            anchor = last[-1]["time"] if last else None
        except Exception:
            anchor = None
    out = marks.get_mt5_trade_marks(symbol, days, lock=MT5_LOCK, offset_fn=_server_offset)
    out += marks.get_signal_marks(symbol, timeframe, anchor_ms=anchor)
    return sorted(out, key=lambda m: m["time"])


@app.get("/api/marks")
async def get_marks(symbol: str, timeframe: str = "60", days: int = Query(7, ge=1, le=90)):
    """Bot trades (MT5 deal history) + liquidity-sweep signals, `time` in UTC epoch ms."""
    return await asyncio.to_thread(_marks, symbol, timeframe, days)


@app.post("/api/marks/signals")
async def post_signals(payload: SignalIn | list[SignalIn]):
    """Bot pushes one or many sweep signals; upserted by `id` into backend/signals.json."""
    items = payload if isinstance(payload, list) else [payload]
    saved = await asyncio.to_thread(marks.save_signals, [i.model_dump(exclude_none=True) for i in items])
    return {"saved": saved}


# ---------------------------------------------------------------- Alerts
ALERT_POLL_SECONDS = 1.0
_alert_clients: set[WebSocket] = set()


class AlertIn(BaseModel):
    symbol: str
    condition: str
    price: float | None = None
    zone_low: float | None = None
    zone_high: float | None = None
    note: str | None = None
    drawing_id: str | None = None
    drawing_type: str | None = None  # e.g. hline, hray, box, fibretracement:0.618


class AlertPatch(BaseModel):
    symbol: str | None = None
    condition: str | None = None
    price: float | None = None
    zone_low: float | None = None
    zone_high: float | None = None
    note: str | None = None
    drawing_id: str | None = None
    drawing_type: str | None = None
    status: str | None = None


def _prices(symbols: set[str]) -> dict[str, float]:
    out: dict[str, float] = {}
    with MT5_LOCK:  # same single MT5 lock as the rest of the bridge
        for s in symbols:
            tick = mt5.symbol_info_tick(s)
            if tick is not None:
                px = float(getattr(tick, "bid", 0) or getattr(tick, "last", 0) or 0)
                if px > 0:
                    out[s] = px
    return out


async def _broadcast(event: dict) -> None:
    for ws in list(_alert_clients):
        try:
            await ws.send_json(event)
        except Exception:
            _alert_clients.discard(ws)


async def _check_alerts_once() -> list[dict]:
    syms = await asyncio.to_thread(alerts.active_symbols)
    if not syms:
        return []
    prices = await asyncio.to_thread(_prices, syms)
    fired = await asyncio.to_thread(alerts.evaluate, prices)
    for a in fired:
        await _broadcast({"type": "alert_triggered", "alert": a, "message": alerts.describe(a)})
        if not alerts_disabled():
            asyncio.create_task(asyncio.to_thread(alerts.send_telegram, "\U0001F514 " + alerts.describe(a)))
    return fired


async def _alerts_loop() -> None:
    while True:
        try:
            await _check_alerts_once()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.warning("alerts loop: %s", e)
        await asyncio.sleep(ALERT_POLL_SECONDS)


@app.get("/api/alerts")
async def get_alerts(symbol: str | None = None):
    return await asyncio.to_thread(alerts.list_alerts, symbol)


@app.post("/api/alerts")
async def create_alert(body: AlertIn):
    try:
        return await asyncio.to_thread(alerts.create, body.model_dump())
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.patch("/api/alerts/{alert_id}")
async def patch_alert(alert_id: str, body: AlertPatch):
    try:
        res = await asyncio.to_thread(alerts.update, alert_id, body.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(422, str(e))
    if res is None:
        raise HTTPException(404, "alert not found")
    return res


@app.delete("/api/alerts/{alert_id}")
async def delete_alert(alert_id: str):
    if not await asyncio.to_thread(alerts.delete, alert_id):
        raise HTTPException(404, "alert not found")
    return {"deleted": alert_id}


@app.websocket("/ws/alerts")
async def ws_alerts(ws: WebSocket):
    await ws.accept()
    _alert_clients.add(ws)
    try:
        while True:
            await ws.receive_text()  # keep-alive; client messages are ignored
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        _alert_clients.discard(ws)
