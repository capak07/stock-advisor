"""The After-hours forecast against a real database: the store (migration 0028).

Made-up stocks on Monday 2026-12-07 (T) and the nights around it.
"""

from datetime import date, datetime, timedelta

import pytest

from advisor.extended import afterhours_store as store
from advisor.extended.afterhours_model import VERSION
from advisor.models import ET

T = date(2026, 12, 7)  # Monday
T1 = date(2026, 12, 8)


def et(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def night(day: date = T, **over) -> dict:
    """A built night's afterhours_forecast_days row, as the job stores it."""
    return {"day": day, "cutoff": et(day, 16, 10), "universe": 5600, "answered": 5400, "in_band": 1500,
            "scored": 1480, "partial": False, "missed": False, "model_version": VERSION, **over}


def row(symbol: str, chance_rank: int | None = None, move_rank: int | None = None, day: date = T, **over) -> dict:
    """A stock's afterhours_forecast row, as the job stores it."""
    return {"day": day, "symbol": symbol, "name": f"{symbol} Corp", "chance_rank": chance_rank,
            "move_rank": move_rank, "chance": 0.31, "raw_chance": 0.42, "p0": 1.5, "p0_at": et(day, 16, 10),
            "t_close": 1.45, "day_change": 0.21, "ah_move": 0.034, "dollar_volume": 2_400_000,
            "dollar_multiple": 1.8, **over}


def ids(db, day: date = T) -> dict[str, int]:
    return {r["symbol"]: r["id"] for r in db.execute(
        "select id, symbol from afterhours_forecast where day = %s", (day,)).fetchall()}


def nights(db) -> list[dict]:
    return db.execute("select * from afterhours_forecast_days order by day").fetchall()


def count_rows(db) -> int:
    return db.execute("select count(*) as n from afterhours_forecast").fetchone()["n"]


NO_CHECK = {"nights": 0, "complete": 0, "model": 0, "movers": 0}


def test_a_night_is_stored_once(db):
    assert store.night_stored(db, T) is False
    assert store.insert_night(db, night(), [row("AAA", 1, 1), row("BBB", 2), row("CCC", None, 2)]) == 3
    assert store.night_stored(db, T) is True and store.night_stored(db, T1) is False
    stored = db.execute("select * from afterhours_forecast where symbol = 'AAA'").fetchone()
    assert (stored["status"], stored["p0_at"], float(stored["p0"])) == ("open", et(T, 16, 10), 1.5)

    # the same night again: nothing written
    assert store.insert_night(db, night(universe=1), [row("DDD", 3)]) is None
    assert count_rows(db) == 3 and nights(db)[0]["universe"] == 5600

    # a column outside the tuples: refused before anything is written
    with pytest.raises(ValueError, match="settled_at"):
        store.insert_night(db, night(T1, settled_at=et(T1, 21, 0)), [])
    with pytest.raises(ValueError, match="status"):
        store.insert_night(db, night(T1), [row("AAA", 1, day=T1, status="settled")])
    with pytest.raises(ValueError, match="p0"):
        store.settle_row(db, ids(db)["AAA"], p0=2.0)
    assert store.night_stored(db, T1) is False and count_rows(db) == 3


def test_a_missed_marker_goes_in_once_and_is_never_a_night_to_settle(db):
    assert store.mark_missed(db, T, et(T, 16, 10), VERSION) is True
    assert store.mark_missed(db, T, et(T, 16, 10), VERSION) is False
    assert store.night_stored(db, T) is True
    marker = nights(db)[0]
    assert (marker["missed"], marker["universe"], marker["model_version"]) == (True, 0, VERSION)
    assert store.insert_night(db, night(), [row("AAA", 1)]) is None and count_rows(db) == 0

    assert store.nights_to_settle(db, T1) == []
    assert store.open_rows(db, T1) == []
    assert store.close_night(db, T) is False and nights(db)[0]["settled_at"] is None
    assert store.check_counts(db) == NO_CHECK

    # a built night is never marked missed
    assert store.insert_night(db, night(T1), [row("AAA", 1, day=T1)]) == 1
    assert store.mark_missed(db, T1, et(T1, 16, 10), VERSION) is False
    assert nights(db)[1]["missed"] is False
    assert store.nights_to_settle(db, T1) == [{"day": T1}]


def test_open_rows_and_closing_a_night(db):
    store.insert_night(db, night(), [row("BBB", None, 1, p0=0.42), row("AAA", 1)])
    store.insert_night(db, night(T1), [row("CCC", 1, day=T1)])  # a night after `through`
    got = ids(db)
    assert store.open_rows(db, T) == [
        {"id": got["AAA"], "day": T, "symbol": "AAA", "p0": 1.5},
        {"id": got["BBB"], "day": T, "symbol": "BBB", "p0": 0.42},
    ]
    assert all(type(r["p0"]) is float for r in store.open_rows(db, T))
    assert store.nights_to_settle(db, T) == [{"day": T}]
    assert [r["symbol"] for r in store.open_rows(db, T1)] == ["AAA", "BBB", "CCC"]
    assert store.nights_to_settle(db, T1) == [{"day": T}, {"day": T1}]

    assert store.close_night(db, T) is False  # both rows open
    store.settle_row(db, got["AAA"], end_price=1.62, end_change=0.08, high_change=0.2, spiked=True, status="settled")
    assert store.close_night(db, T) is False  # BBB still open
    store.settle_row(db, got["BBB"], spiked=False, status="no_trade")
    assert store.open_rows(db, T) == []
    assert store.close_night(db, T) is True
    assert store.close_night(db, T) is False  # once
    assert store.nights_to_settle(db, T1) == [{"day": T1}]

    aaa = db.execute("select * from afterhours_forecast where id = %s", (got["AAA"],)).fetchone()
    assert (aaa["status"], aaa["spiked"], float(aaa["end_price"]), float(aaa["high_change"])) == (
        "settled", True, 1.62, 0.2)


def test_the_check_counts_the_first_20_built_nights(db):
    days = [date(2026, 11, 2) + timedelta(days=k) for k in range(21)]
    assert store.mark_missed(db, date(2026, 11, 1), et(date(2026, 11, 1), 16, 10), VERSION)  # takes no place
    for k, day in enumerate(days):
        if k == 7:  # a night that scored nothing
            store.insert_night(db, night(day, scored=0), [])
            continue
        store.insert_night(db, night(day), [
            row("AAA", 1, day=day),      # the model's #1: spiked every night
            row("BBB", 2, 1, day=day),   # in both top 10s: spiked when k is even
            row("CCC", 11, day=day),     # outside the top 10: never counted
            row("DDD", 25, day=day),     # rank 25: left open on night 3, never counted
            row("EEE", None, 2, day=day),  # a mover: never spiked
        ])
        got = ids(db, day)
        if k != 5:  # night 6's #1 stays open
            store.settle_row(db, got["AAA"], spiked=True, status="settled")
        store.settle_row(db, got["BBB"], spiked=k % 2 == 0, status="settled")
        store.settle_row(db, got["CCC"], spiked=True, status="settled")
        if k != 2:
            store.settle_row(db, got["DDD"], spiked=True, status="settled")
        store.settle_row(db, got["EEE"], spiked=False, status="no_trade")

    # nights 1-20 (the 21st is not read): night 6 has an open #1, night 8 has no rows and is not settled;
    # night 3's open rank-25 row does not hold it back.
    # model: AAA on 18 nights (not 6, not 8) + BBB on the 10 odd nights 1..19 (k even); movers: BBB's 10
    assert store.check_counts(db) == {"nights": 20, "complete": 18, "model": 28, "movers": 10}

    assert store.close_night(db, days[7]) is True  # no rows: settled at once
    assert store.check_counts(db)["complete"] == 19
    store.settle_row(db, ids(db, days[5])["AAA"], spiked=True, status="settled")
    assert store.check_counts(db) == {"nights": 20, "complete": 20, "model": 29, "movers": 10}
    assert store.check_counts(db, nights=21) == {"nights": 21, "complete": 21, "model": 31, "movers": 11}
