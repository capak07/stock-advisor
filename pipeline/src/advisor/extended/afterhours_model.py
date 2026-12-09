"""The after-hours forecast's frozen model: generated, do not edit by hand.

Written by pipeline/.cache/diag/extended_410_train.py (local, git-ignored) on 2026-12-09 from the study
extended_410_confirm.py's model M410 (spec docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md): a
logistic regression (scikit-learn 1.9.1 LogisticRegression lbfgs, C=1, L2 penalty, intercept not penalized) on the study's
3:30 PM inputs and ah_move_410 (the move by 4:10 PM over T's close), without `earn`, trained on all 58 session
days T = 2026-09-15..2026-12-07 (the early close 2026-11-27 left out; 112515 stock-days, 488 spikes: 2 of 3
traded five-minute bars, from the 4:10 PM bar through the 7:55 PM bar, 10% or more over the price by 4:10). A missing
or non-finite input is filled with the training median, then standardized with the training mean and standard
deviation (population, as StandardScaler).

`raw_chance` is the model's chance; `chance` is the chance shown: the raw chance calibrated by isotonic regression
(scikit-learn 1.9.1 IsotonicRegression, increasing, out_of_bounds="clip"), fitted on the pooled out-of-fold raw
chances of the study's two time-half folds, then its top steps merged (pool-adjacent from the top down, each step
weighted by its out-of-fold stock-days, the merged value their spike rate) until the top step holds at least
20 out-of-fold stock-days (here 3 steps, 20 stock-days, 11 spikes: 55.0%), so no
chance rests on a handful of stock-days. Its 63 thresholds are frozen in ISO_X and ISO_Y; `chance` clips the raw
chance to [ISO_X[0], ISO_X[-1]] and interpolates linearly between them as scikit-learn's predict does
(numpy.interp). Pure Python: no scikit-learn at runtime. Display only: nothing here orders anything.
"""

import math
from bisect import bisect_right
from collections.abc import Mapping

VERSION = "m410-2026-12-09"
TRAINED_FROM = "2026-09-15"  # the first session day T
TRAINED_THROUGH = "2026-12-07"  # the last session day T
DAYS = 58

