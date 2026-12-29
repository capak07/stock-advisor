"""After-hours forecast, the kept nights: how a night's scored stocks are packed, and how one stock's evening is
labelled. The job's use of them against a real database: tests/integration/test_afterhours_db.py.
"""

import gzip
import json
import math
from datetime import date, datetime

import pytest

from advisor.extended import afterhours_keep as keep
from advisor.extended.afterhours_model import FEATURES
from advisor.extended.afterhours_rule import Scored410, evening_bars, evening_result
from advisor.models import ET

FRI, T, T1 = date(2026, 12, 4), date(2026, 12, 7), date(2026, 12, 8)


def et(day: date, hh: int, mm: int) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, tzinfo=ET)


# --- packing ---


def test_a_packed_night_reads_back_and_is_the_same_bytes_every_time():
    night = {"symbols": ["AAA", "BBB"], "x": [[0.5, None], [1.0, -2.25]], "has_ah": [True, False]}
    packed = keep.pack(night)
    assert keep.unpack(packed) == night
    assert keep.pack(night) == packed  # no timestamp in the gzip header
    assert json.loads(gzip.decompress(packed)) == night
    assert keep.unpack(memoryview(packed)) == night  # as psycopg gives a bytea back


def test_numbers_are_kept_to_9_significant_digits_and_a_missing_one_is_null():
    assert keep.number(0.123456789123) == 0.123456789
    assert keep.number(-1234.56789123) == -1234.56789
    assert keep.number(1.4901) == 1.4901 and keep.number(0.0) == 0.0 and keep.number(3) == 3.0
    for missing in (None, math.nan, math.inf, -math.inf):
        assert keep.number(missing) is None


# --- a night's inputs ---


def scored(seed: float, **over) -> Scored410:
    features = {name: seed + k / 100 for k, name in enumerate(FEATURES)}
    fields = {"features": features, "p0": 2.2, "has_ah": True, "t_close": 2.0, "day_change": 0.25, "ah_move": 0.1,
              "dollar_volume": 400_000.0, "dollar_multiple": 1.5, "day_dollar_volume": 900_000.0, **over}
    return Scored410(**fields)


def test_a_nights_inputs_are_one_list_per_feature_aligned_with_the_symbols_a_to_z():
    blank = {**scored(2.0).features, "rel_dv": None, "vol_20": math.nan}
    night = keep.inputs({
        "ZZZ": scored(1.0),
        "AAA": scored(2.0, features=blank, p0=0.5, has_ah=False, t_close=0.5, day_change=None,
                      dollar_volume=0.0, day_dollar_volume=None),
    })
    assert night["features"] == list(FEATURES) and night["symbols"] == ["AAA", "ZZZ"]
    assert len(night["x"]) == 16 and all(len(column) == 2 for column in night["x"])
    assert night["x"][0] == [2.0, 1.0] and night["x"][15] == [2.15, 1.15]  # day_chg ... ah_move_410
    assert night["x"][FEATURES.index("rel_dv")] == [None, 1.11]
    assert night["x"][FEATURES.index("vol_20")] == [None, 1.13]
    assert night["p0"] == [0.5, 2.2] and night["t_close"] == [0.5, 2.0]
    assert night["move"] == [None, 0.25] and night["has_ah"] == [False, True]
    assert night["dollar_volume"] == [0.0, 400_000.0] and night["day_dollar_volume"] == [None, 900_000.0]
    assert set(night) == {"features", "symbols", "x", "p0", "t_close", "move", "has_ah", "dollar_volume",
                          "day_dollar_volume"}
    assert keep.unpack(keep.pack(night)) == night  # nothing in it that JSON cannot hold


def test_a_night_that_scored_nothing_still_packs():
    night = keep.inputs({})
    assert night["symbols"] == [] and night["x"] == [[] for _ in FEATURES]
    assert keep.unpack(keep.pack(night)) == night


