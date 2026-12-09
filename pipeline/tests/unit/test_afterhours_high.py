"""The after-hours forecast's likely high: the frozen median model reproduces the training script's estimates.

tests/fixtures/extended/afterhours_high_parity.json was written by the local training script
(pipeline/.cache/diag/extended_410_likely_high_train.py) from the after-hours study's cached data: training-set
stock-days (each night's top 30 by the shipped M410 chance, with a trade from 4:10 PM), each with its 16 inputs (null:
missing), the shipped model's logit and scikit-learn's estimate; some with a missing input, and two with rel_dv and
prev_post_move blanked.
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
    assert h.VERSION == "m410-high-2026-12-09" and h.INPUTS == (*afterhours_model.FEATURES, "m410_logit")
    assert len(h.MEDIANS) == 16 and len(h.MEANS) == len(h.SCALES) == len(h.COEFS) == 17
    numbers = (*h.MEDIANS, *h.MEANS, *h.SCALES, *h.COEFS, h.INTERCEPT)
    assert all(isinstance(x, float) and math.isfinite(x) for x in numbers) and all(s > 0 for s in h.SCALES)


def test_the_fixture_is_the_shipped_models_and_has_missing_inputs():
    assert (DOC["version"], DOC["m410_version"]) == (h.VERSION, afterhours_model.VERSION)
    assert len(CASES) >= 32 and {c["label"] for c in CASES} >= {"sample", "blanked"}
    assert all(set(c["features"]) == set(afterhours_model.FEATURES) for c in CASES)
    assert sum(1 for c in CASES if None in c["features"].values()) >= 2


@pytest.mark.parametrize("case", CASES, ids=lambda c: f"{c['label']}-{c['t']}-{c['symbol']}")
def test_the_module_reproduces_the_training_scripts_estimates_to_1e_9(case):
    assert afterhours_model.linear(case["features"]) == pytest.approx(case["m410_logit"], rel=0, abs=1e-9)
    assert h.likely_high(case["features"]) == pytest.approx(case["likely_high"], rel=0, abs=1e-9)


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
