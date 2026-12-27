"""The After-hours flags job against a real database: an evening of builds listing each flag once, the thin mark read
once its bars are old enough, the settle, and the job's failures."""

import json
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import httpx
import psycopg
import pytest

from advisor.extended.scan import Scan
from advisor.flags import job
from advisor.flags.alpaca import SipBar
from advisor.models import Market
from advisor.store import repo
from fakes import info
from flags_data import D, T, answer, et, every5, flags, nights

_FIXTURE = Path(__file__).parents[1] / "fixtures" / "extended" / "spark-1d-post-2026-12-07.json"
# The stored night of Dec 7 2026: ten symbols' after-hours spark answers (Task 1's replay test reads the same file).
STORED = {item["symbol"]: item["response"][0]
          for item in json.loads(_FIXTURE.read_text(encoding="utf-8"))["spark"]["result"]}


def sip(day: date, hh: int, mm: int, close: float, volume: float, high: float | None = None,
        low: float | None = None, vw: float | None = None) -> SipBar:
    """One consolidated five-minute bar starting at hh:mm New York time on `day` (its high the close unless given)."""
    return SipBar(et(day, hh, mm).astimezone(UTC), close if high is None else high, close, volume, low, vw)


class Calls:
    """Fakes for the job's three fetches and its wall clock; each fetch records what it was asked.

    `sip` answers with `sip_bars` for the symbols asked (all of them, whatever the times), or raises `sip_error` when
    set; `split_fetch` answers with `events` (no split for a symbol not in it), or raises `split_error`.
    """

    def __init__(self, answers: dict, *, events: dict | None = None) -> None:
        self.answers = answers
        self.events = events or {}
        self.split_error: Exception | None = None
        self.sip_bars: dict[str, list[SipBar]] = {}
        self.sip_error: Exception | None = None
        self.scans: list[list[str]] = []
        self.splits: list[list[str]] = []
        self.sips: list[tuple[list[str], datetime, datetime]] = []
        self.minute_bars: dict[str, list[SipBar]] = {}
        self.minute_sips: list[tuple[list[str], datetime, datetime]] = []
        self.clock: datetime | None = None

    def wall(self) -> datetime:
        return self.clock

    def scanner(self, symbols):
        self.scans.append(list(symbols))
        return Scan({s: resp for s, resp in self.answers.items() if s in symbols})

    def split_fetch(self, symbols):
        self.splits.append(list(symbols))
        if self.split_error is not None:
            raise self.split_error
        return {s: self.events.get(s, []) for s in symbols}

    def sip(self, symbols, start, end):
        self.sips.append((list(symbols), start, end))
        if self.sip_error is not None:
            raise self.sip_error
        return {s: self.sip_bars[s] for s in symbols if s in self.sip_bars}

    def sip_minutes(self, symbols, start, end):
        self.minute_sips.append((list(symbols), start, end))
        if self.sip_error is not None:
            raise self.sip_error
        return {s: self.minute_bars[s] for s in symbols if s in self.minute_bars}


def run(db, now: datetime, calls: Calls, *, keys: bool = True) -> dict:
    """The job started at `now` with the fakes (Alpaca's keys set unless told otherwise); the clock reads `now` and the
    run's timer stands still."""
    calls.clock = now
    return job.run_job(db, now.astimezone(UTC), scanner=calls.scanner, fetch=calls.sip if keys else None,
                       minutes=calls.sip_minutes if keys else None, splits=calls.split_fetch, now=calls.wall,
                       clock=lambda: 50.0)


def universe(db, symbols) -> None:
    repo.upsert_symbols(db, Market.US, [info(s) for s in symbols])


