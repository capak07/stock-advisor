"""After-hours forecast: reading T's bars by 4:10 PM, the band and checks, the two orders and the evening's result.

The study's numbers themselves are checked on real stock-days in test_afterhours_parity.py; these are the edges, on
made-up bars.
"""

import math
from dataclasses import replace
from datetime import date, datetime, time
from math import log

import pytest

from advisor.extended import afterhours_model
from advisor.extended.afterhours_rule import (
    Day410,
    Scored410,
    chance_order,
    evening_bars,
    evening_result,
    intraday,
    movers_order,
    reaches,
    score,
)
from advisor.extended.forecast_rule import DailyRow
from advisor.models import ET
from advisor.schedule import sessions_between

FRI, T = date(2026, 12, 4), date(2026, 12, 7)  # T is a Monday
T1 = date(2026, 12, 8)


def et(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def answer(bars: list[tuple]) -> dict:
    """Yahoo's spark shape; bars are (day, hh, mm, close)."""
    return {"meta": {"symbol": "ACME"},
            "timestamp": [int(et(d, hh, mm).timestamp()) for d, hh, mm, _ in bars],
            "indicators": {"quote": [{"close": [c for *_, c in bars]}]}}


SESSIONS = sessions_between(date(2026, 8, 20), T)
ROWS = [DailyRow(d, 2.00, 1_000_000.0) for d in SESSIONS[-41:-1]]  # the 40 sessions through FRI
BARS = [(FRI, 15, 55, 1.90), (FRI, 16, 0, 1.95), (FRI, 19, 55, 2.05), (FRI, 20, 0, 9.0),
        (T, 4, 0, 2.10), (T, 9, 25, 2.20), (T, 9, 30, 2.00), (T, 12, 0, 2.60), (T, 15, 0, 2.40), (T, 15, 25, 2.50),
        (T, 15, 30, 2.70), (T, 15, 55, 2.80), (T, 16, 0, 2.85), (T, 16, 5, 2.90), (T, 16, 10, 9.0)]
DAY = Day410(reg_n=4, reg_first=2.00, reg_last=2.50, reg_low=2.00, reg_high=2.60, p_300=2.40, pre_n=2,
             pre_last=2.20, close_last=2.80, prev_reg_last=1.90, prev_post_n=2, prev_post_last=2.05)


def with_row(rows: list[DailyRow], row: DailyRow) -> list[DailyRow]:
    """`rows` with `row` in place of the one on its day (or added, in day order)."""
    return sorted([r for r in rows if r.day != row.day] + [row], key=lambda r: r.day)


# --- T's bars ---


def test_intraday_reads_t_through_the_3_25_bar_and_t_minus_1s_evening():
    assert intraday(answer(BARS), T, FRI, time(16, 0)) == DAY


def test_bars_from_4_10_on_and_the_live_tick_change_nothing():
    later = BARS + [(T, 16, 15, 9.0), (T, 19, 55, 9.0)]
    tick = answer(later)
    tick["timestamp"].append(int(et(T, 16, 12).timestamp()) + 30)
    tick["indicators"]["quote"][0]["close"].append(9.0)
    assert intraday(tick, T, FRI, time(16, 0)) == DAY


def test_after_an_early_close_t_minus_1s_after_hours_start_at_1_pm():
    bars = [(FRI, 12, 55, 1.90), (FRI, 13, 0, 1.95), (FRI, 15, 55, 2.05), (T, 9, 30, 2.00)]
    got = intraday(answer(bars), T, FRI, time(13, 0))
    assert (got.prev_reg_last, got.prev_post_n, got.prev_post_last) == (1.90, 2, 2.05)


def test_an_answer_with_more_closes_than_times_is_no_answer():
    bad = answer(BARS)
    bad["indicators"]["quote"][0]["close"].append(2.0)
    assert intraday(bad, T, FRI, time(16, 0)) is None


# --- the inputs ---


def test_score_gives_the_16_inputs_and_what_the_card_shows():
    got = score(T, 2.80, 2.90, DAY, ROWS, SESSIONS)
    assert list(got.features) == list(afterhours_model.FEATURES)
    want = {"day_chg": log(1.25), "chg_30m": log(2.5 / 2.4), "range_pos": 0.5 / 0.6, "gap_open": 0.0,
            "pre_move": log(1.1), "pre_n": log(3), "prev_post_move": log(1.025), "prev_post_n": log(3),
            "reg_n": log(5), "log_price": log(2.5), "log_dv": log(2e6), "rel_dv": 0.0, "chg_5d": 0.0,
            "vol_20": 0.0, "rsplit_30": 0.0, "ah_move_410": log(2.9 / 2.8)}
    assert got.features == pytest.approx(want, abs=1e-12)
    assert (got.p0, got.has_ah, got.t_close, got.dollar_volume, got.dollar_multiple) == (2.90, True, 2.80, 2e6, 1.0)
    assert got.day_change == pytest.approx(0.25) and got.ah_move == pytest.approx(2.9 / 2.8 - 1)


def test_without_a_4_00_or_4_05_trade_p0_is_ts_close():
    got = score(T, 2.80, None, DAY, ROWS, SESSIONS)
    assert (got.p0, got.has_ah, got.ah_move, got.features["ah_move_410"]) == (2.80, False, None, 0.0)


def test_no_regular_trade_by_the_3_25_bar_is_no_trade():
    assert score(T, 2.80, 2.90, replace(DAY, reg_n=0), ROWS, SESSIONS) == "no_trade"


@pytest.mark.parametrize(("p_ah", "kept"), [(0.19, False), (20.01, False), (0.20, True), (20.00, True)])
def test_the_band_is_the_price_by_4_10(p_ah, kept):
    got = score(T, 2.80, p_ah, DAY, ROWS, SESSIONS)
    assert isinstance(got, Scored410) is kept and (kept or got == "band")


def test_the_band_reads_p0_not_the_last_close_by_3_30():
    assert score(T, 2.80, 25.0, DAY, ROWS, SESSIONS) == "band"
    assert score(T, 25.0, None, replace(DAY, close_last=25.0), ROWS, SESSIONS) == "band"  # P0 = T's close
    high = replace(DAY, reg_last=25.0, reg_high=25.0)
    assert isinstance(score(T, 2.80, 2.90, high, ROWS, SESSIONS), Scored410)


@pytest.mark.parametrize(("volume", "kept"), [(124_999.5, False), (125_000.0, True)])
def test_the_band_needs_t_minus_1s_dollar_volume_of_250_000(volume, kept):
    rows = with_row(ROWS, DailyRow(FRI, 2.00, volume))  # $249,999 and $250,000
    got = score(T, 2.80, 2.90, DAY, rows, SESSIONS)
    assert isinstance(got, Scored410) is kept and (kept or got == "band")


def test_no_daily_row_on_t_minus_1_is_out_of_the_band():
    assert score(T, 2.80, 2.90, DAY, ROWS[:-1], SESSIONS) == "band"


LOW = with_row(ROWS, DailyRow(FRI, 2.00, 31_000.0))  # T-1 traded $62,000


@pytest.mark.parametrize(("t_volume", "kept"), [(None, False), (89_285.0, False), (89_286.0, True), (7e6, True)])
def test_under_250_000_the_session_before_a_stock_is_in_on_the_days_own_volume(t_volume, kept):
    # at T's close of 2.80: 89,285 shares are $249,998 and 89,286 are $250,000.80
    got = score(T, 2.80, 2.90, DAY, LOW, SESSIONS, t_volume)
    assert isinstance(got, Scored410) is kept and (kept or got == "band")


def test_the_inputs_still_read_t_minus_1s_dollar_volume():
    base = score(T, 2.80, 2.90, DAY, ROWS, SESSIONS)
    got = score(T, 2.80, 2.90, DAY, LOW, SESSIONS, 7e6)
    assert (got.dollar_volume, got.dollar_multiple) == (62_000.0, pytest.approx(0.031))
    assert got.day_dollar_volume == pytest.approx(19.6e6)
    assert got.features["log_dv"] == pytest.approx(log(62_000.0))
    assert got.features["rel_dv"] == pytest.approx(log(62_000.0 / 2e6))
    others = [n for n in afterhours_model.FEATURES if n not in ("log_dv", "rel_dv")]
    assert {n: got.features[n] for n in others} == {n: base.features[n] for n in others}


@pytest.mark.parametrize("t_volume", [None, 0.0, 5.0, 7e6])
def test_a_stock_in_on_t_minus_1_scores_the_same_whatever_the_days_volume(t_volume):
    base = score(T, 2.80, 2.90, DAY, ROWS, SESSIONS)
    got = score(T, 2.80, 2.90, DAY, ROWS, SESSIONS, t_volume)
    assert got.features == base.features and got.dollar_volume == base.dollar_volume == 2e6
    assert got.day_dollar_volume == (None if t_volume is None else pytest.approx(2.80 * t_volume))
    assert base.day_dollar_volume is None


def test_no_volume_at_all_the_session_before_leaves_log_dv_and_rel_dv_missing():
    silent = with_row(ROWS, DailyRow(FRI, 2.00, 0.0))
    assert score(T, 2.80, 2.90, DAY, silent, SESSIONS) == "band"
    got = score(T, 2.80, 2.90, DAY, silent, SESSIONS, 7e6)
    assert (got.dollar_volume, got.dollar_multiple) == (0.0, 0.0)
    assert got.features["log_dv"] is None and got.features["rel_dv"] is None


def test_without_a_usable_daily_bar_on_t_minus_1_the_days_volume_does_not_let_it_in():
    assert score(T, 2.80, 2.90, DAY, ROWS[:-1], SESSIONS, 7e6) == "band"
    assert score(T, 2.80, 2.90, DAY, with_row(ROWS, DailyRow(FRI, 2.00, math.nan)), SESSIONS, 7e6) == "band"


@pytest.mark.parametrize("bad", [math.nan, math.inf, -1.0])
def test_a_days_volume_that_is_not_a_volume_counts_as_none(bad):
    assert score(T, 2.80, 2.90, DAY, LOW, SESSIONS, bad) == "band"
    assert score(T, 2.80, 2.90, DAY, ROWS, SESSIONS, bad).day_dollar_volume is None


T2 = date(2026, 12, 9)
LOW_SPLIT = [*LOW, DailyRow(T2, 29.0, 1e5, 0.1)]  # a 1:10 reverse split on T+2: the rows before it are adjusted
SPLIT_SESSIONS = sessions_between(SESSIONS[0], T2)


@pytest.mark.parametrize("t_volume", [100_000.0, 890_000.0])
def test_a_later_reverse_split_does_not_inflate_the_days_dollar_volume(t_volume):
    # t_volume is as traded; T's adjusted close 2.80 is 0.28 as traded. 100,000 shares: $280,000 x 0.1 = $28,000;
    # 890,000 shares: $249,200. Without the split's factor both would pass
    assert score(T, 2.80, 2.90, DAY, LOW_SPLIT, SPLIT_SESSIONS, t_volume) == "band"


def test_after_a_later_reverse_split_enough_as_traded_volume_still_lets_it_in():
    got = score(T, 2.80, 2.90, DAY, LOW_SPLIT, SPLIT_SESSIONS, 900_000.0)  # $252,000 as traded
    assert isinstance(got, Scored410)
    assert got.day_dollar_volume == pytest.approx(252_000.0)
    assert got.dollar_volume == 62_000.0


@pytest.mark.parametrize("t_volume", [None, 7e6])
def test_a_negative_t_minus_1_dollar_volume_is_no_volume(t_volume):
    negative = with_row(ROWS, DailyRow(FRI, 2.00, -31_000.0))
    assert score(T, 2.80, 2.90, DAY, negative, SESSIONS, t_volume) == "band"


def test_the_price_band_the_split_and_the_15_percent_checks_still_apply_to_it():
    assert score(T, 2.80, 25.0, DAY, LOW, SESSIONS, 7e6) == "band"
    assert score(T, 2.80, 2.90, DAY, with_row(LOW, DailyRow(SESSIONS[-6], 2.0, 1e6, 2.0)), SESSIONS, 7e6) == "split"
    assert score(T, 2.80, 2.90, replace(DAY, close_last=2.0), LOW, SESSIONS, 7e6) == "check"


def test_a_split_on_t_minus_5_is_out_and_on_t_minus_6_kept():
    assert score(T, 2.80, 2.90, DAY, with_row(ROWS, DailyRow(SESSIONS[-6], 2.0, 1e6, 2.0)), SESSIONS) == "split"
    assert isinstance(score(T, 2.80, 2.90, DAY, with_row(ROWS, DailyRow(SESSIONS[-7], 2.0, 1e6, 2.0)), SESSIONS),
                      Scored410)


def test_a_split_on_t_is_out():
    rows = ROWS + [DailyRow(T, math.nan, math.nan, 2.0)]  # T's row gives only its split event
    assert score(T, 2.80, 2.90, DAY, rows, SESSIONS) == "split"


def test_a_split_on_t_plus_1_is_out_when_the_rows_hold_it():
    rows = ROWS + [DailyRow(T1, 2.0, 1e6, 2.0)]
    assert score(T, 2.80, 2.90, DAY, rows, sessions_between(SESSIONS[0], T1)) == "split"


@pytest.mark.parametrize(("fri_close", "out"), [(2.32, True), (2.30, False)])
def test_t_minus_1s_daily_close_more_than_15_percent_from_its_last_5_minute_close_is_out(fri_close, out):
    rows = with_row(ROWS, DailyRow(FRI, fri_close, 1e6))
    got = score(T, 2.80, 2.90, replace(DAY, prev_reg_last=2.0), rows, SESSIONS)
    assert (got == "check") is out
    assert isinstance(score(T, 2.80, 2.90, replace(DAY, prev_reg_last=None), rows, SESSIONS), Scored410)


@pytest.mark.parametrize(("t_close", "out"), [(2.32, True), (2.30, False)])
def test_ts_close_more_than_15_percent_from_its_last_5_minute_close_is_out(t_close, out):
    got = score(T, t_close, 2.90, replace(DAY, close_last=2.0), ROWS, SESSIONS)
    assert (got == "check") is out
    assert isinstance(score(T, t_close, 2.90, replace(DAY, close_last=None), ROWS, SESSIONS), Scored410)


def test_a_zero_20_session_median_leaves_rel_dv_and_the_multiple_unknown():
    rows = [DailyRow(r.day, r.close, 0.0) for r in ROWS[:-1]] + [ROWS[-1]]
    got = score(T, 2.80, 2.90, DAY, rows, SESSIONS)
    assert got.features["rel_dv"] is None and got.dollar_multiple is None
    assert got.features["log_dv"] == pytest.approx(log(2e6))


def test_without_a_trade_by_the_3_00_bar_chg_30m_is_from_t_minus_1s_close():
    got = score(T, 2.80, 2.90, replace(DAY, p_300=None), ROWS, SESSIONS)
    assert got.features["chg_30m"] == pytest.approx(log(2.5 / 2.0))


# --- the orders ---


def card(day_change: float | None, p0: float = 1.0) -> Scored410:
    return Scored410(features={}, p0=p0, has_ah=p0 != 1.0, t_close=1.0, day_change=day_change, ah_move=None,
                     dollar_volume=1e6, dollar_multiple=None)


def test_the_movers_order_is_the_biggest_day_change_first_unknown_last_ties_a_to_z():
    got = movers_order({"DDD": card(0.5), "BBB": card(None), "CCC": card(0.9), "AAA": card(0.5), "EEE": card(-0.2),
                        "AAB": card(None)})
    assert got == ["CCC", "AAA", "DDD", "EEE", "AAB", "BBB"]


def test_the_chance_order_breaks_ties_by_the_bigger_4_10_move_then_a_to_z():
    scored = {"AAA": card(0.0, 1.0), "BBB": card(0.0, 1.2), "CCC": card(0.0, 1.0), "DDD": card(0.0, 0.9)}
    raw = {"AAA": 0.2, "BBB": 0.2, "CCC": 0.2, "DDD": 0.5}
    assert chance_order(raw, scored) == ["DDD", "BBB", "AAA", "CCC"]


# --- the evening's result ---


def test_the_evenings_bars_run_from_the_4_10_bar_through_the_7_55_bar():
    resp = answer([(T, 16, 5, 9.0), (T, 16, 10, 3.0), (T, 19, 55, 3.3), (T, 20, 0, 9.0), (T1, 16, 10, 9.0)])
    assert evening_bars(resp, T) == [(et(T, 16, 10), 3.0), (et(T, 19, 55), 3.3)]
    bad = answer([(T, 16, 10, 3.0)])
    bad["indicators"]["quote"][0]["close"].append(3.1)
    assert evening_bars(bad, T) is None


def test_an_answer_reaches_t_with_a_close_or_null_for_every_time_and_a_bar_on_t():
    assert reaches(answer([(FRI, 19, 55, 2.0), (T, 16, 10, None)]), T)
    short = answer([(T, 16, 10, 3.0), (T, 16, 15, 3.1)])
    short["indicators"]["quote"][0]["close"].pop()
    assert not reaches(short, T)
    assert not reaches(answer([(T1, 4, 0, 3.0), (T1, 9, 30, 3.1)]), T)
    assert not reaches({"meta": {}, "timestamp": None, "indicators": {"quote": [{"close": None}]}}, T)


def test_the_evenings_result_from_the_4_10_price():
    bars = [(et(T, 16, 10), 3.0), (et(T, 16, 20), 3.2), (et(T, 17, 0), 3.1), (et(T, 19, 55), 3.3)]
    assert evening_result(bars, 2.9) == {"end_price": 3.3, "end_change": pytest.approx(3.3 / 2.9 - 1),
                                         "high_change": pytest.approx(3.3 / 2.9 - 1), "spiked": True, "status": "settled"}
    quiet = [(b, p) for (b, _), p in zip(bars, [3.2, 3.0, 3.0, 3.2], strict=True)]
    assert evening_result(quiet, 2.9)["spiked"] is False  # never 2 of 3 in a row
    assert evening_result(bars[:2], 2.9)["spiked"] is False  # fewer than 3 traded bars
    assert evening_result([], 2.9) == {"status": "no_trade", "spiked": False}
