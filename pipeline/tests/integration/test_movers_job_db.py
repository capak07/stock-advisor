"""The Pre-market movers job against a real database: a morning of builds, each stored once, then the settle."""

from datetime import UTC, date, datetime
from decimal import Decimal

import psycopg
import pytest

from advisor.extended.scan import Scan
from advisor.flags.alpaca import SipBar
from advisor.models import DailyBar, Market
from advisor.movers import job
from advisor.store import repo
from fakes import info
from movers_data import D, J, answer, builds, et, every5, movers


class Calls:
    """Fakes for the job's three fetches and its wall clock; each fetch records what it was asked.

    The clock reads `clock`. A scan moves it to `scan_ends` and a settle's bar fetch to `settle_ends`, when set, so a
    test can say how long either took.
    """

    def __init__(self, answers: dict, *, events: dict | None = None, bars: list[DailyBar] | None = None,
                 split_error: Exception | None = None) -> None:
        self.minute_bars: dict[str, list[SipBar]] = {}
        self.minute_error: Exception | None = None
        self.minute_asks: list[tuple] = []
        self.five_bars: dict[str, list[SipBar]] = {}
        self.five_asks: list[tuple] = []
        self.answers = answers
        self.events = events or {}
        self.bars = bars or []
        self.split_error = split_error
        self.scans: list[list[str]] = []
        self.splits: list[list[str]] = []
        self.fetches: list[list[str]] = []
        self.clock: datetime | None = None
        self.scan_ends: datetime | None = None
        self.settle_ends: datetime | None = None

    def wall(self) -> datetime:
        return self.clock

    def scanner(self, symbols):
        self.scans.append(list(symbols))
        if self.scan_ends is not None:
            self.clock = self.scan_ends
        return Scan({s: resp for s, resp in self.answers.items() if s in symbols})

    def split_fetch(self, symbols):
        self.splits.append(list(symbols))
        if self.split_error is not None:
            raise self.split_error
        return {s: self.events.get(s, []) for s in symbols}

    def sip_minutes(self, symbols, start, end):
        self.minute_asks.append((list(symbols), start, end))
        if self.minute_error is not None:
            raise self.minute_error
        return {s: self.minute_bars[s] for s in symbols if s in self.minute_bars}

    def sip_five(self, symbols, start, end):
        self.five_asks.append((list(symbols), start, end))
        return {s: self.five_bars[s] for s in symbols if s in self.five_bars}

    def fetch_bars(self, symbols, now_utc):
        self.fetches.append(list(symbols))
        if self.settle_ends is not None:
            self.clock = self.settle_ends
        return [b for b in self.bars if b.symbol in symbols]


def run(db, now: datetime, calls: Calls, scan_ends: datetime | None = None,
        settle_ends: datetime | None = None, news=None, minutes: bool = False, five: bool = False) -> dict:
    """The job started at `now` with the fakes; the clock reads `now` until the settle's fetch moves it to
    `settle_ends` or the scan moves it to `scan_ends` (each only when given), and the run's timer stands still."""
    calls.clock, calls.scan_ends, calls.settle_ends = now, scan_ends, settle_ends
    return job.run_job(db, now.astimezone(UTC), scanner=calls.scanner, fetch_bars=calls.fetch_bars,
                       splits=calls.split_fetch, now=calls.wall, clock=lambda: 50.0, news=news,
                       minutes=calls.sip_minutes if minutes else None, bars=calls.sip_five if five else None)


def universe(db, symbols) -> None:
    repo.upsert_symbols(db, Market.US, [info(s) for s in symbols])


def bar(symbol: str, day: date, high: float, close: float, volume: float = 2_000_000.0) -> DailyBar:
    return DailyBar(symbol=symbol, day=day, open=close, high=high, low=min(close, high) * 0.9, close=close,
                    volume=volume, source="yfinance")


