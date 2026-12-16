"""The +5% Chance page's Best and Strong pills in Python: the same cases as web/lib/chance.test.ts."""

from decimal import Decimal

from advisor.plus5.pills import best_of, is_strong, pills, ranked_by_premarket


def row(rank, model_rank, move=0.05, status="priced", symbol=None):
    return {
        "rank": rank,
        "model_rank": model_rank,
        "symbol": symbol or f"S{rank}",
        "premarket_status": status,
        "premarket_move": None if move is None else Decimal(str(move)),
        "premarket_price": Decimal("2.10") if status == "priced" else None,
        "premarket_at": None,
    }


def morning_of(answered):
    """30 rows: the first `answered` read priced or no_trades (alternately), the rest failed."""
    return [
        row(i + 1, i + 1, status=("priced" if i % 2 == 0 else "no_trades") if i < answered else "failed")
        for i in range(30)
    ]


def test_ranked_by_premarket_needs_80_percent_answered():
    assert ranked_by_premarket(morning_of(30))
    assert ranked_by_premarket(morning_of(24))
    assert not ranked_by_premarket(morning_of(23))
    assert not ranked_by_premarket(morning_of(0))
    assert not ranked_by_premarket([row(1, 1, status=None), row(2, 2, status=None)])
    assert not ranked_by_premarket([])


def best_morning(**over):
    """Ranked by the pre-market move; the #1 is the model's #3, priced +25% before the open."""
    first = {**row(1, 3, move=0.25), **over}
    return [first, row(2, 1, move=0.3), row(3, 2, move=0.1)]


def test_best_is_the_number_1_in_the_model_top_5_up_20_percent():
    assert best_of(best_morning())["symbol"] == "S1"
    assert best_of(best_morning(model_rank=5, premarket_move=Decimal("0.2")))["symbol"] == "S1"


def test_best_is_nothing_outside_the_top_5_under_20_percent_or_unpriced():
    assert best_of(best_morning(model_rank=6)) is None
    assert best_of(best_morning(model_rank=None)) is None
    assert best_of(best_morning(premarket_move=Decimal("0.1998"))) is None  # MOBX, Dec 10 2026: +19.98%
    assert best_of(best_morning(premarket_status="no_trades", premarket_move=None)) is None


def test_best_is_nothing_on_a_fallback_morning_or_without_a_number_1():
    fallback = [{**r, "premarket_status": "priced" if i == 0 else "failed"} for i, r in enumerate(best_morning())]
    assert best_of(fallback) is None
    assert best_of(best_morning()[1:]) is None
    assert best_of([]) is None


def strong(**over):
    """The model's #7, listed #4, priced +25% before the open."""
    return {**row(4, 7, move=0.25), **over}


def test_strong_is_a_model_top_10_stock_up_20_percent_at_any_rank():
    assert is_strong(strong())
    assert is_strong(strong(model_rank=10, premarket_move=Decimal("0.2")))
    assert is_strong(strong(rank=22))


def test_strong_is_not_outside_the_top_10_under_20_percent_or_unpriced():
    assert not is_strong(strong(model_rank=11))
    assert not is_strong(strong(model_rank=None))
    assert not is_strong(strong(premarket_move=Decimal("0.1998")))
    assert not is_strong(strong(premarket_status="no_trades", premarket_move=None))
    assert not is_strong(strong(premarket_status="failed"))


def test_pills_are_the_shown_top_10_in_rank_order_and_best_shows_only_best():
    rows = [
        row(1, 2, move=0.24, symbol="YAAS"),  # Best (and Strong too: named once, as Best)
        row(2, 30, move=0.4, symbol="BIG"),  # up a lot, outside the model's top 10: no pill
        row(3, 10, move=0.36, symbol="STAK"),  # Strong
        row(11, 4, move=0.21, symbol="HIDE"),  # Strong by the rule, but not one of the 10 shown
        *(row(r, 40 + r, move=0.01) for r in range(4, 11)),
    ]
    assert [(label, r["symbol"]) for label, r in pills(rows)] == [("Best", "YAAS"), ("Strong", "STAK")]


def test_no_pills_on_a_quiet_morning():
    assert pills([row(r, r, move=0.07) for r in range(1, 31)]) == []
