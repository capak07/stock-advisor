"""The After-hours forecast against a real database: the store (migrations 0028, 0029), then the job: built once from
4:11 PM, a missed night named once, nothing on an early close, the evening settled from 8:30 PM, a late settle, the
20-night check and the skip before 0028.

Made-up stocks on Monday 2026-12-07 (T) and the nights around it.
"""

import contextlib
import json
import math
from datetime import UTC, date, datetime, timedelta

import psycopg
import pytest

from advisor.extended import afterhours, afterhours_high, afterhours_model
from advisor.extended import afterhours_store as store
from advisor.extended.afterhours_model import VERSION
from advisor.extended.forecast_rule import DailyRow
from advisor.extended.scan import Scan
from advisor.models import ET, Market
from advisor.schedule import sessions_between
from advisor.store import repo
from fakes import info

FRI = date(2026, 12, 4)
T = date(2026, 12, 7)  # Monday
T1 = date(2026, 12, 8)
WED, BLACK_FRI = date(2026, 11, 25), date(2026, 11, 27)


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
            "dollar_multiple": 1.8, "likely_high": 0.049, **over}


def ids(db, day: date = T) -> dict[str, int]:
    return {r["symbol"]: r["id"] for r in db.execute(
        "select id, symbol from afterhours_forecast where day = %s", (day,)).fetchall()}


def nights(db) -> list[dict]:
    return db.execute("select * from afterhours_forecast_days order by day").fetchall()


def count_rows(db) -> int:
    return db.execute("select count(*) as n from afterhours_forecast").fetchone()["n"]


NO_CHECK = {"nights": 0, "complete": 0, "model": 0, "movers": 0}

EARLIER = "m410-2026-12-09"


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
    assert store.check_counts(db, VERSION) == NO_CHECK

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


def test_a_rows_likely_high_is_stored_and_the_settle_never_changes_it(db):
    rows = [row("AAA", 1), row("BBB", 2, likely_high=None), row("CCC", 3, likely_high=-0.012)]
    assert store.insert_night(db, night(), rows) == 3
    got = ids(db)
    store.settle_row(db, got["AAA"], end_price=1.62, end_change=0.08, high_change=0.2, spiked=True, status="settled")
    with pytest.raises(ValueError, match="likely_high"):
        store.settle_row(db, got["BBB"], likely_high=0.3, status="settled")
    stored = stocks(db)
    assert float(stored["AAA"]["likely_high"]) == pytest.approx(0.049) and stored["AAA"]["status"] == "settled"
    assert stored["BBB"]["likely_high"] is None and stored["BBB"]["status"] == "open"
    assert float(stored["CCC"]["likely_high"]) == pytest.approx(-0.012)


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
    assert store.check_counts(db, VERSION) == {"nights": 20, "complete": 18, "model": 28, "movers": 10}

    assert store.close_night(db, days[7]) is True  # no rows: settled at once
    assert store.check_counts(db, VERSION)["complete"] == 19
    store.settle_row(db, ids(db, days[5])["AAA"], spiked=True, status="settled")
    assert store.check_counts(db, VERSION) == {"nights": 20, "complete": 20, "model": 29, "movers": 10}
    assert store.check_counts(db, VERSION, nights=21) == {"nights": 21, "complete": 21, "model": 31, "movers": 11}


def test_the_check_counts_only_the_nights_of_the_given_model(db):
    for day in (date(2026, 12, 9), date(2026, 12, 10)):  # the earlier model: a spike in both top 10s each night
        store.insert_night(db, night(day, model_version=EARLIER), [row("OLD", 1, 1, day=day)])
        store.settle_row(db, ids(db, day)["OLD"], spiked=True, status="settled")
    new = date(2026, 12, 11)
    store.insert_night(db, night(new), [row("NEW", 1, day=new), row("OPEN", 2, day=new)])
    store.settle_row(db, ids(db, new)["NEW"], spiked=True, status="settled")
    assert store.check_counts(db, VERSION) == {"nights": 1, "complete": 0, "model": 1, "movers": 0}
    assert store.check_counts(db, EARLIER) == {"nights": 2, "complete": 2, "model": 2, "movers": 2}
    assert store.check_counts(db, "no-such-model") == NO_CHECK


