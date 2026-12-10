"""The after-hours forecast's rule computes the study's own numbers.

tests/fixtures/extended/afterhours_parity.json was written by the local training script
(pipeline/.cache/diag/extended_410_sameday_train.py) from the study's data (extended_410_samedayvol_confirm2.py's
universe, model M410 without `earn`): real stock-days, each with Yahoo's 5-minute answer (all of T-1 and all of T,
T's bars after 4:10 PM included), Yahoo's daily rows (yfinance, auto_adjust=False, actions=True), T's
regular-session share volume (the sum of Yahoo's hourly bars; null without a readable hourly answer) and the study's
own inputs, shown values, chances and evening's result; and stock-days the study left out, with its reason. P0 and
the day's volume are read as the live build reads them: the lists' Reading, its after-hours bars complete by 4:10 PM
and its meta.regularMarketVolume.
"""

import json
from datetime import date, datetime, time
from pathlib import Path

import pytest

from advisor.extended import afterhours_model
from advisor.extended.afterhours_rule import (
    Scored410,
    evening_bars,
    evening_result,
    intraday,
    score,
)
from advisor.extended.forecast_rule import DailyRow
from advisor.extended.scan import Reading, post_window, reading
from advisor.models import ET
from advisor.schedule import sessions_between

DOC = json.loads((Path(__file__).parents[1] / "fixtures" / "extended" / "afterhours_parity.json").read_text("utf-8"))
CASES = DOC["cases"]
KEPT = [c for c in CASES if c["expected"]["kept"]]
TOL = 1e-9


def et(day: date, hh: int, mm: int) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, tzinfo=ET)


def _ids(case: dict) -> str:
    return f"{case['t']}-{case['symbol']}"


def _quote(case: dict, t: date) -> Reading:  # the live reader: the lists' Reading, cut at 4:10 PM
    meta = {"regularMarketPrice": case["t_close"], "regularMarketTime": int(et(t, 16, 0).timestamp()),
            "regularMarketVolume": case["t_volume"]}
    return reading({"meta": meta, **case["spark"]}, t, post_window(t, et(t, 16, 10)))


def _scored(case: dict) -> Scored410 | str:
    t, prev = date.fromisoformat(case["t"]), date.fromisoformat(case["prev"])
    rows = [DailyRow(date.fromisoformat(d), c, v, s) for d, c, v, s in case["daily"]]
    day = intraday(case["spark"], t, prev, time.fromisoformat(case["prev_close"]))
    quote = _quote(case, t)
    return score(t, case["t_close"], quote.price, day, rows, sessions_between(rows[0].day, max(t, rows[-1].day)),
                 quote.volume)


def _near(mine: float | None, theirs: float | None, name: str) -> None:
    if theirs is None:
        assert mine is None, name
    else:
        assert mine == pytest.approx(theirs, rel=0, abs=TOL), name


@pytest.mark.parametrize("case", CASES, ids=_ids)
def test_each_stock_days_inputs_and_chances_match_the_study_to_1e_9(case):
    got = _scored(case)
    expected = case["expected"]
    if not expected["kept"]:
        assert got == expected["reason"]
        return
    assert isinstance(got, Scored410)
    assert _quote(case, date.fromisoformat(case["t"])).price == expected["p_ah"]
    assert list(got.features) == list(afterhours_model.FEATURES)
    for name in afterhours_model.FEATURES:
        _near(got.features[name], expected["features"][name], name)
    assert afterhours_model.raw_chance(got.features) == pytest.approx(expected["raw_chance"], rel=0, abs=TOL)
    assert afterhours_model.chance(got.features) == pytest.approx(expected["chance"], rel=0, abs=TOL)


@pytest.mark.parametrize("case", KEPT, ids=_ids)
def test_each_stock_days_shown_values_match_the_studys(case):
    got = _scored(case)
    expected = case["expected"]
    for name in ("p0", "day_change", "ah_move", "dollar_volume", "dollar_multiple", "day_dollar_volume"):
        _near(getattr(got, name), expected[name], name)
    assert got.has_ah is (expected["p_ah"] is not None)


@pytest.mark.parametrize("case", KEPT, ids=_ids)
def test_each_stock_days_result_matches_the_studys(case):
    want = case["expected"]["result"]
    got = evening_result(evening_bars(case["spark"], date.fromisoformat(case["t"])), case["expected"]["p0"])
    assert (got["status"], got["spiked"]) == (want["status"], want["spiked"])
    for name in ("end_change", "high_change"):
        if name in want:
            assert got[name] == pytest.approx(want[name], rel=0, abs=TOL), name
    assert set(got) - {"end_price"} == set(want)
