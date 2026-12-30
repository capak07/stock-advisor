"""After-hours flags: the thin mark's dollars, the cross-check price, the 8:00 PM price, each flag's settled result
(guarded high, 9:25 AM price from the flag price and the high from 8:00 PM) and the result day's regular session, on
made-up Alpaca consolidated bars."""

from datetime import UTC, date, datetime, time, timedelta

import pytest

from advisor.flags import alpaca, results
from advisor.flags.alpaca import SipBar
from advisor.flags.results import (
    day_result,
    dollars_by,
    price_at_eight,
    pullback_by,
    range_by,
    result,
    settle_through,
    sip_price_at,
)
from advisor.flags.rule import Night
from flags_data import NIGHT, D, T, et


def bar(day: date, hh: int, mm: int, close: float, volume: float = 1000.0, high: float | None = None,
        low: float | None = None, vw: float | None = None, open: float | None = None) -> SipBar:
    """A five-minute bar starting at hh:mm New York on `day`, as Alpaca gives it (UTC)."""
    start: datetime = et(day, hh, mm).astimezone(UTC)
    return SipBar(start, close if high is None else high, close, volume, low, vw, open)


def minute(day: date, hh: int, mm: int, close: float, high: float | None = None) -> SipBar:
    """A one-minute bar starting at hh:mm New York on `day` (the settle's bars), as Alpaca gives it (UTC)."""
    return SipBar(et(day, hh, mm).astimezone(UTC), close if high is None else high, close, 1000.0, None, None)


def test_the_numbers():
    assert (alpaca.LAG, results.SETTLE_FROM, results.OPEN_AT, results.BAD_PRINT_X) == (
        timedelta(minutes=16), time(9, 50), time(9, 30), 2.0)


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
        "status": "settled", "high": 2.4, "high_at": None, "high_change": 0.0, "end_925": 2.4, "end_change": 0.0,
        "high_8pm": None}


def test_the_cross_check_price_is_the_last_bar_complete_at_the_listing():
    bars = [bar(T, 16, 20, 2.4), bar(T, 16, 25, 2.5), bar(T, 16, 30, 2.6)]
    assert sip_price_at(bars, NIGHT, et(T, 16, 31, 20)) == 2.5


def test_the_high_runs_from_the_first_whole_minute_after_the_listing_through_the_9_29_bar():
    bars = [minute(T, 16, 26, 2.4, high=9.0),  # the listing's own minute (listed 4:26:10): never counted
            minute(T, 16, 27, 2.5, high=2.6), minute(T, 19, 59, 2.8, high=3.0),
            minute(D, 9, 29, 2.2, high=2.3), minute(D, 9, 30, 5.0, high=6.0)]  # from the open: never counted
    assert result(bars, NIGHT, et(T, 16, 26, 10), 2.4) == {
        "status": "settled", "high": 3.0, "high_at": et(T, 20, 0), "high_change": pytest.approx(0.25),
        "end_925": 2.2, "end_change": pytest.approx(2.2 / 2.4 - 1), "high_8pm": 2.3}


def test_a_high_earlier_in_the_flags_five_minutes_never_counts():
    # ENSC, Dec 21: listed 4:26:34 PM; its +5% came in the 4:25 PM five-minute bar, before the listing
    bars = [minute(T, 16, 25, 0.47, high=0.48), minute(T, 16, 26, 0.46, high=0.47), minute(T, 16, 27, 0.45, high=0.455)]
    got = result(bars, NIGHT, et(T, 16, 26, 34), 0.4571)
    assert (got["high"], got["high_at"]) == (0.455, et(T, 16, 28))
    assert got["high_change"] == pytest.approx(0.455 / 0.4571 - 1)  # under the flag price: a negative high


def test_a_listing_on_a_whole_minute_counts_that_minute():
    got = result([minute(T, 16, 26, 2.5, high=2.7)], NIGHT, et(T, 16, 26), 2.4)
    assert (got["high"], got["high_at"]) == (2.7, et(T, 16, 27))


def test_a_high_over_twice_its_close_and_the_close_before_counts_as_its_close():
    bars = [minute(T, 16, 26, 2.0), minute(T, 16, 27, 2.1, high=4.3),  # over 2 x 2.1 and 2 x 2.0: a bad print
            minute(T, 16, 28, 2.0, high=4.1)]                          # over 2 x 2.0 but not 2 x 2.1: kept
    got = result(bars, NIGHT, et(T, 16, 26, 30), 2.0)
    assert (got["high"], got["high_at"]) == (4.1, et(T, 16, 29))
    alone = result([minute(T, 16, 27, 2.1, high=4.3)], NIGHT, et(T, 16, 26, 30), 2.0)  # no bar before it
    assert alone["high"] == 2.1