# --- one stock's evening ---


def answer(*bars: tuple[date, int, int, float | None]) -> dict:
    return {"meta": {}, "timestamp": [int(et(d, hh, mm).timestamp()) for d, hh, mm, _ in bars],
            "indicators": {"quote": [{"close": [c for *_, c in bars]}]}}


REGULAR = ((T, 9, 30, 1.0), (T, 15, 55, 1.0))


def test_a_spike_is_2_of_3_consecutive_traded_closes_from_4_10_at_least_10_percent_over_p0():
    resp = answer(*REGULAR, (T, 16, 0, 1.0), (T, 16, 5, 9.0), (T, 16, 10, 1.12), (T, 16, 15, 1.0), (T, 16, 20, 1.11),
                  (T, 19, 55, 1.05))
    assert keep.outcome(resp, T, 1.0, 1.0) == {
        "spiked": True, "cleared": True, "high": pytest.approx(0.12), "end": pytest.approx(0.05), "bars": 4}
    one = answer(*REGULAR, (T, 16, 10, 1.5), (T, 16, 15, 1.0), (T, 16, 20, 1.0), (T, 16, 25, 1.5))
    assert keep.outcome(one, T, 1.0, 1.0) == {
        "spiked": False, "cleared": False, "high": pytest.approx(0.5), "end": pytest.approx(0.5), "bars": 4}


def test_cleared_counts_the_spike_from_the_higher_of_p0_and_the_close():
    # down 20% by 4:10 PM, then back to the close: 25% over P0, but nothing over the 4:00 PM close
    back = answer(*REGULAR, (T, 16, 10, 1.0), (T, 16, 15, 1.0), (T, 16, 20, 1.0))
    assert keep.outcome(back, T, 0.8, 1.0) == {
        "spiked": True, "cleared": False, "high": pytest.approx(0.25), "end": pytest.approx(0.25), "bars": 3}
    # up 20% by 4:10 PM: P0 is the higher one, so both count from it
    more = answer(*REGULAR, (T, 16, 10, 1.33), (T, 16, 15, 1.33), (T, 16, 20, 1.2))
    got = keep.outcome(more, T, 1.2, 1.0)
    assert (got["spiked"], got["cleared"]) == (True, True)
    flat = answer(*REGULAR, (T, 16, 10, 1.25), (T, 16, 15, 1.25), (T, 16, 20, 1.25))
    got = keep.outcome(flat, T, 1.2, 1.0)  # 25% over the close, 4% over P0
    assert (got["spiked"], got["cleared"]) == (False, False)


def test_two_traded_bars_are_never_a_spike():
    two = answer(*REGULAR, (T, 16, 10, 2.0), (T, 16, 15, 2.0))  # the rule needs 3 consecutive traded bars
    assert keep.outcome(two, T, 1.0, 1.0) == {
        "spiked": False, "cleared": False, "high": pytest.approx(1.0), "end": pytest.approx(1.0), "bars": 2}


@pytest.mark.parametrize("after", [
    ((T, 16, 5, 1.0), (T, 16, 10, 1.12), (T, 16, 15, 1.0), (T, 16, 20, 1.15), (T, 19, 55, 1.08)),
    ((T, 16, 10, 1.3), (T, 16, 15, None), (T, 16, 20, 1.3), (T, 16, 25, 1.0), (T, 16, 30, 0.7)),
    ((T, 16, 10, 0.9),),
    ((T, 16, 0, 1.5), (T, 16, 5, 1.5)),  # nothing from 4:10 on
])
def test_a_stocks_outcome_is_the_settles_reading_of_the_same_answer(after):
    resp = answer(*REGULAR, *after)
    settled = evening_result(evening_bars(resp, T) or [], 1.1)
    got = keep.outcome(resp, T, 1.1, 1.0)
    assert got["spiked"] is settled["spiked"]
    assert (got["high"], got["end"]) == (settled.get("high_change"), settled.get("end_change"))
    assert (got["bars"] == 0) is (settled["status"] == "no_trade")


