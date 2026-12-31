"""The 9:25 order's pre-market inputs, its model and its ranking."""
import json
import math
from datetime import date, datetime, timedelta

import numpy as np
import pytest

from advisor.daytrade.rule import session_for
from advisor.flags.alpaca import SipBar
from advisor.models import ET, Market
from advisor.plus5.order import (
    DOLLAR_CUT,
    INPUTS,
    MORNING,
    PRICE_CUT,
    fit,
    fit_highs,
    is_split,
    load,
    load_highs,
    morning_inputs,
    ranked,
)
from advisor.plus5.order_inputs import DAILY

D, E = date(2026, 12, 28), date(2026, 12, 29)
EARLY, AFTER_EARLY = date(2026, 12, 24), date(2026, 12, 28)  # a 1:00 PM close, and the next session


def at(day, hhmm):
    h, m = map(int, hhmm.split(":"))
    return datetime(day.year, day.month, day.day, h, m, tzinfo=ET)


def bar(day, hhmm, close, volume=1000.0, open=None):
    return SipBar(at(day, hhmm), close, close, volume, close, close, close if open is None else open)


def inputs(bars, tail=(), day_dollars=10_000.0, d=D, e=E):
    return morning_inputs(session_for(d, Market.US), e, bars, tail, day_dollars)


AFTERNOON = [bar(D, "12:00", 1.9, 500, open=1.6), bar(D, "15:55", 2.0, 1000)]


def test_the_model_reads_the_chance_the_daily_and_the_morning_inputs_in_that_order():
    assert INPUTS == ["chance", *DAILY, *MORNING]
    assert (len(MORNING), len(INPUTS), len(set(INPUTS))) == (26, 127, 127)
    assert (PRICE_CUT.isoformat(), DOLLAR_CUT.isoformat()) == ("09:25:00", "09:10:00")


def test_a_mornings_prices_are_measured_from_the_last_regular_close():
    m = inputs([
        *AFTERNOON,
        bar(D, "16:00", 2.2, 100), bar(D, "19:55", 2.1, 100),
        bar(E, "4:10", 2.4, 100, open=2.3), bar(E, "6:55", 2.6, 200), bar(E, "8:10", 2.5, 100),
        bar(E, "8:15", 3.0, 100), bar(E, "8:50", 2.8, 100), bar(E, "9:05", 3.2, 100), bar(E, "9:20", 3.1, 9999),
        bar(E, "9:25", 9.9, 9999),
    ])
    v = m.values
    assert list(v) == MORNING
    want = {
        "pm_move": 3.1 / 2 - 1, "pm_hi": 3.2 / 2 - 1, "pm_lo": 2.4 / 2 - 1, "pm_pull": 3.1 / 3.2 - 1,
        "pm_last30": 3.1 / 2.8 - 1,  # the last price before 8:55
        "pm_at7": 2.6 / 2 - 1, "pm_first": 10.0, "pm_open_move": 2.3 / 2 - 1, "pm_vs_ah": 3.1 / 2.1 - 1, "pm_n": 6,
        "ah_move": 2.1 / 2 - 1, "ah_hi": 2.2 / 2 - 1, "ah_lo": 2.1 / 2 - 1, "ah_n": 2,
        "aft_move": 2.0 / 1.6 - 1, "lt_move": 3.1 / 2.5 - 1, "lt_n": 3,
    }
    for name, value in want.items():
        assert v[name] == pytest.approx(value), name
    assert (m.answered, m.price, m.move) == (True, 3.1, pytest.approx(0.55))
    assert m.at == at(E, "9:25")


