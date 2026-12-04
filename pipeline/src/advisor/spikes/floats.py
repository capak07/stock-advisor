"""Spike watch float readings: each candidate's float (tradable shares) from Yahoo, with a saved-reading fallback.

The float is Yahoo's `floatShares` only; `sharesOutstanding` is kept but never stands in for it. A saved reading
counts when it was read in the last SAVED_DAYS days and the stock's latest split (any ratio) came before it was read.
Yahoo is no longer asked once it refuses REFUSALS stocks in a row (an exception, or neither `floatShares` nor
`sharesOutstanding`: a rate-limited Yahoo answers `.info` with a nearly empty dict rather than raising).

Sources: `yahoo`, `saved`, `none` (answered without a float) and `unknown`. Coverage is (yahoo + saved) over the
stocks with heat; under PARTIAL_BELOW the day is `float_partial`. Display only: nothing here places an order.
"""

import logging
import math
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

from advisor.collectors.yfinance_bars import to_yahoo
from advisor.models import ET

SAVED_DAYS = 30
REFUSALS = 10
PARTIAL_BELOW = 0.80

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class FloatReading:
    float_shares: float | None
    shares_out: float | None
    market_cap: float | None
    short_pct: float | None
    read_on: date


FloatLookup = Callable[[Sequence[str]], dict[str, FloatReading]]


def _number(value: Any) -> float | None:
    """A finite float, or None for a missing value or one that is not a number (Yahoo sometimes sends 'Infinity')."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _yahoo_info(symbol: str) -> Mapping[str, Any]:
    import yfinance as yf  # imported lazily: slow import, and tests inject a fake

    logging.getLogger("yfinance").setLevel(logging.CRITICAL)  # it logs an ERROR line per 404
    return yf.Ticker(to_yahoo(symbol)).info


def _today_et() -> date:
    return datetime.now(ET).date()


def yahoo_floats(
    info: Callable[[str], Mapping[str, Any]] | None = None,
    today: Callable[[], date] | None = None,
    pause: float = 0.15,
    sleep: Callable[[float], None] = time.sleep,
) -> FloatLookup:
    """A lookup that reads each symbol's float from Yahoo, answered symbols only. It pauses `pause` seconds between
    reads and stops asking after REFUSALS refusals in a row, logging one warning."""
    read = info if info is not None else _yahoo_info
    day = today if today is not None else _today_et

    def lookup(symbols: Sequence[str]) -> dict[str, FloatReading]:
        read_on = day()
        found: dict[str, FloatReading] = {}
        refused = 0
        for i, symbol in enumerate(symbols):
            if i:
                sleep(pause)
            try:
                answer = read(symbol) or {}
            except Exception:  # noqa: BLE001 - any failure of one read is a refusal, counted below
                answer = {}
            float_shares = _number(answer.get("floatShares"))
            shares_out = _number(answer.get("sharesOutstanding"))
            if float_shares is None and shares_out is None:
                refused += 1
                if refused >= REFUSALS:
                    log.warning(
                        "spike floats: Yahoo refused %d stocks in a row; stopped after %d of %d",
                        refused,
                        i + 1,
                        len(symbols),
                    )
                    break
                continue
            refused = 0
            found[symbol] = FloatReading(
                float_shares=float_shares,
                shares_out=shares_out,
                market_cap=_number(answer.get("marketCap")),
                short_pct=_number(answer.get("shortPercentOfFloat")),
                read_on=read_on,
            )
        return found

    return lookup


def resolve(
    symbol: str,
    fresh: Mapping[str, FloatReading],
    saved: Mapping[str, FloatReading],
    last_split: date | None,
    today: date,
) -> tuple[FloatReading | None, str]:
    """The reading to use for `symbol` and its source: Yahoo's fresh one, else a usable saved one, else none."""
    reading = fresh.get(symbol)
    if reading is not None:
        return reading, "yahoo" if reading.float_shares is not None else "none"
    reading = saved.get(symbol)
    if (
        reading is not None
        and reading.read_on >= today - timedelta(days=SAVED_DAYS)
        and (last_split is None or last_split < reading.read_on)
    ):
        return reading, "saved" if reading.float_shares is not None else "none"
    return None, "unknown"


def coverage(sources: Sequence[str]) -> float:
    """The share of stocks whose float is known (from Yahoo or a saved reading); 1.0 when there are none."""
    if not sources:
        return 1.0
    return sum(1 for s in sources if s in ("yahoo", "saved")) / len(sources)


def reading_of(row: Mapping[str, Any]) -> FloatReading:
    """A FloatReading from a `spike_floats` row (numeric columns may arrive as Decimal)."""
    return FloatReading(
        float_shares=_number(row.get("float_shares")),
        shares_out=_number(row.get("shares_out")),
        market_cap=_number(row.get("market_cap")),
        short_pct=_number(row.get("short_pct")),
        read_on=row["read_on"],
    )