# --- the job ---


def spark(close: float, bars: list[tuple[date, int, int, float | None]], *, base_day: date = T) -> dict:
    """One symbol's spark response whose close is on `base_day`; bars are (day, hh, mm, close)."""
    return {
        "meta": {"regularMarketPrice": close, "regularMarketTime": int(et(base_day, 16, 0).timestamp()),
                 "previousClose": close, "regularMarketVolume": 1_000_000, "shortName": "Synthetic"},
        "timestamp": [int(et(d, hh, mm).timestamp()) for d, hh, mm, _ in bars],
        "indicators": {"quote": [{"close": [c for *_, c in bars]}]},
    }


def session(close: float, after: tuple[tuple[int, int, float], ...] = ()) -> list[tuple[date, int, int, float]]:
    """T's regular bars at `close` (9:30 AM, 3:00, 3:25 and 3:55 PM), then after-hours bars (hh, mm, close)."""
    return [(T, 9, 30, close), (T, 15, 0, close), (T, 15, 25, close), (T, 15, 55, close),
            *((T, hh, mm, c) for hh, mm, c in after)]


BUILD = {
    "AAA": spark(1.0, session(1.0, ((16, 0, 1.0), (16, 5, 1.0), (16, 10, 5.0)))),  # P0 1.0 by 4:10 (4:10 not read)
    "BBB": spark(2.0, session(2.0)),  # no after-hours trade by 4:10: P0 is T's close
    "CCC": spark(3.0, session(3.0, ((16, 0, 3.3),))),  # P0 3.3 at 4:05
    "DDD": spark(25.0, session(25.0)),  # above the band: no daily bars asked
    "EEE": spark(5.0, session(5.0), base_day=FRI),  # Yahoo's close is Friday's: not answered
    "FFF": spark(4.0, [(T, 15, 30, 4.0), (T, 15, 55, 4.0)]),  # no regular trade by the 3:25 PM bar
}
PREV_CLOSE = {"AAA": 0.8, "BBB": 2.0, "CCC": 2.5, "DDD": 25.0, "EEE": 5.0, "FFF": 4.0}  # T-1's: AAA +25%, CCC +20%

# T's evening from 4:10 PM: AAA closes 1.12 and 1.15 x P0 in three bars; BBB +5% at most; CCC only before 4:10
SETTLE = {
    "AAA": spark(1.08, [(T, 16, 5, 1.0), (T, 16, 10, 1.12), (T, 16, 15, 1.0), (T, 16, 20, 1.15), (T, 19, 55, 1.08)]),
    "BBB": spark(2.0, [(T, 16, 30, 2.1), (T, 19, 55, 2.0)]),
    "CCC": spark(3.4, [(T, 16, 0, 3.3), (T, 16, 5, 3.4)]),
}

SESSIONS = sessions_between(date(2026, 8, 20), date(2026, 12, 15))


class Calls:
    """Fakes for the job's three fetches and its sleep; each records what it was asked."""

    def __init__(self) -> None:
        self.build_answers = BUILD
        self.settle_answers: dict = {}
        self.rows = {s: [DailyRow(d, close, 2_000_000 / close) for d in SESSIONS if d <= T]
                     for s, close in PREV_CLOSE.items()}
        self.scans: list[list[str]] = []
        self.sparks: list[tuple[list[str], str]] = []
        self.daily: list[tuple[list[str], date, date]] = []
        self.sleeps: list[float] = []

    def scanner(self, symbols):
        self.scans.append(list(symbols))
        return Scan({s: r for s, r in self.build_answers.items() if s in symbols})

    def spark(self, symbols, reach):
        self.sparks.append((list(symbols), reach))
        return Scan({s: r for s, r in self.settle_answers.items() if s in symbols})

    def fetch(self, symbols, start, end):
        self.daily.append((list(symbols), start, end))
        return {s: [r for r in self.rows[s] if start <= r.day <= end] for s in symbols if s in self.rows}

    def asked(self) -> int:
        return len(self.scans) + len(self.sparks) + len(self.daily)


RUN_JOB = afterhours.run_job  # main's runs patch afterhours.run_job; the other runs call it directly