def test_an_evening_of_builds_lists_each_flag_once_at_the_build_that_first_sees_it(db):
    universe(db, STORED)
    calls = Calls(STORED)
    first = run(db, et(T, 16, 36), calls)
    assert {k: first[k] for k in ("built", "universe", "answered", "in_band", "flagged", "dropped_split", "listed")} == {
        "built": "2026-12-07 16:36", "universe": 10, "answered": 10, "in_band": 9, "flagged": 1,
        "dropped_split": 0, "listed": 1}
    assert run(db, et(T, 16, 41), calls)["listed"] == 1 and calls.splits[-1] == ["TWG"]  # asked for the new one only
    assert run(db, et(T, 20, 1), calls)["listed"] == 1
    assert run(db, et(T, 20, 11), calls)["skipped"] == "nothing due"
    got = flags(db)
    assert {s: (r["met_at"], r["listed_at"], r["listed_price"]) for s, r in got.items()} == {
        "FGL": (et(T, 16, 35), et(T, 16, 36), Decimal("1.2901")),
        "TWG": (et(T, 16, 40), et(T, 16, 41), Decimal("2.4802")),
        "LICN": (et(T, 18, 10), et(T, 20, 1), Decimal("1.85"))}  # no build between: a later time and price
    [n] = nights(db)
    assert (n["builds"], n["first_cutoff"], n["last_cutoff"], n["flagged"], n["alpaca"]) == (
        3, et(T, 16, 36), et(T, 20, 1), 3, True)


def test_a_missed_build_lists_the_stock_at_the_later_builds_time_and_price(db):
    universe(db, STORED)
    run(db, et(T, 17, 1), Calls(STORED))
    fgl = flags(db)["FGL"]
    assert (fgl["met_at"], fgl["met_price"]) == (et(T, 16, 35), Decimal("1.2901"))
    assert (fgl["listed_at"], fgl["listed_price"]) == (et(T, 17, 1), Decimal("1.2297"))


def test_a_split_dated_the_result_day_keeps_a_stock_off_and_one_found_at_the_settle_voids_it(db):
    universe(db, STORED)
    calls = Calls(STORED, events={"FGL": [(D, 0.1)]})
    assert run(db, et(T, 17, 1), calls)["dropped_split"] == 1
    assert set(flags(db)) == {"TWG"} and nights(db)[0]["dropped_split"] == 1
    calls.events = {"TWG": [(D, 0.1)]}
    got = run(db, et(D, 9, 51), calls)
    assert (got["void"], got["settled"], got["nights_settled"]) == (1, 0, 1) and flags(db)["TWG"]["status"] == "void"


def test_on_a_1_pm_close_a_1_30_met_bar_is_listed_by_the_4_06_build_at_that_builds_price(db):
    t, d = date(2026, 11, 27), date(2026, 11, 30)
    answers = {"ZEC": answer(2.0, [*every5(t, (13, 10), (13, 30), 2.5), (t, 16, 0, 2.3)], base_day=t)}
    universe(db, answers)
    run(db, et(t, 16, 6), Calls(answers))
    zec = flags(db)["ZEC"]
    assert (zec["met_at"], zec["met_price"], zec["met_bars"]) == (et(t, 13, 35), Decimal("2.5"), 5)
    assert (zec["listed_at"], zec["listed_price"]) == (et(t, 16, 6), Decimal("2.3"))
    assert (nights(db)[0]["close_at"], nights(db)[0]["result_day"]) == (et(t, 13, 0), d)


def test_a_friday_night_carries_on_at_4_am_on_monday(db):
    fri, mon = date(2026, 12, 4), date(2026, 12, 7)
    answers = {"ZWK": answer(2.0, [*every5(fri, (19, 40), (19, 55), 2.5), (mon, 4, 0, 2.6)], base_day=fri)}
    universe(db, answers)
    assert run(db, et(fri, 20, 1), Calls(answers))["listed"] == 0  # four traded bars so far
    assert run(db, et(mon, 4, 6), Calls(answers))["built"] == "2026-12-04 04:06"
    zwk = flags(db)["ZWK"]
    assert (zwk["night"], zwk["met_at"], zwk["met_bars"], zwk["listed_price"]) == (fri, et(mon, 4, 5), 5, Decimal("2.6"))
    [n] = nights(db)
    assert (n["builds"], n["result_day"]) == (2, mon)


def test_the_summary_counts_the_answers_with_a_traded_bar_in_each_part_of_the_night(db):
    fri, mon = date(2026, 12, 4), date(2026, 12, 7)
    evening, morning = every5(fri, (19, 40), (19, 55), 2.1), every5(mon, (4, 0), (4, 5), 2.1)
    answers = {"ZEV": answer(2.0, evening, base_day=fri), "ZMO": answer(2.0, morning, base_day=fri),
               "ZBO": answer(2.0, [*evening, *morning], base_day=fri), "ZNO": answer(2.0, [], base_day=fri)}
    universe(db, answers)
    got = run(db, et(fri, 20, 1), Calls(answers))
    assert (got["answered"], got["evening_answers"], got["morning_answers"]) == (4, 2, 0)
    got = run(db, et(mon, 4, 11), Calls(answers))
    assert (got["answered"], got["evening_answers"], got["morning_answers"]) == (4, 2, 2)


