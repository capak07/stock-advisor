from datetime import date, timedelta

import numpy as np
import pytest

from advisor.models import DailyBar
from advisor.runners.rule import Series, series_of, split_days
from advisor.spikes.live import _day_count, _Move, _row_fields
from advisor.spikes.rule import (
    MIN_INDEX,
    PRICE_MAX,
    PRICE_MIN,
    eligible,
    heat_at,
    next_day,
    reverse_split_since,
    split_after,
    voided,
)

START = date(2026, 1, 5)  # a Monday
BASE = 60
QUIET = (2.00, 2.00, 2.00, 2.00, 1_000_000.0)  # open, high, low, close, volume


def _weekdays(n: int) -> list[date]:
    out, day = [], START
    while len(out) < n:
        if day.weekday() < 5:
            out.append(day)
        day += timedelta(days=1)
    return out


def _series(tail: list[tuple[float, float, float, float, float]], base: int = BASE) -> Series:
    """A quiet base at $2.00 on 1,000,000 shares, then the case's last bars."""
    rows = [QUIET] * base + list(tail)
    days = _weekdays(len(rows))
    return series_of([
        DailyBar(symbol="TEST", day=d, open=o, high=h, low=lo, close=c, volume=v, source="test")
        for d, (o, h, lo, c, v) in zip(days, rows, strict=True)
    ])


def _flat(close: float = 2.00, volume: float = 1_000_000.0) -> tuple[float, float, float, float, float]:
    return (close, close, close, close, volume)


def _heat(s: Series, events=()):
    j = len(s.days) - 1
    return heat_at(s, j, split_days(s), events)


def test_up20_counts_twenty_percent_and_not_less():
    up = _heat(_series([_flat(2.40)]))
    assert up.up20 and up.any
    assert up.j_change == pytest.approx(0.20)
    assert up.dollar_volume == pytest.approx(2.40 * 1_000_000)

    near = _heat(_series([_flat(2.398)]))  # +19.9%
    assert not near.up20 and not near.any
    assert near.j_change == pytest.approx(0.199)


def test_run5_needs_double_the_close_five_bars_back():
    steps = [2.29, 2.62, 3.00, 3.45]  # each day under +20%
    run = _heat(_series([_flat(c) for c in [*steps, 4.00]]))
    assert run.run5 and not run.up20 and not run.prior100 and not run.volx10
    assert run.run5_change == pytest.approx(1.0)

    short = _heat(_series([_flat(c) for c in [*steps, 3.98]]))
    assert not short.run5 and not short.any
    assert short.run5_change == pytest.approx(0.99)


SPLIT_JUMP = (40.00, 40.00, 40.00, 40.00, 50_000.0)  # opens at 20x the last close on less volume: split_days marks it


def test_run5_ignores_a_run_across_a_suspected_split():
    # FCHL on 2026-12-04: an unrecorded consolidation the day before made a 5-session "run" of +12,600%.
    for bars_after in (1, 2, 3, 4):  # the jump on J-1 .. J-4, inside the 5-session window
        s = _series([SPLIT_JUMP] + [_flat(40.00, 50_000.0)] * bars_after)
        j = len(s.days) - 1
        assert split_days(s)[j - bars_after]
        h = _heat(s)
        assert not h.run5 and not h.any
        assert np.isnan(h.run5_change)  # stored empty, so the page shows no "5 sessions" figure


def test_run5_counts_a_double_after_a_suspected_split_outside_its_window():
    after = [(c, c, c, c, 50_000.0) for c in (45.80, 52.40, 60.00, 69.00, 80.00)]  # each day under +20%
    s = _series([SPLIT_JUMP] + after)  # the jump on J-5: the run compares two post-split closes
    j = len(s.days) - 1
    assert split_days(s)[j - 5]
    h = _heat(s)
    assert h.run5 and not (h.up20 or h.prior100 or h.volx10)
    assert h.run5_change == pytest.approx(1.0)


def test_volx10_needs_ten_times_the_average_and_twenty_bars():
    hot = _heat(_series([_flat(volume=10_000_000.0)]))
    assert hot.volx10 and hot.any
    assert hot.volume_x == pytest.approx(10.0)

    under = _heat(_series([_flat(volume=9_990_000.0)]))
    assert not under.volx10
    assert under.volume_x == pytest.approx(9.99)

    young = _heat(_series([_flat(volume=10_000_000.0)], base=19))
    assert young.volume_x is None and not young.volx10


def test_volx10_averages_only_the_last_fifty_bars():
    # 10 loud bars long ago fall outside the 50-bar window, so the mean stays 1,000,000.
    tail = [_flat(volume=50_000_000.0)] * 10 + [QUIET] * 50 + [_flat(volume=10_000_000.0)]
    hot = _heat(_series(tail, base=0))
    assert hot.volume_x == pytest.approx(10.0) and hot.volx10


