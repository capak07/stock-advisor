"""The Pre & after hours job against a real database: build, no rebuild, settle.

The after-hours scan answers from the real Yahoo answer of 2026-12-07 after hours (tests/fixtures/extended): at the
7:30 PM cutoff TWG is +22.9% and FGL +20.0% over Monday's close, the other eight are not matched (AAPL is out of the
band).
"""

import json
from datetime import UTC, date, datetime
from decimal import Decimal

import psycopg
import pytest

from advisor.extended import job
from advisor.extended.scan import Scan
from advisor.models import ET, DailyBar, Market
from advisor.store import repo
from fakes import info

J = date(2026, 12, 7)  # Monday
D = date(2026, 12, 8)
WED = date(2026, 12, 9)


def et(day: date, hh: int, mm: int) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, tzinfo=ET).astimezone(UTC)


class Calls:
    """Fakes for the job's three fetches; each records what it was asked."""

    def __init__(self, answers: dict, *, events: dict | None = None, bars: list[DailyBar] | None = None,
                 split_error: Exception | None = None) -> None:
        self.answers = answers
        self.events = events or {}
        self.bars = bars or []
        self.split_error = split_error
        self.scans: list[list[str]] = []
        self.splits: list[list[str]] = []
        self.fetches: list[list[str]] = []

    def scanner(self, symbols):
        self.scans.append(list(symbols))
        return Scan({s: resp for s, resp in self.answers.items() if s in symbols})

    def split_fetch(self, symbols):
        self.splits.append(list(symbols))
        if self.split_error is not None:
            raise self.split_error
        return {s: self.events.get(s, []) for s in symbols}

    def fetch_bars(self, symbols, now_utc):
        self.fetches.append(list(symbols))
        return [b for b in self.bars if b.symbol in symbols]


def run(db, now: datetime, calls: Calls, scan_ends: datetime | None = None) -> dict:
    """The job at `now` with the fakes; the scan ends at `scan_ends` (default `now`) and the clock stands still."""
    ends = scan_ends or now
    return job.run_job(db, now, scanner=calls.scanner, fetch_bars=calls.fetch_bars, splits=calls.split_fetch,
                       now=lambda: ends, clock=lambda: 50.0)


@pytest.fixture
def post_answers(fixtures_dir) -> dict:
    answer = json.loads((fixtures_dir / "extended" / "spark-1d-post-2026-12-07.json").read_text(encoding="utf-8"))
    return {item["symbol"]: item["response"][0] for item in answer["spark"]["result"]}


def universe(db, symbols) -> None:
    repo.upsert_symbols(db, Market.US, [info(s) for s in symbols])


def days(db) -> list[dict]:
    return db.execute("select * from extended_days order by session_day, session").fetchall()


def rows(db) -> list[dict]:
    return db.execute("select * from extended_watch order by session_day, session, rank").fetchall()


def bar(symbol: str, day: date, high: float, close: float, volume: float = 2_000_000.0) -> DailyBar:
    return DailyBar(symbol=symbol, day=day, open=close, high=high, low=min(close, high) * 0.9, close=close,
                    volume=volume, source="yfinance")


