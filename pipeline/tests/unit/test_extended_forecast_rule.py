"""Pre-market forecast: reading T's bars, the band and checks, the two orders and the morning's result.

The study's numbers themselves are checked on real stock-days in test_extended_forecast_parity.py; these are the
edges, on made-up bars.
"""

import math
import statistics
from datetime import date, datetime, time, timedelta

import pytest

from advisor.extended.forecast_rule import (
    DailyRow,
    Intraday,
    Scored,
    chance_order,
    covers,
    intraday,
    morning_result,
    movers_order,
    premarket_bars,
    score,
    spiked,
)
from advisor.models import ET
from advisor.schedule import sessions_between

T = date(2026, 12, 7)  # Monday
T1 = date(2026, 12, 8)
FRI = date(2026, 12, 4)
BLACK_FRI = date(2026, 11, 27)  # a 1 PM close


def at(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def answer(*bars: tuple) -> dict:
    """Yahoo's spark shape; bars are (day, hh, mm[, ss], close)."""
    return {"meta": {"symbol": "ACME"},
            "timestamp": [int(at(b[0], *b[1:-1]).timestamp()) for b in bars],
            "indicators": {"quote": [{"close": [b[-1] for b in bars]}]}}


# --- T's bars ---


def test_t_s_bars_give_the_last_regular_close_the_last_hour_price_and_the_after_hours_bars():
    got = intraday(answer(
        (FRI, 19, 55, 9.0),  # another day
        (T, 3, 55, 9.0),  # before 4:00 AM
        (T, 7, 0, 1.9),  # pre-market: the last-hour price when nothing trades before 3:00 PM
        (T, 9, 30, 2.0),
        (T, 15, 0, 2.1),  # the bar 60 minutes before the close
        (T, 15, 5, 2.2),
        (T, 15, 55, 2.3),  # the last regular bar
        (T, 16, 0, 2.5),  # after hours
        (T, 16, 5, None),  # no trade
        (T, 17, 30, 2.9),
        (T, 18, 0, 2.7),
        (T, 19, 55, 2.6),  # the last bar the forecast reads
        (T, 20, 0, 9.0),  # past 8 PM
    ), T, time(16, 0))
    assert got == Intraday(reg_last=2.3, p_last_hour=2.1, post_n=4, post_last=2.6, post_max=2.9,
                           post_last_end=at(T, 20, 0))


def test_off_grid_ticks_repeats_and_bad_closes_are_left_out():
    got = intraday(answer(
        (T, 15, 55, 2.0),
        (T, 16, 0, 2.4),
        (T, 16, 0, 2.5),  # the same start again: the later one stands
        (T, 16, 7, 9.0),  # off the 5-minute grid
        (T, 16, 10, 30, 9.0),  # a live tick
        (T, 16, 15, 0.0),  # not above 0
        (T, 16, 20, float("nan")),
        (T, 16, 25, "3.0"),
        (T, 16, 30, True),
    ), T, time(16, 0))
    assert (got.post_n, got.post_last, got.post_max) == (1, 2.5, 2.5)


def test_an_early_close_moves_the_regular_session_the_last_hour_and_after_hours():
    got = intraday(answer((BLACK_FRI, 11, 55, 1.0), (BLACK_FRI, 12, 0, 1.1), (BLACK_FRI, 12, 55, 1.2),
                          (BLACK_FRI, 13, 0, 1.5), (BLACK_FRI, 16, 0, 1.6)), BLACK_FRI, time(13, 0))
    assert (got.reg_last, got.p_last_hour, got.post_n, got.post_last) == (1.2, 1.1, 2, 1.6)


def test_an_answer_with_more_closes_than_times_is_none_and_one_without_bars_is_empty():
    bad = answer((T, 16, 0, 2.0))
    bad["indicators"]["quote"][0]["close"].append(2.1)
    assert intraday(bad, T, time(16, 0)) is None
    assert premarket_bars(bad, T) is None and not covers(bad, T)
    empty = {"meta": {}, "timestamp": None, "indicators": {"quote": [{"close": None}]}}
    assert intraday(empty, T, time(16, 0)) == Intraday(None, None, 0, None, None, None)


def test_a_bar_past_the_last_close_has_no_trade():
    resp = answer((T, 16, 0, 2.0), (T, 16, 5, 2.2))
    resp["indicators"]["quote"][0]["close"].pop()
    assert intraday(resp, T, time(16, 0)).post_n == 1


# --- the band, the checks and the inputs ---

SESSIONS = sessions_between(date(2026, 8, 28), T)


def rows(closes: list[float], volume: float = 1_000_000.0, splits: dict[int, float] | None = None) -> list[DailyRow]:
    """Daily rows on the last len(closes) sessions through T; `splits` by sessions before T (0 is T)."""
    days = SESSIONS[-len(closes):]
    splits = splits or {}
    return [DailyRow(d, c, volume, splits.get(len(closes) - 1 - k, 0.0))
            for k, (d, c) in enumerate(zip(days, closes, strict=True))]


QUIET = Intraday(reg_last=2.0, p_last_hour=2.0, post_n=0, post_last=None, post_max=None, post_last_end=None)


def test_a_stock_with_after_hours_trades_gets_the_studys_twelve_inputs_and_shown_values():
    closes = [1.0 + 0.01 * (k % 7) for k in range(39)] + [1.6, 2.0]
    day = Intraday(reg_last=2.02, p_last_hour=1.9, post_n=3, post_last=2.4, post_max=2.6,
                   post_last_end=at(T, 19, 0))
    got = score(T, time(16, 0), day, rows(closes, splits={12: 0.1}), SESSIONS)
    assert isinstance(got, Scored)
    med = statistics.median([c * 1_000_000.0 for c in closes[-20:]])
    returns = [math.log(closes[k] / closes[k - 1]) for k in range(len(closes) - 20, len(closes))]
    mean = sum(returns) / 20
    assert got.features == pytest.approx({
        "day_chg": math.log(2.0 / 1.6), "ah_move": math.log(2.4 / 2.0), "ah_high": math.log(2.6 / 2.0),
        "ah_n": math.log(4), "ah_fade": math.log(2.4 / 2.6), "last_hour": math.log(2.02 / 1.9),
        "log_price": math.log(2.0), "log_dv": math.log(2_000_000.0),
        "rel_dv": math.log(2_000_000.0 / med),
        "chg_5d": math.log(2.0 / closes[-6]),
        "vol_20": math.sqrt(sum((r - mean) ** 2 for r in returns) / 19),
        "rsplit_30": 1.0,  # a 1-for-10 twelve sessions ago
    }, rel=1e-12)
    assert (got.t_close, got.dollar_volume, got.ah_bars, got.ah_price, got.ah_at) == (
        2.0, 2_000_000.0, 3, 2.4, at(T, 19, 0))
    assert got.day_change == pytest.approx(0.25)
    assert (got.ah_move, got.ah_high) == pytest.approx((0.2, 0.3))
    assert got.dollar_multiple == pytest.approx(2_000_000.0 / med)


def test_without_after_hours_trades_the_after_hours_inputs_are_zero():
    got = score(T, time(16, 0), QUIET, rows([1.8] * 30 + [2.0]), SESSIONS)
    assert [got.features[k] for k in ("ah_move", "ah_high", "ah_n", "ah_fade")] == [0.0, 0.0, 0.0, 0.0]
    assert (got.ah_move, got.ah_high, got.ah_price, got.ah_at, got.ah_bars) == (None, None, None, None, 0)
    assert got.features["rsplit_30"] == 0.0 and got.features["vol_20"] == pytest.approx(
        math.sqrt(math.log(2.0 / 1.8) ** 2 / 20))


def test_missing_inputs_are_none():
    # no regular trade on T, no T-1 bar, a 20-session median of 0, fewer than 5 returns
    day = Intraday(reg_last=None, p_last_hour=None, post_n=0, post_last=None, post_max=None, post_last_end=None)
    few = [DailyRow(SESSIONS[-k], 1.0, 0.0) for k in (8, 6, 5, 4, 3)] + [DailyRow(T, 2.0, 200_000.0)]
    got = score(T, time(16, 0), day, few, SESSIONS)
    assert {k for k, v in got.features.items() if v is None} == {"day_chg", "last_hour", "rel_dv", "vol_20"}
    assert got.day_change is None and got.dollar_multiple is None
    assert got.features["chg_5d"] == pytest.approx(math.log(2.0))


def test_the_last_hour_price_falls_back_to_t_1s_close():
    day = Intraday(reg_last=2.2, p_last_hour=None, post_n=0, post_last=None, post_max=None, post_last_end=None)
    got = score(T, time(16, 0), day, rows([1.0] * 30 + [2.0, 2.0]), SESSIONS)
    assert got.features["last_hour"] == pytest.approx(math.log(1.1))


@pytest.mark.parametrize(("close", "volume", "kept"), [
    (0.20, 2_000_000.0, True),
    (0.1999999999, 2_000_000.0, True),  # within the tolerance
    (0.199, 2_000_000.0, False),
    (20.0, 100_000.0, True),
    (20.01, 100_000.0, False),
    (2.0, 125_000.0, True),  # exactly $250,000
    (2.0, 124_999.0, False),
    (2.0, math.nan, False),
])
def test_the_band_is_t_s_close_and_dollar_volume(close, volume, kept):
    data = rows([close] * 30)[:-1] + [DailyRow(T, close, volume)]
    got = score(T, time(16, 0), Intraday(close, close, 0, None, None, None), data, SESSIONS)
    assert isinstance(got, Scored) is kept and (kept or got == "band")


def test_no_daily_bar_on_t_is_out():
    assert score(T, time(16, 0), QUIET, rows([2.0] * 30)[:-1], SESSIONS) == "no_bar"


def test_the_band_uses_the_close_as_it_traded_before_a_later_split():
    later = date(2026, 12, 9)
    sessions = sessions_between(SESSIONS[0], later)
    data = rows([30.0] * 31) + [DailyRow(T1, 3.0, 1e6), DailyRow(later, 3.0, 1e6, 0.1)]
    got = score(T, time(16, 0), Intraday(30.0, 30.0, 0, None, None, None), data, sessions)
    assert isinstance(got, Scored) and got.t_close == pytest.approx(3.0)  # 30 adjusted x 0.1
    assert got.features["log_price"] == pytest.approx(math.log(3.0))


@pytest.mark.parametrize(("back", "out"), [(0, True), (5, True), (6, False)])
def test_a_split_t_5_through_t_drops_the_stock(back, out):
    got = score(T, time(16, 0), QUIET, rows([2.0] * 31, splits={back: 2.0}), SESSIONS)
    assert (got == "split") is out


@pytest.mark.parametrize(("reg_last", "out"), [(2.0 / 1.15 * 0.999, True), (1.74, False), (2.35, False),
                                              (2.31, False), (2.36, True), (None, False)])
def test_a_daily_close_more_than_15_percent_from_the_last_5_minute_close_drops_the_stock(reg_last, out):
    day = Intraday(reg_last, reg_last, 0, None, None, None)
    got = score(T, time(16, 0), day, rows([2.0] * 31), SESSIONS)
    assert (got == "check") is out


# --- the orders ---


def scored(ah_move: float | None, day_change: float | None) -> Scored:
    return Scored(features={}, t_close=1.0, day_change=day_change, dollar_volume=1e6, dollar_multiple=None,
                  ah_bars=0 if ah_move is None else 3, ah_move=ah_move, ah_high=ah_move, ah_price=None, ah_at=None)


def test_the_movers_order_is_after_hours_move_then_day_change_then_symbol():
    got = movers_order({
        "DDD": scored(None, 0.5), "AAA": scored(0.1, -0.2), "BBB": scored(0.3, 0.0), "CCC": scored(0.1, 0.9),
        "EEE": scored(-0.2, 0.0), "FFF": scored(None, None), "GGG": scored(None, 0.7), "AAB": scored(None, None),
    })
    # after-hours traders first by their move (ties A-Z), then the rest by day change, unknown last (A-Z)
    assert got == ["BBB", "AAA", "CCC", "EEE", "GGG", "DDD", "AAB", "FFF"]


def test_the_chance_order_breaks_ties_in_the_movers_order():
    movers = ["CCC", "AAA", "BBB", "DDD"]
    assert chance_order({"AAA": 0.2, "BBB": 0.5, "CCC": 0.2, "DDD": 0.01}, movers) == ["BBB", "CCC", "AAA", "DDD"]


# --- the morning's result ---


def bars(*closes: float, start: tuple[int, int] = (4, 0)) -> list[tuple[datetime, float]]:
    first = at(T1, *start)
    return [(first + timedelta(minutes=5 * k), c) for k, c in enumerate(closes)]


def test_a_spike_is_2_of_3_consecutive_traded_bars_after_r_at_10_percent_over_it():
    got = morning_result(bars(1.0, 1.05, 1.10, 1.02, 1.12, 0.98))
    assert got == {"r_price": 1.0, "r_at": at(T1, 4, 5), "end_price": 0.98, "end_change": pytest.approx(-0.02),
                   "high_change": pytest.approx(0.12), "spiked": True, "status": "settled"}


@pytest.mark.parametrize(("closes", "hit"), [
    ((1.0, 1.10, 1.10, 1.0), True),
    ((1.0, 1.10, 1.0, 1.0, 1.10), False),  # 2 hot bars, never 2 within 3
    ((1.0, 1.0999999999, 1.11, 1.0), True),  # within the tolerance
    ((1.0, 1.099, 1.11, 1.0), False),
    ((1.0, 1.5, 1.5), False),  # fewer than 3 bars after R
    ((1.0, 1.0, 1.0, 1.5), False),  # one hot bar
])
def test_the_spike_rule(closes, hit):
    assert morning_result(bars(*closes))["spiked"] is hit


def test_a_spike_only_in_the_first_bar_does_not_count():
    # the stock gapped up overnight: the first pre-market trade is R, so the jump to it is not a spike
    got = morning_result(bars(1.5, 1.5, 1.52, 1.49))
    assert got["spiked"] is False and got["r_price"] == 1.5 and got["high_change"] == pytest.approx(1.52 / 1.5 - 1)


def test_one_pre_market_trade_is_r_and_the_end():
    got = morning_result(bars(2.0, start=(9, 25)))
    assert (got["r_price"], got["r_at"], got["end_price"], got["end_change"], got["high_change"], got["spiked"]) == (
        2.0, at(T1, 9, 30), 2.0, 0.0, 0.0, False)


def test_no_pre_market_trade_is_no_trade_and_not_a_spike():
    assert morning_result([]) == {"status": "no_trade", "spiked": False}


def test_the_pre_market_bars_run_from_4_00_through_the_9_25_bar_on_t_1():
    resp = answer((T, 19, 55, 9.0), (T1, 3, 55, 9.0), (T1, 4, 0, 1.0), (T1, 9, 25, 1.2), (T1, 9, 30, 9.0))
    assert premarket_bars(resp, T1) == [(at(T1, 4, 0), 1.0), (at(T1, 9, 25), 1.2)]
    assert covers(resp, T1) and not covers(answer((T, 19, 55, 9.0)), T1)
    assert covers({"timestamp": [int(at(T1, 9, 30).timestamp())], "indicators": {"quote": [{"close": [None]}]}}, T1)


def test_an_answer_with_times_on_t_1_but_fewer_closes_or_none_does_not_reach_it():
    # its T+1 bars cannot be read: no answer (the row waits), never "no pre-market trade"
    short = answer((T, 19, 55, 1.0), (T1, 4, 0, 1.0), (T1, 4, 5, 1.1))
    short["indicators"]["quote"][0]["close"].pop()
    assert not covers(short, T1)
    for indicators in ({"quote": [{"close": None}]}, {"quote": [{}]}, {}):
        missing = answer((T1, 4, 0, 1.0), (T1, 4, 5, 1.1))
        missing["indicators"] = indicators
        assert not covers(missing, T1)


def test_spiked_needs_three_bars():
    assert not spiked([1.2, 1.2], 1.0) and spiked([1.2, 1.2, 1.0], 1.0)
