"""The MT5 bridge (server.py) runs on the owner's own computer. Only our site may read it from a browser:
any other page the owner has open must get nothing, neither prices nor trades, by HTTP or WebSocket."""
import importlib
import sys
import types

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
    fake.copy_rates_from_pos = lambda *a: None  # a stream that was let in sends nothing and ends with the test
    return fake


def _load_server(monkeypatch, tmp_path, origins=None, hosts=None, lan=None):
    monkeypatch.setitem(sys.modules, "MetaTrader5", sys.modules.get("MetaTrader5") or _fake_mt5())
    monkeypatch.setenv("SIGNALS_FILE", str(tmp_path / "signals.json"))
    monkeypatch.setenv("ALERTS_FILE", str(tmp_path / "alerts.json"))
    for name, value in (("MT5_ALLOWED_ORIGINS", origins), ("MT5_ALLOWED_HOSTS", hosts), ("MT5_ALLOW_LAN", lan)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    import config
    importlib.reload(config)
    for name in ("alerts", "marks", "server"):
        if name in sys.modules:
            importlib.reload(sys.modules[name])
    import server
    return server


HERE = "http://127.0.0.1:8000"
WS = "ws://127.0.0.1:8000"


def _client(server, host=HERE, ip="127.0.0.1"):
    """A request as the browser on this computer sends it: from 127.0.0.1, to the address 127.0.0.1:8000."""
    return TestClient(server.app, base_url=host, client=(ip, 50000))


@pytest.fixture
def bridge(monkeypatch, tmp_path):
    return _client(_load_server(monkeypatch, tmp_path))


def test_our_site_reads_the_bridge(bridge):
    r = bridge.get("/api/health", headers={"Origin": SITE})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == SITE


@pytest.mark.parametrize("dev", [DEV, "http://127.0.0.1:5173", "http://[::1]:5173", "http://localhost:4173"])
def test_the_dev_server_reads_the_bridge(bridge, dev):
    r = bridge.get("/api/health", headers={"Origin": dev})
    assert r.headers["access-control-allow-origin"] == dev


def test_another_site_gets_nothing(bridge):
    for path in ("/api/health", "/api/history?symbol=XAUUSDm&timeframe=15", "/api/marks?symbol=XAUUSDm"):
        r = bridge.get(path, headers={"Origin": EVIL})
        assert r.status_code == 403, path
        assert "connected" not in r.text and "time" not in r.text


def test_a_refused_site_can_read_that_it_was_refused(bridge):
    # Without this the browser hides the 403, and the owner is told to start a bridge that is running.
    r = bridge.get("/api/health", headers={"Origin": EVIL})
    assert r.headers["access-control-allow-origin"] == EVIL
    assert "origin" in r.headers["vary"].lower()
    assert r.json() == {"detail": "origin not allowed"}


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
        with bridge.websocket_connect(WS + path, headers={"Origin": EVIL}):
            opened = True  # leave at once: an open stream would never end
    except WebSocketDisconnect as refused:
        opened = False
        assert refused.code == 1008
    assert not opened


def test_our_site_opens_the_alerts_stream(bridge):
    with bridge.websocket_connect(WS + "/ws/alerts", headers={"Origin": SITE}) as ws:
        ws.send_text("ping")  # accepted: no disconnect


def test_the_owner_can_name_the_allowed_sites(monkeypatch, tmp_path):
    client = _client(_load_server(monkeypatch, tmp_path, origins="https://mine.example, http://localhost:4173"))
    assert client.get("/api/health", headers={"Origin": "https://mine.example"}).status_code == 200
    assert client.get("/api/health", headers={"Origin": SITE}).status_code == 403


def test_a_page_whose_name_was_pointed_at_this_computer_gets_nothing(bridge):
    # DNS rebinding: rebind.evil now resolves to 127.0.0.1, so its page reads /api/... as its own, with no Origin.
    for path in ("/api/health", "/api/marks?symbol=XAUUSDm&days=90", "/api/alerts"):
        r = bridge.get(path, headers={"Host": "rebind.evil:8000"})
        assert r.status_code == 421, path
        assert "connected" not in r.text


def test_a_rebound_page_cannot_open_a_live_stream(bridge):
    try:
        with bridge.websocket_connect(WS + "/ws/alerts", headers={"Host": "rebind.evil:8000"}):
            opened = True
    except WebSocketDisconnect:
        opened = False
    assert not opened


@pytest.mark.parametrize("host", ["127.0.0.1:8000", "localhost:8000", "[::1]:8000", "localhost"])
def test_this_computer_by_any_of_its_names(bridge, host):
    assert bridge.get("/api/health", headers={"Host": host}).status_code == 200


def test_another_device_on_the_network_gets_nothing(monkeypatch, tmp_path):
    # Started with --host 0.0.0.0 and let through the firewall: a phone or laptop on the same Wi-Fi.
    lan = _client(_load_server(monkeypatch, tmp_path), ip="192.168.1.50")
    assert lan.get("/api/marks?symbol=XAUUSDm").status_code == 403
    assert lan.post("/api/marks/signals", json={"id": "x", "symbol": "XAUUSDm", "time": 1, "price": 1}).status_code == 403


def test_the_owner_can_open_it_to_the_network_and_name_its_address(monkeypatch, tmp_path):
    # WSL2 without mirrored networking reaches Windows by its IP; the Vite proxy then sends Host = that IP.
    server = _load_server(monkeypatch, tmp_path, hosts="172.20.0.1:8000", lan="1")
    wsl = _client(server, host="http://172.20.0.1:8000", ip="172.20.5.5")
    assert wsl.get("/api/health").status_code == 200
    assert _client(server, host="http://other.example:8000").get("/api/health").status_code == 421