ANSWERS = {
    # up 20% from 6:30, under +10% from 8:00, up 30% again from 8:30
    "ZUP": answer(2.00, [*every5((6, 30), (7, 55), 2.40), *every5((8, 0), (8, 25), 2.10),
                         *every5((8, 30), (8, 55), 2.60)], volume=3_000_000.0),
    # the spec's stock: one trade at 6:55, then every bar
    "ZCN": answer(0.3124, [(6, 55, 0.3733), (7, 0, 0.45), (7, 5, 0.52), (7, 10, 0.60), (7, 15, 0.66), (7, 20, 0.72),
                           (7, 25, 0.7751), *every5((7, 30), (8, 55), 0.80)], volume=201_000.0),
    "ZFLAT": answer(3.00, every5((6, 30), (8, 55), 3.00)),
    "ZBIG": answer(30.00, every5((6, 30), (8, 55), 40.00)),  # above the band
}
SETTLE_KEYS = ("settled", "void", "no_price", "open", "days_settled")


def test_a_morning_of_builds_keeps_each_first_appearance_and_settles_from_it(db):
    universe(db, ANSWERS)
    calls = Calls(ANSWERS)

    got = run(db, et(D, 7, 1), calls)  # the 7:00 list: ZCN has one traded bar and is not on it
    assert got == {"settled": 0, "void": 0, "no_price": 0, "open": 0, "days_settled": 0,
                   "built": "2026-12-08 07:00", "universe": 4, "answered": 4, "partial": False, "matched": 1,
                   "dropped_split": 0, "listed": 1, "first_time": 1, "seconds": 0.0}
    assert calls.splits == [["ZUP"]]

    again = run(db, et(D, 7, 4), calls)  # an extra start in the same slot
    assert (again["built"], again["skipped"]) == (None, "2026-12-08 07:00 is stored") and len(calls.scans) == 1

    run(db, et(D, 7, 44), calls)  # late in the 7:40 slot: built, with its real time
    # no start between 7:45 and 8:30: those lists are missed and never built
    run(db, et(D, 8, 31), calls)  # ZUP is under +10%: off the list
    got = run(db, et(D, 9, 1), calls)  # ... and back on it
    assert (got["built"], got["listed"], got["first_time"]) == ("2026-12-08 09:00", 2, 0)
    assert run(db, et(D, 9, 15), calls)["skipped"] == "nothing due" and len(calls.scans) == 4

    assert [(b["slot"], b["listed"], b["first_time"]) for b in builds(db)] == [
        ("07:00", 1, 1), ("07:40", 2, 1), ("08:30", 1, 0), ("09:00", 2, 0)]
    assert (builds(db)[1]["cutoff"], builds(db)[1]["base_day"]) == (et(D, 7, 44), J)
    zup, zcn = movers(db)["ZUP"], movers(db)["ZCN"]
    assert (zup["first_slot"], zup["first_rank"], zup["first_price"], zup["first_price_at"]) == (
        "07:00", 1, Decimal("2.4"), et(D, 7, 0))
    assert (zup["last_slot"], zup["last_rank"], zup["last_price"], zup["last_price_at"]) == (
        "09:00", 2, Decimal("2.6"), et(D, 9, 0))
    assert zup["slots"] == ["07:00", "07:40", "09:00"] and float(zup["base_dollar"]) == 6_000_000.0
    assert (zcn["first_slot"], zcn["first_rank"], zcn["first_price"], zcn["first_price_at"], zcn["last_active"]) == (
        "07:40", 1, Decimal("0.8"), et(D, 7, 40), 6)
    assert float(zcn["first_move"]) == pytest.approx(0.80 / 0.3124 - 1)
    assert zcn["slots"] == ["07:40", "08:30", "09:00"] and float(zcn["base_dollar"]) == pytest.approx(62_792.4)
    assert zcn["name"] == "Synthetic"

    # 4:29 PM: the close was 29 minutes ago; 4:35 PM: each stock is measured from its first-listed price
    assert run(db, et(D, 16, 29), calls)["settled"] == 0 and calls.fetches == []
    calls.bars = [bar("ZUP", D, 3.60, 2.50), bar("ZCN", D, 1.00, 0.70)]
    got = run(db, et(D, 16, 35), calls)
    assert {k: got[k] for k in SETTLE_KEYS} == {"settled": 2, "void": 0, "no_price": 0, "open": 0, "days_settled": 1}
    assert (got["built"], got["skipped"]) == (None, "nothing due")
    zup, zcn = movers(db)["ZUP"], movers(db)["ZCN"]
    assert (zup["status"], zup["up30"], zup["up50"]) == ("settled", True, True)  # 3.60 is 1.5 x 2.40, 1.38 x 2.60
    assert float(zup["high_change"]) == pytest.approx(0.5)
    assert float(zup["close_change"]) == pytest.approx(2.5 / 2.4 - 1)
    assert (zcn["up30"], zcn["up50"]) == (False, False) and float(zcn["close_change"]) == pytest.approx(-0.125)
    assert all(b["settled_at"] is not None for b in builds(db))


