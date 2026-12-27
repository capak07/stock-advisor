"""The Pre-market movers store against a real database: a build stored once, first and last appearances, the settle."""

from datetime import date, datetime
from decimal import Decimal

import psycopg
import pytest

from advisor.models import ET
from advisor.movers import store
from movers_data import builds, movers

J, D = date(2026, 12, 7), date(2026, 12, 8)  # Monday, Tuesday


def et(day: date, hh: int, mm: int) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, tzinfo=ET)


def build(slot: str, **over) -> dict:
    return {"day": D, "slot": slot, "base_day": J, "cutoff": et(D, int(slot[:2]), int(slot[3:]) + 1),
            "universe": 5600, "answered": 5400, "matched": 2, "dropped_split": 0, "listed": 2, "partial": False, **over}


def stock(symbol: str, rank: int, price: float, **over) -> dict:
    return {"day": D, "symbol": symbol, "name": f"{symbol} Inc", "base_close": 2.0, "base_dollar": 60_000.0,
            "rank": rank, "price": price, "price_at": et(D, 7, 0), "move": price / 2.0 - 1, "active": 6, **over}


def test_a_build_is_stored_once_with_its_stocks(db):
    assert store.build_stored(db, D, "07:00") is False
    with db.transaction():
        assert store.insert_build(db, build("07:00"), [stock("AAA", 1, 2.6), stock("BBB", 2, 2.4)]) == 2
    assert store.build_stored(db, D, "07:00") is True
    [b] = builds(db)
    assert (b["base_day"], b["cutoff"], b["listed"], b["first_time"], b["settled_at"]) == (J, et(D, 7, 1), 2, 2, None)
    aaa = movers(db)["AAA"]
    assert (aaa["first_slot"], aaa["first_rank"], aaa["first_price"], aaa["first_price_at"]) == (
        "07:00", 1, Decimal("2.6"), et(D, 7, 0))
    assert (aaa["last_slot"], aaa["last_rank"], aaa["last_price"], aaa["last_active"], aaa["slots"]) == (
        "07:00", 1, Decimal("2.6"), 6, ["07:00"])
    assert float(aaa["first_move"]) == float(aaa["last_move"]) == pytest.approx(0.3)
    assert (aaa["name"], aaa["base_close"], aaa["base_dollar"], aaa["status"]) == ("AAA Inc", 2, 60_000, "open")
    with db.transaction():  # a second start for the same slot writes nothing
        assert store.insert_build(db, build("07:00", listed=1), [stock("CCC", 1, 9.9)]) is None
    assert set(movers(db)) == {"AAA", "BBB"} and builds(db)[0]["listed"] == 2


def test_a_slot_older_than_the_newest_stored_that_day_is_never_stored(db):
    with db.transaction():  # the day before's 9:00 list does not hold back this day's earlier slots
        day_before = build("09:00", day=J, base_day=date(2026, 12, 4), cutoff=et(J, 9, 1), matched=0, listed=0)
        assert store.insert_build(db, day_before, []) == 0
        assert store.insert_build(db, build("08:00"), [stock("AAA", 1, 2.6, price_at=et(D, 8, 0))]) == 1
    stored, rows = builds(db), movers(db)
    with db.transaction():  # a 7:30 run that ends after the 8:00 build is stored writes nothing
        assert store.insert_build(db, build("07:30"), [stock("AAA", 1, 2.4), stock("BBB", 2, 2.2)]) is None
    assert builds(db) == stored and movers(db) == rows
    assert store.build_stored(db, D, "07:30") is False
    aaa = movers(db)["AAA"]
    assert (aaa["first_slot"], aaa["last_slot"], aaa["slots"]) == ("08:00", "08:00", ["08:00"])


