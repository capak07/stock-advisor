"""Spike watch: the fixed rules of the spec, display only.

A stock is on the watch list for the session after J when it is in the universe on J (a raw close from $0.20 to
$20.00, at least 25 earlier bars, not a suspected unrecorded split) and has heat on J: a +20% day, a high at twice the
previous close in the last 20 bars, a double over 5 bars (not across a suspected unrecorded split), or 10x its usual
volume. List A adds a reverse split in the
30 sessions through J. The next day D is judged from its own regular-session open (owner 2026-12-08: a move before
the open belongs on Pre & after hours) and is void when a split touches J-1, J or D.

Nothing here places an order, sizes a position or sends an alert. Split events are `(day, ratio)` as Yahoo gives
them (0.04 is 1-for-25); an event's day maps to the first bar on or after it.
"""

import math
from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date

import numpy as np

from advisor.runners.rule import Series

PRICE_MIN = 0.20
PRICE_MAX = 20.0
MIN_INDEX = 25
UP_DAY = 0.20
PRIOR_SESSIONS = 20
PRIOR_X = 2.0
RUN_SESSIONS = 5
RUN_UP = 1.0
VOL_SESSIONS = 50
VOL_MIN_SESSIONS = 20
VOL_X = 10.0
RS_SESSIONS = 30
FLOAT_MAX = 1_000_000
DOUBLE_X = 2.0
UP50_X = 1.5
MIN_D_DOLLAR = 250_000.0

TOLERANCE = 1e-9  # ratio thresholds: an exact +20.0% is 0.19999999999999996 in floating point
SPLIT_SETTLE = 2  # a split event's bar and this many bars after it are not a real double

SplitEvents = Sequence[tuple[date, float]]


def _at_least(value: float, threshold: float) -> bool:
    return value >= threshold - TOLERANCE


def _bar_of(s: Series, day: date) -> int:
    """The first bar on or after an event's day (len(s.days) when it is after the last bar)."""
    return bisect_left(s.days, day)


@dataclass(frozen=True)
class Heat:
    up20: bool
    prior100: bool
    run5: bool
    volx10: bool
    j_change: float
    run5_change: float
    volume_x: float | None
    dollar_volume: float

    @property
    def any(self) -> bool:
        return self.up20 or self.prior100 or self.run5 or self.volx10


@dataclass(frozen=True)
class NextDay:
    d_open: float
    d_high: float
    d_low: float
    d_close: float
    d_dollar: float
    high_change: float
    close_change: float
    doubled: bool
    up50: bool


def eligible(s: Series, j: int, suspect: np.ndarray) -> bool:
    """In the universe on J: the price band on the raw close, enough history, not a suspected split."""
    if j < MIN_INDEX or j >= len(s.days):
        return False
    return PRICE_MIN <= float(s.raw_close[j]) <= PRICE_MAX and not bool(suspect[j])


def heat_at(s: Series, j: int, suspect: np.ndarray, events: SplitEvents = ()) -> Heat:
    """The four heat tests on J. Expects j >= 1; `run5` needs j >= RUN_SESSIONS and no bar `suspect` marks among the
    last RUN_SESSIONS (else NaN and false: a run across a suspected unrecorded split is the split, not a run)."""
    close = s.close
    j_change = float(close[j] / close[j - 1] - 1)

    if j >= RUN_SESSIONS and not bool(suspect[j - RUN_SESSIONS + 1 : j + 1].any()):
        run5_change = float(close[j] / close[j - RUN_SESSIONS] - 1)
    else:
        run5_change = float("nan")

    start = max(0, j - VOL_SESSIONS)
    volume_x: float | None = None
    if j - start >= VOL_MIN_SESSIONS:
        usual = float(s.volume[start:j].mean())
        if usual > 0:
            volume_x = float(s.volume[j]) / usual

    settling: set[int] = set()
    for day, _ in events:
        e = _bar_of(s, day)
        settling.update(range(e, e + SPLIT_SETTLE + 1))
    prior100 = any(
        _at_least(float(s.high[k] / close[k - 1]), PRIOR_X)
        for k in range(max(1, j - PRIOR_SESSIONS + 1), j + 1)
        if not suspect[k] and k not in settling
    )

    return Heat(
        up20=_at_least(j_change, UP_DAY),
        prior100=prior100,
        run5=j >= RUN_SESSIONS and _at_least(run5_change, RUN_UP),
        volx10=volume_x is not None and _at_least(volume_x, VOL_X),
        j_change=j_change,
        run5_change=run5_change,
        volume_x=volume_x,
        dollar_volume=float(close[j] * s.volume[j]),
    )


def reverse_split_since(s: Series, j: int, events: SplitEvents) -> tuple[int, date, float] | None:
    """The latest reverse split dated on or before J: (sessions from its bar to J, its day, its ratio). A split dated
    before the stock's first loaded bar is ignored: its session count is unknown."""
    j_day = s.days[j]
    reverse = [(day, ratio) for day, ratio in events if ratio < 1 and s.days[0] <= day <= j_day]
    if not reverse:
        return None
    day, ratio = max(reverse, key=lambda e: e[0])
    return j - _bar_of(s, day), day, ratio


def split_after(events: SplitEvents, j_day: date) -> bool:
    """A split event of any ratio dated after J."""
    return any(day > j_day for day, _ in events)


def next_day(s: Series, j: int, d: int) -> NextDay:
    """How D traded from its own regular-session open (owner 2026-12-08: the move before the open is Pre & after
    hours' to count, not Spike watch's): D's high and close against D's open, doubled and up 50% on D's high over D's
    open, each only on at least MIN_D_DOLLAR traded on D. `j` is unused here (the signature is kept). An open that is
    not a positive number gives NaN changes and neither mark, so the settle makes the row `no_price` and the day's
    count skips it."""
    d_open = float(s.open[d])
    d_high, d_close = float(s.high[d]), float(s.close[d])
    d_dollar = d_close * float(s.volume[d])
    liquid = d_dollar >= MIN_D_DOLLAR
    if math.isfinite(d_open) and d_open > 0:
        high_x, close_x = d_high / d_open, d_close / d_open
    else:
        high_x = close_x = math.nan
    return NextDay(
        d_open=d_open,
        d_high=d_high,
        d_low=float(s.low[d]),
        d_close=d_close,
        d_dollar=d_dollar,
        high_change=high_x - 1,
        close_change=close_x - 1,
        doubled=liquid and _at_least(high_x, DOUBLE_X),
        up50=liquid and _at_least(high_x, UP50_X),
    )


def voided(s: Series, j: int, d: int, suspect: np.ndarray, events: SplitEvents) -> bool:
    """A split event that maps to bar J-1, J or D, or a suspected unrecorded split on D."""
    touched = {j - 1, j, d}
    return bool(suspect[d]) or any(_bar_of(s, day) in touched for day, _ in events)