def test_a_morning_run_settles_the_day_before_first_and_then_builds(db):
    universe(db, ["ZUP"])
    calls = Calls({"ZUP": ANSWERS["ZUP"]})
    assert run(db, et(D, 7, 1), calls)["listed"] == 1  # Tuesday's list; no evening run follows
    nxt = date(2026, 12, 9)
    calls.answers = {"ZUP": answer(2.00, every5((6, 30), (6, 55), 2.40), day=nxt, base_day=D)}
    calls.bars = [bar("ZUP", D, 3.00, 2.50)]
    got = run(db, et(nxt, 7, 1), calls)  # Wednesday 7:01 AM
    assert (got["settled"], got["days_settled"], got["built"]) == (1, 1, "2026-12-09 07:00")
    assert [(r["day"], r["status"]) for r in db.execute("select day, status from premarket_movers order by day")] == [
        (D, "settled"), (nxt, "open")]  # one row per stock per day


def test_the_cutoff_is_read_after_the_settle(db):
    universe(db, ["ZUP"])
    calls = Calls({"ZUP": ANSWERS["ZUP"]})
    run(db, et(D, 7, 1), calls)  # Tuesday's list: each Wednesday morning run settles it first (no bar yet: it waits)
    nxt = date(2026, 12, 9)
    calls.answers = {"ZUP": answer(2.00, every5((6, 30), (7, 40), 2.40), day=nxt, base_day=D)}
    # started at 7:28, the settle took until 7:33: the 7:30 list is built, as of 7:33
    got = run(db, et(nxt, 7, 28), calls, settle_ends=et(nxt, 7, 33))
    assert (got["open"], got["built"], len(calls.fetches)) == (1, "2026-12-09 07:30", 1)
    assert [(b["slot"], b["cutoff"]) for b in builds(db) if b["day"] == nxt] == [("07:30", et(nxt, 7, 33))]
    zup = db.execute("select last_price_at from premarket_movers where day = %s", (nxt,)).fetchone()
    assert zup["last_price_at"] == et(nxt, 7, 30)  # the 7:25 bar, complete at 7:30
    # started at 9:13, the settle took until 9:15: nothing starts from 9:15
    got = run(db, et(nxt, 9, 13), calls, settle_ends=et(nxt, 9, 15))
    assert (got["built"], got["skipped"], len(calls.fetches)) == (None, "nothing due", 2) and len(calls.scans) == 2


WED, BLACK_FRI, MON = date(2026, 11, 25), date(2026, 11, 27), date(2026, 11, 30)


