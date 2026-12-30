"""The After-hours flags store against a real database: a build stored per night, each flag once and never moved, the
thin mark, the 8:00 PM reading and the day's result stored once, the settle."""

from datetime import date
from decimal import Decimal

from advisor.flags import store
from flags_data import D, T, et, flags, nights


def night(**over) -> dict:
    """The night T (result day D) as one build saw it: cutoff 4:36 PM New York unless given."""
    return {"night": T, "result_day": D, "close_at": et(T, 16, 0), "cutoff": et(T, 16, 36), "universe": 5600,
            "answered": 5400, "in_band": 1500, "flagged": 1, "dropped_split": 0, "partial": False, "alpaca": True,
            **over}


def stock(symbol: str, **over) -> dict:
    """One flag of the night T: met by its 4:35 PM bar, first listed by the 4:36 PM build unless given."""
    return {"night": T, "symbol": symbol, "name": f"{symbol} Inc", "base": 2.0, "met_at": et(T, 16, 35),
            "met_price": 2.3, "met_bars": 7, "listed_at": et(T, 16, 36), "listed_price": 2.35, "listed_move": 0.175,
            **over}


def test_a_build_stores_the_night_and_each_flag_once(db):
    with db.transaction():
        assert store.store_build(db, night(cutoff=et(T, 16, 36)), [stock("ZAA", listed_price=2.4)]) == 1
    with db.transaction():  # the next build sees ZAA again at another price, and a new stock
        again = [stock("ZAA", listed_at=et(T, 16, 41), listed_price=9.9), stock("ZBB", listed_at=et(T, 16, 41))]
        assert store.store_build(db, night(cutoff=et(T, 16, 41), flagged=2), again) == 1
    [n] = nights(db)
    assert (n["builds"], n["first_cutoff"], n["last_cutoff"], n["flagged"]) == (2, et(T, 16, 36), et(T, 16, 41), 2)
    assert (n["result_day"], n["close_at"], n["settled_at"]) == (D, et(T, 16, 0), None)
    zaa = flags(db)["ZAA"]
    assert (zaa["listed_at"], zaa["listed_price"], zaa["status"]) == (et(T, 16, 36), Decimal("2.4"), "open")
    assert store.listed_symbols(db, T) == {"ZAA", "ZBB"} and store.listed_symbols(db, D) == set()


def test_a_build_that_ends_after_a_newer_one_keeps_the_newer_counts_and_adds_only_new_flags(db):
    with db.transaction():
        store.store_build(db, night(cutoff=et(T, 16, 41), flagged=5), [stock("ZAA", listed_at=et(T, 16, 41))])
    with db.transaction():
        late = [stock("ZAA", listed_at=et(T, 16, 36), listed_price=9.9), stock("ZCC", listed_at=et(T, 16, 36))]
        assert store.store_build(db, night(cutoff=et(T, 16, 36), flagged=1), late) == 1
    [n] = nights(db)
    assert (n["builds"], n["first_cutoff"], n["last_cutoff"], n["flagged"]) == (2, et(T, 16, 36), et(T, 16, 41), 5)
    assert flags(db)["ZAA"]["listed_at"] == et(T, 16, 41)


def test_dollars_are_due_once_the_listing_is_old_enough_and_are_stored_once(db):
    with db.transaction():
        store.store_build(db, night(), [stock("ZAA", listed_at=et(T, 16, 36)), stock("ZBB", listed_at=et(T, 16, 41))])
    assert [r["symbol"] for r in store.dollars_due(db, et(T, 16, 40))] == ["ZAA"]
    with db.transaction():
        zaa = flags(db)["ZAA"]["id"]
        store.settle_row(db, zaa, status="settled", high=3.0, high_at=et(T, 17, 0), high_change=0.25,
                         end_925=2.2, end_change=-0.08)
    assert [r["symbol"] for r in store.dollars_due(db, et(T, 16, 40))] == ["ZAA"]  # settled rows still get it
    with db.transaction():
        store.set_dollars(db, zaa, 85_000.0, 2.41, 0.9, 0.35)
        store.set_dollars(db, zaa, 1.0, None, 0.1, 0.9)  # fixed once stored
    row = flags(db)["ZAA"]
    assert (row["dollars_by_flag"], row["sip_listed_price"]) == (85_000, Decimal("2.41")) and row["dollars_at"]
    assert (row["pullback"], row["ah_range"]) == (Decimal("0.9"), Decimal("0.35"))
    assert store.dollars_due(db, et(T, 16, 40)) == []


