"""The weekly top 5's features, universe and spread, shared by the Saturday training step and the pre-open stage.

Every rule is the research's (`.cache/diag/calm_study.py`, version "D rank by up - drop risk, -5% stop"): the +5%
model's 19 features (`advisor.plus5.features`) plus four longer windows, a universe of established stocks, and
the Corwin-Schultz spread clamped to 0.10%-10%. Everything for bar D uses only bars dated D or earlier; bar counts
are the stock's own bars. A window with too few bars gives NaN, LightGBM's missing value; a ratio over a zero price
is NaN, never infinite. The price test reads `Series.raw_close` (the price as it traded); the long windows are
ratios of the adjusted columns, so training (raw_close rebuilt from later splits) and the live run (raw_close ==
close) compute the same values.
"""

import numpy as np
import pandas as pd

from advisor.plus5 import features as p5
from advisor.plus5.features import _ratio
from advisor.runners.rule import Series

EXTRA = ["ret_60", "ret_120", "dist_hi250", "volat_60"]
FEATURES = [*p5.FEATURES, *EXTRA]
MIN_PRICE = 10.0  # the price as it traded on D
MIN_ADV = 10_000_000.0  # the 20-bar mean of close x volume through D (all 20 bars needed)
MIN_BARS = 250  # earlier bars: D's index in the stock's own bars
SPREAD_FLOOR = 0.10  # percent; the research's floor, not the app's 1%
ADV_BARS = 20
HI_BARS, HI_MIN_BARS = 250, 120  # dist_hi250: the highest high of up to 250 bars, from 120 bars on


def features(s: Series) -> dict[str, np.ndarray]:
    """One float32 array per name in FEATURES, one value per bar, as of each bar's close."""
    out = p5.features(s)
    c, h = pd.Series(s.close, dtype=float), pd.Series(s.high, dtype=float)
    with np.errstate(all="ignore"):
        r1 = _ratio(c, c.shift(1)) - 1
        extra = {
            "ret_60": _ratio(c, c.shift(60)) - 1,
            "ret_120": _ratio(c, c.shift(120)) - 1,
            "dist_hi250": _ratio(c, h.rolling(HI_BARS, min_periods=HI_MIN_BARS).max()) - 1,
            "volat_60": r1.rolling(60).std(),
        }
    out.update({name: extra[name].to_numpy(dtype=np.float32) for name in EXTRA})
    return {name: out[name] for name in FEATURES}


def in_universe(s: Series) -> np.ndarray:
    """Per bar: traded at $10 or more, $10M+ a day over the last 20 bars, and at least 250 earlier bars."""
    close, volume = np.asarray(s.close, dtype=float), np.asarray(s.volume, dtype=float)
    adv = pd.Series(close * volume).rolling(ADV_BARS, min_periods=ADV_BARS).mean().to_numpy()
    with np.errstate(invalid="ignore"):
        return ((np.asarray(s.raw_close, dtype=float) >= MIN_PRICE) & (adv >= MIN_ADV)
                & (np.arange(len(close)) >= MIN_BARS))


def spreads(s: Series) -> np.ndarray:
    """The +5% spread (Corwin-Schultz, the median of the 19 pairs before D) clamped to 0.10%-10%."""
    return p5.spreads(s, floor=SPREAD_FLOOR)
