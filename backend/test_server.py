"""Tests with a fake MetaTrader5 module (no terminal needed):  python -m unittest -v test_server"""
import asyncio, os, sys, tempfile, time, types, unittest
from pathlib import Path

OFFSET_H = 3  # fake broker runs at UTC+3
NOW = int(time.time())

fake = types.ModuleType("MetaTrader5")
for n in ["M1", "M15", "H1", "D1", "W1", "MN1"]:
    setattr(fake, "TIMEFRAME_" + n, n)
fake.initialize = lambda **k: True
fake.shutdown = lambda: None
fake.last_error = lambda: (0, "ok")
fake.terminal_info = lambda: types.SimpleNamespace(name="Fake", connected=True)
fake.symbol_info = lambda s: types.SimpleNamespace(visible=True) if s.endswith("m") else None
fake.symbols_get = lambda: [types.SimpleNamespace(name=n, description="", visible=v) for n, v in WATCH]
fake.symbol_select = lambda s, v: True
WATCH = [("EURUSDm", True), ("BTCUSDm", True), ("XAUUSDm", True), ("US100.cash", True), ("XAUUSD.long", True), ("US500m", False)]
PRICE = {}  # symbol -> fake bid
fake.symbol_info_tick = lambda s: types.SimpleNamespace(time=NOW + OFFSET_H * 3600, bid=PRICE.get(s, 0.0))


def _rates(n, end):
    return [dict(time=end - (n - 1 - i) * 900, open=1, high=2, low=0.5, close=1.5, tick_volume=10) for i in range(n)]


_srv_now = NOW + OFFSET_H * 3600
fake.copy_rates_from_pos = lambda s, tf, p, n: _rates(n, _srv_now - _srv_now % 900)
fake.copy_rates_from = lambda s, tf, d, n: _rates(n, int(d.timestamp()))
fake.copy_rates_range = lambda s, tf, a, b: _rates(3, int(b.timestamp()))


def deal(ticket, symbol, typ, entry, reason, price, profit=0.0, t=None):
    t = t or (_srv_now - 3600)  # server-clock seconds
    return types.SimpleNamespace(ticket=ticket, symbol=symbol, type=typ, entry=entry, reason=reason, price=price,
                                 volume=0.1, profit=profit, commission=-0.5, swap=0.0, fee=0.0,
                                 magic=777, comment="bot", time=t, time_msc=t * 1000 + 250)


DEALS = [
    deal(1, "EURUSDm", 0, 0, 3, 1.085),                  # entry buy
    deal(2, "EURUSDm", 1, 1, 5, 1.090, profit=50.0),     # exit via TP
    deal(3, "EURUSDm", 1, 1, 4, 1.080, profit=-20.0),    # exit via SL
    deal(4, "EURUSDm", 1, 1, 0, 1.082, profit=5.0),      # manual close
    deal(5, "EURUSDm", 2, 0, 0, 0.0),                    # balance row -> ignored
    deal(6, "XAUUSDm", 1, 0, 3, 2000.0),                 # other symbol -> ignored
]
fake.history_deals_get = lambda a, b: DEALS
sys.modules["MetaTrader5"] = fake

_tmp = tempfile.mkdtemp()
os.environ["SIGNALS_FILE"] = str(Path(_tmp) / "signals.json")
os.environ["ALERTS_FILE"] = str(Path(_tmp) / "alerts.json")
os.environ.pop("TELEGRAM_BOT_TOKEN", None)
os.environ.pop("TELEGRAM_CHAT_ID", None)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import dotenv  # noqa: E402
dotenv.load_dotenv = lambda *a, **k: False  # never the real backend/.env: its Telegram token would send messages

from fastapi.testclient import TestClient  # noqa: E402
import alerts, marks, server  # noqa: E402

server.ALERT_POLL_SECONDS = 3600  # tests drive the evaluator by hand


