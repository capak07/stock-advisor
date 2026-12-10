"""The after-hours forecast's likely high: the frozen median model reproduces the training script's estimates.

tests/fixtures/extended/afterhours_high_parity.json was written by the local training script
(pipeline/.cache/diag/extended_410_sameday_high_train.py; the study that passed first is
extended_410_sameday_high_study.py) from the after-hours study's cached data: training-set stock-days (each night's
top 30 by the shipped M410 chance, with a trade from 4:10 PM), each with its 16 inputs (null: missing), the shipped
model's logit and scikit-learn's estimate; some with a missing input, some in on the day's volume alone (sameday), and
two with rel_dv and prev_post_move blanked.
"""

import json
import math
from pathlib import Path

import pytest

from advisor.extended import afterhours_high as h
from advisor.extended import afterhours_model

DOC = json.loads(
    (Path(__file__).parents[1] / "fixtures" / "extended" / "afterhours_high_parity.json").read_text("utf-8")
)
CASES = DOC["cases"]
FULL = next(c["features"] for c in CASES if None not in c["features"].values())


def test_the_frozen_numbers_have_the_models_shape():
    assert h.VERSION == "m410-high-2026-12-10" and h.INPUTS == (*afterhours_model.FEATURES, "m410_logit")
    assert len(h.MEDIANS) == 16 and len(h.MEANS) == len(h.SCALES) == len(h.COEFS) == 17
    numbers = (*h.MEDIANS, *h.MEANS, *h.SCALES, *h.COEFS, h.INTERCEPT)
    assert all(isinstance(x, float) and math.isfinite(x) for x in numbers) and all(s > 0 for s in h.SCALES)


def test_the_fixture_is_the_shipped_models_and_has_missing_inputs():
    assert (DOC["version"], DOC["m410_version"]) == (h.VERSION, afterhours_model.VERSION)
    assert len(CASES) >= 32 and {c["label"] for c in CASES} >= {"sample", "sameday", "blanked"}
    assert all(set(c["features"]) == set(afterhours_model.FEATURES) for c in CASES)
    assert sum(1 for c in CASES if None in c["features"].values()) >= 2


@pytest.mark.parametrize("case", CASES, ids=lambda c: f"{c['label']}-{c['t']}-{c['symbol']}")
def test_the_module_reproduces_the_training_scripts_estimates_to_1e_9(case, monkeypatch):
    assert afterhours_model.linear(case["features"]) == pytest.approx(case["m410_logit"], rel=0, abs=1e-9)
    monkeypatch.setattr(h, "MARGIN", math.inf)  # the arithmetic alone: the tested-range rule has its own tests below
    assert h.likely_high(case["features"]) == pytest.approx(case["likely_high"], rel=0, abs=1e-9)


def test_a_stock_in_on_the_days_volume_is_inside_the_tested_range():
    thin = [c for c in CASES if c["label"] == "sameday"]
    assert len(thin) >= 4
    for c in thin:
        dv = c["features"]["log_dv"]
        assert dv is None or dv < math.log(250_000)
        assert h.likely_high(c["features"]) is not None


def test_every_training_set_case_is_inside_the_tested_range():
    # the blanked cases are made up (two inputs removed), so their logit may fall outside
    assert all(h.likely_high(c["features"]) is not None for c in CASES if c["label"] != "blanked")


@pytest.mark.parametrize("bad", [math.inf, -math.inf, math.nan])
def test_a_non_finite_input_is_a_missing_one(bad):
    assert h.likely_high({**FULL, "rel_dv": bad}) == h.likely_high({**FULL, "rel_dv": None})
    assert h.likely_high({k: v for k, v in FULL.items() if k != "rel_dv"}) == h.likely_high({**FULL, "rel_dv": None})


def test_a_negative_estimate_is_not_clipped(monkeypatch):
    monkeypatch.setattr(h, "INTERCEPT", h.INTERCEPT - 1.0)
    assert -1 < h.likely_high(FULL) < 0


def test_an_estimate_that_overflows_is_none(monkeypatch):
    monkeypatch.setattr(h, "INTERCEPT", 1000.0)
    assert h.likely_high(FULL) is None


# ---- the tested range: no estimate for a stock whose numbers are well outside those of the training set

def test_the_tested_range_has_the_models_shape():
    assert len(h.LOWS) == len(h.HIGHS) == len(h.INPUTS) and h.MARGIN == 0.10
    assert all(isinstance(x, float) and math.isfinite(x) for x in (*h.LOWS, *h.HIGHS))
    assert all(lo < hi for lo, hi in zip(h.LOWS, h.HIGHS, strict=True))
    assert all(lo <= m <= hi for lo, m, hi in zip(h.LOWS[:16], h.MEDIANS, h.HIGHS[:16], strict=True))  # filled: inside


def _past(k: int, share: float, side: str) -> float:
    """INPUTS[k]'s value `share` of its tested width beyond the low or the high end."""
    lo, hi = h.LOWS[k], h.HIGHS[k]
    return lo - share * (hi - lo) if side == "low" else hi + share * (hi - lo)


@pytest.mark.parametrize("name", ["ah_move_410", "vol_20", "log_dv", "chg_5d"])
@pytest.mark.parametrize("side", ["low", "high"])
def test_an_input_well_past_its_tested_range_gives_no_estimate(monkeypatch, name, side):
    logit = afterhours_model.linear(FULL)  # held at FULL's, so only the one input moves
    monkeypatch.setattr(afterhours_model, "linear", lambda features: logit)
    k = h.INPUTS.index(name)
    assert h.likely_high({**FULL, name: _past(k, 0.11, side)}) is None
    assert h.likely_high({**FULL, name: _past(k, 0.09, side)}) is not None  # a little past is still shown


@pytest.mark.parametrize("side", ["low", "high"])
def test_a_logit_well_past_its_tested_range_gives_no_estimate(monkeypatch, side):
    k = h.INPUTS.index("m410_logit")
    monkeypatch.setattr(afterhours_model, "linear", lambda features: _past(k, 0.11, side))
    assert h.likely_high(FULL) is None
    monkeypatch.setattr(afterhours_model, "linear", lambda features: _past(k, 0.09, side))
    assert h.likely_high(FULL) is not None


def test_a_crash_after_the_close_far_beyond_the_tested_days_gives_no_estimate():
    # like a stock down about 80% from its close by 4:10 PM: the tested days went no lower than about -53%
    assert h.likely_high({**FULL, "ah_move_410": math.log(0.2)}) is None