FEATURES = (
    "day_chg",
    "chg_30m",
    "range_pos",
    "gap_open",
    "pre_move",
    "pre_n",
    "prev_post_move",
    "prev_post_n",
    "reg_n",
    "log_price",
    "log_dv",
    "rel_dv",
    "chg_5d",
    "vol_20",
    "rsplit_30",
    "ah_move_410",
)
MEDIANS = (
    -0.0034305612248523238,  # day_chg
    0.0,  # chg_30m
    0.43455496859365483,  # range_pos
    -3.8727890311865023e-08,  # gap_open
    0.0,  # pre_move
    1.0986122886681098,  # pre_n
    3.619257331722552e-09,  # prev_post_move
    1.3862943611198906,  # prev_post_n
    4.189654742026425,  # reg_n
    1.943765011823371,  # log_price
    15.137202435634935,  # log_dv
    0.02428899602831901,  # rel_dv
    -0.013512033348300985,  # chg_5d
    0.03618450855587822,  # vol_20
    0.0,  # rsplit_30
    0.0,  # ah_move_410
)
MEANS = (
    -0.006961094327980894,  # day_chg
    -0.00015038766643524248,  # chg_30m
    0.4569743467098866,  # range_pos
    -0.0016241987745148573,  # gap_open
    0.0007572212006982017,  # pre_move
    1.3651773776223146,  # pre_n
    0.0008055733744426287,  # prev_post_move
    1.5481809344280586,  # prev_post_n
    3.9673727580229623,  # reg_n
    1.6961789103081624,  # log_price
    15.271820831830226,  # log_dv
    0.23552496916197335,  # rel_dv
    -0.02308878028822632,  # chg_5d
    0.04716347563771919,  # vol_20
    0.012496111629560503,  # rsplit_30
    2.2288508005115585e-05,  # ah_move_410
)
SDS = (
    0.07473932687802527,  # day_chg
    0.011846308553057055,  # chg_30m
    0.3209106521585709,  # range_pos
    0.051083142080473154,  # gap_open
    0.047423535194274,  # pre_move
    1.2909816272737107,  # pre_n
    0.026727964726327498,  # prev_post_move
    0.9047773637584043,  # prev_post_n
    0.5663170379474872,  # reg_n
    0.978649011817723,  # log_price
    1.768266956733625,  # log_dv
    0.9952950965543355,  # rel_dv
    0.16747584573569743,  # chg_5d
    0.04638546962781608,  # vol_20
    0.11108536727986304,  # rsplit_30
    0.01151714251766904,  # ah_move_410
)
WEIGHTS = (
    -0.040866646751855945,  # day_chg
    -0.006583365680942206,  # chg_30m
    0.04751253423036085,  # range_pos
    0.03925625092325108,  # gap_open
    0.036521196233480095,  # pre_move
    0.41759152014882517,  # pre_n
    0.04471918695151107,  # prev_post_move
    0.314401913212789,  # prev_post_n
    0.8218152371256104,  # reg_n
    -0.21190751898941265,  # log_price
    -0.747688318065972,  # log_dv
    0.44395766044192864,  # rel_dv
    -0.03410984953299521,  # chg_5d
    0.15276761013642062,  # vol_20
    0.057327349196644936,  # rsplit_30
    -0.12785043908982402,  # ah_move_410
)
INTERCEPT = -6.627770124398334
# The isotonic calibration: raw chance thresholds, increasing, and the calibrated chance at each.
ISO_X = (
    2.456720518167972e-06, 8.63513554800165e-06, 8.64718469098957e-06, 0.00023656843589457316,
    0.00023657652606910284, 0.0004370496317527353, 0.000437056950868924, 0.0007596993778889242,
    0.0007597316013615511, 0.0019366113354262941, 0.0019366261865501316, 0.0019881617614129067,
    0.001988217047907801, 0.002496260364594723, 0.0024962620076705686, 0.002608363279817637, 0.002608464064938765,
    0.0036884376681640316, 0.0036884933179262597, 0.004265260112259463, 0.0042653683707832195, 0.008676278502296795,
    0.008677424310015768, 0.008923547909611775, 0.008924978112131311, 0.010354156178701663, 0.010357466569322725,
    0.01801984911900797, 0.018021491267140963, 0.019918792124126183, 0.01992255931848951, 0.03698182184525749,
    0.03698426941371186, 0.041848421485141306, 0.04186210947386498, 0.044460244872726595, 0.04455980896713845,
    0.05671265468528072, 0.05677432954340893, 0.06574835303119807, 0.06580620616611223, 0.09243519304915965,
    0.09245223146648456, 0.09572983663536083, 0.09574127814075853, 0.13652043031210376, 0.13726837127061628,
    0.18431596713237292, 0.1844238839245148, 0.19711728594580838, 0.19895197060932987, 0.24485654986905314,
    0.24499196582964652, 0.32143762036308454, 0.3221299372313313, 0.3761658552293934, 0.3804922814857718,
    0.5945688692902229, 0.596847981966071, 0.8221617825755093, 0.8243016864615101, 0.8635853824161523,
    0.978584751344619,
)
ISO_Y = (
    0.0, 0.0, 0.00012973533990659055, 0.00012973533990659055, 0.00033422459893048126, 0.00033422459893048126,
    0.0007652670782102954, 0.0007652670782102954, 0.0012013042732109147, 0.0012013042732109147,
    0.0013123359580052493, 0.0013123359580052493, 0.002477930927675391, 0.002477930927675391, 0.0026064291920069507,
    0.0026064291920069507, 0.002756629036492518, 0.002756629036492518, 0.004792332268370607, 0.004792332268370607,
    0.006079766536964981, 0.006079766536964981, 0.008928571428571428, 0.008928571428571428, 0.009861932938856016,
    0.009861932938856016, 0.012332990750256937, 0.012332990750256937, 0.02708803611738149, 0.02708803611738149,
    0.029142857142857144, 0.029142857142857144, 0.03333333333333333, 0.03333333333333333, 0.04878048780487805,
    0.04878048780487805, 0.058823529411764705, 0.058823529411764705, 0.05911330049261085, 0.05911330049261085,
    0.07416267942583732, 0.07416267942583732, 0.07894736842105263, 0.07894736842105263, 0.11447811447811448,
    0.11447811447811448, 0.12418300653594772, 0.12418300653594772, 0.14285714285714285, 0.14285714285714285,
    0.2537313432835821, 0.2537313432835821, 0.2835820895522388, 0.2835820895522388, 0.36, 0.36, 0.36363636363636365,
    0.36363636363636365, 0.55, 0.55, 0.55, 0.55, 0.55,
)


def _sigmoid(z: float) -> float:
    if z >= 0:
        return 1.0 / (1.0 + math.exp(-z))
    e = math.exp(z)
    return e / (1.0 + e)


def _value(features: Mapping[str, float | None], k: int) -> float:
    x = features.get(FEATURES[k])
    if x is None or isinstance(x, bool) or not math.isfinite(x):
        return MEDIANS[k]
    return float(x)


def linear(features: Mapping[str, float | None]) -> float:
    """The model's log-odds: the intercept plus each standardized input times its weight."""
    return INTERCEPT + sum(WEIGHTS[k] * ((_value(features, k) - MEANS[k]) / SDS[k]) for k in range(len(FEATURES)))


def raw_chance(features: Mapping[str, float | None]) -> float:
    """The model's chance of a spike (0-1), from the inputs by name (a missing one may be None or absent)."""
    return _sigmoid(linear(features))


def calibrated(raw: float) -> float:
    """A raw chance calibrated: clipped to the thresholds' range, then interpolated linearly between them (as
    numpy.interp, which scikit-learn's IsotonicRegression.predict uses)."""
    if raw <= ISO_X[0]:
        return ISO_Y[0]
    if raw >= ISO_X[-1]:
        return ISO_Y[-1]
    j = bisect_right(ISO_X, raw) - 1  # ISO_X[j] <= raw < ISO_X[j + 1]
    if ISO_X[j] == raw:
        return ISO_Y[j]
    slope = (ISO_Y[j + 1] - ISO_Y[j]) / (ISO_X[j + 1] - ISO_X[j])
    return slope * (raw - ISO_X[j]) + ISO_Y[j]


def chance(features: Mapping[str, float | None]) -> float:
    """The calibrated chance shown (0-1): the raw chance through the isotonic calibration."""
    return calibrated(raw_chance(features))