def test_each_settle_status_and_a_one_pm_close(db):
    answers = {s: answer(2.00, every5((7, 30), (7, 55), 2.40), day=BLACK_FRI, base_day=WED)
               for s in ("ZOK", "ZSPLIT", "ZGONE", "ZWAIT")}
    universe(db, answers)
    calls = Calls(answers)
    assert run(db, et(BLACK_FRI, 8, 1), calls)["listed"] == 4 and builds(db)[0]["base_day"] == WED
    # the split shows in Yahoo's events only after the listing
    calls.events = {"ZSPLIT": [(BLACK_FRI, 0.1)]}
    calls.bars = [bar("ZOK", BLACK_FRI, 2.88, 2.30), bar("ZSPLIT", BLACK_FRI, 30.0, 28.0)]
    assert run(db, et(BLACK_FRI, 13, 29), calls)["open"] == 0 and calls.fetches == []  # 29 minutes after the close
    got = run(db, et(BLACK_FRI, 13, 30), calls)
    assert {k: got[k] for k in SETTLE_KEYS} == {"settled": 1, "void": 1, "no_price": 0, "open": 2, "days_settled": 0}
    zok, zsplit = movers(db)["ZOK"], movers(db)["ZSPLIT"]
    assert (zok["status"], zok["up30"]) == ("settled", False) and float(zok["high_change"]) == pytest.approx(0.2)
    assert (zsplit["status"], zsplit["r_high"]) == ("void", None)
    # Monday: ZGONE traded, but not on Friday: no price. ZWAIT has no bar at all and waits
    calls.bars.append(bar("ZGONE", MON, 2.0, 1.9))
    got = run(db, et(MON, 16, 35), calls)
    assert (got["no_price"], got["open"], got["days_settled"]) == (1, 1, 0)
    # ... until five sessions have passed (Fri Dec 4): no price, and the morning is settled
    assert run(db, et(date(2026, 12, 3), 16, 35), calls)["open"] == 1
    got = run(db, et(date(2026, 12, 4), 16, 35), calls)
    assert (got["no_price"], got["open"], got["days_settled"]) == (1, 0, 1)
    assert [movers(db)[s]["status"] for s in ("ZGONE", "ZWAIT")] == ["no_price", "no_price"]


def test_too_few_answers_fail_the_build_and_a_later_start_in_the_slot_builds_it_as_partial(db):
    answers = {f"Z{k:02d}": answer(2.00, every5((6, 30), (6, 55), 2.40)) for k in range(10)}
    universe(db, [*answers, *(f"NONE{k:02d}" for k in range(41))])  # 10 of 51 answered
    got = run(db, et(D, 7, 1), Calls(answers))
    assert (got["built"], got["failed"]) == (None, "Yahoo answered for only 10 of 51 stocks") and builds(db) == []
    db.execute("delete from symbols where symbol between 'NONE05' and 'NONE40'")  # 10 of 15
    got = run(db, et(D, 7, 2), Calls(answers))  # nothing marks the failed attempt: the open slot is built as usual
    assert (got["built"], got["universe"], got["answered"], got["partial"], got["listed"]) == (
        "2026-12-08 07:00", 15, 10, True, 10)
    assert builds(db)[0]["partial"] is True


def test_a_scan_that_runs_past_the_open_stores_nothing(db):
    # a trade in each of the six bars from 8:40 to 9:05, up 20%: matched at the 9:14 cutoff
    answers = {"ZUP": answer(2.00, every5((8, 40), (9, 5), 2.40))}
    universe(db, answers)
    calls = Calls(answers)
    got = run(db, et(D, 9, 14), calls, scan_ends=et(D, 9, 30))
    assert got["failed"] == "the scan ran past the 9:30 open" and builds(db) == [] and calls.splits == []
    got = run(db, et(D, 9, 14), calls, scan_ends=et(D, 9, 29))
    assert (got["built"], got["listed"], calls.splits) == ("2026-12-08 09:00", 1, [["ZUP"]])


def test_a_build_that_lists_nothing_is_stored_and_its_morning_settles_without_asking_yahoo(db):
    quiet = {s: ANSWERS[s] for s in ("ZFLAT", "ZBIG")}
    universe(db, quiet)
    calls = Calls(quiet)
    got = run(db, et(D, 7, 1), calls)
    assert (got["built"], got["matched"], got["listed"], got["first_time"]) == ("2026-12-08 07:00", 0, 0, 0)
    assert calls.splits == []  # nothing matched: nothing to check
    assert run(db, et(D, 16, 35), calls)["days_settled"] == 1 and calls.fetches == []
    assert builds(db)[0]["settled_at"] is not None