def run(db, now: datetime, calls: Calls) -> dict:
    """The job at `now` with the fakes; the clock stands still."""
    return RUN_JOB(db, now.astimezone(UTC), scanner=calls.scanner, spark=calls.spark, daily=calls.fetch,
                   now=lambda: now.astimezone(UTC), sleep=calls.sleeps.append, clock=lambda: 50.0)


def run_main(db, now: datetime, calls: Calls, monkeypatch, capsys) -> tuple[int, dict]:
    """main at `now` on the test database with the fakes: its exit code and its one JSON line."""
    monkeypatch.setattr(afterhours, "connect", lambda url: contextlib.nullcontext(db))
    # main also gives the run its fill (Alpaca's daily bars, None here without keys): the fakes' Yahoo has every bar
    monkeypatch.setattr(afterhours, "run_job", lambda conn, now_utc, **more: run(conn, now, calls))
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    code = afterhours.main()
    out = capsys.readouterr().out
    assert len(out.splitlines()) == 1
    return code, json.loads(out)


def universe(db, symbols=BUILD) -> None:
    repo.upsert_symbols(db, Market.US, [info(s) for s in symbols])


def stocks(db) -> dict[str, dict]:
    return {r["symbol"]: r for r in db.execute("select * from afterhours_forecast order by day, symbol").fetchall()}


NOTHING = {"settled": 0, "no_trade": 0, "void": 0, "no_price": 0, "open": 0, "nights_settled": 0}
IDLE = {**NOTHING, "skipped": "nothing due", "seconds": 0.0}


def test_the_night_is_built_once_at_4_11_and_never_rebuilt(db, monkeypatch):
    # the synthetic stocks lie outside the likely high's tested range: widen it so a number is stored and read back
    monkeypatch.setattr(afterhours_high, "MARGIN", math.inf)
    universe(db)
    store.mark_missed(db, FRI, et(FRI, 16, 10), VERSION)  # Friday's night is stored
    calls = Calls()

    got = run(db, et(T, 16, 11), calls)
    assert got == {**NOTHING, "universe": 6, "answered": 5, "asked_daily": 3, "daily_on_prev": 3, "in_band": 3,
                   "dropped": {}, "scored": 3, "sameday": 0, "no_day_volume": 0, "partial": False,
                   "built": "2026-12-07", "listed": 3, "seconds": 0.0}
    assert calls.scans == [["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"]] and calls.sleeps == []
    assert calls.daily == [(["AAA", "BBB", "CCC"], date(2026, 8, 29), T)] and calls.sparks == []
    night = nights(db)[1]
    assert {k: night[k] for k in ("day", "cutoff", "universe", "answered", "in_band", "scored", "partial", "missed",
                                  "model_version", "settled_at")} == {
        "day": T, "cutoff": et(T, 16, 10), "universe": 6, "answered": 5, "in_band": 3, "scored": 3,
        "partial": False, "missed": False, "model_version": VERSION, "settled_at": None}
    stored = stocks(db)
    assert set(stored) == {"AAA", "BBB", "CCC"}
    assert sorted(r["chance_rank"] for r in stored.values()) == [1, 2, 3]
    assert {s: r["move_rank"] for s, r in stored.items()} == {"AAA": 1, "CCC": 2, "BBB": 3}
    aaa, bbb, ccc = stored["AAA"], stored["BBB"], stored["CCC"]
    assert (float(aaa["p0"]), aaa["p0_at"], float(aaa["ah_move"]), float(aaa["t_close"])) == (
        1.0, et(T, 16, 10), 0.0, 1.0)
    assert (float(bbb["p0"]), bbb["p0_at"], bbb["ah_move"]) == (2.0, et(T, 16, 0), None)
    assert (float(ccc["p0"]), ccc["p0_at"], float(ccc["ah_move"])) == (3.3, et(T, 16, 5), pytest.approx(0.1))
    assert (aaa["name"], aaa["status"], aaa["spiked"]) == ("Synthetic", "open", None)
    assert float(aaa["day_change"]) == pytest.approx(0.25) and float(aaa["dollar_volume"]) == pytest.approx(2e6)
    for r in stored.values():  # the calibration's lowest step is 0
        assert 0 < float(r["raw_chance"]) < 1
        assert float(r["chance"]) == pytest.approx(afterhours_model.calibrated(float(r["raw_chance"])))
        assert r["likely_high"] is not None and float(r["likely_high"]) > -1

    # 4:25 PM: stored, so nothing is due, nothing is asked and no night is named missed
    assert run(db, et(T, 16, 25), calls) == IDLE
    assert len(calls.scans) == 1 and len(stocks(db)) == 3 and len(nights(db)) == 2


