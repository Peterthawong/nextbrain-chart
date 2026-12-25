"""Static configuration: default symbols and Vela <-> MT5 timeframe mapping."""
import os

# Symbols shown in the dashboard / symbol search. Suffix "m" = broker's Standard-cent/Exness-style naming.
DEFAULT_SYMBOLS = [
    {"ticker": "USTECm", "description": "US Tech 100 (Nasdaq)", "type": "index"},
    {"ticker": "US500m", "description": "US S&P 500", "type": "index"},
    {"ticker": "XAUUSDm", "description": "Gold vs US Dollar", "type": "commodity"},
    {"ticker": "EURUSDm", "description": "Euro vs US Dollar", "type": "forex"},
]

# How brokers name the usual markets; what follows the name (XAUUSDm, XAUUSD.r) is the broker's own suffix.
USUAL_MARKETS = [
    ("XAUUSD", "GOLD"),
    ("USTEC", "US100", "NAS100", "USTECH", "NDX100"),
    ("US500", "SPX500", "SP500"),
    ("EURUSD",),
]


def usual_first(rows: list[dict]) -> list[dict]:
    """One symbol for each usual market (the shortest name wins), then the rest as the broker lists them."""
    first: list[dict] = []
    for names in USUAL_MARKETS:
        for name in names:
            hits = [r for r in rows if r["ticker"].upper().startswith(name) and r not in first]
            if hits:
                first.append(min(hits, key=lambda r: len(r["ticker"])))
                break
    return first + [r for r in rows if r not in first]


# Canonical Vela timeframe -> (MT5 constant name, seconds per bar)
TIMEFRAMES = {
    "1": ("TIMEFRAME_M1", 60),
    "2": ("TIMEFRAME_M2", 120),
    "3": ("TIMEFRAME_M3", 180),
    "4": ("TIMEFRAME_M4", 240),
    "5": ("TIMEFRAME_M5", 300),
    "6": ("TIMEFRAME_M6", 360),
    "10": ("TIMEFRAME_M10", 600),
    "12": ("TIMEFRAME_M12", 720),
    "15": ("TIMEFRAME_M15", 900),
    "20": ("TIMEFRAME_M20", 1200),
    "30": ("TIMEFRAME_M30", 1800),
    "60": ("TIMEFRAME_H1", 3600),
    "120": ("TIMEFRAME_H2", 7200),
    "180": ("TIMEFRAME_H3", 10800),
    "240": ("TIMEFRAME_H4", 14400),
    "360": ("TIMEFRAME_H6", 21600),
    "480": ("TIMEFRAME_H8", 28800),
    "720": ("TIMEFRAME_H12", 43200),
    "1D": ("TIMEFRAME_D1", 86400),
    "1W": ("TIMEFRAME_W1", 604800),
    "1M": ("TIMEFRAME_MN1", 2592000),
}

# Spellings Vela or a user may send -> canonical key above.
_ALIASES = {"D": "1D", "W": "1W", "M": "1M", "MN": "1M", "MN1": "1M", "D1": "1D", "W1": "1W"}
_UNIT_MINUTES = {"M": 1, "H": 60}


def normalize_timeframe(tf: str) -> str:
    """'60' / '1h' / '4H' / 'H4' / 'D' / '1D' ... -> canonical key, or raise ValueError."""
    raw = tf.strip()
    if raw in TIMEFRAMES:
        return raw
    up = raw.upper()
    if up in TIMEFRAMES:
        return up
    if up in _ALIASES:
        return _ALIASES[up]
    # '4H', '15M' (number first) or 'H4', 'M15' (MT5 style)
    num, unit = "", ""
    if up[:-1].isdigit() and up[-1] in _UNIT_MINUTES:
        num, unit = up[:-1], up[-1]
    elif up[1:].isdigit() and up[0] in _UNIT_MINUTES:
        num, unit = up[1:], up[0]
    if num:
        # NB: a bare 'M' means minutes only when a number is attached; '1M' is month (handled above).
        key = str(int(num) * _UNIT_MINUTES[unit])
        if key in TIMEFRAMES:
            return key
    raise ValueError(f"Unsupported timeframe: {tf!r}")


# MT5 server time is a broker-local clock stored as if it were UTC. Set this to force the offset
# (hours, e.g. 2 or 3); leave unset to auto-detect from a live tick.
SERVER_UTC_OFFSET_HOURS = (
    float(os.environ["MT5_SERVER_UTC_OFFSET_HOURS"]) if os.environ.get("MT5_SERVER_UTC_OFFSET_HOURS") else None
)

# Optional terminal path / login (usually unnecessary if the MT5 terminal is already logged in).
MT5_PATH = os.environ.get("MT5_PATH")
MT5_LOGIN = int(os.environ["MT5_LOGIN"]) if os.environ.get("MT5_LOGIN") else None
MT5_PASSWORD = os.environ.get("MT5_PASSWORD")
MT5_SERVER = os.environ.get("MT5_SERVER")

MAX_HISTORY_BARS = 20000
STREAM_POLL_SECONDS = 0.5


# The browser pages that may read this bridge. It runs on the owner's computer, and any other page open in the
# browser could otherwise read its prices and trades. Comma-separated; the default is our site and its dev server.
_DEFAULT_BRIDGE_ORIGINS = (
    "https://chart.nextbrainth.com",
    "http://localhost:5173", "http://127.0.0.1:5173", "http://[::1]:5173",  # npm run dev
    "http://localhost:4173", "http://127.0.0.1:4173", "http://[::1]:4173",  # npm run preview
)
BRIDGE_ORIGINS = tuple(
    o.strip().rstrip("/") for o in os.environ.get("MT5_ALLOWED_ORIGINS", ",".join(_DEFAULT_BRIDGE_ORIGINS)).split(",") if o.strip()
)

# The names this computer answers to. A page whose own name was pointed at 127.0.0.1 (DNS rebinding) sends its own
# name as Host and is refused. Add others (comma-separated, with port) only for a setup that needs them, as WSL2
# reaching Windows by IP does.
_LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "[::1]")
BRIDGE_HOSTS = _LOOPBACK_HOSTS + tuple(
    h.strip().lower() for h in os.environ.get("MT5_ALLOWED_HOSTS", "").split(",") if h.strip()
)
# Requests from other devices on the network are refused unless the owner opens the bridge to them.
BRIDGE_ALLOW_LAN = os.environ.get("MT5_ALLOW_LAN", "").strip().lower() in ("1", "true", "yes")
