"""After-hours flags: the thin mark's dollars, the cross-check price and each flag's settled result (guarded high and
9:25 AM price from the flag price), on made-up Alpaca consolidated bars."""

from datetime import UTC, date, datetime, time, timedelta

import pytest

from advisor.flags import alpaca, results
from advisor.flags.alpaca import SipBar
from advisor.flags.results import dollars_by, result, settle_through, sip_price_at
from flags_data import NIGHT, D, T, et


def bar(day: date, hh: int, mm: int, close: float, volume: float = 1000.0, high: float | None = None) -> SipBar:
    """A five-minute bar starting at hh:mm New York on `day`, as Alpaca gives it (UTC)."""
    start: datetime = et(day, hh, mm).astimezone(UTC)
    return SipBar(start, close if high is None else high, close, volume)


def test_the_numbers():
    assert (alpaca.LAG, results.SETTLE_FROM, results.END_BAR, results.BAD_PRINT_X) == (
        timedelta(minutes=16), time(9, 50), time(9, 25), 2.0)


def test_dollars_sum_close_times_volume_from_the_close_through_the_met_bar():
    bars = [bar(T, 15, 55, 2.0, 9e6), bar(T, 16, 0, 2.0, 10_000), bar(T, 16, 20, 2.5, 20_000),
            bar(T, 16, 25, 3.0, 5_000), bar(T, 16, 30, 3.0, 1e6)]
    assert dollars_by(bars, NIGHT, et(T, 16, 30)) == 85_000.0  # under 100,000: thin


def test_dollars_cross_the_night_and_leave_out_the_hours_between():
    bars = [bar(T, 19, 55, 1.0, 50_000), bar(T, 20, 0, 1.0, 9e6), bar(D, 3, 55, 1.0, 9e6), bar(D, 4, 0, 1.0, 60_000)]
    assert dollars_by(bars, NIGHT, et(D, 4, 5)) == 110_000.0


def test_alpaca_with_nothing_for_a_stock_is_zero_dollars_no_cross_check_and_a_flat_result():
    assert dollars_by([], NIGHT, et(T, 16, 30)) == 0.0 and sip_price_at([], NIGHT, et(T, 16, 31)) is None
    assert result([], NIGHT, et(T, 16, 31), 2.4) == {
        "status": "settled", "high": 2.4, "high_at": None, "high_change": 0.0, "end_925": 2.4, "end_change": 0.0}


def test_the_cross_check_price_is_the_last_bar_complete_at_the_listing():
    bars = [bar(T, 16, 20, 2.4), bar(T, 16, 25, 2.5), bar(T, 16, 30, 2.6)]
    assert sip_price_at(bars, NIGHT, et(T, 16, 31, 20)) == 2.5


def test_the_high_runs_from_the_bar_in_progress_at_the_listing_through_the_9_25_bar():
    bars = [bar(T, 16, 20, 2.4, high=9.0), bar(T, 16, 25, 2.5, high=2.6), bar(T, 19, 55, 2.8, high=3.0),
            bar(D, 9, 25, 2.2, high=2.3), bar(D, 9, 30, 5.0, high=6.0)]
    assert result(bars, NIGHT, et(T, 16, 26, 10), 2.4) == {
        "status": "settled", "high": 3.0, "high_at": et(T, 20, 0), "high_change": pytest.approx(0.25),
        "end_925": 2.2, "end_change": pytest.approx(2.2 / 2.4 - 1)}


def test_a_high_over_twice_its_close_and_the_close_before_counts_as_its_close():
    bars = [bar(T, 16, 20, 2.0), bar(T, 16, 25, 2.1, high=4.3),  # over 2 x 2.1 and 2 x 2.0: a bad print
            bar(T, 16, 30, 2.0, high=4.1)]                        # over 2 x 2.0 but not 2 x 2.1: kept
    got = result(bars, NIGHT, et(T, 16, 26), 2.0)
    assert (got["high"], got["high_at"]) == (4.1, et(T, 16, 35))
    alone = result([bar(T, 16, 25, 2.1, high=4.3)], NIGHT, et(T, 16, 26), 2.0)  # no bar before it
    assert alone["high"] == 2.1


def test_equal_highs_keep_the_earliest_bars_end():
    bars = [bar(T, 16, 30, 2.5), bar(T, 16, 40, 2.5)]
    assert result(bars, NIGHT, et(T, 16, 31), 2.4)["high_at"] == et(T, 16, 35)


def test_no_bar_after_the_listing_keeps_the_flag_price_and_the_last_close():
    got = result([bar(T, 16, 20, 2.38)], NIGHT, et(T, 16, 26), 2.4)
    assert (got["high"], got["high_at"], got["high_change"]) == (2.4, None, 0.0)
    assert (got["end_925"], got["end_change"]) == (2.38, pytest.approx(2.38 / 2.4 - 1))


@pytest.mark.parametrize(("now", "through"), [
    (et(D, 9, 49, 59), T), (et(D, 9, 50), D), (et(D, 23, 0), D), (et(date(2026, 7, 7), 9, 50), date(2026, 7, 7))])
def test_the_settle_is_due_from_9_50_new_york(now, through):
    assert settle_through(now.astimezone(UTC)) == through
