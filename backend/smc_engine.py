"""Deterministic Smart Money Concepts (SMC) engine — pure Python, no LLM.

Input : OHLCV candles with `time` (epoch ms, bar open time), `open`, `high`, `low`, `close`, `volume`.
Output: JSON-serializable structure with exact price levels and candle timestamps so the frontend can
        draw it on @luxalgo/vela at the exact same places every time.

Definitions
-----------
- Swing High/Low : strict pivot using `lookback` candles on both sides.
- BOS            : close breaks the latest confirmed swing in the same direction as the prior trend.
- CHoCH / MSS    : close breaks the latest confirmed swing against the prior trend (first break is CHoCH/MSS).
- FVG            : Bullish when low[i] > high[i-2]; Bearish when high[i] < low[i-2].
                   `time` is the middle candle's open time (the Vela native fairvaluegap anchor).
                   Mitigation status: unmitigated / partial / mitigated (fully filled).
- Order Block    : last opposite-colored candle before a displacement candle.
                   `time` is the OB candle open time (the Vela native orderblock anchor).
- Liquidity Sweep: wick breaks a prior confirmed swing high/low but the candle closes back inside.
                   A level that a candle already closed through is broken and is never swept afterwards.
                   `time` is the sweeping candle open time; `price` is the sweeping wick (high for BSL, low for SSL).
"""
from __future__ import annotations

from typing import Any, Iterable

DEFAULT_SWING_LOOKBACK = 2
DEFAULT_DISPLACEMENT_FACTOR = 1.5
DEFAULT_MAX_DRAWINGS = 12


def _num(value: Any, default: float = 0.0) -> float:
    try:
        n = float(value)
        return n if n == n and abs(n) != float("inf") else default
    except (TypeError, ValueError):
        return default


def _int_time(value: Any) -> int:
    n = _num(value)
    return int(n) if n.is_integer() else int(round(n))


