"""Pre & after hours: one Yahoo spark pass and the reading of each stock's answer.

The job asks Yahoo's spark endpoint for two days of 5-minute closes with the pre- and after-hours bars (QUERY),
SPARK_MAX symbols a request. Two days, so that a late after-hours run (after midnight, or early the next morning
once the next day's pre-market has started) still gets J's after-hours bars. Each stock's answer gives:

- the base, J's regular close: `meta.regularMarketPrice`, used only when `meta.regularMarketTime`'s New York date is
  J. Otherwise the stock has no base (no Reading): a stale quote, or one from a session already open, lists nothing
  rather than a false move. `meta.previousClose` is the close before J, `meta.regularMarketVolume` J's volume and
  `meta.longName` (else `shortName`) the name. Checked live 2026-12-07 after hours, for range=1d and range=2d; the
  pre-market answer is not checked live yet.
- the price: the close of the last 5-minute bar with a trade that starts in the session's window (`Window`), on the
  5-minute grid, and is complete at the cutoff. `price_at` is that bar's end. A bar off the grid is Yahoo's live
  tick, which repeats the forming bar.
- `active`: how many of the window's bars have a trade by the cutoff. Yahoo leaves a bar with no trade out of the
  answer (or gives it a null close) and gives every extended-hours bar volume 0, so bars with a trade stand in for
  volume. At most 66 in the pre-market (4:00-9:30) and, by the 7:30 PM cutoff, 42 after a 4:00 PM close or 78 after
  a 1:00 PM early close.
- `recent`: the closes of the last RECENT of those bars, oldest first (the rule's confirmation).

`traded_reading` also gives the starts of those bars, for a rule that asks which of the last few bars traded, and
`traded_bars` gives each of those bars' close by its start.

Display only: nothing here places an order.
"""

import logging
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

from advisor.collectors.yfinance_bars import to_yahoo
from advisor.daytrade.bars import BAR_MIN, CLOSE, OPEN, SPARK_MAX, YahooClient, YahooError
from advisor.models import ET
from advisor.premarket import _answers

log = logging.getLogger(__name__)

QUERY = "range=2d&interval=5m&includePrePost=true"
BAR = timedelta(minutes=BAR_MIN)
PRE_START = time(4, 0)
POST_END = time(20, 0)
STOP_AFTER = 10  # failed requests in a row after which the rest of the scan is not asked (Yahoo is refusing)
RECENT = 3  # the last traded closes kept on a Reading


@dataclass(frozen=True)
class Window:
    """Where a list's price comes from: bars that start in [start, end) and are complete at `cutoff`."""

    start: datetime
    end: datetime
    cutoff: datetime


def pre_window(day: date, cutoff: datetime) -> Window:
    """The pre-market on `day`: 4:00-9:30 AM New York."""
    return Window(datetime.combine(day, PRE_START, tzinfo=ET), datetime.combine(day, OPEN, tzinfo=ET), cutoff)


def post_window(day: date, cutoff: datetime, close: time = CLOSE) -> Window:
    """The after-hours session on `day`: from the day's close (4:00 PM, 1:00 PM on an early close) to 8:00 PM."""
    return Window(datetime.combine(day, close, tzinfo=ET), datetime.combine(day, POST_END, tzinfo=ET), cutoff)


@dataclass(frozen=True)
class Reading:
    """One stock's answer read for one list. `price` and `price_at` are None without a bar with a trade."""

    base_close: float  # J's regular close
    base_at: datetime  # ET: Yahoo's time of it
    prev_close: float | None  # the close before J
    volume: float | None  # J's volume, shares
    name: str | None
    price: float | None = None
    price_at: datetime | None = None  # ET: the end of the priced bar
    active: int = 0  # bars with a trade in the window by the cutoff
    recent: tuple[float, ...] = ()  # the closes of the last RECENT of them, oldest first (the last is `price`)


def _number(value: Any) -> float | None:
    """A finite number, else None (Yahoo's nulls, NaN, strings and booleans)."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    value = float(value)
    return value if math.isfinite(value) else None


def _positive(value: Any) -> float | None:
    found = _number(value)
    return found if found is not None and found > 0 else None


def reading(resp: Mapping[str, Any], base_day: date, window: Window) -> Reading | None:
    """One symbol's spark response read for a list based on `base_day`; None when it has no base on that day."""
    got = traded_reading(resp, base_day, window)
    return None if got is None else got[0]


