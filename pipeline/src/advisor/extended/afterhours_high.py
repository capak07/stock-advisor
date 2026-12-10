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
keeping the stocks with a trade from 4:10 PM: 1597 stock-days (143 without a trade left out). In sample, 50.3% of
them reached their estimate.

Inputs (INPUTS): the 16 M410 inputs (afterhours_model.FEATURES, same order) plus the M410 logit
(afterhours_model.linear(features)). A missing or non-finite input is filled with the training set's median
(MEDIANS), then every input is standardized with the training set's mean and scale (population, as StandardScaler).

`likely_high` is exp(INTERCEPT + COEFS . z) - 1, z the standardized inputs: the middle estimate of how high the stock
gets that evening, as a fraction above P0 (0.049 is +4.9%). It is not clipped, so it may be negative. Pure Python: no
scikit-learn at runtime. Display only: an estimate is not a promise of any price, and nothing here orders anything.

No estimate (None) for a stock well outside the tested range: when any input, the logit included, lies more than MARGIN
(10%) of its range's width beyond the lowest or highest value on the 1597 training stock-days (LOWS, HIGHS: printed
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
    0.01840870424516699,  # day_chg
    -0.0013326425308285714,  # chg_30m
    0.43616029822926355,  # range_pos
    0.004474258477518353,  # gap_open
    0.0012828940126662998,  # pre_move
    3.7376696182833684,  # pre_n
    1.5018493225070757e-08,  # prev_post_move
    3.2188758248682006,  # prev_post_n
    4.248495242049359,  # reg_n
    -0.273910668367863,  # log_price
    13.700472568594083,  # log_dv
    2.017630055760608,  # rel_dv
    -0.0729067003719276,  # chg_5d
    0.12189405517946315,  # vol_20
    0.0,  # rsplit_30
    -0.021978924859319116,  # ah_move_410
)
MEANS = (
    0.06048677539888237,  # day_chg
    6.0947044025352785e-05,  # chg_30m
    0.4535633557777747,  # range_pos
    0.062201374671736566,  # gap_open
    0.062099022549959644,  # pre_move
    3.5115675643448223,  # pre_n
    0.03289081198565535,  # prev_post_move
    2.8695177403127983,  # prev_post_n
    4.185672784275207,  # reg_n
    -0.17688324607029224,  # log_price
    13.821840911767122,  # log_dv
    2.3974541141790895,  # rel_dv
    -0.10581768930938078,  # chg_5d
    0.16351894103322123,  # vol_20
    0.13775829680651222,  # rsplit_30
    -0.031209503539696724,  # ah_move_410
    -1.8455280177149933,  # m410_logit
)
SCALES = (
    0.3563020000772431,  # day_chg
    0.04578892110308133,  # chg_30m
    0.30196970099180154,  # range_pos
    0.3014870751087967,  # gap_open
    0.2943977845296589,  # pre_move
    0.7750557528781415,  # pre_n
    0.1420164769752923,  # prev_post_move
    0.9940829936769578,  # prev_post_n
    0.15158431519346338,  # reg_n
    0.9247811491398533,  # log_price
    2.4589885163309444,  # log_dv
    2.631598002023379,  # rel_dv
    0.578303410108116,  # chg_5d
    0.14552808548268956,  # vol_20
    0.3446461206331519,  # rsplit_30
    0.0511666108327321,  # ah_move_410
    0.8020094531509445,  # m410_logit
)
COEFS = (
    0.005923156224913677,  # day_chg
    -7.8240033023945e-05,  # chg_30m
    -0.0035568477051806146,  # range_pos
    -0.00532734999024787,  # gap_open
    0.005302999612137727,  # pre_move
    0.0004555521396149349,  # pre_n
    0.004570678391896917,  # prev_post_move
    -0.002720658122229328,  # prev_post_n
    0.008780066716392185,  # reg_n
    -0.002302861791636252,  # log_price
    -0.007223039007223556,  # log_dv
    0.002530421435165551,  # rel_dv
    -0.00013447280651989808,  # chg_5d
    -0.0029913995008403436,  # vol_20
    0.002079738200154624,  # rsplit_30
    -0.02175013161267722,  # ah_move_410
    0.005780986141781481,  # m410_logit
)
INTERCEPT = 0.05041625753014817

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
    -3.353252424282147,  # m410_logit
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
    5.221792816070469,  # m410_logit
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