def test_a_flag_without_a_complete_bar_stores_no_pullback_and_no_range(db):
    with db.transaction():
        store.store_build(db, night(), [stock("ZAA")])
    with db.transaction():
        store.set_dollars(db, flags(db)["ZAA"]["id"], 0.0, None, None, None)
    row = flags(db)["ZAA"]
    assert (row["pullback"], row["ah_range"], row["dollars_by_flag"]) == (None, None, 0) and row["dollars_at"]


def test_the_8_pm_reading_is_due_from_8_pm_for_the_open_flags_first_listed_before_it(db):
    evening = [stock("ZLATE", listed_at=et(T, 19, 59, 59)), stock("ZAA", listed_at=et(T, 16, 36)),
               stock("ZDONE", listed_at=et(T, 16, 36)), stock("ZEIGHT", listed_at=et(T, 20, 0)),
               stock("ZMORN", listed_at=et(D, 4, 6))]
    with db.transaction():
        store.store_build(db, night(), evening)
        store.settle_row(db, flags(db)["ZDONE"]["id"], status="settled", high_8pm=2.5)
    assert store.eight_due(db, et(T, 19, 59, 59)) == []
    due = store.eight_due(db, et(T, 20, 0))
    assert [r["symbol"] for r in due] == ["ZAA", "ZLATE"]  # not the settled one, nor one listed from 8:00 PM on
    assert due[0] == {"id": flags(db)["ZAA"]["id"], "night": T, "result_day": D, "close_at": et(T, 16, 0),
                      "symbol": "ZAA", "base": Decimal("2.0")}
    assert flags(db)["ZDONE"]["high_8pm"] == Decimal("2.5")


def test_8_pm_is_new_yorks_in_summer_too_and_the_oldest_night_comes_first(db):
    t, d = date(2026, 7, 6), date(2026, 7, 7)
    summer = night(night=t, result_day=d, close_at=et(t, 16, 0), cutoff=et(t, 16, 36))
    with db.transaction():
        store.store_build(db, night(), [stock("ZAA")])
        store.store_build(db, summer, [stock("ZSUM", night=t, met_at=et(t, 16, 35), listed_at=et(t, 19, 59))])
    assert store.eight_due(db, et(t, 19, 59)) == []
    assert [r["symbol"] for r in store.eight_due(db, et(t, 20, 0))] == ["ZSUM"]
    assert [r["symbol"] for r in store.eight_due(db, et(T, 20, 0))] == ["ZSUM", "ZAA"]


def test_the_8_pm_reading_is_stored_once(db):
    with db.transaction():
        store.store_build(db, night(), [stock("ZAA"), stock("ZBB")])
    zaa, zbb = flags(db)["ZAA"]["id"], flags(db)["ZBB"]["id"]
    with db.transaction():
        store.set_eight(db, zaa, 2.9, 4_000_000.0, True)
        store.set_eight(db, zaa, 9.9, 1.0, False)  # fixed once stored
        store.set_eight(db, zbb, None, None, None)  # nothing traded: read all the same
        store.set_eight(db, zbb, 9.9, 1.0, False)
    got = flags(db)
    assert [got["ZAA"][c] for c in ("price_8pm", "shares_out", "rsplit_60")] == [Decimal("2.9"), 4_000_000, True]
    assert [got["ZBB"][c] for c in ("price_8pm", "shares_out", "rsplit_60")] == [None, None, None]
    assert got["ZAA"]["eight_at"] and got["ZBB"]["eight_at"] and store.eight_due(db, et(T, 20, 0)) == []


