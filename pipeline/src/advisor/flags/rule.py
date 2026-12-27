"""After-hours flags: the fixed rule of the spec, display only.

A night is a US trading session T and the next session D. Its base is T's regular close, Yahoo's
`meta.regularMarketPrice` used only when its date is T (the movers' base, `traded_reading`). Band: base US$0.20 to
US$20 (`PRICE_MIN`, `PRICE_MAX`).

The window bars are the five-minute bars with a trade, on the five-minute grid and complete at the build's cutoff,
that start in T's after hours (T's close, 4:00 PM or 1:00 PM on an early close, to 8:00 PM) or in D's pre-market
from 4:00 AM, in time order across both sessions. The last window bar is D's 6:55 AM bar (it ends at 7:00).
The stock's latest trade counts as its bar's close once that bar has ended, though Yahoo has not put the bar on the
grid yet (`scan.last_trade_bar`): without it a quiet stock was listed 10 minutes to 8 hours after its met bar.

A stock meets the rule at bar k when all hold:

- bar k's close is at least 1.10 times the base (with the existing `TOLERANCE`);
- at least 2 of the last 3 window bars up to and including k closed at least 1.10 times the base;
- k is at least the 5th window bar with a trade (the stand-in for the tested dollar floor; one traded bar can be a
  stray print).

The first bar that meets the rule is the stock's met bar (its end `met_at`, its close `met_price`). A stock is
flagged once per night and stays on the night's list whatever it does next. The split guards, the listing and the
results are the caller's. Nothing here places an order or says what a price will do.

On a morning when Yahoo sends no pre-market bars (2026-12-24), D's part of the window is read from Alpaca's
consolidated five-minute bars instead (`on_bars`), the same bars by the same rule.

Spec: docs/superpowers/specs/2026-12-17-afterhours-flags-design.md ("The rule").
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any

from advisor.daytrade.bars import BAR_MIN
from advisor.extended.rule import CONFIRM, CONFIRM_OF, MOVE_MIN
from advisor.extended.scan import (
    BAR,
    PRE_START,
    Window,
    last_trade_bar,
    post_window,
    traded_bars,
    traded_reading,
)
from advisor.flags.alpaca import SipBar
from advisor.models import ET
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN, TOLERANCE

BARS_MIN = 5  # the met bar is at least the night's 5th window bar with a trade
LAST_BAR = time(6, 55)  # D's last window bar (it ends at PRE_END)
PRE_END = time(7, 0)  # D's part of the window runs from PRE_START to here


@dataclass(frozen=True)
class Night:
    """T, the session whose close is the base, and D, the next session; `close` is T's close (1:00 PM early)."""

    night: date
    result_day: date
    close: time

    @property
    def close_at(self) -> datetime:
        """T's close, New York time."""
        return datetime.combine(self.night, self.close, tzinfo=ET)


def windows(night: Night, cutoff: datetime) -> tuple[Window, Window]:
    """T's after hours (from its close to 8:00 PM), then D from 4:00 to 7:00 AM, both read at `cutoff`."""
    return (post_window(night.night, cutoff, night.close),
            Window(datetime.combine(night.result_day, PRE_START, tzinfo=ET),
                   datetime.combine(night.result_day, PRE_END, tzinfo=ET), cutoff))


@dataclass(frozen=True)
class Seen:
    """One stock's night read at a cutoff: the base, the name and the window bars, `(start, close)` in time order."""

    base: float
    name: str | None
    bars: tuple[tuple[datetime, float], ...]


def seen(resp: Mapping[str, Any], night: Night, cutoff: datetime) -> Seen | None:
    """One symbol's spark response read for `night` at `cutoff`; None without a base dated T."""
    post, pre = windows(night, cutoff)
    got = traded_reading(resp, night.night, post)
    if got is None:
        return None
    r, _ = got
    # the latest trade's bar first, so the grid's own bar wins where it has one
    bars = {**last_trade_bar(resp, post), **last_trade_bar(resp, pre),
            **traded_bars(resp, post), **traded_bars(resp, pre)}
    return Seen(r.base_close, r.name, tuple(sorted(bars.items())))


def on_bars(s: Seen, bars: Sequence[SipBar], night: Night, cutoff: datetime) -> Seen:
    """`s` with D's morning bars read from consolidated five-minute `bars` in place of Yahoo's: the bars that start in
    D's part of the window (4:00 to 7:00 AM), on the five-minute grid, complete at `cutoff`, with a price. T's evening
    bars, the base and the name stay `s`'s."""
    _, pre = windows(night, cutoff)
    morning: dict[datetime, float] = {}
    for b in bars:
        begins = b.start.astimezone(ET)
        if not pre.start <= begins < pre.end or b.close <= 0:
            continue
        if begins.second or begins.microsecond or begins.minute % BAR_MIN or begins + BAR > pre.cutoff:
            continue
        morning[begins] = b.close
    evening = tuple(bar for bar in s.bars if bar[0] < pre.start)
    return Seen(s.base, s.name, (*evening, *sorted(morning.items())))


def in_band(s: Seen) -> bool:
    return PRICE_MIN <= s.base <= PRICE_MAX


def _up(base: float, close: float) -> bool:
    return close / base - 1 >= MOVE_MIN - TOLERANCE


def met_index(base: float, closes: Sequence[float]) -> int | None:
    """The 0-based index of the first bar that meets the rule; None when none does."""
    for k in range(BARS_MIN - 1, len(closes)):
        last = closes[max(0, k - CONFIRM_OF + 1) : k + 1]
        if _up(base, closes[k]) and sum(_up(base, c) for c in last) >= CONFIRM:
            return k
    return None


@dataclass(frozen=True)
class Flag:
    """A stock that met the rule by the cutoff: its met bar's end, close and 1-based place, and its last close."""

    base: float
    name: str | None
    met_at: datetime  # New York time: the end of the met bar
    met_price: float
    met_bars: int  # the met bar's place among the night's window bars, from 1
    listed_price: float  # the last window bar's close at the cutoff
    listed_move: float  # listed_price over the base, minus one


def flag(s: Seen) -> Flag | None:
    """The stock's flag at the cutoff; None out of the band or when no bar meets the rule."""
    if not in_band(s):
        return None
    k = met_index(s.base, [close for _, close in s.bars])
    if k is None:
        return None
    start, price = s.bars[k]
    listed = s.bars[-1][1]
    return Flag(s.base, s.name, start + BAR, price, k + 1, listed, listed / s.base - 1)