def _normalize_candles(candles: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for c in candles or []:
        if not isinstance(c, dict):
            continue
        if not all(k in c for k in ("time", "open", "high", "low", "close")):
            continue
        out.append({
            "time": _int_time(c["time"]),
            "open": _num(c["open"]),
            "high": _num(c["high"]),
            "low": _num(c["low"]),
            "close": _num(c["close"]),
            "volume": _num(c.get("volume", 0.0)),
        })
    out.sort(key=lambda x: x["time"])
    return out


def find_swings(candles: list[dict[str, Any]], lookback: int = DEFAULT_SWING_LOOKBACK) -> list[dict[str, Any]]:
    """Strict pivot swings confirmed with `lookback` candles on each side."""
    lookback = max(1, int(lookback))
    n = len(candles)
    swings: list[dict[str, Any]] = []
    for i in range(lookback, n - lookback):
        c = candles[i]
        neighbors = candles[i - lookback:i] + candles[i + 1:i + lookback + 1]
        if all(c["high"] > o["high"] for o in neighbors):
            swings.append({
                "type": "high",
                "index": i,
                "time": c["time"],
                "price": c["high"],
                "confirmed_index": i + lookback,
                "confirmed_time": candles[i + lookback]["time"],
            })
        if all(c["low"] < o["low"] for o in neighbors):
            swings.append({
                "type": "low",
                "index": i,
                "time": c["time"],
                "price": c["low"],
                "confirmed_index": i + lookback,
                "confirmed_time": candles[i + lookback]["time"],
            })
    swings.sort(key=lambda s: (s["index"], 0 if s["type"] == "low" else 1))
    return swings


def find_structure_events(
    candles: list[dict[str, Any]],
    swings: list[dict[str, Any]],
    lookback: int = DEFAULT_SWING_LOOKBACK,
) -> tuple[list[dict[str, Any]], str]:
    """BOS / CHoCH (MSS) confirmed by candle close."""
    n = len(candles)
    lookback = max(1, int(lookback))
    highs = [s for s in swings if s["type"] == "high"]
    lows = [s for s in swings if s["type"] == "low"]
    broken: set[tuple[str, int]] = set()
    events: list[dict[str, Any]] = []
    trend = "neutral"

    for i in range(n):
        c = candles[i]
        close = c["close"]
        confirmed_highs = [
            s for s in highs
            if s["confirmed_index"] <= i
            and (("high", s["index"]) not in broken)
            and close > s["price"]
        ]
        confirmed_lows = [
            s for s in lows
            if s["confirmed_index"] <= i
            and (("low", s["index"]) not in broken)
            and close < s["price"]
        ]

        # One structure break per candle, using the most recent broken swing.
        if confirmed_highs:
            target = max(confirmed_highs, key=lambda s: s["index"])
            # Older broken highs are also consumed so stale swings do not create duplicate BOS.
            for s in confirmed_highs:
                broken.add(("high", s["index"]))
            direction = "bullish"
            event_type = "BOS" if trend == "bullish" else "CHoCH"
            events.append({
                "type": event_type,
                "alias": "MSS" if event_type == "CHoCH" else None,
                "direction": direction,
                "index": i,
                "time": c["time"],
                "price": target["price"],
                "close": close,
                "swing_index": target["index"],
                "swing_time": target["time"],
                "swing_price": target["price"],
            })
            trend = direction
        elif confirmed_lows:
            target = max(confirmed_lows, key=lambda s: s["index"])
            for s in confirmed_lows:
                broken.add(("low", s["index"]))
            direction = "bearish"
            event_type = "BOS" if trend == "bearish" else "CHoCH"
            events.append({
                "type": event_type,
                "alias": "MSS" if event_type == "CHoCH" else None,
                "direction": direction,
                "index": i,
                "time": c["time"],
                "price": target["price"],
                "close": close,
                "swing_index": target["index"],
                "swing_time": target["time"],
                "swing_price": target["price"],
            })
            trend = direction

    return events, trend


def find_fvgs(candles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Fair Value Gaps with mitigation status (using candle wicks and closes after formation)."""
    n = len(candles)
    fvgs: list[dict[str, Any]] = []
    for i in range(2, n):
        c0, c1, c2 = candles[i - 2], candles[i - 1], candles[i]
        direction = ""
        top = bottom = 0.0
        if c2["low"] > c0["high"]:
            direction, top, bottom = "bullish", c2["low"], c0["high"]
        elif c2["high"] < c0["low"]:
            direction, top, bottom = "bearish", c0["low"], c2["high"]
        else:
            continue

        size = top - bottom
        if size <= 0:
            continue

        status = "unmitigated"
        mitigated = False
        inverted = False
        mitigation_index: int | None = None
        mitigation_time: int | None = None
        max_fill_percent = 0.0

        for j in range(i + 1, n):
            cj = candles[j]
            if direction == "bullish":
                if cj["low"] <= bottom:
                    status, mitigated = "mitigated", True
                    mitigation_index, mitigation_time = j, cj["time"]
                    max_fill_percent = 100.0
                elif cj["low"] <= top:
                    if not mitigated:
                        mitigation_index, mitigation_time = j, cj["time"]
                    mitigated = True
                    if status == "unmitigated":
                        status = "partial"
                    max_fill_percent = max(max_fill_percent, ((top - cj["low"]) / size) * 100.0)
                if cj["close"] < bottom:
                    inverted = True
            else:
                if cj["high"] >= top:
                    status, mitigated = "mitigated", True
                    mitigation_index, mitigation_time = j, cj["time"]
                    max_fill_percent = 100.0
                elif cj["high"] >= bottom:
                    if not mitigated:
                        mitigation_index, mitigation_time = j, cj["time"]
                    mitigated = True
                    if status == "unmitigated":
                        status = "partial"
                    max_fill_percent = max(max_fill_percent, ((cj["high"] - bottom) / size) * 100.0)
                if cj["close"] > top:
                    inverted = True
            if status == "mitigated" and inverted:
                break

        fvgs.append({
            "direction": direction,
            "time": c1["time"],          # middle candle open time = Vela native FVG anchor
            "candle_index": i - 1,
            "formed_index": i,
            "formed_time": c2["time"],
            "prev_time": c0["time"],
            "top": top,
            "bottom": bottom,
            "mid": (top + bottom) / 2.0,
            "size": size,
            "mitigated": mitigated,
            "mitigation_status": status,
            "mitigation_percent": round(max_fill_percent, 2),
            "mitigation_time": mitigation_time,
            "mitigation_index": mitigation_index,
            "inverted": inverted,
        })
    return fvgs


def _avg_body(candles: list[dict[str, Any]], index: int, window: int = 14) -> float:
    start = max(0, index - window)
    bodies = [abs(c["close"] - c["open"]) for c in candles[start:index]]
    return sum(bodies) / len(bodies) if bodies else 0.0


def find_order_blocks(
    candles: list[dict[str, Any]],
    structure_events: list[dict[str, Any]],
    fvgs: list[dict[str, Any]],
    displacement_factor: float = DEFAULT_DISPLACEMENT_FACTOR,
) -> list[dict[str, Any]]:
    """Last opposite candle before a displacement candle (body expansion / FVG / structure break)."""
    n = len(candles)
    displacement: dict[int, set[str]] = {}

    def add_disp(idx: int, direction: str) -> None:
        if 0 <= idx < n:
            displacement.setdefault(idx, set()).add(direction)

    for i in range(1, n):
        c = candles[i]
        body = abs(c["close"] - c["open"])
        avg = _avg_body(candles, i)
        if body > 0 and avg > 0 and body >= displacement_factor * avg:
            add_disp(i, "bullish" if c["close"] > c["open"] else "bearish")
        elif body > 0 and avg == 0:
            add_disp(i, "bullish" if c["close"] > c["open"] else "bearish")

    for fvg in fvgs:
        add_disp(fvg["formed_index"], fvg["direction"])
    for event in structure_events:
        add_disp(event["index"], event["direction"])

    blocks: list[dict[str, Any]] = []
    seen: set[tuple[int, str]] = set()

    for j in sorted(displacement):
        for direction in sorted(displacement[j]):
            opposite_idx: int | None = None
            for k in range(j - 1, max(-1, j - 16), -1):
                ck = candles[k]
                if direction == "bullish" and ck["close"] < ck["open"]:
                    opposite_idx = k
                    break
                if direction == "bearish" and ck["close"] > ck["open"]:
                    opposite_idx = k
                    break
            if opposite_idx is None or (opposite_idx, direction) in seen:
                continue
            seen.add((opposite_idx, direction))

            ob = candles[opposite_idx]
            top, bottom = ob["high"], ob["low"]
            size = top - bottom
            status = "unmitigated"
            mitigated = False
            max_fill_percent = 0.0
            mitigation_index: int | None = None
            mitigation_time: int | None = None

            for t in range(j + 1, n):
                ct = candles[t]
                if direction == "bullish":
                    if ct["low"] <= bottom:
                        status, mitigated = "mitigated", True
                        mitigation_index, mitigation_time = t, ct["time"]
                        max_fill_percent = 100.0
                        break
                    if ct["low"] <= top:
                        if not mitigated:
                            mitigation_index, mitigation_time = t, ct["time"]
                        mitigated = True
                        if status == "unmitigated":
                            status = "partial"
                        if size > 0:
                            max_fill_percent = max(max_fill_percent, ((top - ct["low"]) / size) * 100.0)
                else:
                    if ct["high"] >= top:
                        status, mitigated = "mitigated", True
                        mitigation_index, mitigation_time = t, ct["time"]
                        max_fill_percent = 100.0
                        break
                    if ct["high"] >= bottom:
                        if not mitigated:
                            mitigation_index, mitigation_time = t, ct["time"]
                        mitigated = True
                        if status == "unmitigated":
                            status = "partial"
                        if size > 0:
                            max_fill_percent = max(max_fill_percent, ((ct["high"] - bottom) / size) * 100.0)

            blocks.append({
                "direction": direction,
                "time": ob["time"],  # OB candle open time = Vela native orderblock anchor
                "candle_index": opposite_idx,
                "displacement_index": j,
                "displacement_time": candles[j]["time"],
                "open": ob["open"],
                "high": ob["high"],
                "low": ob["low"],
                "close": ob["close"],
                "top": top,
                "bottom": bottom,
                "mid": (top + bottom) / 2.0,
                "size": size,
                "mitigated": mitigated,
                "mitigation_status": status,
                "mitigation_percent": round(max_fill_percent, 2),
                "mitigation_time": mitigation_time,
                "mitigation_index": mitigation_index,
            })

    blocks.sort(key=lambda b: (b["candle_index"], b["direction"]))
    return blocks


def find_liquidity_sweeps(
    candles: list[dict[str, Any]],
    swings: list[dict[str, Any]],
    lookback: int = DEFAULT_SWING_LOOKBACK,
) -> list[dict[str, Any]]:
    """Wick beyond a prior confirmed swing then close back inside (BSL / SSL sweep)."""
    n = len(candles)
    lookback = max(1, int(lookback))
    sweeps: list[dict[str, Any]] = []
    for s in swings:
        start = s["confirmed_index"] + 1
        for i in range(start, n):
            c = candles[i]
            # A close through the level is a structure break: its liquidity is gone, so it cannot be swept later.
            if c["close"] > s["price"] if s["type"] == "high" else c["close"] < s["price"]:
                break
            if s["type"] == "high":
                if c["high"] > s["price"] and c["close"] < s["price"]:
                    sweeps.append({
                        "side": "BSL",
                        "direction": "bearish",
                        "index": i,
                        "time": c["time"],
                        "price": c["high"],
                        "close": c["close"],
                        "swing_index": s["index"],
                        "swing_time": s["time"],
                        "swing_price": s["price"],
                        "wick_beyond": c["high"] - s["price"],
                    })
                    break
            else:
                if c["low"] < s["price"] and c["close"] > s["price"]:
                    sweeps.append({
                        "side": "SSL",
                        "direction": "bullish",
                        "index": i,
                        "time": c["time"],
                        "price": c["low"],
                        "close": c["close"],
                        "swing_index": s["index"],
                        "swing_time": s["time"],
                        "swing_price": s["price"],
                        "wick_beyond": s["price"] - c["low"],
                    })
                    break
    sweeps.sort(key=lambda x: (x["index"], x["side"]))
    return sweeps


def build_vela_drawings(
    structure: dict[str, Any],
    mode: str = "smc",
    timeframe: str | None = None,
    max_drawings: int = DEFAULT_MAX_DRAWINGS,
) -> list[dict[str, Any]]:
    """Convert engine output into addZone()-compatible drawings for @luxalgo/vela."""
    tf = str(timeframe or "15")
    show_on = [tf]
    items: list[tuple[int, dict[str, Any]]] = []
    mode = "ict" if str(mode).lower() == "ict" else "smc"

    for event in structure.get("structure", []):
        direction = event.get("direction", "bullish")
        suffix = "Bull" if direction == "bullish" else "Bear"
        if event.get("type") == "CHoCH":
            label = f"MSS {suffix}" if mode == "ict" else f"CHoCH {suffix}"
        else:
            label = f"BOS {suffix}"
        items.append((int(event.get("index", 0)), {
            "type": "hline",
            "label": label[:18],
            "anchors": [{"time": event["time"], "price": event["price"]}],
            "showOn": show_on,
            "meta": {"kind": "structure", "event": event.get("type"), "direction": direction},
        }))

    for fvg in structure.get("fvgs", []):
        direction = fvg.get("direction", "bullish")
        inverted = bool(fvg.get("inverted"))
        if inverted:
            label = "IFVG Bear" if direction == "bullish" else "IFVG Bull"
        else:
            label = "FVG Bull" if direction == "bullish" else "FVG Bear"
        items.append((int(fvg.get("formed_index", 0)), {
            "type": "fairvaluegap",
            "label": label[:18],
            "anchors": [{"time": fvg["time"]}],
            "options": {"extend": "tested" if fvg.get("mitigated") else "always", "inverse": inverted},
            "showOn": show_on,
            "meta": {"kind": "fvg", "direction": direction, "inverted": inverted, "top": fvg.get("top"), "bottom": fvg.get("bottom")},
        }))

    for ob in structure.get("order_blocks", []):
        direction = ob.get("direction", "bullish")
        label = "OB Bull" if direction == "bullish" else "OB Bear"
        items.append((int(ob.get("candle_index", 0)), {
            "type": "orderblock",
            "label": label[:18],
            "anchors": [{"time": ob["time"]}],
            "options": {"extend": "tested" if ob.get("mitigated") else "always", "range": "wick"},
            "showOn": show_on,
            "meta": {"kind": "order_block", "direction": direction, "top": ob.get("top"), "bottom": ob.get("bottom")},
        }))

    for sweep in structure.get("liquidity_sweeps", []):
        label = "BSL Sweep" if sweep.get("side") == "BSL" else "SSL Sweep"
        items.append((int(sweep.get("index", 0)), {
            "type": "liquidity",
            "label": label[:18],
            "anchors": [{"time": sweep["time"], "price": sweep["price"]}],
            "options": {"extend": "swept"},
            "showOn": show_on,
            "meta": {"kind": "liquidity_sweep", "side": sweep.get("side"), "swing_price": sweep.get("swing_price")},
        }))

    # Keep the newest drawings when there are too many, preserving chronological order.
    items.sort(key=lambda pair: pair[0])
    if max_drawings > 0 and len(items) > max_drawings:
        items = items[-max_drawings:]
    return [d for _, d in items]


def analyze(
    candles: Iterable[dict[str, Any]],
    lookback: int = DEFAULT_SWING_LOOKBACK,
    displacement_factor: float = DEFAULT_DISPLACEMENT_FACTOR,
    mode: str = "smc",
    timeframe: str | None = None,
    max_drawings: int = DEFAULT_MAX_DRAWINGS,
) -> dict[str, Any]:
    """Run the full deterministic SMC analysis and return JSON-serializable structure."""
    data = _normalize_candles(candles)
    lookback = max(1, int(lookback or DEFAULT_SWING_LOOKBACK))
    if not data:
        return {
            "engine": "nextbrain-smc",
            "version": "1.0",
            "candle_count": 0,
            "lookback": lookback,
            "last_candle_timestamp": None,
            "bias": "neutral",
            "swings": [],
            "structure": [],
            "fvgs": [],
            "order_blocks": [],
            "liquidity_sweeps": [],
            "summary": {
                "swing_highs": 0, "swing_lows": 0, "bos": 0, "choch": 0,
                "fvg_bull": 0, "fvg_bear": 0, "order_blocks": 0, "liquidity_sweeps": 0,
            },
            "drawings": [],
        }

    swings = find_swings(data, lookback)
    events, trend = find_structure_events(data, swings, lookback)
    fvgs = find_fvgs(data)
    order_blocks = find_order_blocks(data, events, fvgs, displacement_factor)
    sweeps = find_liquidity_sweeps(data, swings, lookback)

    result: dict[str, Any] = {
        "engine": "nextbrain-smc",
        "version": "1.0",
        "candle_count": len(data),
        "lookback": lookback,
        "displacement_factor": displacement_factor,
        "last_candle_timestamp": int(data[-1]["time"]),
        "last_close": data[-1]["close"],
        "bias": trend,
        "swings": swings,
        "structure": events,
        "fvgs": fvgs,
        "order_blocks": order_blocks,
        "liquidity_sweeps": sweeps,
        "summary": {
            "swing_highs": sum(1 for s in swings if s["type"] == "high"),
            "swing_lows": sum(1 for s in swings if s["type"] == "low"),
            "bos": sum(1 for e in events if e["type"] == "BOS"),
            "choch": sum(1 for e in events if e["type"] == "CHoCH"),
            "fvg_bull": sum(1 for f in fvgs if f["direction"] == "bullish"),
            "fvg_bear": sum(1 for f in fvgs if f["direction"] == "bearish"),
            "order_blocks": len(order_blocks),
            "liquidity_sweeps": len(sweeps),
        },
    }
    result["drawings"] = build_vela_drawings(result, mode=mode, timeframe=timeframe, max_drawings=max_drawings)
    return result


def analyze_with_metadata(
    candles: Iterable[dict[str, Any]],
    *,
    symbol: str,
    timeframe: str,
    mode: str = "smc",
    lookback: int = DEFAULT_SWING_LOOKBACK,
    displacement_factor: float = DEFAULT_DISPLACEMENT_FACTOR,
    max_drawings: int = DEFAULT_MAX_DRAWINGS,
) -> dict[str, Any]:
    """Convenience wrapper adding symbol/timeframe/mode metadata + exact cache key fields."""
    result = analyze(
        candles,
        lookback=lookback,
        displacement_factor=displacement_factor,
        mode=mode,
        timeframe=timeframe,
        max_drawings=max_drawings,
    )
    result.update({
        "symbol": symbol,
        "timeframe": str(timeframe),
        "mode": "ict" if str(mode).lower() == "ict" else "smc",
    })
    last_ts = result.get("last_candle_timestamp")
    result["cache_key"] = f"{symbol}_{timeframe}_{last_ts}_{result['mode']}"
    return result