def test_the_thin_mark_waits_16_minutes_then_is_read_once(db):
    universe(db, STORED)
    calls = Calls(STORED)
    calls.sip_bars = {"FGL": [sip(T, 16, 0, 0.9, 10_000), sip(T, 16, 30, 1.29, 50_000), sip(T, 16, 35, 9.0, 9e6)]}
    run(db, et(T, 16, 36), calls)
    assert "dollars_filled" not in run(db, et(T, 16, 51), calls) and calls.sips == []
    assert run(db, et(T, 16, 56), calls)["dollars_filled"] == 1
    assert calls.sips == [(["FGL"], et(T, 16, 0), et(T, 16, 40))]
    fgl = flags(db)["FGL"]
    assert (float(fgl["dollars_by_flag"]), fgl["sip_listed_price"]) == (pytest.approx(73_500.0), Decimal("1.29"))
    run(db, et(T, 17, 1), calls)  # FGL read; TWG (listed 4:51 PM) not 16 minutes old: no request
    assert len(calls.sips) == 1


def test_the_thin_mark_stores_the_pullback_and_range_once_and_none_for_a_flag_without_a_complete_bar(db):
    universe(db, STORED)
    calls = Calls(STORED)
    calls.sip_bars = {"FGL": [sip(T, 16, 20, 1.1, 100, high=1.2, low=0.9, vw=1.0),
                              sip(T, 16, 30, 1.2, 100, high=1.3, low=1.0, vw=1.2),
                              sip(T, 16, 35, 9.0, 9e6, high=9.5, low=0.1, vw=9.0)]}  # ends after FGL's met bar
    run(db, et(T, 16, 36), calls)  # FGL met by its 4:35 PM bar
    run(db, et(T, 16, 41), calls)  # TWG met by its 4:40 PM bar: Alpaca has no bar for it
    assert run(db, et(T, 16, 57), calls)["dollars_filled"] == 2
    got = flags(db)
    fgl, twg = got["FGL"], got["TWG"]
    assert float(fgl["pullback"]) == pytest.approx(1.2 / 1.3) and float(fgl["ah_range"]) == pytest.approx(0.4 / 1.1)
    assert float(fgl["dollars_by_flag"]) == pytest.approx(230.0)
    assert (twg["pullback"], twg["ah_range"], twg["dollars_by_flag"]) == (None, None, 0) and twg["dollars_at"]
    calls.sip_bars = {"FGL": [sip(T, 16, 20, 0.5, 100, high=3.0, low=0.1, vw=0.5)],
                      "TWG": [sip(T, 16, 30, 2.0, 100, high=2.5, low=1.5, vw=2.0)]}
    run(db, et(T, 17, 30), calls)  # both read: never asked again, never overwritten
    assert len(calls.sips) == 1 and flags(db) == got


def test_without_alpacas_keys_flags_are_still_listed_and_the_summary_says_so(db):
    universe(db, STORED)
    calls = Calls(STORED)
    run(db, et(T, 16, 36), calls, keys=False)
    got = run(db, et(T, 17, 1), calls, keys=False)
    assert got["dollars_skipped"] == "no Alpaca keys" and nights(db)[0]["alpaca"] is False
    got = run(db, et(D, 9, 51), calls, keys=False)
    assert (got["settle_skipped"], got["open"], got["settled"]) == ("no Alpaca keys", 2, 0)
    assert calls.sips == [] and calls.minute_sips == []