def test_a_later_build_keeps_the_first_appearance_and_moves_the_last_fields(db):
    with db.transaction():
        store.insert_build(db, build("07:00"), [stock("AAA", 1, 2.6), stock("BBB", 2, 2.4)])
        # 7:30: BBB is off the list, CCC is new, AAA is second
        late = {"price_at": et(D, 7, 30)}
        assert store.insert_build(db, build("07:30"), [stock("CCC", 1, 3.0, **late),
                                                       stock("AAA", 2, 2.8, active=5, **late)]) == 1
        # 8:00: BBB is back
        assert store.insert_build(db, build("08:00", matched=1, listed=1),
                                  [stock("BBB", 1, 2.5, price_at=et(D, 8, 0))]) == 0
    assert [(b["slot"], b["first_time"]) for b in builds(db)] == [("07:00", 2), ("07:30", 1), ("08:00", 0)]
    aaa, bbb, ccc = (movers(db)[s] for s in ("AAA", "BBB", "CCC"))
    assert (aaa["first_slot"], aaa["first_rank"], aaa["first_price"], aaa["first_price_at"]) == (
        "07:00", 1, Decimal("2.6"), et(D, 7, 0))
    assert (aaa["last_slot"], aaa["last_rank"], aaa["last_price"], aaa["last_price_at"], aaa["last_active"]) == (
        "07:30", 2, Decimal("2.8"), et(D, 7, 30), 5)
    assert float(aaa["first_move"]) == pytest.approx(0.3) and float(aaa["last_move"]) == pytest.approx(0.4)
    assert aaa["slots"] == ["07:00", "07:30"]
    assert (bbb["first_slot"], bbb["first_price"], bbb["last_slot"], bbb["last_price"], bbb["slots"]) == (
        "07:00", Decimal("2.4"), "08:00", Decimal("2.5"), ["07:00", "08:00"])  # dropped off and came back
    assert (ccc["first_slot"], ccc["first_rank"], ccc["slots"]) == ("07:30", 1, ["07:30"])


def test_the_open_rows_are_measured_from_the_first_price_and_a_day_closes_once_none_is_open(db):
    with db.transaction():
        store.insert_build(db, build("07:00"), [stock("AAA", 1, 2.6), stock("BBB", 2, 2.4)])
        store.insert_build(db, build("07:30", listed=1), [stock("AAA", 1, 2.8)])
    assert store.days_to_settle(db, J) == [] and store.open_rows(db, J) == []
    assert store.days_to_settle(db, D) == [D]
    rows = store.open_rows(db, D)
    assert [(r["symbol"], r["result_day"], r["base_day"], r["price"]) for r in rows] == [
        ("AAA", D, J, Decimal("2.6")), ("BBB", D, J, Decimal("2.4"))]
    store.settle_row(db, rows[0]["id"], status="settled", r_high=3.9, high_change=0.5, up30=True, up50=True)
    assert store.close_day(db, D) is False  # BBB is still open
    store.settle_row(db, rows[1]["id"], status="no_price")
    assert store.close_day(db, D) is True
    assert all(b["settled_at"] is not None for b in builds(db))  # both builds of the day
    assert store.close_day(db, D) is False and store.days_to_settle(db, D) == []
    with pytest.raises(ValueError, match="unknown premarket_movers columns: first_price"):
        store.settle_row(db, rows[0]["id"], first_price=1.0)


def test_a_day_whose_builds_listed_nothing_closes_without_rows(db):
    with db.transaction():
        assert store.insert_build(db, build("07:00", matched=0, listed=0), []) == 0
    assert store.open_rows(db, D) == [] and store.close_day(db, D) is True


def test_a_builds_source_is_stored_and_is_yahoo_when_the_build_does_not_say(db):
    with db.transaction():
        assert store.insert_build(db, build("07:00", matched=0, listed=0), []) == 0
        late = build("07:05", matched=0, listed=0, cutoff=et(D, 6, 50), source="alpaca")
        assert store.insert_build(db, late, []) == 0
    assert [(b["slot"], b["source"], b["cutoff"]) for b in builds(db)] == [
        ("07:00", "yahoo", et(D, 7, 1)), ("07:05", "alpaca", et(D, 6, 50))]
    db.execute("update premarket_mover_builds set source = 'replay' where slot = '07:00'")  # a seeded morning
    with pytest.raises(psycopg.errors.CheckViolation), db.transaction():
        store.insert_build(db, build("07:10", source="guess"), [])
