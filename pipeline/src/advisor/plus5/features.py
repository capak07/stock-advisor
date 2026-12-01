"""The +5% model's features, universe and spread, shared by the weekly training job and the pre-open stage.

Everything for bar D uses only bars dated D or earlier; bar counts are the stock's own bars. A window with too
few bars gives NaN, LightGBM's missing value, except `runner_days_20` and `up30_days_20`: they count the events in
the bars there are, so a short window gives that count and the first bar gives 0. A value that cannot be computed
(a zero price or volume) is NaN, never infinite, and a bar with any zero price leaves every 20-bar mean of the
per-bar open ratios that holds it missing. The price band and `log_close` read `Series.raw_close` (the price
as it traded); every other feature is a ratio of the adjusted columns, so training (raw_close rebuilt from later
splits) and the live run (raw_close == close) compute the same values.
"""

import numpy as np
import pandas as pd

from advisor.runners.cost import _K, CAP, SPREAD_SESSIONS
from advisor.runners.cost import FLOOR as SPREAD_FLOOR
from advisor.runners.rule import Series, _close_pos

FEATURES = ["ret_1", "ret_5", "ret_20", "vol_x50", "vol_x5", "close_pos", "range_pct", "gap_pct", "dist_hi20",
            "dist_hi50", "volat_20", "log_close", "log_dollar_vol", "runner_days_20", "up30_days_20", "touch5_20",
            "up_open_20", "down_open_20", "oc_20"]
TARGET = 1.05  # the next session's high must reach this multiple of its open
HIT_PCT = 5.0  # a hit's result: sold at +5%, stated exactly rather than as (TARGET - 1) * 100 (5.000000000000004)
PRICE_MIN, PRICE_MAX = 0.5, 5.0  # the price as it traded on D
MIN_DOLLAR_VOLUME = 1_000_000.0  # close x volume on D


def _ratio(a: pd.Series, b: pd.Series) -> pd.Series:
    """a / b, missing (NaN) where b is 0: a zero price or volume is bad data, never an infinite ratio."""
    return (a / b).replace([np.inf, -np.inf], np.nan)


def _log_positive(x: np.ndarray) -> pd.Series:
    return pd.Series(np.log(np.where(x > 0, x, np.nan)))


def features(s: Series) -> dict[str, np.ndarray]:
    """One float32 array per name in FEATURES, one value per bar, as of each bar's close."""
    c, o, h, lo, v = (pd.Series(x, dtype=float) for x in (s.close, s.open, s.high, s.low, s.volume))
    with np.errstate(all="ignore"):
        r1 = _ratio(c, c.shift(1)) - 1
        avg50 = v.rolling(50).mean().shift(1)  # the 50 bars before D
        avg5 = v.rolling(5).mean().shift(1)
        runner = ((avg50 > 0) & (v >= 10 * avg50) & (r1 >= 0.30)).astype(float)
        up30 = (r1 >= 0.30).astype(float)
        ok = (o > 0) & (h > 0) & (lo > 0) & (c > 0)  # a bar with a zero price is bad data: its terms are missing

        def before_20(x: pd.Series) -> pd.Series:
            """How many of the (up to) 20 bars before D count; 0 on the first bar."""
            return x.rolling(20, min_periods=1).sum().shift(1).fillna(0.0)

        def mean_20(x: pd.Series) -> pd.Series:
            """The mean over the 20 bars through D; missing if any of them is."""
            return x.rolling(20, min_periods=20).mean()

        out = {
            "ret_1": r1,
            "ret_5": _ratio(c, c.shift(5)) - 1,
            "ret_20": _ratio(c, c.shift(20)) - 1,
            "vol_x50": _ratio(v, avg50),
            "vol_x5": _ratio(v, avg5),
            "close_pos": pd.Series(_close_pos(s.high, s.low, s.close)),
            "range_pct": _ratio(h, lo) - 1,
            "gap_pct": _ratio(o, c.shift(1)) - 1,
            "dist_hi20": _ratio(c, h.rolling(20).max()) - 1,
            "dist_hi50": _ratio(c, h.rolling(50).max()) - 1,
            "volat_20": r1.rolling(20).std(),
            "log_close": _log_positive(np.asarray(s.raw_close, dtype=float)),
            "log_dollar_vol": _log_positive(np.asarray(s.close * s.volume, dtype=float)),
            "runner_days_20": before_20(runner),
            "up30_days_20": before_20(up30),
            "touch5_20": mean_20((h >= TARGET * o).astype(float).where(ok)),
            "up_open_20": mean_20((h / o - 1).where(ok)),
            "down_open_20": mean_20((lo / o - 1).where(ok)),
            "oc_20": mean_20((c / o - 1).where(ok)),
        }
    return {name: out[name].to_numpy(dtype=np.float32) for name in FEATURES}


def in_universe(s: Series) -> np.ndarray:
    """Per bar: the price as it traded within $0.50-$5 and close x volume of at least $1M."""
    return ((s.raw_close >= PRICE_MIN) & (s.raw_close <= PRICE_MAX)
            & (s.close * s.volume >= MIN_DOLLAR_VOLUME))


def spreads(s: Series, floor: float = SPREAD_FLOOR) -> np.ndarray:
    """cost.spread_pct(s, i) for every bar i: the median two-day spread of bars max(1, i-19) .. i-1, clamped.

    `floor` is the lowest spread in percent: the app's 1% by default; the weekly top 5 passes its own 0.10%.
    """
    h, lo = np.asarray(s.high, dtype=float), np.asarray(s.low, dtype=float)
    two_day = np.full(len(h), np.nan)  # two_day[j]: the spread of the pair (j-1, j)
    if len(h) >= 2:
        with np.errstate(all="ignore"):
            beta = np.log(h[:-1] / lo[:-1]) ** 2 + np.log(h[1:] / lo[1:]) ** 2
            gamma = np.log(np.maximum(h[:-1], h[1:]) / np.minimum(lo[:-1], lo[1:])) ** 2
            alpha = (np.sqrt(2 * beta) - np.sqrt(beta)) / _K - np.sqrt(gamma / _K)
            two_day[1:] = np.maximum(0.0, 2 * (np.exp(alpha) - 1) / (1 + np.exp(alpha))) * 100
    med = pd.Series(two_day).rolling(SPREAD_SESSIONS - 1, min_periods=1).median().shift(1).to_numpy()
    return np.clip(np.where(np.isnan(med), floor, med), floor, CAP)
