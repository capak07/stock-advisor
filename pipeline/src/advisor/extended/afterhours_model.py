"""The after-hours forecast's frozen model: generated, do not edit by hand.

Written by pipeline/.cache/diag/extended_410_sameday_train.py (local, git-ignored) on 2026-12-10 from the study
extended_410_confirm.py's model M410 (spec docs/superpowers/specs/2026-12-10-afterhours-sameday-volume-design.md). A stock is scored when it traded
US$250,000 or more the session before or, by the sum of the hourly regular-session volumes times T's close, in the
day's own regular session. A logistic regression (scikit-learn 1.9.1 LogisticRegression lbfgs, C=1, L2 penalty, intercept not
penalized) on the study's 3:30 PM inputs and ah_move_410 (the move by 4:10 PM over T's close), without `earn`, trained
on all 58 session days T = 2026-09-15..2026-12-07 (the early close 2026-11-27 left out; 121717 stock-days,
701 spikes: 2 of 3 traded five-minute bars, from the 4:10 PM bar through the 7:55 PM bar, 10% or more over the
price by 4:10). A missing or non-finite input is filled with the training median, then standardized with the training
mean and standard deviation (population, as StandardScaler).

`raw_chance` is the model's chance; `chance` is the chance shown: the raw chance calibrated by isotonic regression
(scikit-learn 1.9.1 IsotonicRegression, increasing, out_of_bounds="clip"), fitted on the pooled out-of-fold raw
chances of the study's two time-half folds, then its top steps merged (pool-adjacent from the top down, each step
weighted by its out-of-fold stock-days, the merged value their spike rate) until the top step holds at least
20 out-of-fold stock-days (here 2 steps, 25 stock-days, 15 spikes: 60.0%), so no
chance rests on a handful of stock-days. Its 80 thresholds are frozen in ISO_X and ISO_Y; `chance` clips the raw
chance to [ISO_X[0], ISO_X[-1]] and interpolates linearly between them as scikit-learn's predict does
(numpy.interp). Pure Python: no scikit-learn at runtime. Display only: nothing here orders anything.
"""

import math
from bisect import bisect_right
from collections.abc import Mapping