def test_a_mornings_dollars_stop_at_nine_ten():
    v = inputs([
        *AFTERNOON, bar(D, "16:00", 2.0, 300),
        bar(E, "5:00", 2.0, 1000), bar(E, "8:15", 2.5, 400), bar(E, "9:05", 3.0, 1000), bar(E, "9:10", 3.0, 1e9),
    ], day_dollars=8_000.0).values
    assert v["l_pm_dollars"] == pytest.approx(math.log1p(6000)) and v["pm_x_day"] == pytest.approx(0.75)
    assert v["pm_late_share"] == pytest.approx(4000 / 6000)  # from 7:00
    assert v["l_lt_dollars"] == pytest.approx(math.log1p(4000))  # from 8:15
    assert (v["lt_x_day"], v["lt_share"], v["lt_n"], v["pm_n"]) == (pytest.approx(0.5), pytest.approx(4 / 6), 2, 3)
    assert v["l_ah_dollars"] == pytest.approx(math.log1p(600)) and v["ah_x_day"] == pytest.approx(0.075)
    assert v["aft_x_day"] == pytest.approx((1.9 * 500 + 2000) / 8000)


def test_the_tail_carries_the_prices_on_from_where_alpaca_ends():
    bars = [*AFTERNOON, bar(E, "7:00", 2.4), bar(E, "9:05", 2.5)]
    tail = [(at(E, "9:10"), 2.6), (at(E, "9:20"), 2.8), (at(E, "9:25"), 7.0)]
    m = inputs(bars, tail)
    assert (m.price, m.at) == (2.8, at(E, "9:25"))
    assert m.values["pm_hi"] == pytest.approx(0.4) and m.values["pm_n"] == 2
    full = inputs([*bars, bar(E, "9:10", 2.6), bar(E, "9:20", 2.8)])
    assert m.values == pytest.approx(full.values, nan_ok=True)  # the same morning as Alpaca's own later bars


def test_a_stock_that_only_the_tail_saw_trade_opens_at_the_tails_first_price():
    v = inputs(AFTERNOON, [(at(E, "9:15"), 2.2)]).values
    assert (v["pm_move"], v["pm_open_move"]) == (pytest.approx(0.1), pytest.approx(0.1))
    assert (v["pm_n"], v["l_pm_dollars"], v["pm_late_share"], v["pm_first"]) == (0, 0, 0, 315)
    assert math.isnan(v["pm_last30"]) and math.isnan(v["lt_move"])


def test_no_pre_market_trade_leaves_its_values_missing():
    m = inputs(AFTERNOON)
    missing = {name for name, value in m.values.items() if math.isnan(value)}
    assert missing == set(MORNING) - {"pm_n", "ah_n", "aft_move", "aft_x_day"}
    assert (m.answered, m.price, m.move, m.at, m.values["pm_n"], m.values["ah_n"]) == (True, None, None, None, 0, 0)


def test_no_bar_in_the_session_before_is_no_answer():
    m = inputs([bar(E, "8:00", 2.0)])
    assert not m.answered and m.move is None
    assert m.values["pm_n"] == 1 and math.isnan(m.values["pm_move"])


def test_an_early_close_is_the_close_of_that_session():
    m = inputs([bar(EARLY, "12:55", 2.0, open=1.0), bar(EARLY, "13:05", 3.0), bar(AFTER_EARLY, "9:00", 4.0)],
               d=EARLY, e=AFTER_EARLY)
    assert m.move == pytest.approx(1.0) and m.values["ah_move"] == pytest.approx(0.5)


def test_bars_come_in_any_order_and_from_other_days():
    bars = [*AFTERNOON, bar(E, "7:00", 2.4), bar(E, "9:05", 2.5)]
    extra = [bar(date(2026, 12, 25), "12:00", 9.0), bar(E + timedelta(days=1), "5:00", 9.0)]
    assert inputs([*reversed(bars), *extra]).values == pytest.approx(inputs(bars).values, nan_ok=True)


@pytest.mark.parametrize("now, overnight, split", [
    (10.0, 9.4, True), (6.4, 3.5, True), (0.1, 0.11, True), (4.01, 2.01, True), (0.24, 0.49, True),
    (4.0, 9.0, False), (0.25, 0.1, False),  # not beyond four times, or a quarter
    (4.9, 0.9, False), (5.4, 2.0, False), (0.2, 1.0, False), (0.2, 0.5, False),  # it traded its way there
])
def test_a_split_is_a_price_far_from_the_close_that_jumped_there_overnight(now, overnight, split):
    assert is_split(now, overnight) is split


