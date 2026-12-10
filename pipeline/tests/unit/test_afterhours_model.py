"""The after-hours forecast's frozen model reproduces the training script's chances.

tests/fixtures/extended/afterhours_parity.json was written by the local training script
(pipeline/.cache/diag/extended_410_sameday_train.py) from the study's data (extended_410_samedayvol_confirm2.py's
universe, model M410 without `earn`): real stock-days, each with Yahoo's 5-minute answer (all of T-1 and all of T),
Yahoo's daily rows, T's regular-session share volume from Yahoo's hourly bars and the study's own inputs, chances
(scikit-learn's, the shown one its IsotonicRegression.predict of the raw chance) and the evening's result. Mixed:
spikes and not, with and without a 4:00/4:05 PM trade, no trade from 4:10 PM on, a missing rel_dv, an early-close
T-1, stock-days in on the day's volume alone, and stock-days the study left out (no regular trade, band, split,
check).
"""

import json
from pathlib import Path

import numpy as np
import pytest

from advisor.extended import afterhours_model as m

DOC = json.loads(
    (Path(__file__).parents[1] / "fixtures" / "extended" / "afterhours_parity.json").read_text("utf-8")
)
CASES = DOC["cases"]
KEPT = [c for c in CASES if c["expected"]["kept"]]
ORDER = ("day_chg", "chg_30m", "range_pos", "gap_open", "pre_move", "pre_n", "prev_post_move", "prev_post_n",
         "reg_n", "log_price", "log_dv", "rel_dv", "chg_5d", "vol_20", "rsplit_30", "ah_move_410")


def test_the_model_is_m410_without_earn_trained_on_the_58_days():
    assert m.VERSION == "m410-2026-12-10" and m.FEATURES == ORDER and "earn" not in m.FEATURES
    assert (m.TRAINED_FROM, m.TRAINED_THROUGH, m.DAYS) == ("2026-09-15", "2026-12-07", 58)
    assert len(m.MEDIANS) == len(m.MEANS) == len(m.SDS) == len(m.WEIGHTS) == 16 and all(sd > 0 for sd in m.SDS)


def test_the_fixture_is_the_shipped_models_and_mixed():
    assert DOC["model_version"] == m.VERSION and len(CASES) >= 30 and len(KEPT) >= 24
    assert {c["expected"]["reason"] for c in CASES if not c["expected"]["kept"]} == {
        "no_trade", "band", "split", "check"}
    assert all(c["t"] != "2026-09-15" for c in CASES)  # the first day has no T-1 after-hours in the data
    results = [c["expected"]["result"] for c in KEPT]
    assert any(r["spiked"] for r in results) and any(r["status"] == "no_trade" for r in results)
    assert any(c["expected"]["p_ah"] is None for c in KEPT) and any(c["prev_close"] == "13:00" for c in KEPT)
    assert any(c["expected"]["features"]["rel_dv"] is None for c in KEPT)
    sameday = [c for c in KEPT if c["expected"]["dollar_volume"] < 250_000]
    assert len(sameday) >= 4 and any(c["expected"]["result"]["spiked"] for c in sameday)
    assert all(c["expected"]["day_dollar_volume"] >= 250_000 for c in sameday)
    assert all("t_volume" in c for c in CASES) and any(c["t_volume"] is None for c in CASES)
    labels = {c["label"] for c in CASES if not c["expected"]["kept"]}
    assert "left out: band, both dollar volumes under $250,000" in labels


@pytest.mark.parametrize("case", KEPT, ids=lambda c: f"{c['t']}-{c['symbol']}")
def test_the_module_reproduces_the_training_scripts_chances_to_1e_9(case):
    e = case["expected"]
    assert m.raw_chance(e["features"]) == pytest.approx(e["raw_chance"], rel=0, abs=1e-9)
    assert m.chance(e["features"]) == pytest.approx(e["chance"], rel=0, abs=1e-9)


def test_a_missing_input_takes_its_training_median():
    assert m.raw_chance({}) == m.raw_chance(dict(zip(m.FEATURES, m.MEDIANS, strict=True)))


def test_the_calibration_is_increasing_within_0_1():
    xs, ys = m.ISO_X, m.ISO_Y
    assert len(xs) == len(ys) >= 2
    assert all(a < b for a, b in zip(xs, xs[1:], strict=False))
    assert all(a <= b for a, b in zip(ys, ys[1:], strict=False))
    assert 0 <= ys[0] and ys[-1] <= 1


def test_the_top_calibration_step_is_never_certain():
    """The top step was merged down until it held at least 20 out-of-fold stock-days: no shown 100%."""
    assert max(m.ISO_Y) < 1.0


def test_the_calibration_interpolates_exactly_as_numpy_interp_after_clipping():
    """scikit-learn's IsotonicRegression.predict (out_of_bounds='clip'): numpy.interp of the clipped raw chance."""
    xs, ys = np.array(m.ISO_X), np.array(m.ISO_Y)
    probe = np.concatenate([xs, (xs[:-1] + xs[1:]) / 2, xs[:-1] + (xs[1:] - xs[:-1]) / 3,
                            [0.0, xs[0] / 2, (xs[-1] + 1) / 2, 1.0]])
    want = np.interp(np.clip(probe, xs[0], xs[-1]), xs, ys)
    assert [m.calibrated(float(v)) for v in probe] == want.tolist()