def test_the_9_51_run_settles_the_night_and_a_row_settled_first_still_gets_its_dollars(db):
    universe(db, STORED)
    calls = Calls(STORED)
    calls.sip_bars = {"FGL": [sip(T, 16, 30, 1.29, 50_000), sip(T, 16, 35, 1.2, 100, high=1.5)]}
    calls.minute_bars = {"FGL": [sip(T, 16, 35, 1.3, 100, high=1.9),  # before the 4:36 PM listing: never counted
                                 sip(T, 16, 36, 1.2, 100, high=1.5), sip(D, 9, 29, 1.0, 100),
                                 sip(D, 9, 30, 4.0, 100, high=5.0)]}  # from the open: never counted
    run(db, et(T, 16, 36), calls)
    # every start between missed, and the 9:49 one without the keys: the dollars are still unread at the settle
    got = run(db, et(D, 9, 49), calls, keys=False)
    assert got["settled"] == 0 and "settle_skipped" not in got
    got = run(db, et(D, 9, 51), calls)
    assert (got["settled"], got["nights_settled"], got["dollars_filled"]) == (1, 1, 1)
    assert calls.minute_sips == [(["FGL"], et(T, 16, 0), et(D, 9, 30))]  # the settle: one-minute bars
    assert calls.sips == [(["FGL"], et(T, 16, 0), et(D, 9, 30))]  # the dollars: never asked past D's open
    fgl = flags(db)["FGL"]
    assert (fgl["status"], fgl["high"], fgl["high_at"], fgl["end_925"]) == (
        "settled", Decimal("1.5"), et(T, 16, 37), Decimal("1.0"))
    assert float(fgl["high_change"]) == pytest.approx(1.5 / 1.2901 - 1) and fgl["dollars_at"] is not None
    assert nights(db)[0]["settled_at"] is not None


def test_a_failed_alpaca_request_leaves_the_rows_open_until_5_sessions_after_the_result_day(db):
    universe(db, STORED)
    calls = Calls(STORED)
    run(db, et(T, 16, 36), calls)
    calls.sip_error = httpx.HTTPStatusError("x", request=httpx.Request("GET", "https://example.test"),
                                            response=httpx.Response(403))
    got = run(db, et(D, 9, 51), calls)
    assert (got["open"], got["settle_error"]) == (1, "HTTP 403") and flags(db)["FGL"]["status"] == "open"
    assert got["dollars_error"] == "HTTP 403" and flags(db)["FGL"]["dollars_at"] is None
    assert run(db, et(date(2026, 12, 14), 9, 51), calls)["no_price"] == 0  # the 4th session after Dec 8
    got = run(db, et(date(2026, 12, 15), 9, 51), calls)                    # the 5th
    assert (got["no_price"], got["nights_settled"]) == (1, 1)


def test_a_failed_split_check_at_the_settle_leaves_the_rows_open(db):
    universe(db, STORED)
    calls = Calls(STORED)
    run(db, et(T, 16, 36), calls)
    calls.split_error = RuntimeError("Yahoo refused")
    got = run(db, et(D, 9, 51), calls)
    assert (got["open"], got["settled"], got["settle_split_error"]) == (1, 0, "RuntimeError: Yahoo refused")
    assert flags(db)["FGL"]["status"] == "open" and nights(db)[0]["settled_at"] is None


def test_too_few_answers_write_nothing_and_fail_and_one_bad_answer_does_not_stop_the_rest(db):
    universe(db, STORED)
    got = run(db, et(T, 17, 1), Calls({"FGL": STORED["FGL"]}))
    assert got["failed"] == "Yahoo answered for only 1 of 10 stocks" and nights(db) == []
    got = run(db, et(T, 17, 1), Calls({**STORED, "AAPL": {"meta": "not a mapping"}}))
    assert (got["answered"], got["listed"]) == (9, 2)


def test_without_the_tables_the_job_raises_undefined_table_before_any_fetch(db):
    universe(db, STORED)
    db.execute("drop table afterhours_flags, afterhours_flag_nights")
    calls = Calls(STORED)
    with pytest.raises(psycopg.errors.UndefinedTable):
        run(db, et(T, 17, 1), calls)
    assert calls.scans == [] and calls.sips == [] and calls.minute_sips == []


# --- a morning when Yahoo sends no pre-market bars (2026-12-24): D's morning bars from Alpaca ---

QUIET_EVENING = every5(T, (19, 40), (19, 55), 2.0)  # four evening bars, none up


def blank_morning() -> dict:
    """Four stocks answered with their evening and no morning bar: ZHI is out of the price band, ZNO never traded."""
    return {"ZUP": answer(2.0, QUIET_EVENING), "ZQT": answer(2.0, QUIET_EVENING), "ZHI": answer(50.0, QUIET_EVENING),
            "ZNO": answer(2.0, [])}