def test_a_stock_that_traded_its_way_past_four_times_is_a_move():
    m = inputs([*AFTERNOON, bar(D, "16:10", 3.0), bar(D, "19:55", 7.8),
                bar(E, "4:00", 7.4, open=7.2), bar(E, "7:00", 6.0), bar(E, "9:20", 8.9)])
    assert (m.split, m.move) == (False, pytest.approx(3.45))


@pytest.mark.parametrize("evening", [[], [bar(D, "16:10", 2.1)]])
def test_a_first_pre_market_price_far_from_the_evenings_last_is_a_split(evening):
    assert inputs([*AFTERNOON, *evening, bar(E, "8:00", 21.0, open=20.0), bar(E, "9:20", 19.0)]).split
    assert inputs([*AFTERNOON, *evening], [(at(E, "9:20"), 0.2)]).split  # only the tail saw it trade


def test_a_morning_without_a_price_is_no_split():
    assert not inputs(AFTERNOON).split and not inputs([bar(E, "8:00", 20.0)]).split


def test_ranked_puts_the_highest_score_first_a_tie_by_model_rank_and_a_split_last():
    order = ranked(model_ranks=[1, 2, 3, 4, 5], scores=[9.0, 50.0, 12.0, 9.0, 12.0],
                   splits=[False, True, False, False, False])
    assert order == [2, 4, 0, 3, 1]


def test_fit_averages_five_models_of_the_high_capped_at_fifty():
    rng = np.random.default_rng(3)
    x = rng.normal(size=(1500, len(INPUTS))).astype(np.float32)
    x[:, 7] = np.nan
    high = np.where(x[:, 0] > 1.0, 400.0, 2.0)  # a few +400% days
    text = fit(x, high, rounds=40)
    assert len(json.loads(text)) == 5
    score = load(text)
    got = score(x)
    assert got.shape == (1500,) and got.max() < 51  # learnt from 50, not 400
    assert got[x[:, 0] > 1.0].mean() > got[x[:, 0] <= 1.0].mean() + 20
    ones = [load(json.dumps([one]))(x) for one in json.loads(text)]
    assert got == pytest.approx(np.mean(ones, axis=0))
    assert not np.allclose(ones[0], ones[1])  # five seeds, five models


@pytest.fixture(scope="module")
def highs():
    """4,000 made-up stock-mornings: a stock up before the open has ten times the high of the others, and both have
    the odd huge day. Half of the draws are over 0.69 times their scale, one in ten over 2.3 times."""
    rng = np.random.default_rng(5)
    x = rng.normal(size=(4000, len(INPUTS))).astype(np.float32)
    up = x[:, INPUTS.index("pm_move")] > 0
    high = np.where(up, 100.0, 10.0) * rng.exponential(size=4000)
    return x, up, high, fit_highs(x, high, rounds=120)


def test_fit_highs_learns_the_middle_and_what_one_in_ten_goes_past(highs):
    x, up, high, text = highs
    assert {level: len(models) for level, models in json.loads(text).items()} == {"0.5": 5, "0.9": 5}
    got = load_highs(text)(x)
    assert got.shape == (4000, 2)
    assert (high[:, None] > got).mean(axis=0) == pytest.approx([0.5, 0.1], abs=0.04)
    assert np.median(got[up, 0]) == pytest.approx(69, rel=0.25) and np.median(got[~up, 0]) == pytest.approx(6.9, rel=0.5)
    assert np.median(got[up, 1]) > 150  # the real highs, not the order's +50% cap
    one = load_highs(json.dumps({level: models[:1] for level, models in json.loads(text).items()}))(x)
    assert not np.allclose(one, got)  # five seeds, averaged


def test_a_likely_high_is_never_under_zero_nor_over_what_one_in_ten_goes_past(highs):
    x, _, _, text = highs
    models = json.loads(text)
    crossed = load_highs(json.dumps({"0.5": models["0.9"], "0.9": models["0.5"]}))(x)
    assert (crossed[:, 0] <= crossed[:, 1]).all() and crossed.max() > 150
    assert load_highs(fit_highs(x[:300], np.full(300, -3.0), rounds=5))(x[:9]).tolist() == [[0.0, 0.0]] * 9