def test_the_after_hours_list_is_built_once_and_settled_on_the_next_session(db, post_answers):
    universe(db, post_answers)
    calls = Calls(post_answers)

    # 7:35 PM on Monday: Monday's after-hours list is due
    got = run(db, et(J, 19, 35), calls)
    assert got == {
        "settled": 0, "void": 0, "no_price": 0, "open": 0, "lists_settled": 0,
        "built": ["post 2026-12-07"], "universe": 10, "answered": 10, "partial": False,
        "in_band": {"post 2026-12-07": 9}, "matched": {"post 2026-12-07": 2},
        "dropped_split": {"post 2026-12-07": 0}, "listed": {"post 2026-12-07": 2}, "seconds": 0.0,
    }
    assert calls.splits == [["FGL", "TWG"]]
    [day] = days(db)
    assert {k: day[k] for k in ("session_day", "session", "base_day", "result_day", "universe", "answered",
                                "in_band", "matched", "dropped_split", "partial", "settled_at")} == {
        "session_day": J, "session": "post", "base_day": J, "result_day": D, "universe": 10, "answered": 10,
        "in_band": 9, "matched": 2, "dropped_split": 0, "partial": False, "settled_at": None}
    assert day["cutoff"] == datetime(2026, 12, 7, 19, 30, tzinfo=ET)
    twg, fgl = rows(db)
    assert (twg["rank"], twg["symbol"], fgl["rank"], fgl["symbol"]) == (1, "TWG", 2, "FGL")
    assert twg["name"] == "Top Wealth Group Holding Limited"
    assert (twg["base_close"], twg["price"], twg["active"]) == (Decimal("2.23"), Decimal("2.7403"), 42)
    assert float(twg["move"]) == pytest.approx(2.7403 / 2.23 - 1)
    assert float(twg["base_change"]) == pytest.approx(2.23 / 1.7 - 1)
    assert float(twg["base_dollar"]) == pytest.approx(2.23 * 24858513)
    assert twg["price_at"] == datetime(2026, 12, 7, 19, 30, tzinfo=ET)
    assert twg["status"] == "open" and twg["r_high"] is None

    # 8:10 PM: nothing is due and nothing is asked; the list stays as stored
    again = run(db, et(J, 20, 10), calls)
    assert again == {"settled": 0, "void": 0, "no_price": 0, "open": 0, "lists_settled": 0, "built": [],
                     "skipped": "nothing due", "seconds": 0.0}
    assert len(calls.scans) == 1 and len(days(db)) == 1 and len(rows(db)) == 2

    # Tuesday 4:29 PM: the result session closed 29 minutes ago, so nothing settles yet
    assert run(db, et(D, 16, 29), calls)["settled"] == 0 and calls.fetches == []

    # 4:30 PM: TWG traded on Tuesday; FGL has no bar yet and waits
    calls.bars = [bar("TWG", J, 2.4, 2.23), bar("TWG", D, 3.6, 2.9), bar("FGL", J, 0.9, 0.883)]
    got = run(db, et(D, 16, 30), calls)
    assert {k: got[k] for k in ("settled", "void", "no_price", "open", "lists_settled")} == {
        "settled": 1, "void": 0, "no_price": 0, "open": 1, "lists_settled": 0}
    assert calls.fetches[-1] == ["FGL", "TWG"] and calls.splits[-1] == ["TWG"]
    twg, fgl = rows(db)
    assert twg["status"] == "settled" and fgl["status"] == "open"
    assert (twg["r_high"], twg["r_close"]) == (Decimal("3.6"), Decimal("2.9"))
    assert float(twg["high_change"]) == pytest.approx(3.6 / 2.7403 - 1)
    assert float(twg["close_change"]) == pytest.approx(2.9 / 2.7403 - 1)
    assert (twg["up30"], twg["up50"]) == (True, False)
    assert days(db)[0]["settled_at"] is None

    # Wednesday: FGL traded, but not on Tuesday: no price; the list is settled
    calls.bars = [bar("FGL", WED, 1.2, 1.1)]
    got = run(db, et(WED, 16, 45), calls)
    assert {k: got[k] for k in ("settled", "void", "no_price", "open", "lists_settled")} == {
        "settled": 0, "void": 0, "no_price": 1, "open": 0, "lists_settled": 1}
    assert [r["status"] for r in rows(db)] == ["settled", "no_price"]
    assert days(db)[0]["settled_at"] is not None


def test_a_split_after_j_drops_a_stock_from_the_list_and_voids_a_listed_one(db, post_answers):
    universe(db, post_answers)
    calls = Calls(post_answers, events={"TWG": [(D, 0.1)]})
    got = run(db, et(J, 19, 35), calls)
    assert (got["matched"], got["dropped_split"], got["listed"]) == (
        {"post 2026-12-07": 2}, {"post 2026-12-07": 1}, {"post 2026-12-07": 1})
    assert [(r["rank"], r["symbol"]) for r in rows(db)] == [(1, "FGL")]
    assert days(db)[0]["dropped_split"] == 1

    # a split Yahoo shows only after the listing voids the row at the settle
    calls.events = {"FGL": [(D, 0.2)]}
    calls.bars = [bar("FGL", D, 5.0, 4.8)]
    got = run(db, et(D, 17, 0), calls)
    assert (got["void"], got["lists_settled"]) == (1, 1)
    assert rows(db)[0]["status"] == "void" and rows(db)[0]["r_high"] is None


def test_a_failed_split_fetch_drops_nothing_at_the_build_and_waits_at_the_settle(db, post_answers):
    universe(db, post_answers)
    calls = Calls(post_answers, split_error=RuntimeError("Yahoo down"))
    got = run(db, et(J, 19, 35), calls)
    assert got["split_error"] == "RuntimeError: Yahoo down"
    assert got["listed"] == {"post 2026-12-07": 2}
    calls.bars = [bar("TWG", D, 3.6, 2.9), bar("FGL", D, 1.2, 1.1)]
    got = run(db, et(D, 17, 0), calls)
    assert (got["settled"], got["open"], got["settle_split_error"]) == (0, 2, "RuntimeError: Yahoo down")
    assert [r["status"] for r in rows(db)] == ["open", "open"]


def premarket(close: float, bars: list[tuple[date, int, int, float]], volume: float = 3_000_000.0) -> dict:
    """A spark response for a stock whose base is Monday's close: bars are (day, hh, mm, close)."""
    stamps = [int(datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp()) for d, hh, mm, _ in bars]
    return {
        "meta": {"regularMarketPrice": close, "previousClose": close, "regularMarketVolume": volume,
                 "regularMarketTime": int(datetime(2026, 12, 7, 16, 0, tzinfo=ET).timestamp()),
                 "shortName": "Synthetic"},
        "timestamp": stamps, "indicators": {"quote": [{"close": [c for *_, c in bars]}]},
    }


