"""Pre-market movers: the reading's traded bars and the 5-of-6 activity rule, on made-up Yahoo answers."""

from datetime import UTC, date

import pytest

from advisor.extended import rule as old
from advisor.extended.rule import dollar_volume, move
from advisor.extended.scan import pre_window, reading, traded_reading
from advisor.flags.alpaca import SipBar
from advisor.movers import rule
from advisor.movers.rule import Candidate, bar_starts, candidate, matched, on_bars, ranked
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN
from movers_data import D, J, answer, et, every5

W = pre_window(D, et(D, 7, 31))  # an on-time 7:30 build

# reproduces the spec's 2026-12-10 example stock, under a made-up symbol
ZCN = answer(0.3124, [(6, 55, 0.3733), (7, 0, 0.45), (7, 5, 0.52), (7, 10, 0.60), (7, 15, 0.66), (7, 20, 0.72),
                      (7, 25, 0.7751), (7, 30, 0.80)], volume=201_000.0)


def test_the_constants_are_the_specs():
    assert (rule.RECENT_BARS, rule.ACTIVE_MIN) == (6, 5)
    assert (old.MOVE_MIN, old.CONFIRM, old.CONFIRM_OF, old.MOVE_CHECK, old.TOP) == (0.10, 2, 3, 3.0, 30)
    assert (old.PARTIAL_BELOW, old.FAILED_BELOW, old.UP30_X, old.UP50_X) == (0.80, 0.20, 1.30, 1.50)
    assert (PRICE_MIN, PRICE_MAX) == (0.20, 20.0)  # `old` is advisor.extended.rule


def test_traded_reading_is_readings_reading_with_the_traded_bars_starts():
    got, starts = traded_reading(ZCN, J, W)
    assert got == reading(ZCN, J, W)
    assert starts == (et(D, 6, 55), *(et(D, 7, m) for m in range(0, 30, 5)))  # the 7:30 bar is still forming
    quiet = answer(2.00, [])
    assert traded_reading(quiet, J, W) == (reading(quiet, J, W), ())
    assert traded_reading({"meta": {}}, J, W) is None


def test_the_last_six_bars_are_the_ones_most_recently_complete_at_the_cutoff():
    on_time = tuple(et(D, 7, m) for m in (0, 5, 10, 15, 20, 25))
    assert bar_starts(et(D, 7, 31)) == bar_starts(et(D, 7, 30)) == bar_starts(et(D, 7, 34, 59)) == on_time
    assert bar_starts(et(D, 7, 44)) == tuple(et(D, 7, m) for m in (10, 15, 20, 25, 30, 35))  # a late build
    assert bar_starts(et(D, 7, 1))[0] == et(D, 6, 30)


def test_the_stock_that_started_it_is_not_listed_at_7_00_and_is_at_7_30():
    at_7 = candidate(ZCN, J, pre_window(D, et(D, 7, 1)))
    assert (at_7.reading.price, at_7.reading.active, at_7.last_active) == (0.3733, 1, 1)
    assert move(at_7.reading) == pytest.approx(0.195, abs=0.001) and not matched(at_7)  # one bar, up 19.5%
    at_730 = candidate(ZCN, J, W)
    assert (at_730.reading.price, at_730.reading.price_at, at_730.reading.active, at_730.last_active) == (
        0.7751, et(D, 7, 30), 7, 6)
    assert move(at_730.reading) == pytest.approx(1.481, abs=0.001) and matched(at_730)
    assert dollar_volume(at_730.reading) == pytest.approx(62_792.4)  # under $250,000 the day before: no floor


@pytest.mark.parametrize(("empty", "active", "listed"), [((), 6, True), ((10,), 5, True), ((10, 20), 4, False)])
def test_a_trade_in_five_of_the_last_six_bars_is_enough(empty, active, listed):
    bars = [(7, m, 2.40) for m in range(0, 30, 5) if m not in empty]
    got = candidate(answer(2.00, bars), J, W)
    assert got.last_active == active and matched(got) is listed


def test_at_a_late_cutoff_the_six_bars_move_with_it():
    late = pre_window(D, et(D, 7, 44))
    early = every5((7, 0), (7, 25), 2.40)  # traded from 7:00 to 7:25, then went quiet
    got = candidate(answer(2.00, early), J, late)
    assert got.last_active == 4 and not matched(got)  # of 7:10 to 7:35, the 7:30 and 7:35 bars are empty
    got = candidate(answer(2.00, [*early, (7, 30, 2.40), (7, 35, 2.40), (7, 40, 9.99)]), J, late)
    assert (got.last_active, got.reading.price, got.reading.price_at) == (6, 2.40, et(D, 7, 40)) and matched(got)