class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cm = TestClient(server.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))  # as from this computer
        cls.c = cls.cm.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.cm.__exit__(None, None, None)

    def setUp(self):
        marks.SIGNALS_FILE.unlink(missing_ok=True)
        os.environ.pop("DEMO_MARKS", None)

    def test_history_time_is_utc(self):
        r = self.c.get("/api/history", params={"symbol": "USTECm", "timeframe": "15", "limit": 3}).json()
        self.assertLess(abs(NOW * 1000 - r[-1]["time"]), 900_000)

    def test_symbols_are_the_brokers_own_usual_first(self):
        got = [s["ticker"] for s in self.c.get("/api/symbols").json()]
        self.assertEqual(got, ["XAUUSDm", "US100.cash", "EURUSDm", "BTCUSDm", "XAUUSD.long"])
        self.assertTrue(self.c.get("/api/health").json()["clock_known"])

    def test_symbols_fall_back_when_the_terminal_says_nothing(self):
        real, fake.symbols_get = fake.symbols_get, lambda: None
        try:
            self.assertEqual(self.c.get("/api/symbols").json()[0]["ticker"], "USTECm")
        finally:
            fake.symbols_get = real

    def test_other_websites_cannot_read_the_bridge(self):
        ask = lambda origin: self.c.get("/api/marks", params={"symbol": "EURUSDm"}, headers={"Origin": origin})
        ok = ask("http://localhost:5173")
        self.assertEqual((ok.status_code, ok.headers.get("access-control-allow-origin")), (200, "http://localhost:5173"))
        for evil in ("https://evil.example", "http://localhost.evil.example"):
            refused = ask(evil)
            self.assertEqual(refused.status_code, 403)  # refused before anything is read: no trade history in the body
            self.assertNotIn("entry_buy", refused.text)

    def test_starts_without_the_terminal_and_connects_later(self):
        up = {"now": False}
        real = fake.initialize, fake.terminal_info, server.RECONNECT_SECONDS
        def start(**k):
            if len(calls) >= 2: up["now"] = True
            calls.append(1)
            return up["now"]
        calls = []
        fake.initialize = start
        fake.terminal_info = lambda: types.SimpleNamespace(name="Fake", connected=True) if up["now"] else None
        server.RECONNECT_SECONDS = 0.02
        try:
            with TestClient(server.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000)) as c:  # as from this computer
                self.assertFalse(c.get("/api/health").json()["connected"])
                for _ in range(100):
                    if c.get("/api/health").json()["connected"]: break
                    time.sleep(0.02)
                self.assertTrue(c.get("/api/health").json()["connected"])
        finally:
            fake.initialize, fake.terminal_info, server.RECONNECT_SECONDS = real

    def test_alerts_stay_off_when_the_guard_is_set(self):
        started = []
        real = server._alerts_loop
        async def loop():
            started.append(1)
        server._alerts_loop = loop
        old = os.environ.get("MT5_BRIDGE_DISABLE_ALERTS")
        try:
            os.environ["MT5_BRIDGE_DISABLE_ALERTS"] = "1"
            with TestClient(server.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000)):
                time.sleep(0.05)
            self.assertEqual(started, [])
            self.assertTrue(server.alerts_disabled())
            os.environ.pop("MT5_BRIDGE_DISABLE_ALERTS")
            with TestClient(server.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000)):
                time.sleep(0.05)
            self.assertEqual(started, [1])
        finally:
            server._alerts_loop = real
            if old is None: os.environ.pop("MT5_BRIDGE_DISABLE_ALERTS", None)
            else: os.environ["MT5_BRIDGE_DISABLE_ALERTS"] = old

    def test_trade_marks(self):
        m = self.c.get("/api/marks", params={"symbol": "EURUSDm", "timeframe": "15"}).json()
        self.assertEqual([x["type"] for x in m], ["entry_buy", "exit_tp", "exit_sl", "exit_manual"])
        self.assertEqual([x["label"] for x in m], ["B", "TP", "SL", "X"])
        self.assertEqual(m[0]["id"], "deal_1")
        # time converted server-clock -> UTC ms (and sub-second time_msc preserved)
        self.assertEqual(m[0]["time"], (_srv_now - 3600 - OFFSET_H * 3600) * 1000 + 250)
        self.assertIn("-20.50", m[2]["title"])  # profit + commission
        self.assertTrue(all(x["group"] == "trades" for x in m))

    def test_other_symbol_isolated(self):
        m = self.c.get("/api/marks", params={"symbol": "XAUUSDm", "timeframe": "15"}).json()
        self.assertEqual([x["type"] for x in m], ["entry_sell"])

    def test_bad_inputs(self):
        self.assertEqual(self.c.get("/api/marks", params={"symbol": "X", "timeframe": "7x"}).status_code, 400)

    def test_missing_signals_file_is_empty(self):
        self.assertEqual(marks.get_signal_marks("USTECm", "15"), [])

    def test_post_and_read_signals(self):
        p = {"symbol": "USTECm", "side": "BSL", "time": NOW, "price": 21000.5, "note": "PDH sweep", "id": "a1"}
        r = self.c.post("/api/marks/signals", json=p)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["saved"][0]["time"], NOW * 1000)  # seconds normalised to ms
        self.c.post("/api/marks/signals", json=[{**p, "price": 21001.0}, {**p, "id": "a2", "side": "ssl", "time": NOW * 1000}])
        m = self.c.get("/api/marks", params={"symbol": "ustecm", "timeframe": "60"}).json()
        self.assertEqual([x["type"] for x in m], ["sweep_bsl", "sweep_ssl"])  # a1 replaced, not duplicated
        self.assertIn("21001", m[0]["title"])
        self.assertEqual(self.c.get("/api/marks", params={"symbol": "US500m", "timeframe": "60"}).json(), [])

    def test_post_validation(self):
        self.assertEqual(self.c.post("/api/marks/signals", json={"symbol": "A", "side": "x", "time": 1}).status_code, 422)
        self.assertEqual(self.c.post("/api/marks/signals", json={"symbol": "A", "side": "bsl", "time": "nope"}).status_code, 422)

    def test_corrupt_signals_file(self):
        marks.SIGNALS_FILE.write_text("{not json")
        self.assertEqual(marks.get_signal_marks("USTECm", "15"), [])

    def test_demo_marks(self):
        os.environ["DEMO_MARKS"] = "1"
        m = self.c.get("/api/marks", params={"symbol": "USTECm", "timeframe": "15"}).json()
        self.assertEqual({x["type"] for x in m}, {"sweep_bsl", "sweep_ssl", "entry_buy", "exit_tp", "entry_sell", "exit_sl"})
        last_bar = self.c.get("/api/history", params={"symbol": "USTECm", "timeframe": "15", "limit": 1}).json()[-1]["time"]
        self.assertTrue(all(x["time"] <= last_bar for x in m))  # anchored to real bars, not "now"


class AlertTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cm = TestClient(server.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))  # as from this computer
        cls.c = cls.cm.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.cm.__exit__(None, None, None)

    def setUp(self):
        alerts.ALERTS_FILE.unlink(missing_ok=True)
        alerts._prev.clear()
        PRICE.clear()

    def tick(self, symbol, price):
        PRICE[symbol] = price
        return asyncio.run(server._check_alerts_once())

    def mk(self, **kw):
        r = self.c.post("/api/alerts", json={"symbol": "XAUUSDm", "condition": "crosses_above", "price": 2000, **kw})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def test_missing_and_corrupt_file(self):
        self.assertEqual(self.c.get("/api/alerts").json(), [])
        alerts.ALERTS_FILE.write_text("{broken")
        self.assertEqual(self.c.get("/api/alerts").json(), [])
        self.mk()  # recovers by rewriting
        self.assertEqual(len(self.c.get("/api/alerts").json()), 1)

    def test_crud(self):
        a = self.mk(note="NY OR low")
        self.assertTrue(a["id"].startswith("alert_"))
        self.assertEqual((a["status"], a["note"], a["triggered_at"]), ("active", "NY OR low", None))
        self.mk(symbol="EURUSDm", price=1.1)
        self.assertEqual(len(self.c.get("/api/alerts").json()), 2)
        self.assertEqual(len(self.c.get("/api/alerts", params={"symbol": "EURUSDm"}).json()), 1)
        r = self.c.patch(f"/api/alerts/{a['id']}", json={"price": 2010, "status": "disabled", "note": "x"}).json()
        self.assertEqual((r["price"], r["status"], r["note"]), (2010, "disabled", "x"))
        self.assertEqual(self.c.delete(f"/api/alerts/{a['id']}").status_code, 200)
        self.assertEqual(self.c.delete(f"/api/alerts/{a['id']}").status_code, 404)
        self.assertEqual(self.c.patch("/api/alerts/nope", json={"note": "x"}).status_code, 404)

    def test_validation(self):
        post = lambda j: self.c.post("/api/alerts", json=j).status_code
        self.assertEqual(post({"symbol": "A", "condition": "bad", "price": 1}), 422)
        self.assertEqual(post({"symbol": "A", "condition": "crosses_above"}), 422)
        self.assertEqual(post({"symbol": "A", "condition": "enters_zone", "zone_low": 5, "zone_high": 1}), 422)
        self.assertEqual(post({"symbol": "A", "condition": "enters_zone", "zone_low": 1}), 422)

    def test_crosses_above(self):
        a = self.mk()
        self.assertEqual(self.tick("XAUUSDm", 1990), [])      # baseline
        self.assertEqual(self.tick("XAUUSDm", 1999.9), [])
        fired = self.tick("XAUUSDm", 2000.5)
        self.assertEqual([f["id"] for f in fired], [a["id"]])
        got = self.c.get("/api/alerts").json()[0]
        self.assertEqual(got["status"], "triggered")
        self.assertIsNotNone(got["triggered_at"])
        self.assertEqual(self.tick("XAUUSDm", 1990), [])      # triggered alerts do not refire
        self.assertEqual(self.tick("XAUUSDm", 2100), [])

    def test_already_beyond_does_not_fire(self):
        self.mk()
        self.assertEqual(self.tick("XAUUSDm", 2050), [])
        self.assertEqual(self.tick("XAUUSDm", 2060), [])

    def test_crosses_below(self):
        self.mk(condition="crosses_below", price=1.1, symbol="EURUSDm")
        self.assertEqual(self.tick("EURUSDm", 1.12), [])
        self.assertEqual(self.tick("EURUSDm", 1.11), [])
        self.assertEqual(len(self.tick("EURUSDm", 1.0999)), 1)

    def test_enters_zone(self):
        a = self.mk(condition="enters_zone", price=None, zone_low=21000, zone_high=21010, symbol="USTECm")
        self.assertNotIn("price", a)
        self.assertEqual(self.tick("USTECm", 21050), [])
        self.assertEqual(self.tick("USTECm", 21011), [])
        self.assertEqual(len(self.tick("USTECm", 21005)), 1)

    def test_disabled_and_reset(self):
        a = self.mk()
        self.c.patch(f"/api/alerts/{a['id']}", json={"status": "disabled"})
        self.tick("XAUUSDm", 1990)
        self.assertEqual(self.tick("XAUUSDm", 2010), [])
        self.assertEqual(alerts.active_symbols(), set())
        r = self.c.patch(f"/api/alerts/{a['id']}", json={"status": "active"}).json()  # reset
        self.assertEqual((r["status"], r["triggered_at"]), ("active", None))
        self.tick("XAUUSDm", 1990)
        self.assertEqual(len(self.tick("XAUUSDm", 2010)), 1)

    def test_drawing_fields(self):
        a = self.mk(drawing_id="dw-3", drawing_type="fibretracement:0.618")
        self.assertEqual((a["drawing_id"], a["drawing_type"]), ("dw-3", "fibretracement:0.618"))
        got = self.c.get("/api/alerts").json()[0]
        self.assertEqual(got["drawing_id"], "dw-3")
        b = self.mk(symbol="EURUSDm", price=1.1)  # optional: absent -> null
        self.assertIsNone(b["drawing_id"])
        r = self.c.patch(f"/api/alerts/{b['id']}", json={"drawing_id": "dw-9", "drawing_type": "hline"}).json()
        self.assertEqual((r["drawing_id"], r["drawing_type"]), ("dw-9", "hline"))

    def test_only_active_symbols_polled(self):
        self.mk(symbol="EURUSDm", price=1.1)
        self.assertEqual(alerts.active_symbols(), {"EURUSDm"})

    def test_no_telegram_env_is_silent(self):
        self.assertFalse(alerts.send_telegram("hi"))
        self.mk()
        self.tick("XAUUSDm", 1990)
        self.assertEqual(len(self.tick("XAUUSDm", 2010)), 1)  # fired + no crash without token

    def test_trigger_with_ws_client_connected(self):
        a = self.mk()
        with self.c.websocket_connect("ws://127.0.0.1:8000/ws/alerts"):
            self.tick("XAUUSDm", 1990)
            self.tick("XAUUSDm", 2010)
            # broadcast runs on the app loop (not this one); just verify nothing crashes
            self.assertEqual(self.c.get("/api/alerts").json()[0]["status"], "triggered")
        self.assertEqual(a["status"], "active")


if __name__ == "__main__":
    unittest.main()
