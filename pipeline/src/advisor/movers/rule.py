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
"""

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any

from advisor.daytrade.bars import BAR_MIN
from advisor.extended.rule import MOVE_MIN, confirmed, move
from advisor.extended.scan import BAR, Reading, Window, traded_reading
from advisor.models import ET
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN, TOLERANCE

RECENT_BARS = 6  # the five-minute bars most recently complete at the cutoff that the activity rule looks at
ACTIVE_MIN = 5  # of them, how many must have a trade
_RANK_DIGITS = 10  # moves equal to this many decimals tie (0.45 / 0.30 is 0.5000000000000002)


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


def matched(c: Candidate) -> bool:
    r = c.reading
    found = move(r)
    return (PRICE_MIN <= r.base_close <= PRICE_MAX and found is not None and found >= MOVE_MIN - TOLERANCE
            and c.last_active >= ACTIVE_MIN and confirmed(r))


def ranked(found: Mapping[str, Candidate]) -> list[str]:
    """Every matched symbol, the biggest move first, ties by symbol A-Z (the caller cuts to the top 30)."""
    moves = [(round(move(c.reading), _RANK_DIGITS), symbol) for symbol, c in found.items() if matched(c)]
    return [symbol for _, symbol in sorted(moves, key=lambda x: (-x[0], x[1]))]
