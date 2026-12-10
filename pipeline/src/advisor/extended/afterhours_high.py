"""The after-hours forecast's likely high: a frozen median model. The numbers are pasted from the local training
script, do not edit them by hand.

Spec docs/superpowers/specs/2026-12-09-afterhours-likely-high-design.md ("The model, frozen"), refitted for
docs/superpowers/specs/2026-12-10-afterhours-sameday-volume-design.md; the study that passed on the retrained model's
rows is pipeline/.cache/diag/extended_410_sameday_high_study.py (M1). The numbers below were printed on 2026-12-10 by
pipeline/.cache/diag/extended_410_sameday_high_train.py (local, git-ignored), which fitted scikit-learn 1.9.1
QuantileRegressor(quantile=0.5, alpha=0, solver="highs") once, a linear median regression of y = ln(H / P0), where P0
is the price by 4:10 PM and H the highest five-minute close from the 4:10 PM bar through the 7:55 PM bar.

Training set: all 58 study nights T = 2026-09-15..2026-12-07 on the day's-volume universe; on each, the top 30 by the
frozen M410 chance (the shipped afterhours_model m410-2026-12-10's ranks, ties by the bigger 4:10 move, then symbol),
keeping the stocks with a trade from 4:10 PM: 1602 stock-days (138 without a trade left out). In sample, 50.1% of
them reached their estimate.

Inputs (INPUTS): the 16 M410 inputs (afterhours_model.FEATURES, same order) plus the M410 logit
(afterhours_model.linear(features)). A missing or non-finite input is filled with the training set's median
(MEDIANS), then every input is standardized with the training set's mean and scale (population, as StandardScaler).

`likely_high` is exp(INTERCEPT + COEFS . z) - 1, z the standardized inputs: the middle estimate of how high the stock
gets that evening, as a fraction above P0 (0.049 is +4.9%). It is not clipped, so it may be negative. Pure Python: no
scikit-learn at runtime. Display only: an estimate is not a promise of any price, and nothing here orders anything.

No estimate (None) for a stock well outside the tested range: when any input, the logit included, lies more than MARGIN
(10%) of its range's width beyond the lowest or highest value on the 1602 training stock-days (LOWS, HIGHS: printed
on 2026-12-10 by the same training script, from the same training set). Added after the first live night
(2026-12-09), when a stock down about 80% by 4:10 PM, far below the tested days' lowest -53.1%, got an estimate of
+140%.
"""

import math
from collections.abc import Mapping

from advisor.extended import afterhours_model

VERSION = "m410-high-2026-12-10"
INPUTS = (*afterhours_model.FEATURES, "m410_logit")

MEDIANS = (
    0.01849253745847059,  # day_chg
    -0.0015103842002977526,  # chg_30m
    0.43146631037352157,  # range_pos
    0.0045394384406351115,  # gap_open
    0.0006364158005963229,  # pre_move
    3.7612001156935624,  # pre_n
    6.857486332771805e-09,  # prev_post_move
    3.258096538021482,  # prev_post_n
    4.248495242049359,  # reg_n
    -0.26383535445239875,  # log_price
    13.716189491531912,  # log_dv
    2.0467525799805895,  # rel_dv
    -0.07122387971653983,  # chg_5d
    0.12185164135221817,  # vol_20
    0.0,  # rsplit_30
    -0.021727425353372767,  # ah_move_410
)
MEANS = (
    0.057721850809701,  # day_chg
    -0.0005217391053483206,  # chg_30m
    0.45123482883997335,  # range_pos
    0.061163548684569705,  # gap_open
    0.06129729102162401,  # pre_move
    3.5139331916624714,  # pre_n
    0.03210500652863714,  # prev_post_move
    2.873782444210869,  # prev_post_n
    4.190409993628001,  # reg_n
    -0.16967925276610396,  # log_price
    13.851236224400408,  # log_dv
    2.425995879378397,  # rel_dv
    -0.10088644676903226,  # chg_5d
    0.16264103070014016,  # vol_20
    0.132334581772784,  # rsplit_30
    -0.03084567398701906,  # ah_move_410
    -1.8415103385751759,  # m410_logit
)
SCALES = (
    0.35893900618300784,  # day_chg
    0.04554643549748596,  # chg_30m
    0.302129488210105,  # range_pos
    0.3015867144601125,  # gap_open
    0.294804760000716,  # pre_move
    0.7814463865569025,  # pre_n
    0.14217068951638523,  # prev_post_move
    1.0003755702442496,  # prev_post_n
    0.1448229761400724,  # reg_n
    0.9182817872347191,  # log_price
    2.46355943865099,  # log_dv
    2.6332390712223326,  # rel_dv
    0.5785782598926992,  # chg_5d
    0.14409657817528623,  # vol_20
    0.3388541577726417,  # rsplit_30
    0.051087594415563424,  # ah_move_410
    0.8039984575174226,  # m410_logit
)
COEFS = (
    0.00682475565912639,  # day_chg
    0.0007127440138423516,  # chg_30m
    -0.004294576861690624,  # range_pos
    -0.007576627436550468,  # gap_open
    0.006419495171800024,  # pre_move
    0.0005021270270953731,  # pre_n
    0.0044172221949750805,  # prev_post_move
    -0.002491523779143694,  # prev_post_n
    0.009406032333417183,  # reg_n
    -0.0018725682354338075,  # log_price
    -0.009536875844798941,  # log_dv
    0.004455020206981602,  # rel_dv
    0.00013154482239727936,  # chg_5d
    -0.001994508181779777,  # vol_20
    0.0016923075569619942,  # rsplit_30
    -0.020381995891414588,  # ah_move_410
    0.005683827959028696,  # m410_logit
)
INTERCEPT = 0.051133608612741833

