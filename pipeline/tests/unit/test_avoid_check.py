"""The weekly out-of-sample check of the avoid rule (spec 2026-11-29, "The weekly check")."""

import pandas as pd
import pytest

from advisor.model import avoid_check
from advisor.model.avoid_check import decide, flags_along_days, measure, screener_scores
from advisor.model.dataset import load_market
from advisor.model.train import PARAMS, TrainConfig, make_folds
from advisor.models import Market
from model_data import write_market

COLUMNS = ["day", "symbol", "fold", "pct", "y_21", "y_63"]
D = pd.bdate_range("2024-01-01", periods=4)
FAST = TrainConfig(horizons=(5, 63), rounds=20, params={**PARAMS, "min_data_in_leaf": 50, "num_threads": 2})


def test_a_flag_stays_inside_the_bottom_tenth_and_a_missing_day_resets_it():
    scores = pd.DataFrame([
        (D[0], "A", 0, 0.04, 0, 0), (D[1], "A", 0, 0.08, 0, 0), (D[2], "A", 0, 0.12, 0, 0), (D[3], "A", 0, 0.08, 0, 0),
        (D[0], "B", 0, 0.04, 0, 0), (D[2], "B", 0, 0.08, 0, 0),  # B was not scored on D[1]
    ], columns=COLUMNS)
    flags = flags_along_days(scores)
    assert list(flags[scores["symbol"] == "A"]) == [True, True, False, False]
    assert list(flags[scores["symbol"] == "B"]) == [True, False]


def _days(n=40, y63=-0.10):
    rows = [(day, f"S{i:02d}", k // 10, (i + 1) / 100, -0.05 if i < 5 else 0.0, y63 if i < 5 else 0.0)
            for k, day in enumerate(pd.bdate_range("2024-01-01", periods=n)) for i in range(100)]
    return pd.DataFrame(rows, columns=COLUMNS)


def test_the_measure_is_the_flagged_stocks_against_all_stocks_day_by_day():
    scores = _days()
    stats = measure(scores, flags_along_days(scores), folds=4)
    assert (stats["horizon"], stats["days"]) == (21, 40)
    assert stats["rel_21"] == pytest.approx(-0.0475) and stats["rel_63"] == pytest.approx(-0.095)
    assert stats["folds_21"] == pytest.approx([-0.0475] * 4)
    assert (stats["beat_21"], stats["beat_all_21"]) == (0.0, 0.0)
    assert stats["flagged_share"] == pytest.approx(0.05)


def test_without_63_session_targets_rel_63_is_none_and_an_empty_fold_is_none():
    scores = _days(y63=float("nan"))
    scores.loc[scores["fold"] == 3, "y_63"] = float("nan")
    scores.loc[scores["fold"] == 3, "pct"] += 0.5  # nobody in the bottom in the last period
    stats = measure(scores, flags_along_days(scores), folds=4)
    assert stats["rel_63"] is None and stats["folds_21"][3] is None


GOOD = {"horizon": 21, "days": 40, "rel_21": -0.04, "folds_21": [-0.05, -0.02, -0.01, -0.04]}


def test_the_decision_and_its_reasons():
    assert decide(GOOD) == (True, "flagged stocks trailed the average by 4.0% over 21 sessions, below it in 4 of 4 test periods")
    assert decide({**GOOD, "rel_21": -0.01})[0] is True
    assert decide({**GOOD, "days": 29}) == (False, "only 29 sample days with flagged stocks (needs 30)")
    assert decide({**GOOD, "rel_21": -0.009}) == (
        False, "flagged stocks did -0.9% against the average over 21 sessions (needs -1.0% or lower)")
    assert decide({**GOOD, "folds_21": [-0.05, 0.01, None, -0.02]}) == (
        False, "flagged stocks were below the average in only 2 of 4 test periods (needs 3)")


def test_the_screener_scores_are_out_of_sample(tmp_path, monkeypatch):
    write_market(tmp_path, Market.TSX, stocks=30, days=1100)
    data = load_market(tmp_path, Market.TSX)
    folds = make_folds(pd.DatetimeIndex(data.rows["day"].unique()), FAST)
    fit = avoid_check.fit_screener
    trained_to: list[pd.Timestamp] = []

    def recording(train, *args, **kwargs):
        trained_to.append(train["day"].max())
        return fit(train, *args, **kwargs)

    monkeypatch.setattr(avoid_check, "fit_screener", recording)
    scores = screener_scores(data, folds, FAST, garch=False)

    assert list(scores.columns) == COLUMNS
    assert len(trained_to) == len(folds) and sorted(scores["fold"].unique()) == list(range(len(folds)))
    for max_day, fold in zip(trained_to, folds, strict=True):
        # every training row's 21-session target ended before the fold began
        assert data.calendar.searchsorted(max_day) + 21 < data.calendar.searchsorted(fold.start)
    for k, fold in enumerate(folds):
        days = scores.loc[scores["fold"] == k, "day"]
        assert (days >= fold.start).all() and (days < fold.end).all()
    assert ((scores["pct"] > 0) & (scores["pct"] <= 1)).all()
