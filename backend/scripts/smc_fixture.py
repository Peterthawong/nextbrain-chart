"""Write the answers of the Python SMC engine that the browser copy (frontend/src/smcEngine.js) must match.

    python backend/scripts/smc_fixture.py          # writes frontend/test/fixtures/smc.json

Run it after every change to backend/smc_engine.py. backend/tests/test_smc_fixture.py fails until you do.
"""
from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from backend import smc_engine  # noqa: E402

FIXTURE = ROOT / "frontend" / "test" / "fixtures" / "smc.json"
KEEP = ("candle_count", "lookback", "last_candle_timestamp", "last_close", "bias", "swings", "structure",
        "fvgs", "order_blocks", "liquidity_sweeps", "summary", "drawings")


def walk(seed: int, count: int, start: float, step: float, digits: int) -> list[dict]:
    """A random market. Few digits give many equal prices, where `<` and `<=` differ."""
    rnd = random.Random(seed)
    price, out = start, []
    for i in range(count):
        open_ = price if rnd.random() < 0.8 else price + rnd.gauss(0, step)
        close = open_ + rnd.gauss(0, step) * (4 if rnd.random() < 0.08 else 1)
        high = max(open_, close) + abs(rnd.gauss(0, step / 2))
        low = min(open_, close) - abs(rnd.gauss(0, step / 2))
        o, h, l, c = (round(x, digits) for x in (open_, high, low, close))
        out.append({"time": 1_700_000_000_000 + i * 900_000, "open": o, "high": h, "low": l, "close": c, "volume": 1.0})
        price = close
    return out


def build() -> list[dict]:
    markets = [walk(1, 150, 3650, 6, 1), walk(2, 150, 30500, 40, 2), walk(3, 120, 100, 1.5, 0),
               walk(4, 120, 1.08, 0.001, 4), walk(5, 60, 50, 1, 0), walk(6, 4, 100, 1, 1)]
    markets.append([{**c, "open": 10.0, "high": 10.0, "low": 10.0, "close": 10.0} for c in walk(7, 20, 10, 1, 1)])
    cases = []
    for i, candles in enumerate(markets):
        mode = "ict" if i % 2 else "smc"
        result = smc_engine.analyze(candles, mode=mode, timeframe="15")
        rows = [[c[k] for k in ("time", "open", "high", "low", "close", "volume")] for c in candles]
        cases.append({"mode": mode, "candles": rows, "expected": {k: result[k] for k in KEEP}})
    return cases


def text() -> str:
    return "[\n" + ",\n".join(json.dumps(case, separators=(",", ":")) for case in build()) + "\n]\n"


if __name__ == "__main__":
    FIXTURE.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE.write_text(text(), encoding="utf-8")
    print(f"Wrote {FIXTURE.relative_to(ROOT)}")