def traded_reading(
    resp: Mapping[str, Any], base_day: date, window: Window
) -> tuple[Reading, tuple[datetime, ...]] | None:
    """`reading`'s Reading with the starts (New York time, ascending) of the window's bars with a trade complete at
    the cutoff: () with none, or when the closes are not lined up with their times. None without a base."""
    meta = resp.get("meta") or {}
    base = _positive(meta.get("regularMarketPrice"))
    stamp = _number(meta.get("regularMarketTime"))
    if base is None or stamp is None:
        return None
    base_at = datetime.fromtimestamp(stamp, ET)
    if base_at.date() != base_day:
        return None
    volume = _number(meta.get("regularMarketVolume"))
    name = meta.get("longName") or meta.get("shortName")
    found = Reading(
        base_close=base,
        base_at=base_at,
        prev_close=_positive(meta.get("previousClose")),
        volume=volume if volume is not None and volume >= 0 else None,
        name=name if isinstance(name, str) else None,
    )
    traded = traded_bars(resp, window)
    if not traded:
        return found, ()
    starts = sorted(traded)
    priced = Reading(found.base_close, found.base_at, found.prev_close, found.volume, found.name,
                     traded[starts[-1]], starts[-1] + BAR, len(starts), tuple(traded[s] for s in starts[-RECENT:]))
    return priced, tuple(starts)


def traded_bars(resp: Mapping[str, Any], window: Window) -> dict[datetime, float]:
    """The close of each of the window's bars with a trade, on the 5-minute grid and complete at the cutoff, keyed
    by its start (New York time); {} when the closes are not lined up with their times."""
    stamps = resp.get("timestamp") or []
    closes = ((resp.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    if len(closes) > len(stamps):
        return {}  # closes not lined up with their times: no price to trust
    traded: dict[datetime, float] = {}
    for ts, close in zip(stamps, closes, strict=False):
        price, start = _positive(close), _number(ts)
        if price is None or start is None:
            continue  # no trade in the bar
        begins = datetime.fromtimestamp(start, ET)
        if not window.start <= begins < window.end:
            continue  # another day, another session
        if begins.second or begins.microsecond or begins.minute % BAR_MIN or begins + BAR > window.cutoff:
            continue  # the live tick off the 5-minute grid, or a bar still forming at the cutoff
        traded[begins] = price
    return traded


def last_trade_bar(resp: Mapping[str, Any], window: Window) -> dict[datetime, float]:
    """The bar of the stock's latest trade, keyed by its start, when the grid does not show it yet.

    Yahoo carries a stock's latest trade as the answer's last entry, stamped with the trade's own time, and puts that
    trade's bar on the 5-minute grid only once a newer trade arrives or some minutes later (seen live 2026-12-18:
    366 stocks at 8:08 AM had their latest trade only there, up to 42 minutes old; with a newer trade the bar
    appeared on the grid at the same price). Once the bar that holds it has ended, that trade is the bar's close.
    {} when the last entry with a price is on the grid (`traded_bars` reads it), when its bar is outside the window
    or still forming at the cutoff, or when the closes are not lined up with their times."""
    stamps = resp.get("timestamp") or []
    closes = ((resp.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    if len(closes) > len(stamps):
        return {}
    for ts, close in reversed(list(zip(stamps, closes, strict=False))):
        price, at = _positive(close), _number(ts)
        if price is None or at is None:
            continue  # no trade in the entry
        traded_at = datetime.fromtimestamp(at, ET)
        begins = traded_at.replace(minute=traded_at.minute - traded_at.minute % BAR_MIN, second=0, microsecond=0)
        if begins == traded_at or not window.start <= begins < window.end or begins + BAR > window.cutoff:
            return {}
        return {begins: price}
    return {}


@dataclass(frozen=True)
class Scan:
    """One spark pass: each answered symbol's raw response, keyed by the symbol as given."""

    answers: dict[str, dict[str, Any]]
    failed: int = 0  # requests that failed (their symbols are not in `answers`)
    stopped: bool = False  # STOP_AFTER failures in a row: the rest was not asked


def yahoo_scan(client: YahooClient, symbols: Sequence[str], query: str = QUERY) -> Scan:
    """Ask Yahoo for every symbol (BRK.B is asked as BRK-B), SPARK_MAX a request, with `query` (QUERY by default:
    the lists' two days); a failed request leaves its symbols out and the next is still asked, until STOP_AFTER fail
    in a row."""
    by_yahoo = {to_yahoo(s): s for s in dict.fromkeys(symbols)}
    asked = list(by_yahoo)
    answers: dict[str, dict[str, Any]] = {}
    failed = streak = 0
    for k in range(0, len(asked), SPARK_MAX):
        if k:
            client.wait()
        batch = asked[k : k + SPARK_MAX]
        try:
            got = _answers(client.spark_text(f"symbols={','.join(batch)}&{query}"))
        except YahooError as e:
            log.warning("extended-hours batch failed (%s): %s", ",".join(batch), e)
            failed += 1
            streak += 1
            if streak >= STOP_AFTER:
                return Scan(answers, failed, True)
            continue
        streak = 0
        answers.update({by_yahoo[sym]: resp for sym, resp in got.items() if sym in by_yahoo})
    return Scan(answers, failed, False)