def test_a_morning_without_yahoos_bars_is_read_from_alpacas_16_minutes_behind(db):
    answers = blank_morning()
    universe(db, answers)
    calls = Calls(answers)
    calls.sip_bars = {"ZUP": [sip(D, 4, 0, 2.3, 100), sip(D, 4, 5, 2.4, 100), sip(D, 4, 10, 2.5, 100),
                              sip(D, 4, 15, 9.0, 100)],  # ends at 4:20: not 16 minutes old at 4:31
                      "ZQT": [sip(D, 4, 0, 2.0, 100)]}
    got = run(db, et(D, 4, 31), calls)
    assert {k: got[k] for k in ("built", "answered", "morning_answers", "morning_source", "alpaca_bars", "in_band",
                                "flagged", "listed")} == {
        "built": "2026-12-07 04:31", "answered": 4, "morning_answers": 0, "morning_source": "alpaca", "alpaca_bars": 2,
        "in_band": 3, "flagged": 1, "listed": 1}
    assert calls.sips == [(["ZNO", "ZQT", "ZUP"], et(D, 4, 0), et(D, 4, 15))]  # the stocks in the band, to 4:15
    [zup] = flags(db).values()
    # listed when the build ran, at the last price Alpaca had by then: the 4:10 bar's close
    assert (zup["symbol"], zup["met_at"], zup["met_price"], zup["met_bars"], zup["listed_at"], zup["listed_price"]) == (
        "ZUP", et(D, 4, 10), Decimal("2.4"), 6, et(D, 4, 31), Decimal("2.5"))
    assert nights(db)[0]["last_cutoff"] == et(D, 4, 31)
    assert run(db, et(D, 4, 36), calls)["listed"] == 0 and flags(db)["ZUP"]["listed_price"] == Decimal("2.5")


def test_a_morning_with_yahoos_bars_never_asks_alpaca(db):
    answers = {**blank_morning(), "ZQT": answer(2.0, [*QUIET_EVENING, (D, 4, 0, 2.0)])}
    universe(db, answers)
    calls = Calls(answers)
    calls.sip_bars = {"ZUP": [sip(D, 4, 0, 2.3, 100), sip(D, 4, 5, 2.4, 100), sip(D, 4, 10, 2.5, 100)]}
    got = run(db, et(D, 4, 31), calls)
    assert (got["morning_answers"], got["listed"]) == (1, 0) and "morning_source" not in got and calls.sips == []


@pytest.mark.parametrize(("mm", "asked"), [(20, False), (21, True)])
def test_alpaca_is_asked_from_the_build_its_first_morning_bar_is_16_minutes_old(db, mm, asked):
    answers = blank_morning()
    universe(db, answers)
    calls = Calls(answers)
    calls.sip_bars = {"ZQT": [sip(D, 4, 0, 2.0, 100)]}
    got = run(db, et(D, 4, mm), calls)
    assert got["built"] == f"2026-12-07 04:{mm}" and (got.get("morning_source") == "alpaca") is asked
    assert calls.sips == ([(["ZNO", "ZQT", "ZUP"], et(D, 4, 0), et(D, 4, 5))] if asked else [])


def test_a_blank_morning_without_alpacas_keys_fails_and_writes_nothing(db):
    answers = blank_morning()
    universe(db, answers)
    got = run(db, et(D, 4, 31), Calls(answers), keys=False)
    assert got["failed"] == "Yahoo sent a morning bar for only 0 of 4 stocks" and got["built"] is None
    assert nights(db) == []


def test_a_blank_morning_with_a_failed_alpaca_request_fails_by_its_status_only(db):
    answers = blank_morning()
    universe(db, answers)
    calls = Calls(answers)
    calls.sip_error = httpx.HTTPStatusError("x", request=httpx.Request("GET", "https://example.test"),
                                            response=httpx.Response(403))
    got = run(db, et(D, 4, 31), calls)
    assert (got["failed"], got["fallback_error"]) == ("Yahoo sent a morning bar for only 0 of 4 stocks", "HTTP 403")
    assert nights(db) == []


def test_a_morning_blank_at_alpaca_too_fails(db):
    answers = blank_morning()
    universe(db, answers)
    calls = Calls(answers)
    calls.sip_bars = {"ZUP": [sip(D, 4, 15, 2.5, 100)]}  # not 16 minutes old yet
    got = run(db, et(D, 4, 31), calls)
    assert got["failed"] == "Yahoo sent a morning bar for only 0 of 4 stocks, Alpaca for only 0 of 3"
    assert got["alpaca_bars"] == 0 and nights(db) == []

