from datetime import date, timedelta

import numpy as np
import pytest

from advisor.plus5.features import FEATURES, features, in_universe, spreads
from advisor.runners.cost import spread_pct
from advisor.runners.rule import Series


def series_of_bars(opens=None, highs=None, lows=None, closes=None, volumes=None, raw_closes=None) -> Series:
    """A Series from whichever columns are given; the rest default to a flat $1 bar of 1M shares."""
    n = len(next(x for x in (opens, highs, lows, closes, volumes, raw_closes) if x is not None))

    def col(x, default):
        return np.full(n, default, dtype=float) if x is None else np.asarray(x, dtype=float)

    o, c = col(opens, 1.0), col(closes, 1.0)
    h = col(highs, 0.0) if highs is not None else np.maximum(o, c)
    lo = col(lows, 0.0) if lows is not None else np.minimum(o, c)
    days = tuple(date(2026, 1, 1) + timedelta(days=k) for k in range(n))
    return Series(days=days, open=o, high=h, low=lo, close=c, volume=col(volumes, 1e6),
                  raw_close=c.copy() if raw_closes is None else col(raw_closes, 0.0))


def a_noisy_series(n: int, seed: int) -> Series:
    """A random walk with random-width ranges around each close."""
    rng = np.random.default_rng(seed)
    close = 2.0 * np.exp(np.cumsum(rng.normal(0, 0.04, n)))
    opens = close * np.exp(rng.normal(0, 0.02, n))
    highs = np.maximum(opens, close) * (1 + rng.uniform(0, 0.08, n))
    lows = np.minimum(opens, close) * (1 - rng.uniform(0, 0.08, n))
    return series_of_bars(opens=opens, highs=highs, lows=lows, closes=close, volumes=rng.uniform(1e5, 1e7, n))


def test_touch5_20_is_the_share_of_the_last_20_bars_that_reached_5pct_over_their_open():
    s = series_of_bars(opens=[1.0] * 25, highs=[1.06] * 5 + [1.01] * 20)
    f = features(s)
    assert np.isnan(f["touch5_20"][18]) and f["touch5_20"][19] == pytest.approx(0.25)
    assert f["touch5_20"][24] == pytest.approx(0.0)


def test_ret_1_and_gap_pct_read_the_previous_close():
    s = series_of_bars(opens=[1.0, 1.1], closes=[1.0, 1.2])
    f = features(s)
    assert f["ret_1"][1] == pytest.approx(0.2) and f["gap_pct"][1] == pytest.approx(0.1)


def test_vol_x50_needs_50_earlier_bars_and_excludes_d():
    s = series_of_bars(volumes=[100.0] * 50 + [1000.0])
    assert np.isnan(features(s)["vol_x50"][49]) and features(s)["vol_x50"][50] == pytest.approx(10.0)


def test_in_universe_is_the_raw_price_band_and_a_million_dollars_traded():
    s = series_of_bars(closes=[0.49, 0.5, 5.0, 5.01, 2.0], volumes=[3e6, 3e6, 3e5, 3e6, 4e5])
    assert in_universe(s).tolist() == [False, True, True, False, False]


def test_in_universe_and_log_close_read_the_price_as_it_traded():
    # adjusted for a later 1:10 reverse split: $3 then, $30 in the adjusted column
    s = series_of_bars(closes=[30.0, 30.0], raw_closes=[3.0, 30.0], volumes=[1e5, 1e5])
    assert in_universe(s).tolist() == [True, False]
    assert features(s)["log_close"][0] == pytest.approx(np.log(3.0))


def test_spreads_match_cost_spread_pct_on_every_bar():
    s = a_noisy_series(60, seed=19)
    got = spreads(s)
    assert all(got[i] == pytest.approx(spread_pct(s, i)) for i in range(len(s.days)))


def test_features_has_the_19_names_in_order():
    assert list(features(series_of_bars(opens=[1.0] * 3))) == FEATURES and len(FEATURES) == 19


def test_a_zero_open_or_close_is_missing_never_infinite():
    s = a_noisy_series(60, seed=3)
    s.open[25] = 0.0  # bad bars: a zero open, and a zero close two bars later
    s.close[27] = s.low[27] = s.raw_close[27] = 0.0
    f = features(s)
    assert not any(np.isinf(x).any() for x in f.values())
    for name in ("touch5_20", "up_open_20", "down_open_20", "oc_20"):
        # every 20-bar window holding bar 25 or bar 27 (bars 25-46) is missing; bar 47's window holds neither
        assert np.isnan(f[name][25:47]).all() and not np.isnan(f[name][[24, 47]]).any(), name
    assert np.isnan(f["ret_1"][28]) and np.isnan(f["ret_5"][32]) and np.isnan(f["gap_pct"][28])


def test_every_feature_is_float32_with_one_value_per_bar_and_nan_for_short_windows():
    s = a_noisy_series(60, seed=7)
    f = features(s)
    assert all(x.dtype == np.float32 and len(x) == 60 for x in f.values())
    for name, first in [("ret_20", 20), ("vol_x5", 5), ("dist_hi50", 49), ("volat_20", 20), ("oc_20", 19)]:
        assert np.isnan(f[name][first - 1]) and not np.isnan(f[name][first]), name


def a_jumpy_cheap_series(n: int, seed: int) -> Series:
    """A cheap random walk with a few +30% days on 15x the volume, so every feature (runner and +30% counts too)
    takes varied values, and the universe test passes on some bars and fails on others."""
    rng = np.random.default_rng(seed)
    ret = rng.normal(0, 0.06, n)
    ret[rng.integers(60, n, 6)] += 0.45
    close = np.clip(2.0 * np.exp(np.cumsum(ret)), 0.3, 6.0)
    prev = np.concatenate([[close[0]], close[:-1]])
    opens = prev * np.exp(rng.normal(0, 0.03, n))
    highs = np.maximum(opens, close) * (1 + np.abs(rng.normal(0, 0.05, n)))
    lows = np.minimum(opens, close) * (1 - np.abs(rng.normal(0, 0.04, n)))
    volumes = rng.uniform(2e5, 6e6, n)
    volumes[np.flatnonzero(ret > 0.3)] *= 15
    return series_of_bars(opens=opens, highs=highs, lows=lows, closes=close, volumes=np.round(volumes))


def prefix(s: Series, k: int) -> Series:
    return Series(days=s.days[:k], open=s.open[:k], high=s.high[:k], low=s.low[:k], close=s.close[:k],
                  volume=s.volume[:k], raw_close=s.raw_close[:k])


def test_no_value_for_bar_d_reads_a_later_bar():
    """The look-ahead guard: every feature, spread and universe test on bar k-1 is the same computed from the
    bars through k-1 only (the live stage's view of D) as from the whole series (the training rows' view)."""
    s = a_jumpy_cheap_series(300, seed=11)
    full_f, full_spread, full_universe = features(s), spreads(s), in_universe(s)
    assert (full_f["runner_days_20"] > 0).any() and (full_f["up30_days_20"] > 0).any()
    assert full_universe.any() and not full_universe.all()
    for k in [1, 2, 5, 20, 21, 50, 51, *range(75, 301, 25)]:
        cut = prefix(s, k)
        f = features(cut)
        for name in FEATURES:
            np.testing.assert_array_equal(f[name][-1], full_f[name][k - 1], err_msg=f"{name} at bar {k - 1}")
        assert spreads(cut)[-1] == full_spread[k - 1], k
        assert in_universe(cut)[-1] == full_universe[k - 1], k
