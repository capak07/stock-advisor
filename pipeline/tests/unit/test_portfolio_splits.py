"""Splits counted in trades and alert levels. The cases in testdata/stock_splits.json are shared with the web
(web/lib/portfolio/splits.test.ts), so the two can't drift apart."""

import json
from datetime import date
from pathlib import Path

import pytest

from advisor.models import AssetRef, AssetType
from advisor.portfolio.ledger import Trade, build_ledger
from advisor.portfolio.splits import (
    Split,
    SplitCount,
    StockSplits,
    changes,
    count_trades,
    counts_by_itself,
    held_assets,
    move_level,
    oversold,
)

CASES = json.loads((Path(__file__).parents[3] / "testdata" / "stock_splits.json").read_text(encoding="utf-8"))
JAN_5, JAN_12 = date(2026, 1, 5), date(2026, 1, 12)


def trade(side, account, symbol, asset_type, day, qty, price) -> Trade:
    return Trade(
        side=side, account=account, symbol=symbol, asset_type=AssetType(asset_type), qty=qty, price=price,
        currency="CAD", fx_rate_cad=None, day=date.fromisoformat(day), pick_id=None,
    )


def book(case) -> tuple[list[Trade], StockSplits]:
    splits = tuple(Split(s, date.fromisoformat(d), r, c) for s, d, r, c in case["splits"])
    counts = tuple(SplitCount(s, date.fromisoformat(d), a, q) for s, d, a, q in case["counts"])
    return [trade(*t) for t in case["trades"]], StockSplits(splits, counts)


@pytest.mark.parametrize("case", CASES["books"], ids=lambda c: c["name"])
def test_trades_are_counted_in_todays_shares(case):
    trades, found = book(case)
    counted = count_trades(trades, found)
    assert [(t.qty, t.price) for t in counted] == [(pytest.approx(q), pytest.approx(p)) for q, p in case["counted"]]
    # what was paid never changes, and nothing but the quantity and the price does
    assert [t.qty * t.price for t in counted] == pytest.approx([t.qty * t.price for t in trades])
    assert [(t.side, t.account, t.symbol, t.day) for t in counted] == [
        (t.side, t.account, t.symbol, t.day) for t in trades
    ]


@pytest.mark.parametrize("case", CASES["books"], ids=lambda c: c["name"])
def test_what_is_held_after_the_splits(case):
    counted = count_trades(*book(case))
    positions = build_ledger(counted, {}).positions
    assert {f"{p.account}:{p.asset_type.value}:{p.symbol}": p.qty for p in positions} == pytest.approx(case["held"])
    assert held_assets(counted) == {AssetRef(p.symbol, p.asset_type) for p in positions}


@pytest.mark.parametrize(("ratio", "counts"), CASES["ratios"])
def test_which_ratios_count_by_themselves(ratio, counts):
    assert counts_by_itself(ratio) is counts


@pytest.mark.parametrize("ratio", [float("nan"), float("inf"), float("-inf")])
def test_a_ratio_that_is_no_number_never_counts(ratio):
    assert counts_by_itself(ratio) is False


@pytest.mark.parametrize("case", CASES["levels"])
def test_an_alert_level_follows_the_counted_splits_after_its_day(case):
    splits = [Split("XYZ", date.fromisoformat(d), r, c) for d, r, c in case["splits"]]
    assert move_level(case["level"], date.fromisoformat(case["day"]), splits) == pytest.approx(case["moved"])


def test_oversold_names_stocks_whose_trades_dont_add_up():
    trades = [
        trade("buy", "tfsa", "XYZ", "stock", "2026-01-05", 10, 1),
        trade("sell", "tfsa", "XYZ", "stock", "2026-02-05", 50, 1),  # a 10-for-1 nobody recorded
        trade("buy", "tfsa", "FINE", "stock", "2026-01-05", 10, 1),
        trade("sell", "tfsa", "FINE", "stock", "2026-02-05", 10, 1),
        trade("buy", "rrsp", "SPLT", "stock", "2026-01-05", 10, 1),
        trade("sell", "tfsa", "SPLT", "stock", "2026-02-05", 1, 1),  # held in another account
        trade("sell", "crypto", "COIN", "crypto", "2026-02-05", 1, 1),
    ]
    assert oversold(trades) == {"XYZ", "SPLT"}


def test_a_new_split_is_added_and_marked_counted_or_not():
    [change] = changes([], [(JAN_12, 0.05)], "XYZ")
    assert (change.split, change.was) == (Split("XYZ", JAN_12, 0.05, True), None)
    [change] = changes([], [(JAN_12, 1.281)], "XYZ")
    assert change.split.counted is False


def test_a_split_already_stored_changes_nothing():
    assert changes([Split("XYZ", JAN_12, 0.05, True)], [(JAN_12, 0.0500001)], "XYZ") == []


def test_the_same_split_with_a_new_day_moves_it():
    [change] = changes([Split("XYZ", JAN_5, 0.05, True)], [(JAN_12, 0.05)], "XYZ")
    assert (change.split.day, change.was) == (JAN_12, JAN_5)


def test_a_second_split_of_the_same_ratio_a_month_later_is_new():
    [change] = changes([Split("XYZ", JAN_5, 0.05, True)], [(JAN_5, 0.05), (date(2026, 2, 5), 0.05)], "XYZ")
    assert (change.split.day, change.was) == (date(2026, 2, 5), None)


def test_an_answer_without_a_stored_split_changes_nothing():
    assert changes([Split("XYZ", JAN_5, 0.05, True)], [], "XYZ") == []


def test_another_stocks_split_is_not_mistaken_for_this_ones():
    [change] = changes([Split("OTHR", JAN_5, 0.05, True)], [(JAN_12, 0.05)], "XYZ")
    assert change.was is None


def test_a_corrected_ratio_on_the_same_day_replaces_it():
    [change] = changes([Split("XYZ", JAN_12, 0.05, True)], [(JAN_12, 0.1)], "XYZ")
    assert (change.split.ratio, change.was) == (0.1, JAN_12)


def test_one_answer_listing_a_split_twice_counts_it_once():
    answer = [(JAN_5, 0.05), (JAN_12, 0.05)]
    [change] = changes([], answer, "XYZ")
    assert (change.split.day, change.was) == (JAN_12, None)
    [change] = changes([Split("XYZ", JAN_5, 0.05, True)], answer, "XYZ")
    assert (change.split.day, change.was) == (JAN_12, JAN_5)
    assert changes([Split("XYZ", JAN_12, 0.05, True)], answer, "XYZ") == []


@pytest.mark.parametrize("ratio", [1.0, 0.0, -0.05, float("nan"), float("inf")])
def test_a_ratio_that_means_nothing_is_ignored(ratio):
    assert changes([], [(JAN_12, ratio)], "XYZ") == []