def test_outside_the_window_nothing_is_built_and_a_missed_night_is_named_once(db, monkeypatch, capsys):
    universe(db)
    store.mark_missed(db, FRI, et(FRI, 16, 10), VERSION)  # Friday's night is stored
    calls = Calls()

    # 3:10 PM (the winter dispatch in summer's offset): not due, and today's night is not missed yet
    assert run(db, et(T, 15, 10), calls) == IDLE
    assert [n["day"] for n in nights(db)] == [FRI] and calls.asked() == 0

    # 5:10 PM with T not stored: named missed, exit 0
    code, got = run_main(db, et(T, 17, 10), calls, monkeypatch, capsys)
    assert (code, got) == (0, {**IDLE, "missed": "2026-12-07"})
    assert run(db, et(T, 17, 25), calls) == IDLE  # named once
    marker = nights(db)[1]
    assert (marker["day"], marker["missed"], marker["cutoff"], marker["settled_at"]) == (
        T, True, et(T, 16, 10), None)
    assert count_rows(db) == 0 and calls.asked() == 0

    # with T stored, the 5:10 PM run writes nothing
    db.execute("delete from afterhours_forecast_days where day = %s", (T,))
    assert run(db, et(T, 16, 11), calls)["built"] == "2026-12-07"
    before = (nights(db), stocks(db))
    assert run(db, et(T, 17, 10), calls) == IDLE
    assert (nights(db), stocks(db)) == before and len(calls.scans) == 1


def test_no_night_and_no_marker_on_an_early_close_day(db):
    universe(db)
    store.mark_missed(db, WED, et(WED, 16, 10), VERSION)  # Wednesday's night is stored
    calls = Calls()
    for hh in (13, 16, 17):
        assert run(db, et(BLACK_FRI, hh, 10), calls) == IDLE
    assert [n["day"] for n in nights(db)] == [WED] and count_rows(db) == 0 and calls.asked() == 0


def test_the_evening_settles_from_8_30_pm(db):
    universe(db)
    store.mark_missed(db, FRI, et(FRI, 16, 10), VERSION)
    calls = Calls()
    assert run(db, et(T, 16, 11), calls)["built"] == "2026-12-07"
    likely_highs = {s: r["likely_high"] for s, r in stocks(db).items()}
    calls.settle_answers = SETTLE

    assert run(db, et(T, 20, 29), calls) == IDLE  # after hours is not over
    assert calls.sparks == []

    got = run(db, et(T, 20, 30), calls)
    assert got == {**IDLE, "settled": 2, "no_trade": 1, "nights_settled": 1}
    assert calls.sparks == [(["AAA", "BBB", "CCC"], "2d")] and len(calls.daily) == 1  # the build's: no split check
    stored = stocks(db)
    aaa, bbb, ccc = stored["AAA"], stored["BBB"], stored["CCC"]
    assert (aaa["status"], aaa["spiked"], float(aaa["end_price"])) == ("settled", True, 1.08)
    assert float(aaa["end_change"]) == pytest.approx(0.08) and float(aaa["high_change"]) == pytest.approx(0.15)
    assert (bbb["status"], bbb["spiked"], float(bbb["end_change"])) == ("settled", False, pytest.approx(0.0))
    assert float(bbb["high_change"]) == pytest.approx(0.05)
    assert (ccc["status"], ccc["spiked"], ccc["end_price"]) == ("no_trade", False, None)
    assert nights(db)[1]["settled_at"] is not None
    assert {s: r["likely_high"] for s, r in stored.items()} == likely_highs  # the settle never changes it


