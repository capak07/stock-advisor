"""The 9:25 order's tables: its trained models, and the order columns on a day's +5% picks."""
from datetime import UTC, date, datetime
from decimal import Decimal

import psycopg
import pytest

from advisor.store import repo

DAY = date(2027, 1, 5)
AT = datetime(2027, 1, 5, 14, 24, tzinfo=UTC)


def pick(rank, symbol, day=DAY, **over):
    return {"day": day, "rank": rank, "symbol": symbol, "chance": 0.7, "high_mid_pct": 8.0, "prev_close": 2.0,
            "spread_pct": 1.0, "model_rank": rank, **over}


def order_row(id, order_rank, **over):
    return {"id": id, "order_rank": order_rank, "order_score": 12.5, "order_price": 2.2, "order_move": 0.1,
            "order_at": AT, "order_high_mid_pct": 17.1, "order_high_tenth_pct": 70.3, **over}


def ids(db, day=DAY):
    return {r["symbol"]: r["id"] for r in repo.plus5_picks_on(db, day)}


def order_model(**over):
    return {"data_to": date(2027, 1, 4), "settings": {"inputs": ["chance"]}, "model": "[]", "backtest": {}, **over}


def test_the_newest_order_model_comes_back_and_prune_keeps_two(db):
    assert repo.latest_plus5_order_model(db) is None
    for text in ("one", "two", "three"):
        last = repo.insert_plus5_order_model(db, order_model(model=text, backtest={"mornings": 3}))
    latest = repo.latest_plus5_order_model(db)
    assert (latest["id"], latest["model"], latest["settings"], latest["backtest"], latest["data_to"]) == (
        last, "three", {"inputs": ["chance"]}, {"mornings": 3}, date(2027, 1, 4))
    assert repo.prune_plus5_order_models(db, 2) == 1
    assert [r["model"] for r in db.execute("select model from plus5_order_models order by id")] == ["two", "three"]


def test_an_order_model_keeps_its_likely_high_models_or_none(db):
    repo.insert_plus5_order_model(db, order_model(high_model='{"0.5": []}'))
    assert repo.latest_plus5_order_model(db)["high_model"] == '{"0.5": []}'
    repo.insert_plus5_order_model(db, order_model())  # one trained before there were any
    assert repo.latest_plus5_order_model(db)["high_model"] is None


def test_a_pick_keeps_its_order_inputs_with_a_missing_one(db):
    repo.insert_plus5_picks(db, [pick(1, "AAA", order_inputs={"range_5": 0.12, "gap_1": None}), pick(2, "BBB")])
    first, second = repo.plus5_picks_on(db, DAY)
    assert first["order_inputs"] == {"range_5": 0.12, "gap_1": None}
    assert second["order_inputs"] is None and second["order_rank"] is None


def test_the_order_is_written_once_for_a_day(db):
    repo.insert_plus5_picks(db, [pick(1, "AAA"), pick(2, "BBB")])
    i = ids(db)
    assert repo.set_plus5_order(db, DAY, [
        order_row(i["AAA"], 2, order_price=None, order_move=None, order_at=None, order_high_mid_pct=None,
                  order_high_tenth_pct=None), order_row(i["BBB"], 1)]) == 2
    a, b = repo.plus5_picks_on(db, DAY)
    assert (a["order_rank"], a["order_price"], a["order_move"], a["order_at"]) == (2, None, None, None)
    assert (b["order_rank"], b["order_score"], b["order_price"], b["order_move"], b["order_at"]) == (
        1, Decimal("12.5"), Decimal("2.2"), Decimal("0.1"), AT)
    assert [(r["order_high_mid_pct"], r["order_high_tenth_pct"], r["high_mid_pct"]) for r in (a, b)] == [
        (None, None, 8), (Decimal("17.1"), Decimal("70.3"), 8)]  # the evening's own figure stays beside them
    assert (a["rank"], b["rank"]) == (1, 2)  # the pre-market order stays

    assert repo.set_plus5_order(db, DAY, [order_row(i["AAA"], 1), order_row(i["BBB"], 2)]) == 0
    assert [r["order_rank"] for r in repo.plus5_picks_on(db, DAY)] == [2, 1]


def test_an_order_worked_out_afterwards_is_marked_and_a_live_one_is_not(db):
    other = date(2027, 1, 4)
    repo.insert_plus5_picks(db, [pick(1, "AAA"), pick(1, "OLD", day=other)])
    assert repo.set_plus5_order(db, DAY, [order_row(ids(db)["AAA"], 1)]) == 1
    assert repo.set_plus5_order(db, other, [order_row(ids(db, other)["OLD"], 1)], replayed=True) == 1
    assert [repo.plus5_picks_on(db, d)[0]["order_replayed"] for d in (DAY, other)] == [False, True]


def test_an_order_that_cannot_be_stored_whole_is_not_stored(db):
    repo.insert_plus5_picks(db, [pick(1, "AAA"), pick(2, "BBB")])
    i = ids(db)
    with pytest.raises(psycopg.errors.UniqueViolation):
        repo.set_plus5_order(db, DAY, [order_row(i["AAA"], 1), order_row(i["BBB"], 1)])
    assert [r["order_rank"] for r in repo.plus5_picks_on(db, DAY)] == [None, None]


def test_an_order_cannot_touch_another_days_picks(db):
    other = date(2027, 1, 4)
    repo.insert_plus5_picks(db, [pick(1, "AAA"), pick(1, "OLD", day=other)])
    assert repo.set_plus5_order(db, DAY, [order_row(ids(db, other)["OLD"], 1), order_row(ids(db)["AAA"], 2)]) == 1
    assert repo.plus5_picks_on(db, other)[0]["order_rank"] is None


def test_old_order_inputs_are_emptied(db):
    old = date(2026, 12, 1)
    repo.insert_plus5_picks(db, [pick(1, "OLD", day=old, order_inputs={"a": 1}), pick(1, "NEW", order_inputs={"a": 1})])
    assert repo.clear_plus5_order_inputs(db, DAY) == 1
    assert repo.plus5_picks_on(db, old)[0]["order_inputs"] is None
    assert repo.plus5_picks_on(db, DAY)[0]["order_inputs"] == {"a": 1}
    assert repo.clear_plus5_order_inputs(db, DAY) == 0