def test_a_failed_split_check_drops_nothing_at_the_build_and_waits_at_the_settle(db):
    universe(db, ANSWERS)
    calls = Calls(ANSWERS, split_error=RuntimeError("Yahoo down"))
    got = run(db, et(D, 7, 44), calls)
    assert (got["split_error"], got["listed"], got["dropped_split"]) == ("RuntimeError: Yahoo down", 2, 0)
    calls.bars = [bar("ZUP", D, 3.60, 2.50), bar("ZCN", D, 1.00, 0.70)]
    got = run(db, et(D, 16, 35), calls)
    assert (got["settled"], got["open"], got["settle_split_error"]) == (0, 2, "RuntimeError: Yahoo down")


def test_a_stock_without_yesterdays_volume_is_still_listed(db):
    answers = {"ZNOVOL": answer(2.00, every5((6, 30), (6, 55), 2.40), volume=None)}
    universe(db, answers)
    assert run(db, et(D, 7, 1), Calls(answers))["listed"] == 1
    assert movers(db)["ZNOVOL"]["base_dollar"] is None


def test_without_the_tables_the_job_raises_undefined_table_before_any_fetch(db):
    universe(db, ANSWERS)
    db.execute("drop table premarket_movers, premarket_mover_builds")
    calls = Calls(ANSWERS)
    with pytest.raises(psycopg.errors.UndefinedTable):
        run(db, et(D, 7, 1), calls)
    assert calls.scans == [] and calls.fetches == []


def test_the_five_minute_builds_and_each_stocks_newest_headline_kept_across_builds(db):
    universe(db, ["ZUP"])
    calls = Calls({"ZUP": ANSWERS["ZUP"]})
    asked, answer_now = [], {}

    def news(symbol, since, until):
        asked.append((symbol, since, until))
        got = answer_now["ZUP"]
        if isinstance(got, Exception):
            raise got
        return got

    def headline(title, at):
        return {"title": title, "url": "https://finance.yahoo.com/news/z.html", "published_at": at.isoformat(),
                "outlet": "Yahoo Finance"}

    def stored():
        z = movers(db)["ZUP"]
        return z["news_title"], z["news_at"], z["news_checked_at"]

    answer_now["ZUP"] = headline("Zup signs a deal", et(D, 6, 50))
    got = run(db, et(D, 7, 1), calls, news=news)
    assert got["news"] == {"checked": 1, "headlines": 1, "unchecked": 0}
    assert asked == [("ZUP", et(J, 16, 0), et(D, 7, 1))]  # since the base day's close, until the check
    assert stored() == ("Zup signs a deal", et(D, 6, 50), et(D, 7, 1))
    assert movers(db)["ZUP"]["news_url"] == "https://finance.yahoo.com/news/z.html"

    answer_now["ZUP"] = None  # the feed no longer shows it: the stored headline stays, the check time moves
    run(db, et(D, 7, 31), calls, news=news)
    assert stored() == ("Zup signs a deal", et(D, 6, 50), et(D, 7, 31))

    answer_now["ZUP"] = OSError("feed down")  # not checked: nothing changes
    assert run(db, et(D, 8, 1), calls, news=news)["news"] == {"checked": 0, "headlines": 0, "unchecked": 1}
    assert stored() == ("Zup signs a deal", et(D, 6, 50), et(D, 7, 31))

    run(db, et(D, 8, 31), calls, news=news)  # ZUP is under +10%: off the list, not checked
    got = run(db, et(D, 8, 36), calls, news=news)  # one bar back over +10%, of the last three: still off
    assert (got["built"], got["listed"], "news" in got) == ("2026-12-08 08:35", 0, False)
    answer_now["ZUP"] = headline("Zup jumps on the deal", et(D, 8, 33))  # a newer one replaces it
    got = run(db, et(D, 8, 41), calls, news=news)
    assert (got["built"], got["listed"]) == ("2026-12-08 08:40", 1)
    assert stored() == ("Zup jumps on the deal", et(D, 8, 33), et(D, 8, 41))
    assert [b["slot"] for b in builds(db)] == ["07:00", "07:30", "08:00", "08:30", "08:35", "08:40"]


def test_a_stock_never_checked_has_no_news(db):
    universe(db, ["ZUP"])
    run(db, et(D, 7, 1), Calls({"ZUP": ANSWERS["ZUP"]}))
    z = movers(db)["ZUP"]
    assert (z["news_title"], z["news_url"], z["news_at"], z["news_checked_at"]) == (None, None, None, None)