def test_both_lists_due_in_the_morning_come_from_one_scan(db):
    answers = {
        # moved after hours on Monday and again before Tuesday's open
        "BOTH": premarket(1.0, [(J, 16, 5, 1.2), (J, 16, 10, 1.3), (J, 17, 0, 1.4),
                                (D, 7, 0, 1.5), (D, 7, 30, 1.6), (D, 8, 0, 1.7)]),
        "PRE": premarket(2.0, [(D, 6, 0, 2.5), (D, 7, 0, 2.6), (D, 8, 5, 2.8), (D, 8, 15, 3.5)]),  # 8:15 forming
        "QUIET": premarket(3.0, [(J, 16, 5, 3.0), (D, 8, 0, 3.0)]),
    }
    universe(db, answers)
    calls = Calls(answers)
    got = run(db, et(D, 8, 17), calls)
    assert len(calls.scans) == 1
    assert got["built"] == ["post 2026-12-07", "pre 2026-12-08"]
    assert got["listed"] == {"post 2026-12-07": 1, "pre 2026-12-08": 2}
    stored = {(r["session"], r["symbol"]): r for r in rows(db)}
    assert set(stored) == {("post", "BOTH"), ("pre", "BOTH"), ("pre", "PRE")}
    assert float(stored["post", "BOTH"]["price"]) == 1.4
    assert stored["pre", "BOTH"]["rank"] == 1 and float(stored["pre", "BOTH"]["price"]) == 1.7
    assert float(stored["pre", "PRE"]["price"]) == 2.8  # the 8:15 bar is still forming at 8:17
    pre_day = next(d for d in days(db) if d["session"] == "pre")
    assert (pre_day["base_day"], pre_day["result_day"]) == (J, D)
    assert pre_day["cutoff"] == datetime(2026, 12, 8, 8, 17, tzinfo=ET)
    # 8:40, after the run workflow: both are stored, nothing is asked
    assert run(db, et(D, 8, 40), calls)["skipped"] == "nothing due" and len(calls.scans) == 1


def test_a_morning_scan_that_ends_at_the_open_writes_nothing_and_one_that_ends_before_it_stores(db):
    answers = {"PRE": premarket(2.0, [(D, 6, 0, 2.5), (D, 7, 0, 2.6), (D, 8, 5, 2.8)])}
    universe(db, answers)
    calls = Calls(answers)
    got = run(db, et(D, 9, 14), calls, scan_ends=et(D, 9, 30))
    assert got["failed"] == "the scan ran past the 9:30 open"
    assert got["built"] == [] and days(db) == [] and calls.splits == []
    got = run(db, et(D, 9, 14), calls, scan_ends=et(D, 9, 29))
    assert got["built"] == ["post 2026-12-07", "pre 2026-12-08"] and "failed" not in got
    assert [(r["session"], r["symbol"]) for r in rows(db)] == [("pre", "PRE")]


def test_a_scan_with_under_80_percent_answered_is_stored_as_partial(db, post_answers):
    universe(db, [*post_answers, *(f"NONE{k}" for k in range(5))])  # 10 of 15 answered
    got = run(db, et(J, 19, 35), Calls(post_answers))
    assert (got["universe"], got["answered"], got["partial"]) == (15, 10, True)
    assert days(db)[0]["partial"] is True


def test_a_scan_with_under_20_percent_answered_writes_nothing_and_fails(db, post_answers):
    universe(db, [*post_answers, *(f"NONE{k:02d}" for k in range(41))])  # 10 of 51 answered
    got = run(db, et(J, 19, 35), Calls(post_answers))
    assert got["failed"] == "Yahoo answered for only 10 of 51 stocks"
    assert got["built"] == [] and days(db) == []


def test_a_list_that_matched_nothing_is_stored_and_settled_once_due(db, post_answers):
    quiet = {s: post_answers[s] for s in ("AAPL", "STEM", "JEM")}
    universe(db, quiet)
    calls = Calls(quiet)
    got = run(db, et(J, 19, 35), calls)
    assert got["built"] == ["post 2026-12-07"] and got["listed"] == {"post 2026-12-07": 0}
    assert calls.splits == []  # nothing matched: nothing to check
    assert run(db, et(D, 16, 30), calls)["lists_settled"] == 1
    assert calls.fetches == []
    assert days(db)[0]["settled_at"] is not None


def test_without_the_tables_the_job_raises_undefined_table_before_any_fetch(db, post_answers):
    universe(db, post_answers)
    db.execute("drop table extended_watch, extended_days")
    calls = Calls(post_answers)
    with pytest.raises(psycopg.errors.UndefinedTable):
        run(db, et(J, 19, 35), calls)
    assert calls.scans == [] and calls.fetches == []
