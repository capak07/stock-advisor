from dataclasses import replace
from datetime import UTC, datetime

import pytest

from advisor.models import AvoidCheck
from advisor.screen_rank import (
    LOW_SHARE,
    MIN_SCORED,
    ScreenRank,
    avoid_reason,
    avoid_switch,
    flagged,
    rank_percent,
    screen_ranks,
    with_avoid,
)

SCORES = {f"S{i:03d}": float(i) for i in range(200)}
CHECK_ON = AvoidCheck("US", datetime(2026, 11, 28, tzinfo=UTC), True, "ok", {})


def test_the_bottom_tenth_of_the_scores_is_flagged_low():
    scores = {f"S{i:03d}": float(i) for i in range(200)}
    ranks = {r.symbol: r for r in screen_ranks(scores)}
    assert len(ranks) == 200
    low = sorted(s for s, r in ranks.items() if r.low)
    assert low == [f"S{i:03d}" for i in range(20)]  # 10% of 200
    assert ranks["S000"].pct == pytest.approx(1 / 200)
    assert ranks["S199"].pct == pytest.approx(1.0)
    assert all(r.pct <= LOW_SHARE for r in ranks.values() if r.low)


def test_too_few_scores_flag_nothing():
    assert screen_ranks({f"S{i}": float(i) for i in range(MIN_SCORED - 1)}) == []


def test_tied_scores_share_one_rank():
    scores = {f"S{i:03d}": 0.0 for i in range(150)} | {"TOP": 1.0}
    ranks = {r.symbol: r for r in screen_ranks(scores)}
    assert len({r.pct for s, r in ranks.items() if s != "TOP"}) == 1
    assert not any(r.low for r in ranks.values())  # a tie at the bottom is not a bottom tenth


def test_ranks_carry_how_many_stocks_were_scored_and_no_flag():
    ranks = screen_ranks(SCORES)
    assert {r.scored for r in ranks} == {200} and not any(r.avoid for r in ranks)


def test_with_the_switch_on_the_bottom_twentieth_is_flagged():
    ranks = with_avoid(screen_ranks(SCORES), set(), True)
    assert sorted(r.symbol for r in ranks if r.avoid) == [f"S{i:03d}" for i in range(10)]


def test_a_flagged_stock_stays_flagged_until_it_leaves_the_bottom_tenth():
    ranks = {r.symbol: r for r in with_avoid(screen_ranks(SCORES), {"S015", "S025"}, True)}
    assert ranks["S015"].avoid  # 8%, flagged last run
    assert not ranks["S025"].avoid  # 13%: out of the bottom tenth
    assert not ranks["S012"].avoid  # 6.5%, not flagged last run


def test_nothing_is_flagged_while_the_switch_is_off():
    assert not any(r.avoid for r in with_avoid(screen_ranks(SCORES), {"S000"}, False))


def test_a_tie_at_the_bottom_is_not_flagged():
    scores = {f"S{i:03d}": 0.0 for i in range(150)} | {"TOP": 1.0}
    assert not any(r.avoid for r in with_avoid(screen_ranks(scores), set(), True))


def test_the_edges_of_the_flag():
    assert flagged(0.05, False) and not flagged(0.0501, False)
    assert flagged(0.10, True) and not flagged(0.1001, True)


def test_the_switch_says_why_it_is_off():
    assert avoid_switch(None, True) == (False, "no weekly check in the last 21 days")
    assert avoid_switch(replace(CHECK_ON, enabled=False, reason="x"), True) == (False, "the weekly check is off: x")
    assert avoid_switch(CHECK_ON, False) == (False, "the active model's screener is not the forest ranker")
    assert avoid_switch(CHECK_ON, True) == (True, None)


def test_the_reason_names_the_rank_rounded_up():
    assert avoid_reason(ScreenRank("AAA", 0.004, True, 3651, True)) == "model rank: bottom 1% of 3,651 US stocks"
    assert (rank_percent(0.05), rank_percent(0.0731), rank_percent(0.0001)) == (5, 8, 1)
    assert (rank_percent(0.0), rank_percent(0.07), rank_percent(0.07 + 1e-9)) == (1, 7, 7)
    assert avoid_reason(ScreenRank("RY.TO", 0.05, True, 400, True)) == "model rank: bottom 5% of 400 TSX stocks"