# --- the high from the listing (owner 2026-12-23) ---


def minute(hh: int, mm: int, high: float, close: float) -> SipBar:
    return SipBar(start=et(D, hh, mm), high=high, close=close, volume=1000.0)


def listed_morning(db, calls: Calls) -> None:
    """Tuesday's 7:00 list (ZUP at 2.40) and 7:40 list (ZCN at 0.80 first), each shown 30 seconds after its cutoff."""
    universe(db, ANSWERS)
    run(db, et(D, 7, 1), calls)
    run(db, et(D, 7, 44), calls)
    db.execute("update premarket_mover_builds set created_at = cutoff + interval '30 seconds'")


def test_the_settle_adds_the_high_from_the_listing_and_counts_up30_and_up50_on_it(db):
    calls = Calls(ANSWERS)
    listed_morning(db, calls)
    calls.bars = [bar("ZUP", D, 2.80, 2.50), bar("ZCN", D, 1.00, 0.70)]  # regular highs: ZUP +17%, ZCN +25%
    calls.minute_bars = {
        # listed 7:01:30: the 7:01 bar is before the listing; the pre-market high at 8:05 counts; 4:00 PM is after
        "ZUP": [minute(7, 1, 9.00, 2.40), minute(8, 5, 3.70, 3.50), minute(10, 0, 2.80, 2.60), minute(16, 0, 5.0, 5.0)],
        "ZCN": [minute(7, 30, 2.00, 1.90), minute(7, 46, 1.10, 1.00), minute(9, 45, 1.00, 0.90)],  # listed 7:44:30
    }
    got = run(db, et(D, 16, 35), calls, minutes=True)
    assert (got["settled"], got["open"], got.get("settle_minutes_error")) == (2, 0, None)
    assert calls.minute_asks == [(["ZCN", "ZUP"], et(D, 7, 1, 30), et(D, 16, 0))]
    zup, zcn = movers(db)["ZUP"], movers(db)["ZCN"]
    assert (zup["listed_high"], zup["listed_high_at"]) == (Decimal("3.7"), et(D, 8, 6))
    assert float(zup["listed_high_change"]) == pytest.approx(3.70 / 2.40 - 1)
    assert (zup["up30"], zup["up50"]) == (True, True)  # 1.54x from the listing; the regular high alone is 1.17x
    assert float(zup["high_change"]) == pytest.approx(2.80 / 2.40 - 1) and float(zup["r_high"]) == 2.80
    assert (zcn["listed_high"], zcn["listed_high_at"]) == (Decimal("1.1"), et(D, 7, 47))
    assert (zcn["up30"], zcn["up50"]) == (True, False)  # 1.375x


def test_a_failed_minute_fetch_waits_and_a_stock_without_minute_bars_keeps_the_regular_high(db):
    calls = Calls(ANSWERS)
    listed_morning(db, calls)
    calls.bars = [bar("ZUP", D, 3.60, 2.50), bar("ZCN", D, 1.00, 0.70)]
    calls.minute_error = RuntimeError("alpaca down")
    got = run(db, et(D, 16, 35), calls, minutes=True)
    assert (got["settled"], got["open"], got["days_settled"]) == (0, 2, 0)
    assert got["settle_minutes_error"] == "RuntimeError: alpaca down"
    calls.minute_error = None
    calls.minute_bars = {"ZCN": [minute(8, 0, 0.90, 0.85)]}  # nothing for ZUP
    got = run(db, et(D, 16, 40), calls, minutes=True)
    assert (got["settled"], got["open"], got["days_settled"]) == (2, 0, 1)
    zup, zcn = movers(db)["ZUP"], movers(db)["ZCN"]
    assert (zup["listed_high"], zup["listed_high_at"], zup["up50"]) == (None, None, True)  # the regular 3.60 is 1.5x
    assert (zup["pre_high"], zup["pre_high_at"], zup["pre_high_change"]) == (None, None, None)
    assert (zcn["listed_high"], zcn["up30"]) == (Decimal("0.9"), False)