def test_equal_highs_keep_the_earliest_bars_end():
    bars = [minute(T, 16, 30, 2.5), minute(T, 16, 40, 2.5)]
    assert result(bars, NIGHT, et(T, 16, 29, 10), 2.4)["high_at"] == et(T, 16, 31)


def test_no_bar_after_the_listing_keeps_the_flag_price_and_the_last_close():
    got = result([minute(T, 16, 25, 2.38)], NIGHT, et(T, 16, 26), 2.4)
    assert (got["high"], got["high_at"], got["high_change"]) == (2.4, None, 0.0)
    assert (got["end_925"], got["end_change"]) == (2.38, pytest.approx(2.38 / 2.4 - 1))


# --- 8:00 PM ---


def test_the_8_pm_price_is_the_close_of_the_last_bar_that_starts_before_8_pm():
    bars = [bar(T, 20, 0, 9.0), bar(T, 19, 40, 2.6), bar(T, 19, 55, 2.9, high=3.5), bar(D, 4, 0, 8.0)]
    assert price_at_eight(bars, NIGHT) == 2.9  # the 8:00 PM bar and D's morning are not read
    assert price_at_eight([bar(T, 17, 5, 2.4)], NIGHT) == 2.4  # quiet since: the last trade's bar


def test_without_a_bar_from_the_close_to_8_pm_there_is_no_8_pm_price():
    assert price_at_eight([], NIGHT) is None
    assert price_at_eight([bar(T, 15, 55, 2.0), bar(T, 20, 0, 2.5), bar(D, 4, 0, 2.6)], NIGHT) is None
    assert price_at_eight([bar(T, 16, 0, 2.1)], NIGHT) == 2.1  # the bar that starts at the close counts


def test_on_a_1_pm_close_the_8_pm_price_is_still_read_at_8_pm():
    t, d = date(2026, 11, 27), date(2026, 11, 30)
    night = Night(t, d, time(13, 0))
    assert price_at_eight([bar(t, 13, 5, 2.2), bar(t, 19, 50, 2.9), bar(t, 20, 0, 9.0)], night) == 2.9
    assert price_at_eight([bar(t, 12, 55, 2.0)], night) is None and price_at_eight([bar(t, 13, 0, 2.2)], night) == 2.2
    got = result([minute(t, 19, 59, 2.9, high=5.0), minute(t, 20, 0, 3.0, high=3.1), minute(d, 9, 29, 3.2)],
                 night, et(t, 13, 6), 2.2)
    assert got["high_8pm"] == 3.2


def test_the_high_from_8_pm_runs_from_the_8_00_pm_bar_through_the_9_29_am_bar():
    bars = [minute(T, 19, 59, 3.0, high=5.0), minute(T, 20, 0, 3.0, high=3.4), minute(D, 9, 29, 3.0, high=3.3),
            minute(D, 9, 30, 6.0, high=7.0)]
    assert result(bars, NIGHT, et(T, 16, 36), 2.4)["high_8pm"] == 3.4
    assert result([bars[0], bars[2], bars[3]], NIGHT, et(T, 16, 36), 2.4)["high_8pm"] == 3.3
    assert result([bars[0], bars[3]], NIGHT, et(T, 16, 36), 2.4)["high_8pm"] is None


def test_the_high_from_8_pm_does_not_depend_on_the_listing():
    bars = [minute(T, 20, 30, 3.0, high=3.4), minute(D, 6, 0, 2.8, high=2.9)]
    got = result(bars, NIGHT, et(D, 5, 6), 2.7)  # listed in the morning, after that high
    assert (got["high"], got["high_8pm"]) == (2.9, 3.4)


def test_a_bad_print_after_8_pm_counts_as_its_close_guarded_by_the_close_before_8_pm():
    alone = [minute(T, 20, 0, 1.0, high=2.5)]
    assert result(alone, NIGHT, et(T, 16, 36), 1.0)["high_8pm"] == 1.0  # no bar before it: its own close guards it
    assert result([minute(T, 19, 59, 1.1), *alone], NIGHT, et(T, 16, 36), 1.0)["high_8pm"] == 1.0
    kept = result([minute(T, 19, 59, 1.3), *alone], NIGHT, et(T, 16, 36), 1.0)  # not over 2 x the 7:59 PM close
    assert kept["high_8pm"] == 2.5


