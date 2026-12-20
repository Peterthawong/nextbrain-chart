"""Baseline for the deterministic engine. Definitions are pinned here so a change is always deliberate."""
import smc_engine


def bar(i, open_, high, low, close):
    return {"time": i * 60_000, "open": open_, "high": high, "low": low, "close": close, "volume": 1}


def test_same_candles_give_the_same_result(candles):
    assert smc_engine.analyze(candles) == smc_engine.analyze([dict(c) for c in candles])


def test_result_has_every_field_the_chart_uses(candles):
    result = smc_engine.analyze_with_metadata(candles, symbol="X", timeframe="15")
    assert result["candle_count"] == 300
    assert result["last_candle_timestamp"] == candles[-1]["time"]
    assert result["bias"] in {"bullish", "bearish", "neutral"}
    for key in ("swings", "structure", "fvgs", "order_blocks", "liquidity_sweeps", "drawings"):
        assert result[key], key


def test_bullish_gap_between_first_and_third_candle():
    gap, = smc_engine.find_fvgs([bar(1, 9, 10, 8, 9.5), bar(2, 10, 14, 10, 14), bar(3, 14, 15, 12, 14)])
    assert (gap["direction"], gap["bottom"], gap["top"], gap["time"]) == ("bullish", 10, 12, 120_000)


def test_bearish_gap_is_the_mirror_image():
    gap, = smc_engine.find_fvgs([bar(1, 14, 15, 12, 14), bar(2, 14, 14, 10, 10), bar(3, 9.5, 10, 8, 9)])
    assert (gap["direction"], gap["bottom"], gap["top"]) == ("bearish", 10, 12)


def test_swing_high_needs_two_lower_candles_on_each_side():
    highs = [1, 2, 5, 2, 1]
    swings = smc_engine.find_swings([bar(i, 0.5, h, 0.1 * (i + 1), 0.5) for i, h in enumerate(highs)])
    assert [(s["type"], s["price"]) for s in swings] == [("high", 5)]


def test_empty_request_is_rejected(client):
    assert client.post("/api/smc/analyze", json={"candles": []}).status_code == 400
