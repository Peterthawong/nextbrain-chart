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


def sweeps_after_swing_high(*later):
    """Swing high at 110, confirmed by two lower candles, followed by `later` as (open, high, low, close)."""
    rows = [(100, 102, 99, 101), (101, 105, 100, 104), (104, 110, 103, 106), (106, 107, 102, 103), (103, 104, 101, 102), *later]
    up = [bar(i, *row) for i, row in enumerate(rows)]
    down = [bar(i, 200 - o, 200 - l, 200 - h, 200 - c) for i, (o, h, l, c) in enumerate(rows)]
    found = []
    for candles, level in ((up, 110), (down, 90)):
        sweeps = smc_engine.find_liquidity_sweeps(candles, smc_engine.find_swings(candles))
        found.append([(s["side"], s["index"]) for s in sweeps if s["swing_price"] == level])
    return found


def test_wick_through_a_swing_that_closes_back_inside_is_a_sweep():
    assert sweeps_after_swing_high((102, 112, 101, 108)) == [[("BSL", 5)], [("SSL", 5)]]


def test_level_already_broken_by_a_close_is_not_swept_later():
    assert sweeps_after_swing_high((102, 116, 101, 115), (115, 118, 105, 106)) == [[], []]


def test_sweep_before_the_close_through_still_counts():
    assert sweeps_after_swing_high((102, 112, 101, 108), (108, 116, 107, 115)) == [[("BSL", 5)], [("SSL", 5)]]


def test_empty_request_is_rejected(client):
    assert client.post("/api/smc/analyze", json={"candles": []}).status_code == 400