def test_the_pullback_is_the_last_close_over_the_highest_guarded_high_by_the_met_bar():
    bars = [bar(T, 16, 20, 0.95, high=1.0), bar(T, 16, 25, 1.00, high=1.20), bar(T, 16, 30, 1.02, high=1.05),
            bar(T, 16, 35, 0.50, high=9.0)]  # ends after the met bar: left out
    assert pullback_by(bars, NIGHT, et(T, 16, 35)) == pytest.approx(1.02 / 1.20, abs=1e-9)


def test_the_range_is_the_highest_guarded_high_less_the_lowest_low_over_the_vwap():
    bars = [bar(T, 16, 20, 1.1, 100, high=1.2, low=0.9, vw=1.0), bar(T, 16, 25, 1.2, 100, high=1.3, low=1.0, vw=1.2),
            bar(T, 16, 30, 5.0, 9e6, high=6.0, low=0.1, vw=5.0)]  # ends after the met bar: left out
    assert range_by(bars, NIGHT, et(T, 16, 30)) == pytest.approx(0.4 / 1.1, abs=1e-9)


def test_the_range_prices_a_bar_at_its_close_without_a_vw_and_takes_its_close_without_a_low():
    bars = [bar(T, 16, 20, 1.0, 100, high=1.1, vw=None), bar(T, 16, 25, 2.0, 300, high=2.0, low=0.8, vw=0.0)]
    assert range_by(bars, NIGHT, et(T, 16, 30)) == pytest.approx((2.0 - 0.8) / 1.75, abs=1e-9)
    without_low = [bar(T, 16, 20, 1.0, 100, high=1.1), bar(T, 16, 25, 1.2, 100, high=1.3)]
    assert range_by(without_low, NIGHT, et(T, 16, 30)) == pytest.approx((1.3 - 1.0) / 1.1, abs=1e-9)


def test_a_bad_print_counts_as_its_close_in_the_pullback_and_the_range():
    bars = [bar(T, 16, 20, 1.0, 100, high=1.1, low=0.9, vw=1.0),
            bar(T, 16, 25, 1.0, 100, high=5.0, low=1.0, vw=1.0)]  # over 2 x 1.0 and 2 x the close before: 1.0
    assert pullback_by(bars, NIGHT, et(T, 16, 30)) == pytest.approx(1.0 / 1.1, abs=1e-9)
    assert range_by(bars, NIGHT, et(T, 16, 30)) == pytest.approx(0.2, abs=1e-9)
    first = [bar(T, 16, 20, 1.0, 100, high=5.0, low=1.0, vw=1.0), bar(T, 16, 25, 1.0, 100, low=1.0, vw=1.0)]
    assert pullback_by(first, NIGHT, et(T, 16, 30)) == pytest.approx(1.0)  # no bar before it: guarded by its own


def test_without_a_complete_bar_both_are_none_and_one_bar_has_a_pullback_but_no_range():
    later = [bar(T, 16, 35, 2.0, high=2.2, low=1.9, vw=2.0)]
    for bars in ([], later):
        assert pullback_by(bars, NIGHT, et(T, 16, 35)) is None and range_by(bars, NIGHT, et(T, 16, 35)) is None
    one = [bar(T, 16, 20, 1.8, high=2.0, low=1.7, vw=1.9)]
    assert pullback_by(one, NIGHT, et(T, 16, 35)) == pytest.approx(0.9) and range_by(one, NIGHT, et(T, 16, 35)) is None


def test_the_range_is_none_when_no_share_traded():
    bars = [bar(T, 16, 20, 1.0, 0, high=1.1, low=0.9), bar(T, 16, 25, 1.0, 0, high=1.2, low=0.8)]
    assert range_by(bars, NIGHT, et(T, 16, 30)) is None


def test_a_bar_in_the_hours_between_8_pm_and_4_am_is_left_out_of_both():
    bars = [bar(T, 19, 55, 1.0, 100, high=1.0, vw=1.0), bar(D, 3, 55, 0.2, 9e6, high=3.0, low=0.1, vw=0.2),
            bar(D, 4, 0, 0.9, 100, high=1.0, vw=0.9)]
    assert pullback_by(bars, NIGHT, et(D, 4, 5)) == pytest.approx(0.9, abs=1e-9)
    assert range_by(bars, NIGHT, et(D, 4, 5)) == pytest.approx(0.1 / 0.95, abs=1e-9)