def test_the_forming_bar_and_the_live_tick_count_for_nothing():
    resp = answer(2.00, [(7, 0, 2.40), (7, 5, 2.40), (7, 10, 2.40), (7, 15, 2.40), (7, 30, 2.60)])
    resp["timestamp"].append(int(et(D, 7, 31, 12).timestamp()))  # Yahoo's live tick, off the 5-minute grid
    resp["indicators"]["quote"][0]["close"].append(2.60)
    got = candidate(resp, J, pre_window(D, et(D, 7, 31, 30)))
    assert (got.last_active, got.reading.price) == (4, 2.40) and not matched(got)


@pytest.mark.parametrize(("base", "price", "listed"), [
    (0.20, 0.22, True), (0.19, 0.25, False), (20.0, 22.0, True), (20.01, 30.0, False),  # the band is yesterday's close
    (2.00, 2.20, True), (2.00, 2.19, False),  # exactly +10% is in
])
def test_the_price_band_and_the_ten_percent_move(base, price, listed):
    assert matched(candidate(answer(base, every5((7, 0), (7, 25), price)), J, W)) is listed


def test_one_stray_print_cannot_list_a_stock_and_there_is_no_dollar_floor():
    stray = [*every5((7, 0), (7, 20), 2.02), (7, 25, 2.60)]  # 1 of the last 3 traded bars is 10% up
    assert not matched(candidate(answer(2.00, stray), J, W))
    for volume in (100.0, None):  # US$200 traded yesterday, or no volume from Yahoo at all
        got = candidate(answer(2.00, every5((7, 0), (7, 25), 2.40), volume=volume), J, W)
        assert matched(got) and dollar_volume(got.reading) == (None if volume is None else 200.0)


def test_no_close_on_the_session_before_is_no_candidate():
    stale = answer(2.00, every5((7, 0), (7, 25), 2.40), base_day=date(2026, 12, 4))  # last traded on Friday
    assert candidate(stale, J, W) is None


def test_ranked_is_by_move_then_symbol_and_only_the_matched():
    def c(base: float, price: float) -> Candidate:
        return candidate(answer(base, every5((7, 0), (7, 25), price)), J, W)

    found = {"BBB": c(2.00, 2.60), "AAA": c(1.00, 1.30), "CCC": c(1.00, 1.50), "FLAT": c(2.00, 2.05)}
    assert ranked(found) == ["CCC", "AAA", "BBB"]


# --- the high from the listing (owner 2026-12-23) ---


def sip(hh: int, mm: int, high: float, close: float):
    """A one-minute consolidated bar on D starting at hh:mm New York time."""
    from advisor.flags.alpaca import SipBar

    return SipBar(start=et(D, hh, mm), high=high, close=close, volume=1000.0)


CLOSE_AT = et(D, 16, 0)


def test_the_listed_high_runs_from_the_first_whole_minute_after_the_listing_through_the_last_bar_before_the_close():
    bars = [sip(7, 1, 9.0, 1.0), sip(7, 2, 1.6, 1.5), sip(8, 5, 1.9, 1.7), sip(10, 0, 1.8, 1.6),
            sip(15, 59, 1.2, 1.1), sip(16, 0, 5.0, 4.0)]
    # listed at 7:01:30: the 7:01 bar holds trades from before the listing; the 4:00 PM bar is after the close
    got = rule.listed_high(bars, et(D, 7, 1).replace(second=30), CLOSE_AT, 1.25)
    assert got == {"listed_high": 1.9, "listed_high_at": et(D, 8, 6), "listed_high_change": pytest.approx(1.9 / 1.25 - 1)}


def test_a_listing_on_a_whole_minute_counts_that_minute():
    got = rule.listed_high([sip(7, 30, 2.0, 1.9), sip(7, 31, 1.8, 1.8)], et(D, 7, 30), CLOSE_AT, 1.6)
    assert (got["listed_high"], got["listed_high_at"]) == (2.0, et(D, 7, 31))