def _double() -> tuple[float, float, float, float, float]:
    return (2.00, 4.10, 2.00, 2.00, 1_000_000.0)  # high 4.10 over a 2.00 close


def test_prior100_counts_a_double_in_the_last_twenty_bars():
    inside = _heat(_series([_double()] + [QUIET] * 19))  # 19 bars before J
    assert inside.prior100 and inside.any
    assert not (inside.up20 or inside.run5 or inside.volx10)

    outside = _heat(_series([_double()] + [QUIET] * 20))  # 20 bars before J
    assert not outside.prior100 and not outside.any


def test_prior100_counts_a_double_on_j_itself():
    assert _heat(_series([_double()])).prior100


def test_prior100_ignores_a_split_day_and_the_two_after():
    s = _series([QUIET, QUIET, QUIET, _double()] + [QUIET] * 10)
    k = BASE + 3  # the double's bar
    assert _heat(s).prior100

    for event_bar in (k, k - 1, k - 2):  # the double on the split's bar or the 2 bars after
        assert not _heat(s, [(s.days[event_bar], 0.04)]).prior100
    assert _heat(s, [(s.days[k - 3], 0.04)]).prior100  # the 3rd bar after it counts

    # The double on a bar split_days marks: opens at 2x the last close on less volume than usual.
    gapped = _series([(4.10, 4.10, 4.00, 4.00, 500_000.0)] + [_flat(4.00)] * 10)
    assert split_days(gapped)[BASE]
    assert not _heat(gapped).prior100


def test_prior100_maps_a_weekend_split_to_the_next_bar():
    s = _series([QUIET] * 5 + [_double()] + [QUIET] * 10)
    k = BASE + 5
    assert s.days[k].weekday() == 0  # the double falls on a Monday
    saturday = s.days[k] - timedelta(days=2)
    assert _heat(s).prior100
    assert not _heat(s, [(saturday, 0.04)]).prior100


def test_eligible_band_history_and_suspect():
    for price, want in ((PRICE_MIN, True), (PRICE_MAX, True), (0.19, False), (20.01, False)):
        s = _series([_flat(price)])
        j = len(s.days) - 1
        assert eligible(s, j, np.zeros(len(s.days), dtype=bool)) is want, price

    s = _series([], base=MIN_INDEX + 1)
    none = np.zeros(len(s.days), dtype=bool)
    assert not eligible(s, MIN_INDEX - 1, none)
    assert eligible(s, MIN_INDEX, none)
    suspect = none.copy()
    suspect[MIN_INDEX] = True
    assert not eligible(s, MIN_INDEX, suspect)


def test_reverse_split_since_counts_sessions_on_the_stocks_bars():
    s = _series([QUIET])
    j = len(s.days) - 1
    monday = j - 30
    assert s.days[monday].weekday() == 0
    saturday = s.days[monday] - timedelta(days=2)

    assert reverse_split_since(s, j, []) is None
    assert reverse_split_since(s, j, [(saturday, 0.04)]) == (30, saturday, 0.04)

    events = [
        (saturday, 0.04),
        (s.days[j - 5], 2.0),  # a forward split: ignored
        (s.days[j] + timedelta(days=1), 0.1),  # after J: ignored here
    ]
    assert reverse_split_since(s, j, events) == (30, saturday, 0.04)
    assert reverse_split_since(s, j, [(s.days[j], 0.5)]) == (0, s.days[j], 0.5)


def test_reverse_split_since_takes_the_latest():
    s = _series([QUIET])
    j = len(s.days) - 1
    events = [(s.days[j - 3], 0.2), (s.days[j - 40], 0.04)]
    assert reverse_split_since(s, j, events) == (3, s.days[j - 3], 0.2)


def test_reverse_split_since_ignores_a_split_before_the_first_bar():
    s = _series([QUIET], base=30)  # a new listing: 31 bars
    j = len(s.days) - 1
    before = s.days[0] - timedelta(days=3)  # its session count is unknown
    assert reverse_split_since(s, j, [(before, 0.04)]) is None
    assert reverse_split_since(s, j, [(s.days[0], 0.04)]) == (j, s.days[0], 0.04)  # the first bar itself counts
    events = [(before, 0.04), (s.days[j - 2], 0.5)]
    assert reverse_split_since(s, j, events) == (2, s.days[j - 2], 0.5)


def test_split_after_j():
    j_day = date(2026, 12, 3)
    assert split_after([(j_day + timedelta(days=1), 0.04)], j_day)
    assert not split_after([(j_day, 0.04)], j_day)
    assert not split_after([], j_day)


