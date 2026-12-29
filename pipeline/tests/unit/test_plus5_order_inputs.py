"""The 9:25 order's daily inputs: the same numbers in training and in the morning run."""
from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from advisor.plus5.features import FEATURES, features
from advisor.plus5.order_inputs import (
    DAILY,
    EXTRA,
    MARKET,
    RANKED,
    STOCK,
    day_ranks,
    market_days,
    pool_inputs,
    reverse_split_days,
    stock_inputs,
)
from advisor.runners.rule import Series
from advisor.schedule import sessions_between

START = date(2025, 1, 1)
REACH = 251  # the most bars an input may read back: a morning loads 400 calendar days, about 275 sessions


def bars(n, *, days=None, **columns) -> Series:
    """n bars on consecutive days (or `days`): a flat $1 stock trading 2M shares unless a column is given."""
    def col(name, default):
        return np.asarray(columns.get(name, default), dtype=float) * np.ones(n)

    o, c = col("open", 1.0), col("close", 1.0)
    return Series(days=tuple(days or (START + timedelta(days=k) for k in range(n))), open=o, close=c,
                  high=col("high", np.maximum(o, c)), low=col("low", np.minimum(o, c)), volume=col("volume", 2e6),
                  raw_close=c.copy())


def noisy(n, seed, drift=0.0, days=None) -> Series:
    rng = np.random.default_rng(seed)
    close = 2.0 * np.exp(np.cumsum(rng.normal(drift, 0.05, n)))
    opens = close * np.exp(rng.normal(0, 0.03, n))
    highs = np.maximum(opens, close) * (1 + rng.uniform(0, 0.12, n))
    lows = np.minimum(opens, close) * (1 - rng.uniform(0, 0.08, n))
    return bars(n, days=days, open=opens, high=highs, low=lows, close=close, volume=rng.uniform(1e6, 1e8, n))


def last(s: Series, n: int) -> Series:
    cut = {name: getattr(s, name)[-n:] for name in ("days", "open", "high", "low", "close", "volume", "raw_close")}
    return Series(**cut)


def upto(s: Series, n: int) -> Series:
    cut = {name: getattr(s, name)[:n] for name in ("days", "open", "high", "low", "close", "volume", "raw_close")}
    return Series(**cut)


def test_the_order_reads_a_hundred_daily_inputs():
    assert (len(FEATURES), len(EXTRA), len(DAILY), len(set(DAILY))) == (19, 81, 100, 100)
    assert EXTRA == [*STOCK, *MARKET, "dow", *(f"rk_{c}" for c in RANKED)]
    assert (len(STOCK), len(MARKET), len(RANKED)) == (56, 15, 9)
    assert list(stock_inputs(noisy(5, 1), [])) == STOCK


@pytest.mark.parametrize("seed, drift", [(1, 0.0), (2, -0.02), (3, 0.01)])
def test_a_bars_inputs_are_the_same_from_the_last_reach_bars_alone(seed, drift):
    # the morning run loads about 275 sessions, training loads eight years: both must read the same number
    s = noisy(700, seed, drift)
    split = [START + timedelta(days=640)]
    full, short = stock_inputs(s, split), stock_inputs(last(s, REACH), split)
    for name in STOCK:
        assert short[name][-1] == pytest.approx(full[name][-1], rel=1e-4, abs=1e-6, nan_ok=True), name


def test_no_input_reads_a_later_bar():
    s = noisy(400, 4)
    full, cut = stock_inputs(s, []), stock_inputs(upto(s, 300), [])
    for name in STOCK:
        assert cut[name][-1] == pytest.approx(full[name][299], rel=1e-5, abs=1e-7, nan_ok=True), name


def test_age_counts_the_bars_before_and_stops_at_250():
    age = stock_inputs(bars(400), [])["age"]
    assert [age[0], age[10], age[250], age[399]] == [0, 10, 250, 250]


def test_rsplit_days_counts_calendar_days_since_the_last_reverse_split():
    s = bars(500)
    splits = [START + timedelta(days=5), START + timedelta(days=20)]
    days = stock_inputs(s, splits)["rsplit_days"]
    assert [days[4], days[5], days[19], days[20], days[27], days[450]] == [400, 0, 14, 0, 7, 400]
    assert set(stock_inputs(s, [])["rsplit_days"]) == {400.0}


def test_since_hi250_counts_from_the_highest_high_of_the_last_250_bars():
    high = np.ones(400)
    high[100], high[200] = 9.0, 5.0
    since = stock_inputs(bars(400, high=high), [])["since_hi250"]
    assert since[58] == 250  # under 60 bars there is no such high yet
    assert since[150] == 50  # bar 100
    assert since[349] == 249  # bar 100 is the oldest of the 250
    assert since[350] == 150  # it has left: bar 200


def test_since_up30_and_since_runner_count_bars_since_the_last_one():
    close = np.r_[np.ones(60), np.full(240, 1.4)]
    volume = np.full(300, 1e6)
    volume[60] = 2e7
    f = stock_inputs(bars(300, close=close, volume=volume), [])
    assert [f["since_up30"][59], f["since_up30"][60], f["since_up30"][75]] == [250, 0, 15]
    assert [f["since_runner"][59], f["since_runner"][60], f["since_runner"][75], f["since_runner"][299]] == [200, 0, 15, 200]


def test_streak_counts_closes_in_a_row():
    f = stock_inputs(bars(6, close=[1.0, 1.1, 1.2, 1.3, 1.2, 1.1]), [])
    assert f["streak"].tolist() == [0, 1, 2, 3, -1, -2]


