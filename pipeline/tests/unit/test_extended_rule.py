import math
from datetime import date, datetime

import pytest

from advisor.extended.rule import (
    ACTIVE_MIN,
    CONFIRM,
    CONFIRM_OF,
    DOLLAR_MIN,
    MOVE_CHECK,
    MOVE_MIN,
    PRICE_MAX,
    PRICE_MIN,
    TOP,
    base_change,
    dollar_volume,
    in_band,
    matched,
    move,
    ranked,
    result,
    split_between,
)
from advisor.extended.scan import Reading
from advisor.models import ET

J = date(2026, 12, 7)
D = date(2026, 12, 8)
AT = datetime(2026, 12, 7, 19, 30, tzinfo=ET)


def r(close: float = 2.0, price: float | None = 2.4, *, volume: float | None = 1_000_000.0, active: int = 10,
      prev: float | None = 1.6, recent: tuple[float, ...] | None = None) -> Reading:
    """A reading whose last three traded closes are all `price` unless `recent` is given (its last is the price)."""
    if recent is None:
        recent = () if price is None else (price,) * 3
    return Reading(close, AT, prev, volume, "Acme", price, AT if price is not None else None, active, recent)


def test_the_constants_are_the_specs():
    assert (PRICE_MIN, PRICE_MAX, DOLLAR_MIN, MOVE_MIN, ACTIVE_MIN, TOP) == (0.20, 20.0, 250_000.0, 0.10, 3, 30)
    assert (CONFIRM, CONFIRM_OF, MOVE_CHECK) == (2, 3, 3.0)


@pytest.mark.parametrize(("close", "volume", "inside"), [
    (0.20, 2_000_000, True), (20.0, 20_000, True), (0.19, 2_000_000, False), (20.01, 1_000_000, False),
    (2.5, 100_000, True),  # exactly $250,000 traded
    (2.5, 99_999, False), (2.5, None, False), (2.5, 0, False),
])
def test_the_band_is_spike_watchs_price_band_and_250_000_dollars_traded(close, volume, inside):
    assert in_band(r(close, volume=volume)) is inside


def test_move_base_change_and_dollar_volume():
    reading = r(2.0, 2.66, volume=1_000_000.0, prev=1.6)
    assert move(reading) == pytest.approx(0.33)
    assert base_change(reading) == pytest.approx(0.25)
    assert dollar_volume(reading) == 2_000_000.0
    assert move(r(price=None)) is None
    assert base_change(r(prev=None)) is None
    assert dollar_volume(r(volume=None)) is None


@pytest.mark.parametrize(("close", "price"), [(1.0, 1.1), (0.3, 0.33), (2.0, 2.2), (19.9, 21.89)])
def test_exactly_ten_percent_up_matches_whatever_the_floating_point(close, price):
    assert matched(r(close, price))


@pytest.mark.parametrize(("reading", "listed"), [
    (r(2.0, 2.19), False),  # +9.5%
    (r(2.0, 1.5), False),  # down
    (r(2.0, None, active=0), False),  # no trade in the session
    (r(2.0, 3.0, active=ACTIVE_MIN), True),
    (r(2.0, 3.0, active=ACTIVE_MIN - 1), False),  # one or two stray prints
    (r(25.0, 40.0), False),  # out of the band
    (r(2.0, 3.0, volume=10_000), False),  # too little traded on J
    (r(2.0, math.nan), False),
])
def test_matched_needs_the_band_the_move_and_three_bars_with_a_trade(reading, listed):
    assert matched(reading) is listed


def test_one_stray_print_after_flat_trading_is_not_matched():
    # the bars right after the close are ordinary trades: three of them flat, then one odd print at +40%
    stray = r(2.0, 2.8, active=4, recent=(2.0, 2.02, 2.8))
    assert stray.active >= ACTIVE_MIN and move(stray) >= MOVE_MIN
    assert not matched(stray)


@pytest.mark.parametrize("recent", [
    (2.0, 2.3, 2.4),  # the last two hot
    (2.3, 2.0, 2.4),  # the first and the last
    (2.2, 2.2, 2.2),  # exactly +10% three times
])
def test_two_of_the_last_three_traded_bars_up_ten_percent_confirm_the_move(recent):
    assert matched(r(2.0, recent[-1], recent=recent))


def test_the_last_price_must_itself_be_up_ten_percent():
    assert not matched(r(2.0, 2.1, recent=(2.4, 2.4, 2.1)))  # two hot bars, but it fell back under +10%


def test_ranked_by_move_ties_by_symbol_and_only_matched():
    readings = {
        "CCC": r(1.0, 1.5), "AAA": r(2.0, 3.0), "BBB": r(0.3, 0.45),  # all +50%, so by symbol
        "TOP": r(1.0, 3.0), "LOW": r(1.0, 1.1), "OUT": r(1.0, 1.05), "THIN": r(1.0, 2.0, active=1),
    }
    assert ranked(readings) == ["TOP", "AAA", "BBB", "CCC", "LOW"]


def test_ranked_keeps_every_match_for_the_caller_to_cut():
    readings = {f"S{k:02d}": r(1.0, 1.2 + k / 100) for k in range(TOP + 5)}
    got = ranked(readings)
    assert len(got) == TOP + 5 and got[:2] == ["S34", "S33"]


def test_split_between_is_after_the_first_day_and_on_or_before_the_last():
    events = [(date(2026, 12, 1), 0.1)]
    assert not split_between(events, J, D)
    assert split_between([(D, 0.1)], J, D)
    assert not split_between([(J, 0.1)], J, D)  # on J: J's close already carries it
    assert not split_between([(date(2026, 12, 9), 0.1)], J, D)
    assert split_between([(date(2026, 12, 9), 0.1)], J, None)  # no last day: any split after J
    assert not split_between([], J, None)


def test_result_maths_from_the_listing_price():
    got = result(2.0, open=2.1, high=2.6, low=1.8, close=1.9)
    assert got == {"r_open": 2.1, "r_high": 2.6, "r_low": 1.8, "r_close": 1.9,
                   "high_change": pytest.approx(0.3), "close_change": pytest.approx(-0.05),
                   "up30": True, "up50": False, "status": "settled"}


@pytest.mark.parametrize(("price", "high", "up30", "up50"), [
    (2.97, 3.861, True, False),  # exactly 1.30 x, though 2.97 * 1.3 is 3.8610000000000004
    (2.97, 4.455, True, True),  # exactly 1.50 x
    (2.97, 3.86, False, False),
    (1.0, 1.4999, True, False),
])
def test_up30_and_up50_are_the_highs_at_130_and_150_percent_of_the_listing_price(price, high, up30, up50):
    got = result(price, open=price, high=high, low=price, close=price)
    assert (got["up30"], got["up50"]) == (up30, up50)


@pytest.mark.parametrize("bad", [math.nan, math.inf, 0.0, -1.0])
def test_a_result_bar_without_usable_numbers_is_no_price(bad):
    assert result(2.0, open=2.1, high=bad, low=1.8, close=1.9) == {"status": "no_price"}
    assert result(2.0, open=bad, high=2.5, low=1.8, close=1.9) == {"status": "no_price"}