def test_next_day_doubled_needs_the_dollar_floor():
    s = _series([QUIET, (2.50, 5.00, 2.40, 3.75, 100_000.0)])  # J closes 2.00, D opens 2.50
    j, d = BASE, BASE + 1
    got = next_day(s, j, d)
    assert got.doubled and got.up50
    assert got.high_change == 1.0 and got.close_change == 0.5  # from D's open, not J's close (+150%, +87.5%)
    assert (got.d_open, got.d_high, got.d_low, got.d_close) == (2.50, 5.00, 2.40, 3.75)
    assert got.d_dollar == pytest.approx(375_000.0)

    thin = next_day(_series([QUIET, (2.50, 5.00, 2.40, 3.75, 50_000.0)]), j, d)  # $187,500 traded on D
    assert not thin.doubled and not thin.up50


def test_next_day_up50_without_doubling():
    got = next_day(_series([QUIET, (2.50, 3.75, 2.40, 2.80, 200_000.0)]), BASE, BASE + 1)
    assert got.up50 and not got.doubled
    assert got.high_change == pytest.approx(0.5)


def test_next_day_counts_from_the_open_not_the_jump_before_it():
    # TWG listed Mon 2026-12-07: J (Fri) closed 1.70 and D opened 2.825. Against J's close its high was +98.8% and its
    # close +31.2% ("Up 50%"); from the open, which is all anyone could act on after the list, it was neither.
    s = _series([_flat(1.70), (2.825, 3.38, 2.13, 2.23, 25_334_000.0)])
    got = next_day(s, BASE, BASE + 1)
    assert got.high_change == pytest.approx(0.19646, abs=1e-5)
    assert got.close_change == pytest.approx(-0.21062, abs=1e-5)
    assert not got.up50 and not got.doubled
    assert got.d_open == 2.825 and got.d_dollar == pytest.approx(2.23 * 25_334_000)


def test_next_day_a_gap_down_doubles_from_the_open():
    s = _series([_flat(1.00), (0.50, 1.02, 0.49, 0.90, 1_000_000.0)])  # D's high barely above J's 1.00 close
    got = next_day(s, BASE, BASE + 1)
    assert got.doubled and got.up50
    assert got.high_change == pytest.approx(1.04) and got.close_change == pytest.approx(0.80)


@pytest.mark.parametrize("bad_open", [0.0, -1.0, float("nan"), float("inf")])
def test_next_day_without_a_usable_open_has_no_result(bad_open):
    s = _series([QUIET, (2.00, 5.00, 1.90, 4.00, 1_000_000.0)])
    s.open[BASE + 1] = bad_open  # a bar with no usable open (DailyBar itself refuses one of 0 or less)
    got = next_day(s, BASE, BASE + 1)  # no ZeroDivisionError
    assert np.isnan(got.high_change) and np.isnan(got.close_change)
    assert not got.doubled and not got.up50
    assert (got.d_high, got.d_close) == (5.00, 4.00)


@pytest.mark.parametrize("bad_open", [0.0, float("nan")])
def test_a_d_without_a_usable_open_settles_no_price_and_the_day_count_skips_it(bad_open):
    j, d = BASE, BASE + 1
    zero = _series([QUIET, (2.00, 5.00, 1.90, 4.00, 1_000_000.0)])  # a double from J's 2.00 close, but no usable open
    zero.open[d] = bad_open
    row = {"j_day": zero.days[j], "day": zero.days[d]}
    assert _row_fields(row, zero, [], gave_up=False) == {"status": "no_price"}

    dbl = _series([QUIET, (2.00, 4.40, 1.96, 3.00, 1_000_000.0)])  # a real double from its 2.00 open
    moves = [_Move(symbol, s, j, d, next_day(s, j, d)) for symbol, s in (("DBL", dbl), ("ZERO", zero))]
    got = _day_count(moves, {}, {})
    assert (got["priced_d"], got["up50_count"]) == (2, 1)
    assert [x["symbol"] for x in got["doubled"]] == ["DBL"]
    assert got["doubled"][0]["high"] == pytest.approx(1.2) and got["doubled"][0]["close"] == pytest.approx(0.5)


def test_voided_by_an_event_on_j_minus_1_j_or_d():
    s = _series([QUIET, QUIET])
    j, d = BASE, BASE + 1
    none = np.zeros(len(s.days), dtype=bool)

    assert not voided(s, j, d, none, [])
    for bar in (j - 1, j, d):
        assert voided(s, j, d, none, [(s.days[bar], 0.04)]), bar
    assert not voided(s, j, d, none, [(s.days[j - 2], 0.04)])
    assert not voided(s, j, d, none, [(s.days[d] + timedelta(days=1), 0.04)])

    suspect = none.copy()
    suspect[d] = True
    assert voided(s, j, d, suspect, [])


def test_voided_by_a_weekend_event_between_j_and_d():
    s = _series([QUIET, QUIET])
    friday = next(i for i in range(len(s.days) - 1) if s.days[i].weekday() == 4)
    j, d = friday, friday + 1
    assert voided(s, j, d, np.zeros(len(s.days), dtype=bool), [(s.days[j] + timedelta(days=1), 0.04)])
