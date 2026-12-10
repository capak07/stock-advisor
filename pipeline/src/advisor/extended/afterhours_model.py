"""The after-hours forecast's frozen model: generated, do not edit by hand.

Written by pipeline/.cache/diag/extended_410_sameday_train.py (local, git-ignored) on 2026-12-10 from the study
extended_410_confirm.py's model M410 (spec docs/superpowers/specs/2026-12-10-afterhours-sameday-volume-design.md). A stock is scored when it traded
US$250,000 or more the session before or, by the sum of the hourly regular-session share volumes times T's close,
as traded (put back past any later split), in the day's own regular session. A logistic regression (scikit-learn 1.9.1 LogisticRegression lbfgs, C=1,
L2 penalty, intercept not
penalized) on the study's 3:30 PM inputs and ah_move_410 (the move by 4:10 PM over T's close), without `earn`, trained
on all 58 session days T = 2026-09-15..2026-12-07 (the early close 2026-11-27 left out; 120050 stock-days,
677 spikes: 2 of 3 traded five-minute bars, from the 4:10 PM bar through the 7:55 PM bar, 10% or more over the
price by 4:10). A missing or non-finite input is filled with the training median, then standardized with the training
mean and standard deviation (population, as StandardScaler).

`raw_chance` is the model's chance; `chance` is the chance shown: the raw chance calibrated by isotonic regression
(scikit-learn 1.9.1 IsotonicRegression, increasing, out_of_bounds="clip"), fitted on the pooled out-of-fold raw
chances of the study's two time-half folds, then its top steps merged (pool-adjacent from the top down, each step
weighted by its out-of-fold stock-days, the merged value their spike rate) until the top step holds at least
20 out-of-fold stock-days (here 2 steps, 24 stock-days, 15 spikes: 62.5%), so no
chance rests on a handful of stock-days. Its 76 thresholds are frozen in ISO_X and ISO_Y; `chance` clips the raw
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
    -0.002756905771549856,  # day_chg
    0.0,  # chg_30m
    0.4390248441045449,  # range_pos
    -2.5216592521164813e-08,  # gap_open
    0.0,  # pre_move
    1.0986122886681098,  # pre_n
    2.9253812662787086e-09,  # prev_post_move
    1.3862943611198906,  # prev_post_n
    4.174387269895637,  # reg_n
    1.9235184587404122,  # log_price
    14.979757964079742,  # log_dv
    0.012935355097777644,  # rel_dv
    -0.012739006801648845,  # chg_5d
    0.036211094054325425,  # vol_20
    0.0,  # rsplit_30
    0.0,  # ah_move_410
)
MEANS = (
    -0.005863934178214536,  # day_chg
    -0.0001648516819094005,  # chg_30m
    0.4575354281229236,  # range_pos
    -0.0009991744550734588,  # gap_open
    0.0012882253531553644,  # pre_move
    1.3341940281446856,  # pre_n
    0.0008327672257875383,  # prev_post_move
    1.5149541798452186,  # prev_post_n
    3.90518670481155,  # reg_n
    1.667125558056151,  # log_price
    15.051999616635737,  # log_dv
    0.19814657584193593,  # rel_dv
    -0.024151475532431712,  # chg_5d
    0.0470354241482154,  # vol_20
    0.013944189920866306,  # rsplit_30
    -7.075833672257586e-05,  # ah_move_410
)
SDS = (
    0.07920510156489081,  # day_chg
    0.012946237368290153,  # chg_30m
    0.3212573580447841,  # range_pos
    0.05385460275992691,  # gap_open
    0.05007442728245475,  # pre_move
    1.2884023719950468,  # pre_n
    0.026415916587646346,  # prev_post_move
    0.9025374614657521,  # prev_post_n
    0.666030410823834,  # reg_n
    0.9949463914170364,  # log_price
    1.9496661824449895,  # log_dv
    1.0076057046914255,  # rel_dv
    0.16573880191509097,  # chg_5d
    0.046702647362887484,  # vol_20
    0.11725932580531544,  # rsplit_30
    0.012951598556161363,  # ah_move_410
)
WEIGHTS = (
    -0.01548494879092185,  # day_chg
    -0.009900978299797584,  # chg_30m
    0.027190239748760902,  # range_pos
    0.07404684993006065,  # gap_open
    -0.019472559061586608,  # pre_move
    0.5339815552908115,  # pre_n
    0.04716689447047905,  # prev_post_move
    0.19607523941846897,  # prev_post_n
    1.2214436880509818,  # reg_n
    -0.1531506929608698,  # log_price
    -1.3008093300483325,  # log_dv
    0.5066132914493245,  # rel_dv
    -0.029124196304432293,  # chg_5d
    0.1514856452403594,  # vol_20
    0.043840511053115365,  # rsplit_30
    -0.15546121848721825,  # ah_move_410
)
INTERCEPT = -6.6658358731180245
# The isotonic calibration: raw chance thresholds, increasing, and the calibrated chance at each.
ISO_X = (
    2.7975329549004344e-07, 4.580829553551365e-06, 4.581680613969887e-06, 0.00035188517054499834,
    0.00035189455232523026, 0.0008273781959821742, 0.000827389833974642, 0.0008502929637141011,
    0.0008503033831100431, 0.0009218590663899046, 0.0009218762497527479, 0.0010264326052418363, 0.00102644996075592,
    0.002414015216186824, 0.0024144633758705486, 0.0025193303395203135, 0.0025194267843185254,
    0.0035227562300214495, 0.003522999240624102, 0.0035629727421325834, 0.0035631219051773582, 0.005520835531047635,
    0.005521032941241862, 0.005681583042132271, 0.005681842553524885, 0.006080615902007551, 0.006080971625405937,
    0.007203296678686716, 0.007203762759205519, 0.00800120321864149, 0.008001325251210457, 0.010937577594081512,
    0.010940776702492449, 0.011742627076295347, 0.011743564536110909, 0.0150683298992049, 0.015075999334654403,
    0.022017380555756503, 0.02202488170576698, 0.022416230183461148, 0.02242112436943088, 0.022953456644937486,
    0.022954398398007014, 0.024074709624984886, 0.02407869722659814, 0.03042072447631924, 0.030431065969855363,
    0.038549284195095124, 0.03855041773101485, 0.04332521390912545, 0.04333581557808842, 0.06668056106574544,
    0.06668982359590027, 0.06795734990907652, 0.06797036263099576, 0.09542130666186538, 0.09545292019814487,
    0.1176340771833245, 0.11777522646894541, 0.12375583815287841, 0.12380664714733394, 0.14487872854804168,
    0.14496300836817333, 0.19618116862900772, 0.198276264954864, 0.23253757262697355, 0.23328484500679222,
    0.24529090789582486, 0.24568617947725777, 0.46904791873778273, 0.47347445458226, 0.6122749053002742,
    0.6184727572691655, 0.9368970082597191, 0.944057261434638, 0.9673471267055403,
)
ISO_Y = (
    0.0, 0.0, 0.0003620190318576748, 0.0003620190318576748, 0.0005332977801479901, 0.0005332977801479901,
    0.0009380863039399625, 0.0009380863039399625, 0.0009413241292751804, 0.0009413241292751804,
    0.001373311970702678, 0.001373311970702678, 0.0015775082380985767, 0.0015775082380985767, 0.0020060180541624875,
    0.0020060180541624875, 0.0033297815663292487, 0.0033297815663292487, 0.004464285714285714, 0.004464285714285714,
    0.0051933064050779, 0.0051933064050779, 0.005208333333333333, 0.005208333333333333, 0.005820721769499418,
    0.005820721769499418, 0.0060759493670886075, 0.0060759493670886075, 0.006156552330694811, 0.006156552330694811,
    0.010214864388869321, 0.010214864388869321, 0.011235955056179775, 0.011235955056179775, 0.014510278113663845,
    0.014510278113663845, 0.016836508639787327, 0.016836508639787327, 0.021505376344086023, 0.021505376344086023,
    0.021739130434782608, 0.021739130434782608, 0.021834061135371178, 0.021834061135371178, 0.029, 0.029,
    0.03278688524590164, 0.03278688524590164, 0.037142857142857144, 0.037142857142857144, 0.05961538461538462,
    0.05961538461538462, 0.06060606060606061, 0.06060606060606061, 0.09965635738831616, 0.09965635738831616,
    0.10181818181818182, 0.10181818181818182, 0.125, 0.125, 0.1511627906976744, 0.1511627906976744,
    0.17592592592592593, 0.17592592592592593, 0.2604166666666667, 0.2604166666666667, 0.2962962962962963,
    0.2962962962962963, 0.3163841807909605, 0.3163841807909605, 0.3333333333333333, 0.3333333333333333, 0.625,
    0.625, 0.625, 0.625,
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