def test_touch10_20_is_the_share_of_20_bars_that_reached_10pct_over_their_open():
    high = np.full(25, 1.02)
    high[[3, 10, 22]] = 1.11
    f = stock_inputs(bars(25, high=high), [])
    assert np.isnan(f["touch10_20"][18])
    assert [f["touch10_20"][19], f["touch10_20"][24]] == pytest.approx([0.10, 0.10])
    assert f["touch5_5"][24] == pytest.approx(0.2)


def test_a_bar_with_a_zero_price_leaves_its_open_ratios_missing():
    s = bars(30, open=np.r_[np.ones(29), 0.0])
    f = stock_inputs(s, [])
    assert np.isnan([f["up_open_0"][-1], f["down_open_0"][-1], f["oc_0"][-1], f["touch5_5"][-1]]).all()
    assert not np.isinf([f[name][-1] for name in STOCK]).any()


def test_market_days_reads_the_stocks_in_the_price_and_volume_band():
    sessions = [START + timedelta(days=k) for k in range(30)]
    up = np.ones(30)
    up[-1] = 1.30
    series = {
        "RAN": bars(30, high=up),                         # reached +5% and +20% on the last day
        "FLAT": bars(30),
        "THIN": bars(30, high=up, volume=1e5),            # under $1M traded
        "RICH": bars(30, open=9.0, close=9.0, high=9 * up),
    }
    m = market_days(series, sessions)
    assert list(m.columns) == MARKET and list(m.index) == list(range(30))
    final = m.loc[29]
    assert (final["mkt_n"], final["mkt_t5"], final["mkt_t20"]) == (2, 0.5, 0.5)
    assert final["mkt_upo"] == pytest.approx(0.15)
    assert (final["mkt_t5_5"], final["mkt_t5_20"]) == pytest.approx((0.1, 0.025))
    assert np.isnan(m.loc[3, "mkt_t5_20"]) and m.loc[3, "mkt_t5_5"] == 0  # 5 sessions for the 20-day mean, 1 for the 5-day


def test_market_days_skips_a_bar_off_the_calendar():
    sessions = [START + timedelta(days=k) for k in range(30) if k != 28]
    assert market_days({"AAA": bars(30)}, sessions).index.tolist() == list(range(29))


def test_day_ranks_are_the_share_of_the_day_at_or_below():
    frame = pd.DataFrame({"session": [1, 1, 1, 2], **{c: [3.0, 1.0, np.nan, 7.0] for c in RANKED}})
    ranks = day_ranks(frame)
    assert list(ranks.columns) == [f"rk_{c}" for c in RANKED]
    assert ranks["rk_ret_1"].tolist() == pytest.approx([1.0, 0.5, np.nan, 1.0], nan_ok=True)


def test_reverse_split_days_keeps_only_reverse_splits_in_order():
    d = date(2026, 5, 1)
    assert reverse_split_days([(d, 0.05), (date(2025, 1, 1), 0.1), (date(2026, 1, 1), 2.0), (date(2026, 1, 2), 0.0)]) == [
        date(2025, 1, 1), d]


def test_the_morning_reads_what_training_reads_for_the_same_day():
    sessions = sessions_between(date(2025, 6, 2), date(2026, 12, 24))
    n, d, today = len(sessions), sessions[-1], date(2026, 12, 28)  # a Thursday before Christmas, the Monday after
    full = {f"S{k:02d}": noisy(n, 10 + k, days=sessions) for k in range(12)}
    splits = {"S03": [(date(2026, 12, 16), 0.1)], "S04": [], "S05": [(date(2026, 12, 16), 3.0)]}
    names = sorted(full)
    x = np.array([[features(full[s])[f][-1] for f in FEATURES] for s in names], dtype=np.float32)

    got = pool_inputs({s: last(full[s], REACH + 5) for s in names}, names, x, FEATURES, ["S03", "S05", "S07"], d, today,
                      splits)

    assert sorted(got) == ["S03", "S05", "S07"]
    market = market_days(full, sessions).loc[n - 1]
    ranks = day_ranks(pd.DataFrame(x, columns=FEATURES).assign(
        session=0, up_open_0=[stock_inputs(full[s], [])["up_open_0"][-1] for s in names]))
    for symbol, values in got.items():
        assert list(values) == DAILY
        own = stock_inputs(full[symbol], reverse_split_days(splits.get(symbol, [])))
        k = names.index(symbol)
        want = {**{f: x[k][i] for i, f in enumerate(FEATURES)}, **{c: own[c][-1] for c in STOCK}, **market.to_dict(),
                "dow": today.weekday(), **ranks.iloc[k].to_dict()}
        for name in DAILY:
            assert values[name] == pytest.approx(want[name], rel=1e-4, abs=1e-6), name
    assert (got["S03"]["rsplit_days"], got["S05"]["rsplit_days"], got["S07"]["rsplit_days"]) == (8, 400, 400)


def test_a_missing_morning_value_is_none():
    s = bars(10, close=np.linspace(1, 2, 10))
    x = np.array([[features(s)[f][-1] for f in FEATURES]], dtype=np.float32)
    got = pool_inputs({"NEW": s}, ["NEW"], x, FEATURES, ["NEW"], s.days[-1], s.days[-1] + timedelta(days=1), {})["NEW"]
    assert got["ret_250"] is None and got["ret_20"] is None
    assert got["age"] == 9 and all(v is None or np.isfinite(v) for v in got.values())
