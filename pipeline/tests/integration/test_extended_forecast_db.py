"""The Pre-market forecast job against a real database: build once, no rebuild, settle, the overnight highs, and the
skips before 0027 and 0031.

Made-up stocks on Monday 2026-12-07 (T) for Tuesday's (T+1) pre-market: AAA ($1, trading all evening after hours),
BBB, CCC and DDD (a few after-hours trades or none), EEE (none), and FFF, whose $30 quote is near enough the band to
ask its daily bars but whose close is not in it.
"""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import psycopg
import pytest

from advisor.extended import forecast, forecast_model, job
from advisor.extended.forecast_rule import DailyRow
from advisor.extended.scan import Scan
from advisor.models import ET, Market
from advisor.schedule import sessions_between
from advisor.store import repo
from fakes import info

T = date(2026, 12, 7)  # Monday
T1 = date(2026, 12, 8)
GIVE_UP_DAY = date(2026, 12, 15)  # the 5th session after T+1


def et(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def spark(close: float, bars: list[tuple[date, int, int, float | None]], *, base_day: date = T) -> dict:
    """One symbol's spark response whose close is on `base_day`; bars are (day, hh, mm, close)."""
    return {
        "meta": {"regularMarketPrice": close, "regularMarketTime": int(et(base_day, 16, 0).timestamp()),
                 "previousClose": close, "regularMarketVolume": 2_000_000 / close, "shortName": "Synthetic"},
        "timestamp": [int(et(d, hh, mm).timestamp()) for d, hh, mm, _ in bars],
        "indicators": {"quote": [{"close": [c for *_, c in bars]}]},
    }


def evening(close: float, after: list[float]) -> list[tuple[date, int, int, float]]:
    """T's 3:00 and 3:55 PM bars at `close`, then after-hours bars from 4:00 PM every 5 minutes."""
    start = et(T, 16, 0)
    return [(T, 15, 0, close), (T, 15, 55, close)] + [
        (T, (start + timedelta(minutes=5 * k)).hour, (start + timedelta(minutes=5 * k)).minute, c)
        for k, c in enumerate(after)]


BUILD = {
    "AAA": spark(1.0, evening(1.0, [1.0 + 0.01 * (k % 5) for k in range(40)])),
    "BBB": spark(2.0, evening(2.0, [2.1, 2.2])),
    "CCC": spark(3.0, evening(3.0, [2.9])),
    "DDD": spark(4.0, evening(4.0, [4.0, 4.1, 4.2])),
    "EEE": spark(5.0, evening(5.0, [])),
    "FFF": spark(30.0, evening(30.0, [31.0])),
}

SETTLE = {
    "AAA": spark(1.3, [(T1, 4, 0, 1.0), (T1, 4, 30, 1.12), (T1, 5, 0, 1.15), (T1, 6, 0, 1.05), (T1, 9, 25, 1.09),
                       (T1, 9, 30, 1.3)], base_day=T1),
    "BBB": spark(1.9, [(T1, 7, 0, 2.0), (T1, 7, 5, 2.1), (T1, 8, 0, 2.0), (T1, 9, 0, 1.9)], base_day=T1),
    "CCC": spark(3.0, [(T1, 9, 30, 3.0), (T1, 9, 35, 3.1)], base_day=T1),  # no pre-market trade
    "DDD": spark(0.4, [(T1, 4, 0, 0.4), (T1, 4, 5, 0.5), (T1, 4, 10, 0.5)], base_day=T1),  # a 1-for-10 on T+1
}

SESSIONS = sessions_between(date(2026, 8, 20), T1)


def daily(close: float, *, last: date = T) -> list[DailyRow]:
    return [DailyRow(d, close, 2_000_000 / close) for d in SESSIONS if d <= last]


class Calls:
    """Fakes for the job's four fetches; each records what it was asked."""

    def __init__(self) -> None:
        self.build_answers = BUILD
        self.settle_answers: dict = {}
        self.rows = {s: daily(BUILD[s]["meta"]["regularMarketPrice"], last=T1) for s in BUILD}
        self.rows["DDD"] = [*self.rows["DDD"][:-1], DailyRow(T1, 0.4, 5e6, 0.1)]
        self.scans: list[list[str]] = []
        self.sparks: list[tuple[list[str], str]] = []
        self.daily: list[tuple[list[str], date, date]] = []
        self.overnight_bars: dict[str, list[tuple[datetime, float]]] = {}
        self.overnights: list[tuple[list[str], datetime, datetime]] = []
        self.overnight_error: Exception | None = None

    def scanner(self, symbols):
        self.scans.append(list(symbols))
        return Scan({s: r for s, r in self.build_answers.items() if s in symbols})

    def spark(self, symbols, reach):
        self.sparks.append((list(symbols), reach))
        return Scan({s: r for s, r in self.settle_answers.items() if s in symbols})

    def fetch(self, symbols, start, end):
        self.daily.append((list(symbols), start, end))
        return {s: [r for r in self.rows[s] if start <= r.day <= end] for s in symbols if s in self.rows}

    def overnight(self, symbols, start, end):
        self.overnights.append((list(symbols), start, end))
        if self.overnight_error is not None:
            raise self.overnight_error
        return {s: self.overnight_bars[s] for s in symbols if s in self.overnight_bars}


def run(db, now: datetime, calls: Calls, ends: datetime | None = None, *, keys: bool = True) -> dict:
    """The job at `now` with the fakes; the fetches end at `ends` (default `now`) and the clock stands still.
    Without `keys` there is no overnight fetch (no Alpaca keys)."""
    return forecast.run_job(db, now.astimezone(UTC), scanner=calls.scanner, spark=calls.spark, daily=calls.fetch,
                            now=lambda: (ends or now).astimezone(UTC), clock=lambda: 50.0,
                            overnight_fetch=calls.overnight if keys else None)


def universe(db, symbols) -> None:
    repo.upsert_symbols(db, Market.US, [info(s) for s in symbols])


def nights(db) -> list[dict]:
    return db.execute("select * from extended_forecast_days order by day").fetchall()


def rows(db) -> dict[str, dict]:
    return {r["symbol"]: r for r in db.execute("select * from extended_forecast order by chance_rank").fetchall()}


NOTHING = {"settled": 0, "no_trade": 0, "void": 0, "no_price": 0, "open": 0, "nights_settled": 0}


def test_a_night_is_built_once_and_settled_after_the_next_pre_market(db):
    universe(db, [*BUILD, "GGG"])  # GGG: Yahoo does not answer
    calls = Calls()

    # Monday 8:10 PM: Monday's forecast is due
    got = run(db, et(T, 20, 10), calls)
    assert got == {**NOTHING, "universe": 7, "answered": 6, "asked_daily": 6, "daily_on_t": 6, "in_band": 5,
                   "dropped": {}, "scored": 5, "partial": False, "built": "2026-12-07", "listed": 5,
                   "seconds": 0.0}
    assert calls.daily == [(["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"], date(2026, 8, 29), T)]
    [night] = nights(db)
    assert {k: night[k] for k in ("day", "result_day", "universe", "answered", "in_band", "scored", "partial",
                                  "model_version", "settled_at")} == {
        "day": T, "result_day": T1, "universe": 7, "answered": 6, "in_band": 5, "scored": 5, "partial": False,
        "model_version": forecast_model.VERSION, "settled_at": None}
    assert night["cutoff"] == et(T, 20, 0) and night["built_at"] is not None
    stored = rows(db)
    assert set(stored) == {"AAA", "BBB", "CCC", "DDD", "EEE"}
    assert [r["chance_rank"] for r in stored.values()] == [1, 2, 3, 4, 5]
    chances = [float(r["chance"]) for r in stored.values()]
    assert chances == sorted(chances, reverse=True)
    # after hours BBB +10%, DDD +5%, AAA +4%, CCC -3.3%; EEE had no after-hours trade: last
    assert {s: r["move_rank"] for s, r in stored.items()} == {"BBB": 1, "DDD": 2, "AAA": 3, "CCC": 4, "EEE": 5}
    assert stored["EEE"]["ah_move"] is None and stored["EEE"]["ah_bars"] == 0
    aaa = stored["AAA"]
    assert (aaa["name"], aaa["status"]) == ("Synthetic", "open")
    assert (aaa["t_close"], aaa["ah_bars"], aaa["ah_price"]) == (Decimal("1.0"), 40, Decimal("1.04"))
    assert aaa["ah_at"] == et(T, 19, 20) and float(aaa["ah_move"]) == pytest.approx(0.04)
    assert float(aaa["ah_high"]) == pytest.approx(0.04)
    assert float(aaa["dollar_volume"]) == pytest.approx(2_000_000.0) and float(aaa["dollar_multiple"]) == 1.0
    assert float(aaa["day_change"]) == 0.0 and aaa["r_price"] is None and aaa["spiked"] is None
    assert all(0 < float(r["chance"]) < 1 and 0 < float(r["raw_chance"]) < 1 for r in stored.values())

    # 8:40 PM: stored, so nothing is due and nothing is asked
    again = run(db, et(T, 20, 40), calls)
    assert again == {**NOTHING, "skipped": "nothing due", "seconds": 0.0}
    assert len(calls.scans) == 1 and len(rows(db)) == 5

    # Tuesday 9:59 AM: the pre-market is over, but not its 30 minutes' grace
    assert run(db, et(T1, 9, 59), calls) == {**NOTHING, "skipped": "nothing due", "seconds": 0.0}
    assert calls.sparks == []

    # Tuesday 7:35 PM: settled from T+1's first pre-market trade
    calls.settle_answers = SETTLE
    got = run(db, et(T1, 19, 35), calls)
    assert got == {"settled": 2, "no_trade": 1, "void": 1, "no_price": 0, "open": 1, "nights_settled": 0,
                   "skipped": "nothing due", "seconds": 0.0, "overnight_checked": 3, "overnight_high": 0}
    assert calls.sparks == [(["AAA", "BBB", "CCC", "DDD", "EEE"], "2d")]
    # the overnight session from Monday 8 PM to Tuesday 4 AM, for the settled and no-trade rows only
    assert calls.overnights == [(["AAA", "BBB", "CCC"], et(T, 20, 0), et(T1, 4, 0))]
    assert calls.daily[-1] == (["AAA", "BBB", "CCC", "DDD"], date(2026, 11, 28), T1)  # the split check
    stored = rows(db)
    aaa, bbb = stored["AAA"], stored["BBB"]
    assert (aaa["status"], aaa["spiked"], aaa["r_price"], aaa["end_price"]) == (
        "settled", True, Decimal("1.0"), Decimal("1.09"))
    assert aaa["r_at"] == et(T1, 4, 5)
    assert float(aaa["end_change"]) == pytest.approx(0.09) and float(aaa["high_change"]) == pytest.approx(0.15)
    assert (bbb["status"], bbb["spiked"], float(bbb["end_change"])) == ("settled", False, pytest.approx(-0.05))
    assert (stored["CCC"]["status"], stored["CCC"]["spiked"], stored["CCC"]["r_price"]) == ("no_trade", False, None)
    assert (stored["DDD"]["status"], stored["DDD"]["spiked"], stored["DDD"]["r_price"]) == ("void", None, None)
    assert stored["EEE"]["status"] == "open" and nights(db)[0]["settled_at"] is None

    # five sessions after T+1, still no answer for EEE: no price; the night is settled
    got = run(db, et(GIVE_UP_DAY, 10, 0), calls)
    assert {k: got[k] for k in NOTHING} == {**NOTHING, "no_price": 1, "nights_settled": 1}
    assert calls.sparks[-1] == (["EEE"], "7d")
    assert rows(db)["EEE"]["status"] == "no_price" and nights(db)[0]["settled_at"] is not None


def test_the_overnight_high_waits_for_keys_and_a_failed_request_then_is_stored_once(db):
    universe(db, BUILD)
    calls = Calls()
    run(db, et(T, 20, 10), calls)

    # the settle without Alpaca's keys: settled, the overnight highs wait
    calls.settle_answers = SETTLE
    got = run(db, et(T1, 19, 35), calls, keys=False)
    assert (got["settled"], got["no_trade"], got["overnight_skipped"]) == (2, 1, "no Alpaca keys")
    assert calls.overnights == [] and all(r["overnight_checked_at"] is None for r in rows(db).values())

    # a failed request: named, not a failure; the rows wait
    calls.overnight_error = RuntimeError("down")
    got = run(db, et(T1, 19, 40), calls)
    assert {k: v for k, v in got.items() if k.startswith("overnight")} == {
        "overnight_checked": 0, "overnight_high": 0, "overnight_error": "RuntimeError: down"}
    assert all(r["overnight_checked_at"] is None for r in rows(db).values())

    # the next run: AAA's highest close in the window (the 8:35 PM bar's start; 7:55 PM and 4:00 AM are outside it),
    # BBB with no overnight trade, CCC (no pre-market trade) traded overnight
    calls.overnight_error = None
    calls.overnight_bars = {
        "AAA": [(et(T, 19, 55), 2.0), (et(T, 20, 30), 1.10), (et(T, 20, 35), 1.12), (et(T1, 3, 55), 1.12),
                (et(T1, 4, 0), 1.5)],
        "CCC": [(et(T, 21, 0), 0.5)],
    }
    got = run(db, et(T1, 19, 45), calls)
    assert (got["overnight_checked"], got["overnight_high"]) == (3, 2) and "overnight_error" not in got
    assert calls.overnights[-1] == (["AAA", "BBB", "CCC"], et(T, 20, 0), et(T1, 4, 0))
    stored = rows(db)
    aaa, bbb, ccc = stored["AAA"], stored["BBB"], stored["CCC"]
    assert (aaa["overnight_high"], aaa["overnight_high_at"]) == (Decimal("1.12"), et(T, 20, 40))
    assert (bbb["overnight_high"], bbb["overnight_high_at"]) == (None, None)
    assert (ccc["overnight_high"], ccc["overnight_high_at"]) == (Decimal("0.5"), et(T, 21, 5))
    assert all(stored[s]["overnight_checked_at"] is not None for s in ("AAA", "BBB", "CCC"))
    # the void and the open rows are never asked
    assert stored["DDD"]["overnight_checked_at"] is None and stored["EEE"]["overnight_checked_at"] is None

    # checked once: the next run asks nothing
    asked = len(calls.overnights)
    got = run(db, et(T1, 19, 50), calls)
    assert "overnight_checked" not in got and len(calls.overnights) == asked


def test_without_migration_0031_the_settle_is_stored_and_the_overnight_high_is_skipped(db):
    universe(db, BUILD)
    calls = Calls()
    run(db, et(T, 20, 10), calls)
    db.execute("alter table extended_forecast drop column overnight_high, drop column overnight_high_at,"
               " drop column overnight_checked_at")
    calls.settle_answers = SETTLE
    got = run(db, et(T1, 19, 35), calls)
    assert (got["settled"], got["no_trade"], got["overnight_skipped"]) == (2, 1, "columns missing: apply migration 0031")
    assert "overnight_failed" not in got and calls.overnights == []
    assert rows(db)["AAA"]["status"] == "settled"


def test_a_night_with_under_80_percent_answered_is_stored_as_partial(db):
    universe(db, [*BUILD, *(f"NONE{k}" for k in range(4))])  # 6 of 10 answered
    got = run(db, et(T, 21, 0), Calls())
    assert (got["universe"], got["answered"], got["partial"], got["built"]) == (10, 6, True, "2026-12-07")
    assert nights(db)[0]["partial"] is True


def test_a_build_that_ends_at_4_00_am_writes_nothing_and_a_night_that_scored_nothing_settles_when_due(db):
    universe(db, BUILD)
    calls = Calls()
    got = run(db, et(T1, 3, 50), calls, ends=et(T1, 4, 0))
    assert got["failed"] == "the build ran past 4:00 AM on the result session"
    assert nights(db) == [] and rows(db) == {}

    calls.build_answers = {"FFF": BUILD["FFF"]}  # answered, but out of the band
    db.execute("update symbols set active = false where symbol <> 'FFF'")
    got = run(db, et(T, 20, 30), calls)
    assert (got["built"], got["scored"], got["listed"]) == ("2026-12-07", 0, 0)
    got = run(db, et(T1, 10, 0), calls)
    assert got["nights_settled"] == 1 and calls.sparks == []


def test_without_migration_0027_the_forecast_raises_before_any_fetch_and_the_lists_keep_working(db):
    universe(db, BUILD)
    db.execute("drop table extended_forecast, extended_forecast_days")
    calls = Calls()
    with pytest.raises(psycopg.errors.UndefinedTable):
        run(db, et(T, 20, 10), calls)
    assert calls.scans == [] and calls.sparks == [] and calls.daily == []

    # the Pre & after hours lists do not need 0027
    lists = job.run_job(db, et(T, 19, 35).astimezone(UTC), scanner=lambda symbols: Scan(BUILD),
                        fetch_bars=lambda symbols, now: [], splits=lambda symbols: {s: [] for s in symbols},
                        now=lambda: et(T, 19, 40).astimezone(UTC), clock=lambda: 0.0)
    assert lists["built"] == ["post 2026-12-07"]