def test_equal_highs_keep_the_earliest_and_a_bad_print_counts_as_its_close():
    bars = [sip(8, 0, 1.5, 1.4), sip(8, 1, 9.0, 1.45), sip(9, 0, 1.5, 1.3)]  # 9.0: over 2x its close and the one before
    got = rule.listed_high(bars, et(D, 7, 59), CLOSE_AT, 1.0)
    assert (got["listed_high"], got["listed_high_at"]) == (1.5, et(D, 8, 1))


def test_no_trade_after_the_listing_keeps_the_listed_price_and_no_time():
    got = rule.listed_high([sip(7, 0, 1.5, 1.4)], et(D, 7, 5), CLOSE_AT, 1.2)
    assert got == {"listed_high": 1.2, "listed_high_at": None, "listed_high_change": 0.0}


def test_a_high_below_the_listed_price_is_stored_as_it_traded():
    got = rule.listed_high([sip(7, 6, 0.95, 0.9)], et(D, 7, 5), CLOSE_AT, 1.0)
    assert got["listed_high"] == 0.95 and got["listed_high_change"] == pytest.approx(-0.05)


# --- the high from the listing to the open (owner 2026-12-28) ---

OPEN_AT = et(D, 9, 30)


def test_the_pre_high_runs_from_the_first_whole_minute_after_the_listing_through_the_last_bar_before_the_open():
    bars = [sip(7, 1, 9.0, 1.0), sip(7, 2, 1.6, 1.5), sip(8, 5, 1.9, 1.7), sip(9, 29, 1.8, 1.6), sip(9, 30, 5.0, 4.0),
            sip(10, 0, 6.0, 5.0)]
    # listed at 7:01:30: the 7:01 bar holds trades from before the listing; the 9:30 bar is the regular session's
    got = rule.pre_high(bars, et(D, 7, 1).replace(second=30), OPEN_AT, 1.25)
    assert got == {"pre_high": 1.9, "pre_high_at": et(D, 8, 6), "pre_high_change": pytest.approx(1.9 / 1.25 - 1)}


def test_no_trade_between_the_listing_and_the_open_keeps_the_listed_price_and_no_time():
    got = rule.pre_high([sip(9, 0, 1.5, 1.4), sip(9, 30, 2.0, 1.9)], et(D, 9, 3), OPEN_AT, 1.2)
    assert got == {"pre_high": 1.2, "pre_high_at": None, "pre_high_change": 0.0}


def test_the_pre_high_keeps_the_bad_print_guard_and_a_high_below_the_listed_price():
    bars = [sip(8, 0, 1.5, 1.4), sip(8, 1, 9.0, 1.45)]  # 9.0: over 2x its close and the one before
    got = rule.pre_high(bars, et(D, 7, 59), OPEN_AT, 1.0)
    assert (got["pre_high"], got["pre_high_at"]) == (1.5, et(D, 8, 1))
    below = rule.pre_high([sip(7, 6, 0.95, 0.9)], et(D, 7, 5), OPEN_AT, 1.0)
    assert below["pre_high"] == 0.95 and below["pre_high_change"] == pytest.approx(-0.05)


# --- a morning read on Alpaca's bars (Yahoo sent no pre-market bars) ---


def five(hh: int, mm: int, close: float, ss: int = 0, day: date = D) -> SipBar:
    return SipBar(et(day, hh, mm, ss).astimezone(UTC), close, close, 500.0)


def test_alpacas_bars_are_read_as_yahoos_are_with_yahoos_base():
    base = candidate(answer(2.00, [], volume=150_000.0), J, W)
    bars = [five(3, 55, 9.0), five(16, 0, 9.0, day=J),  # before the pre-market; the session before
            five(6, 55, 2.10), *(five(7, m, 2.40) for m in (0, 5, 10, 20, 25)),
            five(7, 27, 9.0, 30), five(7, 30, 9.0), five(7, 15, 0.0)]  # off the grid; still forming at 7:31; no price
    got = on_bars(base, bars, W)
    assert got == candidate(answer(2.00, [(6, 55, 2.10), *((7, m, 2.40) for m in (0, 5, 10, 20, 25))],
                                   volume=150_000.0), J, W)
    assert (got.reading.price, got.reading.price_at, got.reading.active, got.last_active) == (2.40, et(D, 7, 30), 6, 5)
    assert matched(got)
    assert on_bars(base, [], W) == base and on_bars(got, [], W) == base  # no bar: no price, whatever it had