# The tested range: each input's lowest and highest value on the training set (INPUTS order, the logit last;
# non-finite values left out). An input more than MARGIN of its range's width beyond either end gives no
# estimate.
LOWS = (
    -3.232957134145003,  # day_chg
    -0.3943640082726215,  # chg_30m
    0.0,  # range_pos
    -2.640022103989589,  # gap_open
    -2.519719722030352,  # pre_move
    0.0,  # pre_n
    -0.48503309194592176,  # prev_post_move
    0.0,  # prev_post_n
    2.833213344056216,  # reg_n
    -1.9653988256391757,  # log_price
    6.314996250371276,  # log_dv
    -3.1584947878869363,  # rel_dv
    -2.883727278627131,  # chg_5d
    0.002413426216263038,  # vol_20
    0.0,  # rsplit_30
    -0.7570809260143794,  # ah_move_410
    -3.3748581537309597,  # m410_logit
)
HIGHS = (
    5.27738549964031,  # day_chg
    0.4774535781292956,  # chg_30m
    1.0,  # range_pos
    5.224209363527624,  # gap_open
    5.291004950958223,  # pre_move
    4.204692619390966,  # pre_n
    1.4287352515868252,  # prev_post_move
    3.8918202981106265,  # prev_post_n
    4.290459441148391,  # reg_n
    3.2509557183316127,  # log_price
    20.86688748342995,  # log_dv
    11.720086508292828,  # rel_dv
    4.901902112265885,  # chg_5d
    1.365016081295568,  # vol_20
    1.0,  # rsplit_30
    0.15205491105580762,  # ah_move_410
    5.056330676181857,  # m410_logit
)
MARGIN = 0.10


def _value(features: Mapping[str, float | None], k: int) -> float:
    x = features.get(INPUTS[k])
    if x is None or isinstance(x, bool) or not math.isfinite(x):
        return MEDIANS[k]
    return float(x)


def _outside(values: list[float]) -> bool:
    """Whether any input is more than MARGIN of its tested width below LOWS or above HIGHS (a missing one, filled with
    the median, never is)."""
    return any(x < lo - MARGIN * (hi - lo) or x > hi + MARGIN * (hi - lo) for x, lo, hi in zip(values, LOWS, HIGHS, strict=True))


def likely_high(features: Mapping[str, float | None]) -> float | None:
    """The likely high as a fraction above P0, from the 16 inputs by name (a missing one may be None or absent);
    None when it cannot be computed (an overflow or a non-finite result) or when an input, the logit included, lies
    well outside the tested range (_outside)."""
    v = [_value(features, k) for k in range(len(MEDIANS))]
    v.append(afterhours_model.linear(features))
    if _outside(v):
        return None
    try:
        estimate = math.expm1(INTERCEPT + sum(COEFS[j] * (v[j] - MEANS[j]) / SCALES[j] for j in range(len(INPUTS))))
    except OverflowError:
        return None
    return estimate if math.isfinite(estimate) else None
