"""Pre-market movers: the fixed rule of the spec (docs/superpowers/specs/2026-12-10-premarket-movers-design.md,
"My calls" 1 and 2), display only.

A stock is matched at a build when:

- the activity rule: it had a trade in at least ACTIVE_MIN (5) of the last RECENT_BARS (6) five-minute bars, the six
  bars most recently complete at the build's cutoff (at an on-time 7:30 build, the bars from 7:00 to 7:25). One empty
  bar is allowed: a thin stock that is really running often skips one;
- the move: the last traded bar's close is at least MOVE_MIN (10%) over the previous regular close;
- the confirmation: at least 2 of the last 3 traded bars closed at least 10% up, so one stray print cannot list it;
- the price band: the previous close is US$0.20 to US$20 (Spike watch's band);
- the base: Yahoo's quote, used only when its date is the previous session (no base, no candidate).

The old Pre & after hours lists' ACTIVE_MIN (3 bars in the whole session) and their US$250,000 dollar floor are not
used here: there is no dollar floor, and yesterday's dollar volume is only shown. The split guards and the top-30 cut
are the caller's, as on the old lists. Nothing here places an order or says what a price will do.

The settle's high from the listing (owner 2026-12-23, `listed_high`) runs on one-minute consolidated bars from the
first whole minute after the list first showed the stock, so no trade from before the listing counts, through the
last bar before the day's close, pre-market included; a high more than twice both its bar's close and the close
before counts as that close (the After-hours flags' guard). The high from the listing to the open (owner 2026-12-28,
`pre_high`) is the same read ended at the last bar before the 9:30 AM open.

On a morning when Yahoo's answers hold no pre-market bars (2026-12-24, an early close), a build reads each stock's
bars from Alpaca's consolidated five-minute bars instead (`on_bars`): the base stays Yahoo's.
"""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

from advisor.daytrade.bars import BAR_MIN
from advisor.extended.rule import MOVE_MIN, confirmed, move
from advisor.extended.scan import BAR, RECENT, Reading, Window, traded_reading
from advisor.flags.alpaca import SipBar
from advisor.flags.results import BAD_PRINT_X
from advisor.models import ET
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN, TOLERANCE

RECENT_BARS = 6  # the five-minute bars most recently complete at the cutoff that the activity rule looks at
ACTIVE_MIN = 5  # of them, how many must have a trade
_RANK_DIGITS = 10  # moves equal to this many decimals tie (0.45 / 0.30 is 0.5000000000000002)
MINUTE = timedelta(minutes=1)  # the settle's bar size for the high from the listing


@dataclass(frozen=True)
class Candidate:
    """One stock's reading at a build, with how many of the last RECENT_BARS bars had a trade."""

    reading: Reading
    last_active: int


def bar_starts(cutoff: datetime, n: int = RECENT_BARS) -> tuple[datetime, ...]:
    """The starts (New York time, ascending) of the `n` five-minute bars most recently complete at `cutoff`."""
    at = cutoff.astimezone(ET)
    end = at.replace(minute=at.minute - at.minute % BAR_MIN, second=0, microsecond=0)  # on the grid, New York time
    end = end.astimezone(UTC)  # step back in real time, not wall-clock time
    return tuple((end - BAR * k).astimezone(ET) for k in range(n, 0, -1))


def last_active(starts: Collection[datetime], cutoff: datetime) -> int:
    """How many of the last RECENT_BARS bars complete at `cutoff` are among `starts` (the bars with a trade)."""
    return sum(1 for start in bar_starts(cutoff) if start in starts)


def candidate(resp: Mapping[str, Any], base_day: date, window: Window) -> Candidate | None:
    """One symbol's spark response read at a build; None when it has no base on `base_day`."""
    got = traded_reading(resp, base_day, window)
    if got is None:
        return None
    found, starts = got
    return Candidate(found, last_active(frozenset(starts), window.cutoff))