VERSION = "m410-2026-12-10"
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
    -0.002865880601624125,  # day_chg
    0.0,  # chg_30m
    0.4375000000000014,  # range_pos
    -2.6783230103812728e-08,  # gap_open
    0.0,  # pre_move
    1.0986122886681098,  # pre_n
    2.8173539017576083e-09,  # prev_post_move
    1.3862943611198906,  # prev_post_n
    4.1588830833596715,  # reg_n
    1.900613874140137,  # log_price
    14.93998549574966,  # log_dv
    0.010363000185023896,  # rel_dv
    -0.013371770026413985,  # chg_5d
    0.036466549690434,  # vol_20
    0.0,  # rsplit_30
    0.0,  # ah_move_410
)
MEANS = (
    -0.006096111468174436,  # day_chg
    -0.00017541205233825304,  # chg_30m
    0.456768154175938,  # range_pos
    -0.0010798975702237985,  # gap_open
    0.0012200785448582341,  # pre_move
    1.3414336804403895,  # pre_n
    0.0008081413888127297,  # prev_post_move
    1.5176051933234904,  # prev_post_n
    3.897633692781473,  # reg_n
    1.6374124926769182,  # log_price
    14.997847011676727,  # log_dv
    0.1900490687229587,  # rel_dv
    -0.025467980685008187,  # chg_5d
    0.04744725142473953,  # vol_20
    0.014525497670826589,  # rsplit_30
    -5.3664793931258165e-05,  # ah_move_410
)
SDS = (
    0.07902471622763722,  # day_chg
    0.013023716946111211,  # chg_30m
    0.32109106578700347,  # range_pos
    0.053673813300763956,  # gap_open
    0.04992556066941106,  # pre_move
    1.2859256656229452,  # pre_n
    0.02642204969540612,  # prev_post_move
    0.9009072065960051,  # prev_post_n
    0.6675297859512632,  # reg_n
    1.0225301070652042,  # log_price
    1.992428699518645,  # log_dv
    1.0079213299784542,  # rel_dv
    0.1663598197111488,  # chg_5d
    0.047014993541042945,  # vol_20
    0.11964325132760896,  # rsplit_30
    0.01304290268579309,  # ah_move_410
)
WEIGHTS = (
    -0.014399939989835391,  # day_chg
    -0.007020289955212902,  # chg_30m
    0.024761738797242715,  # range_pos
    0.07500647175544144,  # gap_open
    -0.019926418604308348,  # pre_move
    0.5304394587125446,  # pre_n
    0.04742947696552298,  # prev_post_move
    0.2019759253137437,  # prev_post_n
    1.1247011347214253,  # reg_n
    -0.15734402647089016,  # log_price
    -1.3173962497233163,  # log_dv
    0.504480952590518,  # rel_dv
    -0.029693473193386367,  # chg_5d
    0.15266092846510693,  # vol_20
    0.04717363492856855,  # rsplit_30
    -0.15993651532657663,  # ah_move_410
)
INTERCEPT = -6.6129176541910475
# The isotonic calibration: raw chance thresholds, increasing, and the calibrated chance at each.
ISO_X = (
    6.648059092957536e-07, 4.4304903091857015e-06, 4.430848828949129e-06, 0.0003547255398211528,
    0.00035474094015493365, 0.0008272253537834602, 0.0008272254409667551, 0.0008732062273399003,
    0.0008732810246856905, 0.0009124873298475906, 0.0009125860476775556, 0.0010287753608988009,
    0.0010288025034260332, 0.002431345210757735, 0.002431445868377352, 0.0025257316553879104, 0.0025257473182911847,
    0.003206275299890771, 0.003206337663100712, 0.0037586346272486617, 0.0037586597050146523, 0.0051373531261711515,
    0.00513741088053982, 0.005468108749364927, 0.0054694924862290425, 0.0055332006991055, 0.005533758794090917,
    0.00682650923096335, 0.006827505624439346, 0.007378534384497692, 0.007380237635260761, 0.008722608814206464,
    0.008723261333207472, 0.010500824274075832, 0.010501245552937856, 0.011622250991498672, 0.011624680136736286,
    0.014720308424837378, 0.014721170519878422, 0.016456403597208923, 0.016465051973582952, 0.022271917708664157,
    0.022272723253560073, 0.02268176087231897, 0.022687263568174274, 0.0233293053326655, 0.02333208983575809,
    0.032602843260589716, 0.032603300335711086, 0.03823367877643325, 0.03824301963239003, 0.04285329527323206,
    0.04287368350109316, 0.05733602746957983, 0.05733970859711607, 0.06695427476907934, 0.06701479644132487,
    0.07401616626961657, 0.074097728136703, 0.12683585266048938, 0.12688713002441065, 0.1296674229673976,
    0.129771631836226, 0.1332486418305116, 0.13332631313436052, 0.19970733113428457, 0.19982766517832304,
    0.2037464205141184, 0.2039938125216161, 0.2152362845087087, 0.21626943013914793, 0.22080271002902022,
    0.22083309489311037, 0.47088111378700565, 0.4717058463957908, 0.5999466183839761, 0.6103751215493053,
    0.9286076505988897, 0.9336468252349269, 0.9665463188525328,
)
ISO_Y = (
    0.0, 0.0, 0.0003666457154829248, 0.0003666457154829248, 0.0005285412262156447, 0.0005285412262156447,
    0.0009128251939753537, 0.0009128251939753537, 0.0011668611435239206, 0.0011668611435239206,
    0.001241978886358932, 0.001241978886358932, 0.0015257646161314932, 0.0015257646161314932, 0.003076923076923077,
    0.003076923076923077, 0.00322234156820623, 0.00322234156820623, 0.004440215667618141, 0.004440215667618141,
    0.00471976401179941, 0.00471976401179941, 0.005302226935312832, 0.005302226935312832, 0.006060606060606061,
    0.006060606060606061, 0.006352765321375187, 0.006352765321375187, 0.0073145245559038665, 0.0073145245559038665,
    0.009345794392523364, 0.009345794392523364, 0.010428100987925357, 0.010428100987925357, 0.012401352874859075,
    0.012401352874859075, 0.013025458851391355, 0.013025458851391355, 0.014157014157014158, 0.014157014157014158,
    0.018255578093306288, 0.018255578093306288, 0.019801980198019802, 0.019801980198019802, 0.02127659574468085,
    0.02127659574468085, 0.025900189513581806, 0.025900189513581806, 0.02903225806451613, 0.02903225806451613,
    0.04371584699453552, 0.04371584699453552, 0.05555555555555555, 0.05555555555555555, 0.06197183098591548,
    0.06197183098591548, 0.0821256038647343, 0.0821256038647343, 0.10331632653061225, 0.10331632653061225,
    0.13793103448275862, 0.13793103448275862, 0.14814814814814814, 0.14814814814814814, 0.17763157894736842,
    0.17763157894736842, 0.25, 0.25, 0.2647058823529412, 0.2647058823529412, 0.2857142857142857, 0.2857142857142857,
    0.3111111111111111, 0.3111111111111111, 0.36363636363636365, 0.36363636363636365, 0.6, 0.6, 0.6, 0.6,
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