@pytest.mark.parametrize(("now", "through"), [
    (et(D, 9, 49, 59), T), (et(D, 9, 50), D), (et(D, 23, 0), D), (et(date(2026, 7, 7), 9, 50), date(2026, 7, 7))])
def test_the_settle_is_due_from_9_50_new_york(now, through):
    assert settle_through(now.astimezone(UTC)) == through


# --- the result day's regular session ---

CLOSE = time(16, 0)


def test_the_days_result_is_read_from_the_regular_sessions_bars_only():
    bars = [bar(D, 9, 25, 3.0, high=9.0, open=8.0),   # before the open
            bar(D, 15, 55, 2.2, high=2.3, open=2.1), bar(D, 9, 30, 2.5, high=2.6, open=2.4),  # in any order
            bar(D, 10, 10, 3.0, high=3.4, open=2.6),
            bar(D, 16, 0, 7.0, high=9.0, open=7.0),   # from the close on
            bar(T, 10, 0, 7.0, high=9.0, open=7.0)]   # another day
    assert day_result(bars, D, CLOSE) == {
        "day_open": 2.4, "day_high": 3.4, "day_high_at": et(D, 10, 15), "day_close": 2.2}


def test_the_earliest_bar_wins_on_equal_highs_of_the_day():
    bars = [bar(D, 9, 30, 2.0, open=2.0), bar(D, 9, 35, 2.5, high=3.0), bar(D, 11, 0, 2.6, high=3.0)]
    assert day_result(bars, D, CLOSE)["day_high_at"] == et(D, 9, 40)


def test_a_bad_print_in_the_day_counts_as_its_close_guarded_by_the_regular_bar_before_it():
    bars = [bar(D, 9, 30, 2.0, open=2.0), bar(D, 9, 35, 2.1, high=4.3),  # over 2 x 2.1 and 2 x 2.0
            bar(D, 9, 40, 2.05, high=4.15)]                              # over 2 x 2.05 but not 2 x 2.1: kept
    assert day_result(bars[:2], D, CLOSE)["day_high"] == 2.1
    assert day_result(bars, D, CLOSE)["day_high"] == 4.15
    # the first regular bar is guarded by its own close alone: the pre-market bar before it is not one of them
    first = [bar(D, 9, 25, 5.0), bar(D, 9, 30, 2.0, high=4.5, open=2.0)]
    assert day_result(first, D, CLOSE)["day_high"] == 2.0


def test_the_first_bars_high_is_guarded_by_its_own_open_too():
    # opened at 4.50 and fell to 2.00 in five minutes: 4.60 is over 2 x the close but not over 2 x the open
    bars = [bar(D, 9, 30, 2.0, high=4.6, open=4.5), bar(D, 9, 35, 1.9)]
    assert day_result(bars, D, CLOSE) == {
        "day_open": 4.5, "day_high": 4.6, "day_high_at": et(D, 9, 35), "day_close": 1.9}


def test_the_days_high_is_never_under_the_open():
    # the first bar's high is over twice both its open and its close, so it counts as its close, 2.00: the open is higher
    # than every high left, and is the high, in the first bar (stored as its end)
    bars = [bar(D, 9, 30, 2.0, high=9.5, open=4.5), bar(D, 9, 35, 2.1, high=2.3)]
    assert day_result(bars, D, CLOSE) == {
        "day_open": 4.5, "day_high": 4.5, "day_high_at": et(D, 9, 35), "day_close": 2.1}
    # a later high over the open still wins
    later = [*bars, bar(D, 11, 0, 4.6, high=4.8)]
    assert day_result(later, D, CLOSE)["day_high_at"] == et(D, 11, 5)


def test_an_early_closes_day_stops_at_1_pm():
    d = date(2026, 11, 27)
    bars = [bar(d, 9, 30, 2.0, open=1.9), bar(d, 12, 55, 2.2), bar(d, 13, 0, 5.0), bar(d, 15, 0, 6.0)]
    assert day_result(bars, d, time(13, 0)) == {
        "day_open": 1.9, "day_high": 2.2, "day_high_at": et(d, 13, 0), "day_close": 2.2}


def test_without_a_regular_bar_there_is_no_days_result():
    assert day_result([], D, CLOSE) is None
    assert day_result([bar(D, 9, 25, 2.0), bar(D, 16, 0, 2.0)], D, CLOSE) is None


def test_a_first_bar_without_an_open_opens_at_its_close():
    assert day_result([bar(D, 9, 45, 2.5), bar(D, 9, 50, 2.6, open=9.0)], D, CLOSE)["day_open"] == 2.5