def test_a_late_settle_voids_a_split_and_gives_up_after_5_sessions(db):
    store.insert_night(db, night(), [row("AAA", 1, p0=1.0), row("BBB", 2, p0=2.0)])
    calls = Calls()
    calls.rows["AAA"] = [DailyRow(T, 1.0, 1e6), DailyRow(T1, 10.0, 1e5, 0.1)]  # a 1-for-10 dated T+1
    calls.settle_answers = {
        "AAA": spark(10.0, [(T, 16, 10, 12.0), (T, 16, 15, 12.0), (T1, 9, 30, 10.0)], base_day=T1),
        "BBB": spark(2.0, [(T1, 16, 10, 2.5)], base_day=T1),  # no longer holds T's bars
    }

    got = run(db, et(T1, 21, 0), calls)
    assert {k: got[k] for k in NOTHING} == {**NOTHING, "void": 1, "open": 1}
    assert calls.sparks == [(["AAA", "BBB"], "3d")]
    assert calls.daily == [(["AAA"], date(2026, 11, 27), T1)]  # only the late rows that reach T
    stored = stocks(db)
    assert (stored["AAA"]["status"], stored["AAA"]["spiked"]) == ("void", None)
    assert stored["BBB"]["status"] == "open"

    fifth = date(2026, 12, 14)  # the 5th session after T
    got = run(db, et(fifth, 12, 0), calls)
    assert (got["open"], got["no_price"]) == (1, 0)
    got = run(db, et(fifth, 20, 30), calls)
    assert (got["open"], got["no_price"], got["nights_settled"]) == (0, 1, 1)
    assert stocks(db)["BBB"]["status"] == "no_price" and nights(db)[0]["settled_at"] is not None


def test_the_20_night_check_is_stated_once(db):
    universe(db)
    before_t = [d for d in SESSIONS if d < T][-19:]  # 19 complete nights, Friday the last
    for day in [d for d in SESSIONS if d < before_t[0]][-2:]:  # 2 complete nights of the earlier model: no place
        db.execute("insert into afterhours_forecast_days (day, cutoff, model_version, settled_at)"
                   " values (%s, %s, %s, now())", (day, et(day, 16, 10), EARLIER))
        db.execute(
            "insert into afterhours_forecast (day, symbol, chance_rank, move_rank, chance, raw_chance, p0, p0_at,"
            " t_close, dollar_volume, spiked, status) values"
            " (%(d)s, 'XXX', 1, null, 0.3, 0.3, 1, %(at)s, 1, 1000000, true, 'settled')",
            {"d": day, "at": et(day, 16, 10)})
    for day in before_t:
        db.execute("insert into afterhours_forecast_days (day, cutoff, model_version, settled_at)"
                   " values (%s, %s, %s, now())", (day, et(day, 16, 10), VERSION))
        db.execute(
            "insert into afterhours_forecast (day, symbol, chance_rank, move_rank, chance, raw_chance, p0, p0_at,"
            " t_close, dollar_volume, spiked, status) values"
            " (%(d)s, 'XXX', 1, null, 0.3, 0.3, 1, %(at)s, 1, 1000000, true, 'settled'),"
            " (%(d)s, 'YYY', null, 1, 0.1, 0.1, 1, %(at)s, 1, 1000000, true, 'settled')",
            {"d": day, "at": et(day, 16, 10)})
    calls = Calls()
    assert "check_20" not in run(db, et(T, 16, 11), calls)  # the 20th night, built: not complete yet
    assert store.check_counts(db, VERSION) == {"nights": 20, "complete": 19, "model": 19, "movers": 19}

    calls.settle_answers = SETTLE
    got = run(db, et(T, 20, 30), calls)
    # AAA, in both top 10s, spiked: 20 and 20, a tie, which fails
    assert got["check_20"] == {"model": 20, "movers": 20, "passed": False}
    assert "check_20" not in run(db, et(T, 21, 10), calls)


def test_the_job_skips_while_migration_0028_is_missing(db, monkeypatch, capsys):
    universe(db)
    db.execute("drop table afterhours_forecast, afterhours_forecast_days")
    calls = Calls()
    assert run_main(db, et(T, 16, 11), calls, monkeypatch, capsys) == (0, {"skipped": afterhours.MISSING})
    assert calls.asked() == 0 and calls.sleeps == []
    with pytest.raises(psycopg.errors.UndefinedTable):
        run(db, et(T, 17, 10), calls)  # the missed-night check raises it first too
    assert calls.asked() == 0