def test_the_settle_adds_the_high_from_the_listing_to_the_open(db):
    calls = Calls(ANSWERS)
    listed_morning(db, calls)
    calls.bars = [bar("ZUP", D, 3.70, 2.50), bar("ZCN", D, 1.00, 0.70)]
    calls.minute_bars = {
        # listed 7:01:30: 3.10 at 8:05 is the high before the open; the 9:30 bar and the day's 3.70 at 10:00 are after
        "ZUP": [minute(7, 1, 9.00, 2.40), minute(8, 5, 3.10, 3.00), minute(9, 30, 3.40, 3.30), minute(10, 0, 3.70, 3.50)],
        "ZCN": [minute(9, 45, 1.00, 0.90)],  # listed 7:44:30 at 0.80: no trade before the open
    }
    assert run(db, et(D, 16, 35), calls, minutes=True)["settled"] == 2
    zup, zcn = movers(db)["ZUP"], movers(db)["ZCN"]
    assert (zup["pre_high"], zup["pre_high_at"]) == (Decimal("3.1"), et(D, 8, 6))
    assert float(zup["pre_high_change"]) == pytest.approx(3.10 / 2.40 - 1)
    assert (zup["listed_high"], zup["listed_high_at"]) == (Decimal("3.7"), et(D, 10, 1))
    assert (zup["up30"], zup["up50"]) == (True, True)  # still counted on the high from the listing to the close
    assert (zcn["pre_high"], zcn["pre_high_at"], float(zcn["pre_high_change"])) == (Decimal("0.8"), None, 0.0)


def test_without_a_minute_fetch_the_settle_is_unchanged(db):
    calls = Calls(ANSWERS)
    listed_morning(db, calls)
    calls.bars = [bar("ZUP", D, 3.60, 2.50), bar("ZCN", D, 1.00, 0.70)]
    assert run(db, et(D, 16, 35), calls)["settled"] == 2 and calls.minute_asks == []
    assert movers(db)["ZUP"]["listed_high"] is None and movers(db)["ZUP"]["up50"] is True


# --- a morning when Yahoo sends no pre-market bars (2026-12-24) ---


def test_a_morning_without_yahoos_pre_market_bars_is_built_on_alpacas_bars_or_not_at_all(db):
    blank = {"ZUP": answer(2.00, []), "ZFLAT": answer(3.00, []), "ZBIG": answer(30.00, [])}
    universe(db, blank)
    calls = Calls(blank)
    got = run(db, et(D, 7, 31), calls)  # no five-minute fetch: not an empty list, a build that failed
    assert (got["built"], got["failed"]) == (None, "Yahoo sent a pre-market bar for only 0 of 3 stocks")
    assert builds(db) == [] and movers(db) == {}
    calls.five_bars = {s: [SipBar(et(D, hh, mm), close, close, 1000.0) for hh, mm, close in every5((6, 30), (7, 25), c)]
                       for s, c in (("ZUP", 2.40), ("ZFLAT", 3.00))}
    got = run(db, et(D, 7, 32), calls, five=True)  # a later start in the slot, with Alpaca's bars
    assert (got["built"], got["source"], got["yahoo_bars"], got["alpaca_bars"], got["listed"]) == (
        "2026-12-08 07:30", "alpaca", 0, 2, 1)
    assert calls.five_asks == [(["ZFLAT", "ZUP"], et(D, 4, 0), et(D, 7, 16))]  # in the band, to 16 minutes before
    [b] = builds(db)
    assert (b["source"], b["cutoff"], b["answered"], b["matched"], b["listed"]) == ("alpaca", et(D, 7, 16), 3, 1, 1)
    zup = movers(db)["ZUP"]
    assert (zup["first_price"], zup["first_price_at"], zup["last_active"]) == (Decimal("2.4"), et(D, 7, 15), 6)


def test_a_build_on_yahoos_bars_says_so(db):
    universe(db, ANSWERS)
    calls = Calls(ANSWERS)
    got = run(db, et(D, 7, 1), calls, five=True)
    assert "source" not in got and calls.five_asks == [] and builds(db)[0]["source"] == "yahoo"
