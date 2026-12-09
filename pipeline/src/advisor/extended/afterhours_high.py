"""The after-hours forecast's likely high: a frozen median model. The numbers are pasted from the local training
script, do not edit them by hand.

Spec docs/superpowers/specs/2026-12-09-afterhours-likely-high-design.md ("The model, frozen"); the study that passed is
pipeline/.cache/diag/extended_410_likely_high_study.py (M1). The numbers below were printed on 2026-12-09 by
pipeline/.cache/diag/extended_410_likely_high_train.py (local, git-ignored), which fitted scikit-learn 1.9.1
QuantileRegressor(quantile=0.5, alpha=0, solver="highs") once, a linear median regression of y = ln(H / P0), where P0
is the price by 4:10 PM and H the highest five-minute close from the 4:10 PM bar through the 7:55 PM bar.

Training set: all 58 study nights T = 2026-09-15..2026-12-07; on each, the top 30 by the frozen M410 chance (the
shipped afterhours_model's ranks, ties by the bigger 4:10 move, then symbol), keeping the stocks with a trade from
4:10 PM: 1605 stock-days (135 without a trade left out). In sample, 50.2% of them reached their estimate.

Inputs (INPUTS): the 16 M410 inputs (afterhours_model.FEATURES, same order) plus the M410 logit
(afterhours_model.linear(features)). A missing or non-finite input is filled with the training set's median
(MEDIANS), then every input is standardized with the training set's mean and scale (population, as StandardScaler).

`likely_high` is exp(INTERCEPT + COEFS . z) - 1, z the standardized inputs: the middle estimate of how high the stock
gets that evening, as a fraction above P0 (0.049 is +4.9%). It is not clipped, so it may be negative. Pure Python: no
scikit-learn at runtime. Display only: an estimate is not a promise of any price, and nothing here orders anything.
"""

import math
from collections.abc import Mapping

from advisor.extended import afterhours_model

VERSION = "m410-high-2026-12-09"
INPUTS = (*afterhours_model.FEATURES, "m410_logit")

MEDIANS = (
    -0.029175525696524474,  # day_chg
    -0.00022985863795026165,  # chg_30m
    0.4385964912280706,  # range_pos
    -0.02386742742507696,  # gap_open
    -0.017978858542417424,  # pre_move
    3.970291913552122,  # pre_n
    -0.00383086830494767,  # prev_post_move
    3.58351893845611,  # prev_post_n
    4.248495242049359,  # reg_n
    -0.16558244078967815,  # log_price
    15.258265572527918,  # log_dv
    3.6494070482983454,  # rel_dv
    0.012229143846772017,  # chg_5d
    0.14996487873071665,  # vol_20
    0.0,  # rsplit_30
    -0.013456123537819185,  # ah_move_410
)
MEANS = (
    -0.007500651217237417,  # day_chg
    0.0011999578770079912,  # chg_30m
    0.45722260039202034,  # range_pos
    0.012959651486968968,  # gap_open
    0.01509344025913209,  # pre_move
    3.755904496079316,  # pre_n
    0.021122521161544644,  # prev_post_move
    3.3875186495858465,  # prev_post_n
    4.194419701530132,  # reg_n
    -0.07849812362189232,  # log_price
    15.504695358710114,  # log_dv
    3.6509072993392517,  # rel_dv
    -0.025243922492963082,  # chg_5d
    0.1915954808374241,  # vol_20
    0.16635514018691588,  # rsplit_30
    -0.021864436451734793,  # ah_move_410
    -2.2364046303044374,  # m410_logit
)
SCALES = (
    0.3549547260075366,  # day_chg
    0.040096644476869,  # chg_30m
    0.3060925692995391,  # range_pos
    0.29135918345158646,  # gap_open
    0.2815241411134692,  # pre_move
    0.539930154910574,  # pre_n
    0.15001487412112371,  # prev_post_move
    0.6109544864437376,  # prev_post_n
    0.13935114678047858,  # reg_n
    0.9815190365494451,  # log_price
    1.9624770163947842,  # log_dv
    2.5293972181712694,  # rel_dv
    0.6902280809853554,  # chg_5d
    0.1488764976761547,  # vol_20
    0.3723991239521213,  # rsplit_30
    0.04689489496247888,  # ah_move_410
    0.839802491381945,  # m410_logit
)
COEFS = (
    0.004000517088288281,  # day_chg
    -0.0008926909009357573,  # chg_30m
    -0.0035706979045203907,  # range_pos
    -0.005769639731809948,  # gap_open
    0.010516970158963095,  # pre_move
    0.0021605769051384065,  # pre_n
    0.004077899813180862,  # prev_post_move
    0.0007822633368631871,  # prev_post_n
    0.005043503288100813,  # reg_n
    -0.0020031540623456643,  # log_price
    -0.005385496514952983,  # log_dv
    0.00667903455984026,  # rel_dv
    0.0006475528888609009,  # chg_5d
    0.0012153435714049741,  # vol_20
    0.0016578118647459655,  # rsplit_30
    -0.02477588646543302,  # ah_move_410
    -8.276143691678041e-05,  # m410_logit
)
INTERCEPT = 0.03838265106407054


def _value(features: Mapping[str, float | None], k: int) -> float:
    x = features.get(INPUTS[k])
    if x is None or isinstance(x, bool) or not math.isfinite(x):
        return MEDIANS[k]
    return float(x)


def likely_high(features: Mapping[str, float | None]) -> float | None:
    """The likely high as a fraction above P0, from the 16 inputs by name (a missing one may be None or absent);
    None when it cannot be computed (an overflow or a non-finite result)."""
    v = [_value(features, k) for k in range(len(MEDIANS))]
    v.append(afterhours_model.linear(features))
    try:
        estimate = math.expm1(INTERCEPT + sum(COEFS[j] * (v[j] - MEANS[j]) / SCALES[j] for j in range(len(INPUTS))))
    except OverflowError:
        return None
    return estimate if math.isfinite(estimate) else None