def on_bars(c: Candidate, bars: Sequence[SipBar], window: Window) -> Candidate:
    """`c` with its price, its activity and its confirmation read from consolidated five-minute `bars` in place of
    Yahoo's: the same bars as `candidate` reads (in the window, on the five-minute grid, complete at the cutoff, with
    a price). The base, the volume and the name stay `c`'s. Without such a bar it has no price."""
    traded: dict[datetime, float] = {}
    for b in bars:
        begins = b.start.astimezone(ET)
        if not window.start <= begins < window.end or b.close <= 0:
            continue
        if begins.second or begins.microsecond or begins.minute % BAR_MIN or begins + BAR > window.cutoff:
            continue
        traded[begins] = b.close
    r = c.reading
    if not traded:
        return Candidate(Reading(r.base_close, r.base_at, r.prev_close, r.volume, r.name), 0)
    starts = sorted(traded)
    priced = Reading(r.base_close, r.base_at, r.prev_close, r.volume, r.name, traded[starts[-1]], starts[-1] + BAR,
                     len(starts), tuple(traded[s] for s in starts[-RECENT:]))
    return Candidate(priced, last_active(frozenset(starts), window.cutoff))


def matched(c: Candidate) -> bool:
    r = c.reading
    found = move(r)
    return (PRICE_MIN <= r.base_close <= PRICE_MAX and found is not None and found >= MOVE_MIN - TOLERANCE
            and c.last_active >= ACTIVE_MIN and confirmed(r))


def ranked(found: Mapping[str, Candidate]) -> list[str]:
    """Every matched symbol, the biggest move first, ties by symbol A-Z (the caller cuts to the top 30)."""
    moves = [(round(move(c.reading), _RANK_DIGITS), symbol) for symbol, c in found.items() if matched(c)]
    return [symbol for _, symbol in sorted(moves, key=lambda x: (-x[0], x[1]))]


def _high_from(bars: Sequence[SipBar], listed_at: datetime, end: datetime) -> tuple[float | None, datetime | None]:
    """The highest guarded high of the one-minute `bars` from the first whole minute at or after `listed_at` (a list
    shown at 7:01:30 counts from the 7:02 bar) to the last one starting before `end`, and the end of its bar (the
    earliest on equal highs); (None, None) without such a bar."""
    floor = listed_at.replace(second=0, microsecond=0)
    first = floor if floor == listed_at else floor + MINUTE
    best: float | None = None
    best_at: datetime | None = None
    prev_close: float | None = None
    for b in sorted(bars, key=lambda b: b.start):
        if b.start >= end:
            break
        if b.start >= first:
            bad = b.high > BAD_PRINT_X * b.close and (prev_close is None or b.high > BAD_PRINT_X * prev_close)
            h = b.close if bad else b.high
            if best is None or h > best:
                best, best_at = h, b.start + MINUTE
        prev_close = b.close
    return best, best_at


def listed_high(bars: Sequence[SipBar], listed_at: datetime, close_at: datetime, price: float) -> dict:
    """The high from the listing over one-minute `bars`, measured from the first-listed `price`: the highest guarded
    high of the bars from the first whole minute at or after `listed_at` (a list shown at 7:01:30 counts from the 7:02
    bar) to the last one starting before `close_at`, `listed_high_at` the end of its bar (the earliest on equal
    highs); without such a bar the high stays `price` and has no time. A high below `price` is kept as it traded."""
    best, best_at = _high_from(bars, listed_at, close_at)
    high = price if best is None else best
    return {"listed_high": high, "listed_high_at": best_at, "listed_high_change": high / price - 1}


def pre_high(bars: Sequence[SipBar], listed_at: datetime, open_at: datetime, price: float) -> dict:
    """The high from the listing to the open (owner 2026-12-28): `listed_high` over the same bars, ended at the last
    one starting before `open_at` (the 9:30 AM open), so no regular-session trade counts. Without a bar between the
    listing and the open the high stays `price` and has no time."""
    best, best_at = _high_from(bars, listed_at, open_at)
    high = price if best is None else best
    return {"pre_high": high, "pre_high_at": best_at, "pre_high_change": high / price - 1}