def test_no_trade_from_4_10_on_is_no_spike():
    early = answer(*REGULAR, (T, 16, 0, 1.5), (T, 16, 5, 1.5))
    assert keep.outcome(early, T, 1.5, 1.0) == {
        "spiked": False, "cleared": False, "high": None, "end": None, "bars": 0}


@pytest.mark.parametrize("resp", [
    None,  # Yahoo left the stock out
    answer((T1, 9, 30, 1.0), (T1, 16, 10, 1.5)),  # its answer no longer holds T
    {"meta": {}, "timestamp": [int(et(T, 16, 10).timestamp())], "indicators": {"quote": [{}]}},  # no closes
    answer((T, 16, 10, 1.5), (T, 16, 15, 1.5)),  # no regular bar on T to check the close against
])
def test_an_answer_that_cannot_label_the_stock_is_none(resp):
    assert keep.outcome(resp, T, 1.0, 1.0) is None


@pytest.mark.parametrize(("last_regular", "known"), [
    (10.0, False),  # a 1-for-10 since T: Yahoo's bars on T are now ten times the prices it traded at
    (0.5, False),  # a 2-for-1 since T
    (1.16, False), (1.15, True), (0.86, True), (1.0, True),  # within 15% of the stored close: the bars stand
])
def test_a_last_regular_close_more_than_15_percent_from_the_stored_close_is_none(last_regular, known):
    resp = answer((T, 9, 30, last_regular), (T, 15, 55, last_regular), (T, 16, 10, 12.0), (T, 16, 15, 12.0))
    assert (keep.outcome(resp, T, 1.0, 1.0) is not None) is known


# --- a night's outcomes ---

NIGHT = {"symbols": ["AAA", "BBB", "CCC", "DDD"], "p0": [1.0, 2.0, 3.3, 4.0], "t_close": [1.0, 2.0, 3.0, 4.0]}


def test_a_nights_outcomes_are_lists_aligned_with_its_symbols_with_none_for_no_answer(caplog):
    answers = {
        "AAA": answer(*REGULAR, (T, 16, 10, 1.12), (T, 16, 15, 1.15), (T, 16, 20, 1.15)),
        "BBB": answer((T, 15, 55, 2.0), (T, 16, 30, 2.1), (T, 19, 55, 2.0)),
        "CCC": answer((T, 15, 55, 3.0), (T, 16, 5, 3.3)),
        "EEE": answer(*REGULAR, (T, 16, 10, 9.0)),  # not one of the night's stocks
    }
    got, answered = keep.outcomes(NIGHT, answers, T)
    assert answered == 3
    assert got == {
        "spiked": [True, False, False, None], "cleared": [True, False, False, None],
        "high": [pytest.approx(0.15), pytest.approx(0.05), None, None],
        "end": [pytest.approx(0.15), pytest.approx(0.0), None, None],
        "bars": [3, 2, 0, None],
    }
    assert keep.unpack(keep.pack(got))["bars"] == [3, 2, 0, None]
    assert caplog.records == []


def test_one_stocks_odd_answer_is_no_answer_and_the_others_are_still_labelled(caplog):
    answers = {
        "AAA": answer(*REGULAR, (T, 16, 10, 1.12), (T, 16, 15, 1.15), (T, 16, 20, 1.15)),
        "BBB": {"timestamp": "not a list", "indicators": 7},
        "CCC": ["not", "a", "mapping"],
    }
    got, answered = keep.outcomes(NIGHT, answers, T)
    assert answered == 1 and got["spiked"] == [True, None, None, None]
    assert len([r for r in caplog.records if "not understood" in r.getMessage()]) == 1


def test_the_share_of_a_nights_stocks_that_must_be_answered():
    assert keep.LABEL_MIN == 0.9 and keep.DIGITS == 9