DAY = ("day_open", "day_high", "day_high_at", "day_close")


def test_the_days_result_is_due_for_settled_flags_newest_night_first(db):
    t, d = date(2026, 12, 4), T
    friday = night(night=t, result_day=d, close_at=et(t, 16, 0), cutoff=et(t, 16, 36))
    done = {"status": "settled", "end_925": 2.2}
    with db.transaction():
        store.store_build(db, friday, [stock("ZFRI", night=t)])
        store.store_build(db, night(), [stock("ZLATE", listed_at=et(T, 17, 1)), stock("ZAA"), stock("ZOPEN"),
                                        stock("ZVOID"), stock("ZNONE"), stock("ZNO925")])
        for symbol, fields in {"ZFRI": done, "ZLATE": done, "ZAA": done, "ZVOID": {"status": "void"},
                               "ZNONE": {"status": "no_price"}, "ZNO925": {"status": "settled"}}.items():
            store.settle_row(db, flags(db)[symbol]["id"], **fields)
    assert store.day_due(db, t) == []
    assert [r["symbol"] for r in store.day_due(db, d)] == ["ZFRI"]
    due = store.day_due(db, D)
    assert [r["symbol"] for r in due] == ["ZAA", "ZLATE", "ZFRI"]
    assert due[0] == {"id": flags(db)["ZAA"]["id"], "night": T, "result_day": D, "symbol": "ZAA"}


def test_the_days_result_is_stored_once(db):
    with db.transaction():
        store.store_build(db, night(), [stock("ZAA"), stock("ZBB")])
        for symbol in ("ZAA", "ZBB"):
            store.settle_row(db, flags(db)[symbol]["id"], status="settled", end_925=2.2)
    zaa, zbb = flags(db)["ZAA"]["id"], flags(db)["ZBB"]["id"]
    with db.transaction():
        store.set_day(db, zaa, 2.0, 3.0, et(D, 10, 15), 1.8)
        store.set_day(db, zaa, 9.0, 9.0, et(D, 11, 0), 9.0)  # fixed once stored
        store.set_day(db, zbb, None, None, None, None)  # no bar: read all the same
        store.set_day(db, zbb, 9.0, 9.0, et(D, 11, 0), 9.0)
    got = flags(db)
    assert [got["ZAA"][c] for c in DAY] == [Decimal("2.0"), Decimal("3.0"), et(D, 10, 15), Decimal("1.8")]
    assert [got["ZBB"][c] for c in DAY] == [None] * 4
    assert got["ZAA"]["day_at"] and got["ZBB"]["day_at"] and store.day_due(db, D) == []


def test_a_night_closes_once_none_of_its_flags_is_open_and_an_empty_night_closes_too(db):
    with db.transaction():
        store.store_build(db, night(), [stock("ZAA"), stock("ZBB")])
    assert store.nights_to_settle(db, T) == [] and [r["night"] for r in store.nights_to_settle(db, D)] == [T]
    assert [r["symbol"] for r in store.open_rows(db, D)] == ["ZAA", "ZBB"]
    with db.transaction():
        store.settle_row(db, flags(db)["ZAA"]["id"], status="void")
        assert store.close_night(db, T) is False
        store.settle_row(db, flags(db)["ZBB"]["id"], status="no_price")
        assert store.close_night(db, T) is True
    assert nights(db)[0]["settled_at"] is not None and flags(db)["ZAA"]["settled_at"] is not None
    with db.transaction():  # a night that flagged nothing closes as soon as it is due
        empty = night(night=D, result_day=date(2026, 12, 9), close_at=et(D, 16, 0), cutoff=et(D, 16, 36), flagged=0)
        assert store.store_build(db, empty, []) == 0
        assert store.close_night(db, D) is True
        assert store.close_night(db, D) is False  # marked once
    assert all(n["settled_at"] is not None for n in nights(db))
