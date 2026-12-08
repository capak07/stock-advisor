"""The Pre-market forecast's frozen model: generated, do not edit by hand.

Written by pipeline/.cache/diag/extended_forecast_train.py (local, git-ignored) on 2026-12-08 from the
study extended_predict_study.py's list L2 (spec docs/superpowers/specs/2026-12-08-premarket-forecast-design.md):
a logistic regression (scikit-learn 1.9.1 LogisticRegression lbfgs, C=1, L2 penalty, intercept not
penalized) on the study's L2 features without `earn`, trained on all 58 nights T = 2026-09-15..2026-12-04
(114381 stock-days, 1041 spikes: 2 of 3 traded five-minute bars 10% or more over T+1's first pre-market
trade). A missing or non-finite input is filled with the training median, then standardized with the training
mean and standard deviation (population, as StandardScaler).

`raw_chance` is the model's chance; `chance` is the chance shown, Platt-scaled: a logistic on the logit of the raw
chance, fitted on the pooled out-of-fold raw chances of the study's two time-half folds (the model's raw chances ran
high out of fold). Pure Python: no scikit-learn at runtime. Display only: nothing here orders anything.
"""

import math
from collections.abc import Mapping

VERSION = "l2-2026-12-08"
TRAINED_FROM = "2026-09-15"  # the first night T
TRAINED_THROUGH = "2026-12-04"  # the last night T (its pre-market: the next session)
NIGHTS = 58

FEATURES = (
    "day_chg",
    "ah_move",
    "ah_high",
    "ah_n",
    "ah_fade",
    "last_hour",
    "log_price",
    "log_dv",
    "rel_dv",
    "chg_5d",
    "vol_20",
    "rsplit_30",
)
MEDIANS = (
    -0.0019342808224761456,  # day_chg
    3.2355362781070416e-09,  # ah_move
    2.777692215407849e-08,  # ah_high
    1.3862943611198906,  # ah_n
    0.0,  # ah_fade
    0.0,  # last_hour
    1.964311250476824,  # log_price
    15.108214840325758,  # log_dv
    0.02821866672307371,  # rel_dv
    -0.01183886152507474,  # chg_5d
    0.03614900007117421,  # vol_20
    0.0,  # rsplit_30
)
MEANS = (
    -0.004422112601925763,  # day_chg
    0.000782982697085119,  # ah_move
    0.008736026480267138,  # ah_high
    1.5302383345749355,  # ah_n
    -0.00795304378318202,  # ah_fade
    -0.0001314686021162111,  # last_hour
    1.7045588056249588,  # log_price
    15.250423572692153,  # log_dv
    0.27182880895946077,  # rel_dv
    -0.022602692703260208,  # chg_5d
    0.04701935520243527,  # vol_20
    0.011785174111084883,  # rsplit_30
)
SDS = (
    0.08214467308997729,  # day_chg
    0.02648644613224598,  # ah_move
    0.030099965085964332,  # ah_high
    0.9164214365439641,  # ah_n
    0.025813409273193633,  # ah_fade
    0.020705364036461314,  # last_hour
    0.9749694261937989,  # log_price
    1.7676664505867883,  # log_dv
    1.0723374277841746,  # rel_dv
    0.16843264410496683,  # chg_5d
    0.046690133525270634,  # vol_20
    0.10791794930527683,  # rsplit_30
)
WEIGHTS = (
    0.020636980392914346,  # day_chg
    0.028322294465375812,  # ah_move
    0.05103857179923181,  # ah_high
    0.5520384301382913,  # ah_n
    -0.030453253740177263,  # ah_fade
    -0.016630856926845506,  # last_hour
    -0.3904302844209794,  # log_price
    -0.2192330145130336,  # log_dv
    0.3303024283766185,  # rel_dv
    0.030782599255557083,  # chg_5d
    0.19466865117717772,  # vol_20
    0.08154831651583397,  # rsplit_30
)
INTERCEPT = -5.5543817449417165
PLATT_A = 0.9127046244935634
PLATT_B = -0.44494799639632804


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


def chance(features: Mapping[str, float | None]) -> float:
    """The calibrated chance shown (0-1): Platt scaling of the raw chance's logit."""
    return _sigmoid(PLATT_A * linear(features) + PLATT_B)
