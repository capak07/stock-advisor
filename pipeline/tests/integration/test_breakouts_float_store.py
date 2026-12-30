"""The Breakouts float columns (migration 0047) against a real database: a reading is written once, only the unread
alerts are asked for, and the alert's own insert is unchanged."""

import os
from datetime import date, datetime
from decimal import Decimal

import psycopg
import pytest

from advisor.breakouts import store
from advisor.models import ET

D = date(2026, 12, 30)
FLOAT_COLUMNS = {"float_shares", "float_source", "float_value", "float_at"}


def et(hh: int, mm: int, day: date = D) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, 5, tzinfo=ET)


def alert(db, symbol: str, at: datetime | None = None, prev_close: float | None = 0.9, day: date = D) -> None:
    at = at or et(9, 33)
    assert store.insert_alert(db, {
        "day": day, "symbol": symbol, "seen_at": at, "crossed_at": None, "listed": True, "lists": "Flag", "open": 1.0,
        "prev_close": prev_close, "alert_price": 1.25, "move": 0.25, "dollars": 375_000, "high_after": 1.25,
        "high_at": at, "last_price": 1.25, "last_at": at,
    })


def row(db, symbol: str) -> dict:
    return db.execute("select * from breakout_alerts where symbol = %s", (symbol,)).fetchone()


def test_the_columns_exist_once_migrated_and_a_stored_alert_starts_unread(db):
    assert store.floats_ready(db) is True
    assert not FLOAT_COLUMNS & set(store.ALERT_COLUMNS)  # the alert's own insert never names them
    alert(db, "AAA")
    assert {row(db, "AAA")[c] for c in FLOAT_COLUMNS} == {None}
    db.execute("alter table breakout_alerts drop column float_source")
    assert store.floats_ready(db) is False


def test_the_day_s_alerts_are_still_read_after_a_column_is_added_under_a_running_job(db):
    alert(db, "AAA")
    for _ in range(8):  # psycopg prepares a statement once it has run five times
        store.alerts_on(db, D)
    # from a connection of its own, as a migration is: psycopg forgets its statements when its own connection alters
    with psycopg.connect(os.environ["TEST_DATABASE_URL"], autocommit=True) as migration:
        migration.execute("alter table breakout_alerts add column throwaway text")
        try:
            assert [r["symbol"] for r in store.alerts_on(db, D)] == ["AAA"]
        finally:
            migration.execute("alter table breakout_alerts drop column throwaway")
    assert [r["symbol"] for r in store.alerts_on(db, D)] == ["AAA"]


def test_a_reading_is_written_once_and_never_replaced(db):
    alert(db, "AAA")
    store.set_float(db, D, "AAA", shares=2_000_000.0, source="yahoo", value=1_800_000.0, at=et(9, 34))
    want = (Decimal("2000000"), "yahoo", Decimal("1800000"), et(9, 34))
    read = lambda: tuple(row(db, "AAA")[c] for c in ("float_shares", "float_source", "float_value", "float_at"))  # noqa: E731
    assert read() == want
    store.set_float(db, D, "AAA", shares=9.0, source="saved", value=9.0, at=et(9, 40))
    assert read() == want
    store.settle(db, D, "AAA", 1.6, et(10, 2), 1.15)  # the next morning's settle leaves it alone
    assert read() == want


def test_an_answer_without_a_float_is_a_reading_too_settled_or_not(db):
    alert(db, "AAA")
    store.settle(db, D, "AAA", 1.6, et(10, 2), 1.15)
    store.set_float(db, D, "AAA", shares=None, source="none", value=None, at=et(9, 34))
    r = row(db, "AAA")
    assert (r["float_shares"], r["float_source"], r["float_value"], r["float_at"]) == (None, "none", None, et(9, 34))


def test_only_the_day_s_unread_alerts_are_listed_in_the_page_s_order(db):
    alert(db, "LATE", et(9, 40), prev_close=None)
    alert(db, "BBB")
    alert(db, "AAA")
    alert(db, "READ")
    alert(db, "OLD", et(9, 33, date(2026, 12, 29)), day=date(2026, 12, 29))
    store.set_float(db, D, "READ", shares=None, source="unknown", value=None, at=et(9, 34))
    assert store.without_float(db, D) == [
        {"symbol": "AAA", "prev_close": Decimal("0.9")},
        {"symbol": "BBB", "prev_close": Decimal("0.9")},
        {"symbol": "LATE", "prev_close": None},
    ]


@pytest.mark.parametrize(("shares", "source", "value"), [(0, "yahoo", 1), (1, "guess", 1), (1, "yahoo", -1)])
def test_the_table_refuses_a_float_that_makes_no_sense(db, shares, source, value):
    alert(db, "AAA")
    with pytest.raises(psycopg.errors.CheckViolation):
        store.set_float(db, D, "AAA", shares=shares, source=source, value=value, at=et(9, 34))
