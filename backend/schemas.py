"""Request shapes for the analysis endpoints.

Everything that can reach the AI prompt is a number, a timestamp, one of a fixed set of words,
or a short symbol/timeframe name without spaces (see main._build_explain_user_content).
Unknown fields (such as `drawings`, which the browser sends back) are dropped.
"""
from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_CANDLES = 1000
MAX_ITEMS = 2000  # upper bound per list; 1,000 candles produce fewer

Symbol = Annotated[str, Field(pattern=r"^[\w.:/#+&!@^$=\-]{1,40}$")]
Timeframe = Annotated[str, Field(pattern=r"^[A-Za-z0-9]{1,8}$")]
Price = Annotated[float, Field(gt=0, le=1e12, allow_inf_nan=False)]
TimeMs = Annotated[int, Field(ge=0, le=10**14)]
Count = Annotated[int, Field(ge=0, le=10_000)]
Percent = Annotated[float, Field(ge=0, le=100, allow_inf_nan=False)]
Direction = Literal["bullish", "bearish"]
Mode = Literal["smc", "ict"]


class Candle(BaseModel):
    time: float = Field(ge=0, le=1e14, allow_inf_nan=False)
    open: Price
    high: Price
    low: Price
    close: Price
    volume: float = Field(default=0.0, ge=0, le=1e18, allow_inf_nan=False)

    @model_validator(mode="after")
    def _ordered(self):
        if self.high < self.low:
            raise ValueError("high must not be below low")
        return self


Candles = Annotated[list[Candle], Field(max_length=MAX_CANDLES)]


class Swing(BaseModel):
    type: Literal["high", "low"]
    time: TimeMs
    price: Price
    confirmed_time: TimeMs | None = None


class StructureEvent(BaseModel):
    type: Literal["BOS", "CHoCH"]
    alias: Literal["MSS"] | None = None
    direction: Direction
    time: TimeMs
    price: Price
    close: Price | None = None
    swing_time: TimeMs | None = None
    swing_price: Price | None = None


class Zone(BaseModel):
    direction: Direction
    time: TimeMs
    top: Price
    bottom: Price
    mid: Price | None = None
    mitigated: bool = False
    mitigation_status: Literal["unmitigated", "partial", "mitigated"] = "unmitigated"
    mitigation_percent: Percent = 0.0
    mitigation_time: TimeMs | None = None

    @model_validator(mode="after")
    def _ordered(self):
        if self.top < self.bottom:
            raise ValueError("top must not be below bottom")
        return self


class FairValueGap(Zone):
    inverted: bool = False


class OrderBlock(Zone):
    displacement_time: TimeMs | None = None


class Sweep(BaseModel):
    side: Literal["BSL", "SSL"]
    direction: Direction
    time: TimeMs
    price: Price
    close: Price | None = None
    swing_price: Price | None = None
    swing_time: TimeMs | None = None


class Summary(BaseModel):
    swing_highs: Count = 0
    swing_lows: Count = 0
    bos: Count = 0
    choch: Count = 0
    fvg_bull: Count = 0
    fvg_bear: Count = 0
    order_blocks: Count = 0
    liquidity_sweeps: Count = 0


class Structure(BaseModel):
    """The part of smc_engine's output that an explanation is based on."""

    candle_count: int | None = Field(default=None, ge=0, le=MAX_CANDLES)
    lookback: int | None = Field(default=None, ge=1, le=20)
    last_candle_timestamp: TimeMs | None = None
    last_close: Price | None = None
    bias: Literal["bullish", "bearish", "neutral"] = "neutral"
    summary: Summary = Field(default_factory=Summary)
    swings: list[Swing] = Field(default_factory=list, max_length=MAX_ITEMS)
    structure: list[StructureEvent] = Field(default_factory=list, max_length=MAX_ITEMS)
    fvgs: list[FairValueGap] = Field(default_factory=list, max_length=MAX_ITEMS)
    order_blocks: list[OrderBlock] = Field(default_factory=list, max_length=MAX_ITEMS)
    liquidity_sweeps: list[Sweep] = Field(default_factory=list, max_length=MAX_ITEMS)


class SmcAnalyzeRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    symbol: Symbol = "unknown"
    timeframe: Timeframe = "15"
    mode: Mode = "smc"
    lookback: int = 2
    displacement_factor: float = 1.5
    max_drawings: int = 12
    candles: Candles = Field(default_factory=list)


class AnalyzeRequest(BaseModel):
    """AI explanation request: the engine's result, or candles to compute it from."""

    symbol: Symbol
    timeframe: Timeframe
    mode: Mode = "smc"
    structure: Structure | None = None
    last_candle_timestamp: TimeMs | None = None
    candles: Candles = Field(default_factory=list)
    client_id: str | None = Field(default=None, max_length=128)
    prompt: str = Field(default="", max_length=1000)

    @field_validator("structure", mode="before")
    @classmethod
    def _empty_means_missing(cls, value: Any) -> Any:
        return None if value == {} else value
