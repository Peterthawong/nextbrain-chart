"""The MT5 bridge (server.py) runs on the owner's own computer. Only our site may read it from a browser:
any other page the owner has open must get nothing, neither prices nor trades, by HTTP or WebSocket."""
import importlib
import os
import sys
import tempfile
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

SITE = "https://chart.nextbrainth.com"
DEV = "http://localhost:5173"
EVIL = "https://evil.example"


def _fake_mt5():
    fake = types.ModuleType("MetaTrader5")
    for n in ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", "MN1"]:
        setattr(fake, "TIMEFRAME_" + n, n)
    fake.initialize = lambda **k: True
    fake.shutdown = lambda: None
    fake.last_error = lambda: (0, "ok")
    fake.terminal_info = lambda: types.SimpleNamespace(name="Fake", connected=True)
    fake.symbol_info = lambda s: types.SimpleNamespace(visible=True)
    fake.symbol_select = lambda s, v: True
    fake.symbol_info_tick = lambda s: None
    fake.history_deals_get = lambda a, b: []
    return fake


def _load_server(monkeypatch, origins=None):
    monkeypatch.setitem(sys.modules, "MetaTrader5", sys.modules.get("MetaTrader5") or _fake_mt5())
    tmp = Path(tempfile.mkdtemp())
    monkeypatch.setenv("SIGNALS_FILE", str(tmp / "signals.json"))
    monkeypatch.setenv("ALERTS_FILE", str(tmp / "alerts.json"))
    if origins is None:
        monkeypatch.delenv("MT5_ALLOWED_ORIGINS", raising=False)
    else:
        monkeypatch.setenv("MT5_ALLOWED_ORIGINS", origins)
    import config
    importlib.reload(config)
    for name in ("alerts", "marks", "server"):
        if name in sys.modules:
            importlib.reload(sys.modules[name])
    import server
    return server


@pytest.fixture
def bridge(monkeypatch):
    return TestClient(_load_server(monkeypatch).app)


def test_our_site_reads_the_bridge(bridge):
    r = bridge.get("/api/health", headers={"Origin": SITE})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == SITE


def test_the_dev_server_reads_the_bridge(bridge):
    r = bridge.get("/api/health", headers={"Origin": DEV})
    assert r.headers["access-control-allow-origin"] == DEV


def test_another_site_gets_nothing(bridge):
    for path in ("/api/health", "/api/history?symbol=XAUUSDm&timeframe=15", "/api/marks?symbol=XAUUSDm"):
        r = bridge.get(path, headers={"Origin": EVIL})
        assert r.status_code == 403, path
        assert "access-control-allow-origin" not in r.headers
        assert "connected" not in r.text


def test_a_page_opened_from_a_file_gets_nothing(bridge):
    assert bridge.get("/api/health", headers={"Origin": "null"}).status_code == 403


def test_another_site_cannot_add_or_delete_alerts(bridge):
    # A form or text/plain post needs no preflight, so the browser sends it: the bridge itself must refuse it.
    body = '{"symbol":"XAUUSDm","condition":"crosses_above","price":1}'
    r = bridge.post("/api/alerts", content=body, headers={"Origin": EVIL, "Content-Type": "text/plain"})
    assert r.status_code == 403
    assert bridge.get("/api/alerts").json() == []
    assert bridge.delete("/api/alerts/x", headers={"Origin": EVIL}).status_code == 403


def test_opening_the_address_in_the_browser_still_works(bridge):
    # Typing http://127.0.0.1:8000/api/health in the address bar sends no Origin.
    r = bridge.get("/api/health")
    assert r.status_code == 200
    assert r.json()["connected"] is True


def test_chrome_may_reach_the_bridge_on_this_computer_from_our_site(bridge):
    r = bridge.options("/api/history", headers={
        "Origin": SITE,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Private-Network": "true",
    })
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == SITE
    assert r.headers["access-control-allow-private-network"] == "true"


def test_chrome_may_not_reach_it_from_another_site(bridge):
    r = bridge.options("/api/history", headers={
        "Origin": EVIL,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Private-Network": "true",
    })
    assert r.status_code == 403
    assert "access-control-allow-private-network" not in r.headers


@pytest.mark.parametrize("path", ["/ws/alerts", "/ws/stream/XAUUSDm/15"])
def test_another_site_cannot_open_a_live_stream(bridge, path):
    # Browsers do not apply CORS to WebSockets: the bridge must check the Origin itself.
    try:
        with bridge.websocket_connect(path, headers={"Origin": EVIL}):
            opened = True  # leave at once: an open stream would never end
    except WebSocketDisconnect as refused:
        opened = False
        assert refused.code == 1008
    assert not opened


def test_our_site_opens_the_alerts_stream(bridge):
    with bridge.websocket_connect("/ws/alerts", headers={"Origin": SITE}) as ws:
        ws.send_text("ping")  # accepted: no disconnect


def test_the_owner_can_name_the_allowed_sites(monkeypatch):
    client = TestClient(_load_server(monkeypatch, origins="https://mine.example, http://localhost:4173").app)
    assert client.get("/api/health", headers={"Origin": "https://mine.example"}).status_code == 200
    assert client.get("/api/health", headers={"Origin": SITE}).status_code == 403
