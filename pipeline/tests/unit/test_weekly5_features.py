from datetime import date, timedelta

import numpy as np
import pytest

from advisor.plus5 import features as p5
from advisor.runners.rule import Series
from advisor.weekly5.features import (
    EXTRA,
    FEATURES,
    MIN_BARS,
    SPREAD_FLOOR,
    features,
    in_universe,
    spreads,
)


def flat_series(n: int, price: float = 20.0, volume: float = 1e6) -> Series:
    """n flat bars (open == high == low == close) at `price` on `volume` shares."""
    p = np.full(n, price, dtype=float)
    days = tuple(date(2020, 1, 1) + timedelta(days=k) for k in range(n))
    return Series(days=days, open=p.copy(), high=p.copy(), low=p.copy(), close=p.copy(),
                  volume=np.full(n, volume, dtype=float), raw_close=p.copy())


def a_noisy_series(n: int, seed: int) -> Series:
    rng = np.random.default_rng(seed)
    close = 20.0 * np.exp(np.cumsum(rng.normal(0, 0.02, n)))
    opens = close * np.exp(rng.normal(0, 0.01, n))
    highs = np.maximum(opens, close) * (1 + rng.uniform(0, 0.03, n))
    lows = np.minimum(opens, close) * (1 - rng.uniform(0, 0.03, n))
    days = tuple(date(2020, 1, 1) + timedelta(days=k) for k in range(n))
    return Series(days=days, open=opens, high=highs, low=lows, close=close, volume=rng.uniform(1e5, 1e7, n),
                  raw_close=close.copy())


def test_features_are_the_plus5_ones_plus_four_long_windows():
    assert EXTRA == ["ret_60", "ret_120", "dist_hi250", "volat_60"]
    assert FEATURES[:19] == p5.FEATURES and FEATURES[19:] == EXTRA and len(FEATURES) == 23
    s = a_noisy_series(300, seed=5)
    f = features(s)
    assert list(f) == FEATURES
    assert all(x.dtype == np.float32 and len(x) == 300 for x in f.values())
    base = p5.features(s)
    for name in p5.FEATURES:
        np.testing.assert_array_equal(f[name], base[name], err_msg=name)


def test_long_window_values():
    close = 100 * 1.001 ** np.arange(300)
    s = Series(days=tuple(date(2020, 1, 1) + timedelta(days=k) for k in range(300)), open=close.copy(),
               high=close.copy(), low=close.copy(), close=close, volume=np.full(300, 1e6), raw_close=close.copy())
    f = features(s)
    assert f["ret_60"][-1] == pytest.approx(1.001 ** 60 - 1, rel=1e-5)
    assert f["ret_120"][-1] == pytest.approx(1.001 ** 120 - 1, rel=1e-5)
    assert np.isnan(f["ret_60"][59]) and not np.isnan(f["ret_60"][60])
    assert np.isnan(f["dist_hi250"][118]) and np.isfinite(f["dist_hi250"][119])  # at least 120 bars
    assert f["dist_hi250"][-1] == pytest.approx(0.0, abs=1e-6)  # a rising close is its own high
    assert f["volat_60"][-1] == pytest.approx(0.0, abs=1e-9)  # constant returns
    assert np.isnan(f["volat_60"][59]) and not np.isnan(f["volat_60"][60])


def test_universe_needs_ten_dollars_ten_million_and_250_bars():
    s = flat_series(300)  # $20 x 1M shares: $20M a day
    got = in_universe(s)
    assert MIN_BARS == 250
    assert not got[:250].any() and got[250:].all()

    cheap = flat_series(300)
    cheap.raw_close[-1] = 9.99  # the price as it traded
    assert in_universe(cheap)[-2] and not in_universe(cheap)[-1]

    thin = flat_series(300)
    thin.volume[-20:] = 400_000.0  # $8M a day over the last 20 bars
    assert not in_universe(thin)[-1]


def test_spreads_floor_is_a_tenth_of_a_percent():
    s = flat_series(60)
    assert SPREAD_FLOOR == 0.10
    assert spreads(s).tolist() == pytest.approx([0.10] * 60)
    assert p5.spreads(s).tolist() == pytest.approx([1.0] * 60)  # the +5% default is unchanged


def test_spreads_are_the_plus5_spreads_with_the_lower_floor():
    s = a_noisy_series(120, seed=9)
    np.testing.assert_array_equal(spreads(s), p5.spreads(s, floor=0.10))
