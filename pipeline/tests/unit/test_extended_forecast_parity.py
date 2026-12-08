"""The Pre-market forecast computes the study's own numbers.

tests/fixtures/extended/forecast_parity.json was written by the local training script from the study's data
(extended_predict_study.py, list L2): 30 real stock-days, each with Yahoo's 5-minute answer (T-1 from 3:00 PM and
all of T, as the build's two-day spark pass holds them) and Yahoo's daily rows (yfinance, auto_adjust=False,
actions=True), and the study's twelve inputs, display values and the frozen model's chances from scikit-learn (the
shown chance: its IsotonicRegression.predict of the raw chance). Mixed:
spikes and not, with and without after-hours trades, no regular trade on T (last_hour missing), a zero 20-session
median dollar volume (rel_dv missing), an early-close T, no daily bar on T-1 (day_chg missing), a split after T, and
four stock-days the band or the checks leave out.
"""

import json
from datetime import date, datetime, time
from pathlib import Path

import numpy as np
import pytest

from advisor.extended import forecast_model
from advisor.extended.forecast_rule import FEATURES, DailyRow, Scored, intraday, score
from advisor.schedule import sessions_between

DOC = json.loads((Path(__file__).parents[1] / "fixtures" / "extended" / "forecast_parity.json").read_text("utf-8"))
CASES = DOC["cases"]
TOL = 1e-9


def _scored(case: dict) -> Scored | str:
    t = date.fromisoformat(case["t"])
    close = time.fromisoformat(case["close"])
    rows = [DailyRow(date.fromisoformat(d), c, v, s) for d, c, v, s in case["daily"]]
    day = intraday(case["spark"], t, close)
    assert day is not None
    sessions = sessions_between(rows[0].day, max(t, rows[-1].day))
    return score(t, close, day, rows, sessions)


def test_the_fixture_is_the_shipped_models_and_mixed():
    assert DOC["model_version"] == forecast_model.VERSION
    kept = [c for c in CASES if c["expected"]["kept"]]
    assert len(kept) >= 25 and len(CASES) - len(kept) >= 3
    assert any(c["expected"]["spiked"] for c in kept) and not all(c["expected"]["spiked"] for c in kept)
    assert any(c["expected"]["ah_bars"] for c in kept) and not all(c["expected"]["ah_bars"] for c in kept)
    assert any(c["expected"]["features"]["last_hour"] is None for c in kept)
    assert any(c["expected"]["features"]["rel_dv"] is None for c in kept)
    assert any(c["close"] == "13:00" for c in kept)


def test_the_model_reads_the_inputs_in_the_rules_order():
    assert forecast_model.FEATURES == FEATURES
    assert "earn" not in FEATURES and len(FEATURES) == 12


@pytest.mark.parametrize("case", CASES, ids=lambda c: f"{c['t']}-{c['symbol']}")
def test_each_stock_days_inputs_and_chances_match_the_study_to_1e_9(case):
    got = _scored(case)
    expected = case["expected"]
    if not expected["kept"]:
        assert got == expected["reason"]
        return
    assert isinstance(got, Scored)
    for name in FEATURES:
        want = expected["features"][name]
        if want is None:
            assert got.features[name] is None, name
        else:
            assert got.features[name] == pytest.approx(want, rel=0, abs=TOL), name
    assert forecast_model.raw_chance(got.features) == pytest.approx(expected["raw_chance"], rel=0, abs=TOL)
    assert forecast_model.chance(got.features) == pytest.approx(expected["chance"], rel=0, abs=TOL)


@pytest.mark.parametrize("case", [c for c in CASES if c["expected"]["kept"]],
                         ids=lambda c: f"{c['t']}-{c['symbol']}")
def test_each_stock_days_shown_values_match_the_studys_arrays(case):
    got = _scored(case)
    expected = case["expected"]
    near = {"rel": 1e-12, "abs": TOL}
    assert got.t_close == pytest.approx(expected["t_close"], **near)
    assert got.dollar_volume == pytest.approx(expected["dollar_volume"], **near)
    assert got.ah_bars == expected["ah_bars"]
    for mine, theirs in ((got.day_change, "day_chg_raw"), (got.dollar_multiple, "dollar_multiple"),
                         (got.ah_move, "ah_move_raw"), (got.ah_high, "ah_high_raw"), (got.ah_price, "ah_price")):
        if expected[theirs] is None:
            assert mine is None, theirs
        else:
            assert mine == pytest.approx(expected[theirs], **near), theirs
    want_at = expected["ah_at"]
    assert got.ah_at == (None if want_at is None else datetime.fromisoformat(want_at))


def test_the_calibration_is_increasing_within_0_1_and_tops_out_where_it_was_fitted():
    xs, ys = forecast_model.ISO_X, forecast_model.ISO_Y
    assert len(xs) == len(ys) >= 2
    assert all(a < b for a, b in zip(xs, xs[1:], strict=False))
    assert all(a <= b for a, b in zip(ys, ys[1:], strict=False))
    assert 0 <= ys[0] and ys[-1] <= 1
    assert ys[-1] < 0.5  # the shown chance never claims a spike is more likely than not


def test_the_calibration_interpolates_exactly_as_numpy_interp_after_clipping():
    """scikit-learn's IsotonicRegression.predict (out_of_bounds='clip'): numpy.interp of the clipped raw chance."""
    xs, ys = np.array(forecast_model.ISO_X), np.array(forecast_model.ISO_Y)
    probe = np.concatenate([xs, (xs[:-1] + xs[1:]) / 2, xs[:-1] + (xs[1:] - xs[:-1]) / 3,
                            [0.0, xs[0] / 2, (xs[-1] + 1) / 2, 1.0]])
    want = np.interp(np.clip(probe, xs[0], xs[-1]), xs, ys)
    assert [forecast_model.calibrated(float(v)) for v in probe] == want.tolist()


@pytest.mark.parametrize("case", [c for c in CASES if c["expected"]["kept"]][:5],
                         ids=lambda c: f"{c['t']}-{c['symbol']}")
def test_the_chance_shown_is_the_raw_chance_calibrated(case):
    features = _scored(case).features
    assert forecast_model.chance(features) == forecast_model.calibrated(forecast_model.raw_chance(features))
