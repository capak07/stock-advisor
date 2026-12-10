"""Pre-market forecast job: when a night is due, the build's failures and counts, the stored rows, the settle of one
row, Yahoo's daily rows and main. The job against a real database: tests/integration/test_extended_forecast_db.py.
"""

import contextlib
import json
import logging
import math
from datetime import UTC, date, datetime, time

import pandas as pd
import psycopg
import pytest

from advisor.daytrade.scan import Listing
from advisor.extended import forecast, forecast_model
from advisor.extended.forecast import (
    CHANCE_TOP,
    MOVERS_TOP,
    Night,
    build,
    due_night,
    night_rows,
    parse_daily,
    row_result,
    settled_through,
    yahoo_daily,
)
from advisor.extended.forecast_rule import DailyRow, Scored
from advisor.extended.scan import Scan
from advisor.models import ET, Market
from advisor.schedule import sessions_between

FRI = date(2026, 12, 4)
T = date(2026, 12, 7)  # Monday
T1 = date(2026, 12, 8)
WED, THANKS, BLACK_FRI, MON = date(2026, 11, 25), date(2026, 11, 26), date(2026, 11, 27), date(2026, 11, 30)


def et(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def night(day: date, result_day: date) -> Night:
    return Night(day, result_day, et(day, 20, 0))


# --- which night is due ---


@pytest.mark.parametrize(("now", "expected"), [
    (et(T, 20, 4), None),  # Monday before 8:05 PM: Friday's forecast ran out at 4:00 AM
    (et(T, 20, 5), night(T, T1)),
    (et(T, 23, 59), night(T, T1)),
    (et(T1, 0, 30), night(T, T1)),  # a late run after midnight still builds Monday's
    (et(T1, 3, 59, 59), night(T, T1)),
    (et(T1, 4, 0), None),  # Tuesday's pre-market has begun
    (et(T1, 12, 0), None),
    (et(T1, 20, 5), night(T1, date(2026, 12, 9))),
])
def test_the_night_due_on_a_weekday(now, expected):
    assert due_night(now.astimezone(UTC)) == expected


@pytest.mark.parametrize(("now", "expected"), [
    (et(FRI, 20, 10), night(FRI, T)),  # Friday night is for Monday's pre-market
    (et(date(2026, 12, 5), 10, 0), night(FRI, T)),
    (et(date(2026, 12, 6), 23, 0), night(FRI, T)),
    (et(T, 3, 59), night(FRI, T)),
    (et(T, 4, 0), None),
])
def test_the_night_due_over_a_weekend(now, expected):
    assert due_night(now.astimezone(UTC)) == expected


@pytest.mark.parametrize(("now", "expected"), [
    (et(WED, 20, 10), night(WED, BLACK_FRI)),  # Thanksgiving is shut: the forecast is for Friday's pre-market
    (et(THANKS, 12, 0), night(WED, BLACK_FRI)),
    (et(BLACK_FRI, 3, 59), night(WED, BLACK_FRI)),
    (et(BLACK_FRI, 4, 0), None),
    (et(BLACK_FRI, 19, 59), None),
    (et(BLACK_FRI, 20, 5), night(BLACK_FRI, MON)),  # a 1 PM close: the same 8:05 PM start
    # summer time, and Friday July 3 2026 a holiday
    (et(date(2026, 7, 2), 20, 10), night(date(2026, 7, 2), date(2026, 7, 6))),
    (et(date(2026, 7, 6), 3, 0), night(date(2026, 7, 2), date(2026, 7, 6))),
])
def test_the_night_due_around_holidays_early_closes_and_in_summer(now, expected):
    assert due_night(now.astimezone(UTC)) == expected


def test_the_due_window_and_the_cutoff():
    assert (forecast.DUE_FROM, forecast.CUTOFF, forecast.PRE_OPEN) == (time(20, 5), time(20, 0), time(4, 0))
    assert due_night(et(T, 20, 5).astimezone(UTC)).cutoff == et(T, 20, 0)


@pytest.mark.parametrize(("now", "through"), [
    (et(T1, 9, 30), T),  # T+1's pre-market is over, but a late print may still revise its last bar
    (et(T1, 9, 59, 59), T),
    (et(T1, 10, 0), T1),  # 30 minutes after it, the grace the lists give the close
    (et(T1, 19, 35), T1),
    (et(date(2026, 12, 5), 12, 0), FRI),
    (et(THANKS, 12, 0), WED),
])
def test_a_nights_result_settles_from_10_00_on_t_1(now, through):
    assert settled_through(now.astimezone(UTC)) == through


# --- the build ---


def quote(close: float, volume: float | None = 1_000_000.0, *, day: date = T, bars: tuple = ()) -> dict:
    """A spark response whose close is on `day`; bars are (hh, mm, close) on T."""
    meta = {"regularMarketPrice": close, "regularMarketTime": int(et(day, 16, 0).timestamp()),
            "previousClose": close, "shortName": "Yahoo Name"}
    if volume is not None:
        meta["regularMarketVolume"] = volume
    return {"meta": meta, "timestamp": [int(et(T, hh, mm).timestamp()) for hh, mm, _ in bars],
            "indicators": {"quote": [{"close": [c for *_, c in bars]}]}}


SESSIONS = sessions_between(date(2026, 8, 20), T)


def daily_rows(close: float, volume: float = 1_000_000.0) -> list[DailyRow]:
    return [DailyRow(d, close, volume) for d in SESSIONS[-40:]]


class Fetches:
    """The build's two fetches; each records what it was asked."""

    def __init__(self, answers: dict, rows: dict | None = None, error: Exception | None = None) -> None:
        self.answers, self.rows, self.error = answers, rows or {}, error
        self.scans: list[list[str]] = []
        self.daily: list[tuple[list[str], date, date]] = []

    def scanner(self, symbols):
        self.scans.append(list(symbols))
        return Scan({s: r for s, r in self.answers.items() if s in symbols})

    def fetch(self, symbols, start, end):
        self.daily.append((list(symbols), start, end))
        if self.error is not None:
            raise self.error
        return {s: self.rows[s] for s in symbols if s in self.rows}


def listings(*symbols: str) -> list[Listing]:
    return [Listing(s, Market.US, f"{s} Inc.") for s in symbols]


class Stored:
    """A connection whose only use is a transaction, and store.insert_night recorded instead of written."""

    def __init__(self, monkeypatch) -> None:
        self.nights: list[tuple[dict, list[dict]]] = []
        monkeypatch.setattr(forecast.store, "insert_night", self.insert)

    def transaction(self):
        return contextlib.nullcontext()

    def insert(self, conn, day, rows):
        self.nights.append((day, rows))
        return len(rows)


NIGHT = night(T, T1)
BARS = ((15, 0, 2.0), (15, 55, 2.0), (16, 5, 2.3), (16, 30, 2.4), (19, 55, 2.5))


def test_a_build_asks_daily_bars_near_the_band_and_stores_the_scored_stocks(monkeypatch):
    answers = {
        "AAA": quote(2.0, bars=BARS),  # after-hours trades
        "BBB": quote(2.0, bars=BARS[:2]),  # none
        "FAR": quote(45.0, bars=BARS),  # quote far above the band: no daily bars asked
        "THIN": quote(2.0, 10_000, bars=BARS),  # $20,000 traded: not asked
        "NOVOL": quote(2.0, None, bars=BARS[:2]),  # no volume in the quote: asked
        "OLD": quote(2.0, day=FRI, bars=BARS),  # Yahoo's close is not T's: not answered
        "SPLIT": quote(2.0, bars=BARS),
    }
    rows = {"AAA": daily_rows(2.0), "BBB": daily_rows(2.0), "NOVOL": daily_rows(2.0, 50_000.0),
            "SPLIT": daily_rows(2.0)[:-3] + [DailyRow(SESSIONS[-3], 2.0, 1e6, 0.5), *daily_rows(2.0)[-2:]]}
    fetches = Fetches(answers, rows)
    conn = Stored(monkeypatch)
    got = build(conn, NIGHT, listings(*answers, "NONE"), fetches.scanner, fetches.fetch, lambda: et(T, 20, 30))
    assert fetches.daily == [(["AAA", "BBB", "NOVOL", "SPLIT"], date(2026, 8, 29), T)]
    assert got == {"universe": 8, "answered": 6, "asked_daily": 4, "daily_on_t": 4, "in_band": 3,
                   "dropped": {"split": 1}, "scored": 2, "partial": True, "built": "2026-12-07", "listed": 2}
    [(day, stored)] = conn.nights
    assert day == {"day": T, "result_day": T1, "cutoff": et(T, 20, 0), "universe": 8, "answered": 6, "in_band": 3,
                   "scored": 2, "partial": True, "model_version": forecast_model.VERSION}
    aaa, bbb = stored
    assert (aaa["symbol"], aaa["chance_rank"], aaa["move_rank"]) == ("AAA", 1, 1)
    assert (bbb["symbol"], bbb["chance_rank"], bbb["move_rank"]) == ("BBB", 2, 2)
    assert aaa["name"] == "Yahoo Name" and aaa["ah_bars"] == 3 and aaa["ah_price"] == 2.5
    assert aaa["ah_move"] == pytest.approx(0.25) and aaa["ah_high"] == pytest.approx(0.25)
    assert aaa["ah_at"] == et(T, 20, 0) and aaa["t_close"] == 2.0 and aaa["dollar_volume"] == 2_000_000.0
    assert aaa["dollar_multiple"] == pytest.approx(1.0) and aaa["day_change"] == pytest.approx(0.0)
    assert 0 < aaa["chance"] < 1 and aaa["raw_chance"] > bbb["raw_chance"]
    assert bbb["ah_move"] is None and bbb["ah_price"] is None and bbb["ah_at"] is None


def test_a_build_with_80_percent_answered_and_daily_bars_is_not_partial(monkeypatch):
    answers = {f"S{k}": quote(2.0, bars=BARS) for k in range(4)}
    fetches = Fetches(answers, {s: daily_rows(2.0) for s in answers})
    got = build(Stored(monkeypatch), NIGHT, listings(*answers, "NONE"), fetches.scanner, fetches.fetch,
                lambda: et(T, 20, 30))
    assert (got["answered"], got["partial"], got["scored"]) == (4, False, 4)


def test_daily_bars_on_t_for_under_80_percent_of_the_stocks_asked_mark_the_night_partial(monkeypatch):
    answers = {f"S{k}": quote(2.0, bars=BARS) for k in range(5)}
    rows = {s: daily_rows(2.0) for s in answers}
    rows["S0"] = rows["S0"][:-1]  # no bar on T yet
    rows["S1"] = rows["S1"][:-1]
    fetches = Fetches(answers, rows)
    got = build(Stored(monkeypatch), NIGHT, listings(*answers), fetches.scanner, fetches.fetch,
                lambda: et(T, 20, 30))
    assert (got["daily_on_t"], got["partial"], got["scored"]) == (3, True, 3)


def test_a_build_takes_ts_close_from_the_scan_when_yahoos_daily_bar_on_t_has_none_yet(monkeypatch):
    # live on 2026-12-08 at 8:10 PM: Yahoo's daily bar on T carried its volume but no close for 2,882 of 3,021 stocks
    nan = float("nan")
    answers = {f"S{k}": quote(2.0, bars=BARS) for k in range(5)}
    rows = {s: daily_rows(2.0) for s in answers}
    rows["S0"] = rows["S0"][:-1] + [DailyRow(T, nan, 1_500_000.0)]  # the bar's volume, the scan's close
    rows["S1"] = rows["S1"][:-1] + [DailyRow(T, nan, nan)]  # no volume either: not Yahoo's bar, so no bar on T
    rows["S2"] = rows["S2"][:-1] + [DailyRow(T, nan, 1e6, 0.5)]  # a split on T still drops the stock
    fetches = Fetches(answers, rows)
    conn = Stored(monkeypatch)
    got = build(conn, NIGHT, listings(*answers), fetches.scanner, fetches.fetch, lambda: et(T, 20, 30))
    assert (got["daily_on_t"], got["t_from_scan"], got["partial"]) == (4, 2, False)
    assert (got["scored"], got["built"]) == (3, "2026-12-07")
    stored = {row["symbol"]: row for row in conn.nights[0][1]}
    assert stored["S0"]["t_close"] == 2.0 and stored["S0"]["dollar_volume"] == 3_000_000.0
    assert "S1" not in stored and "S2" not in stored and stored["S3"]["dollar_volume"] == 2_000_000.0


def test_a_daily_row_on_t_without_yahoos_volume_is_not_filled_and_still_counts_against_the_guard():
    # a stock Yahoo's download did not answer, in a chunk where others have T: yfinance gives it an all-NaN row on T
    nan = float("nan")
    answers = {f"S{k}": quote(2.0, bars=BARS) for k in range(6)}
    rows = {s: [DailyRow(T, nan, nan)] for s in answers}
    rows["S0"] = daily_rows(2.0)
    fetches = Fetches(answers, rows)
    got = build(None, NIGHT, listings(*answers), fetches.scanner, fetches.fetch, lambda: et(T, 20, 30))
    assert got["failed"] == "Yahoo's daily bars held T for only 1 of 6 stocks" and "t_from_scan" not in got


@pytest.mark.parametrize("ends", [
    [et(T1, 4, 0)],  # the scan ended at 4:00 AM
    [et(T1, 3, 50), et(T1, 4, 0)],  # ... or the daily bars did
])
def test_a_build_that_ends_at_4_00_am_on_t_1_writes_nothing_and_fails(ends):
    answers = {"AAA": quote(2.0, bars=BARS)}
    fetches = Fetches(answers, {"AAA": daily_rows(2.0)})
    clock = iter(ends)
    # conn None: any write would fail, so none is attempted
    got = build(None, night(T, T1), listings("AAA"), fetches.scanner, fetches.fetch, lambda: next(clock))
    assert got["failed"] == "the build ran past 4:00 AM on the result session" and "built" not in got


def test_a_build_with_under_20_percent_answered_writes_nothing_and_fails():
    fetches = Fetches({"AAA": quote(2.0, bars=BARS)})
    got = build(None, NIGHT, listings("AAA", *(f"N{k}" for k in range(5))), fetches.scanner, fetches.fetch,
                lambda: et(T, 20, 30))
    assert got["failed"] == "Yahoo answered for only 1 of 6 stocks" and fetches.daily == []


def test_a_build_whose_daily_bars_fail_writes_nothing_and_fails():
    fetches = Fetches({"AAA": quote(2.0, bars=BARS)}, error=RuntimeError("Yahoo down"))
    got = build(None, NIGHT, listings("AAA"), fetches.scanner, fetches.fetch, lambda: et(T, 20, 30))
    assert got["failed"] == "daily bars: RuntimeError: Yahoo down"
    fetches = Fetches({f"S{k}": quote(2.0, bars=BARS) for k in range(6)}, {"S0": daily_rows(2.0)})
    got = build(None, NIGHT, listings(*fetches.answers), fetches.scanner, fetches.fetch, lambda: et(T, 20, 30))
    assert got["failed"] == "Yahoo's daily bars held T for only 1 of 6 stocks"


def test_a_build_with_no_stocks_fails():
    assert build(None, NIGHT, [], None, None, None) == {"universe": 0, "failed": "no active US stocks in symbols"}


# --- the stored rows ---


def stock(chance_step: float, ah_move: float | None, day_change: float = 0.0) -> Scored:
    """A scored stock whose model chance rises with `chance_step` (the after-hours bars input)."""
    features = {name: None for name in forecast_model.FEATURES} | {"ah_n": chance_step}
    return Scored(features=features, t_close=1.0, day_change=day_change, dollar_volume=1e6, dollar_multiple=None,
                  ah_bars=0 if ah_move is None else 3, ah_move=ah_move, ah_high=ah_move, ah_price=None, ah_at=None)


def test_the_rows_are_the_30_highest_chances_and_the_10_biggest_movers_once_each():
    scored = {f"C{k:02d}": stock(k / 10, None) for k in range(40)}  # chances rise with k
    scored |= {f"M{k:02d}": stock(0.0, 0.5 - k / 100) for k in range(12)}  # movers, the lowest chances
    scored["BOTH"] = stock(9.0, 0.9)  # the highest chance and the biggest mover
    rows = night_rows(NIGHT, scored, {"BOTH": "Both Inc."})
    by = {row["symbol"]: row for row in rows}
    assert len(rows) == CHANCE_TOP + MOVERS_TOP - 1  # BOTH is in both
    assert (by["BOTH"]["chance_rank"], by["BOTH"]["move_rank"], by["BOTH"]["name"]) == (1, 1, "Both Inc.")
    assert [row["symbol"] for row in rows[:3]] == ["BOTH", "C39", "C38"]
    assert [row["chance_rank"] for row in rows[:CHANCE_TOP]] == list(range(1, CHANCE_TOP + 1))
    assert rows[CHANCE_TOP - 1]["symbol"] == "C11" and "C10" not in by
    movers = [row for row in rows if row["chance_rank"] is None]
    assert [(row["symbol"], row["move_rank"]) for row in movers] == [(f"M{k:02d}", k + 2) for k in range(9)]
    assert "M09" not in by  # the 11th biggest mover
    assert all(row["chance"] == pytest.approx(forecast_model.chance(scored[row["symbol"]].features)) for row in rows)


def test_equal_chances_go_in_the_movers_order():
    scored = {"AAA": stock(1.0, None, 0.1), "BBB": stock(1.0, 0.2), "CCC": stock(1.0, None, 0.3)}
    assert [row["symbol"] for row in night_rows(NIGHT, scored, {})] == ["BBB", "CCC", "AAA"]


# --- settling one row ---

ROW = {"id": 1, "symbol": "AAA", "day": T, "result_day": T1}


def morning(*bars: tuple[date, int, int, float | None]) -> dict:
    return {"meta": {}, "timestamp": [int(et(d, hh, mm).timestamp()) for d, hh, mm, _ in bars],
            "indicators": {"quote": [{"close": [c for *_, c in bars]}]}}


SPIKE = morning((T, 19, 55, 1.0), (T1, 4, 0, 1.0), (T1, 6, 0, 1.12), (T1, 7, 0, 1.05), (T1, 7, 5, 1.11),
                (T1, 9, 25, 1.08), (T1, 9, 30, 1.5))


def test_a_row_reached_and_checked_settles_from_the_first_pre_market_trade():
    got = row_result(ROW, SPIKE, {"AAA": []}, gave_up=False)
    assert got == {"r_price": 1.0, "r_at": et(T1, 4, 5), "end_price": 1.08, "end_change": pytest.approx(0.08),
                   "high_change": pytest.approx(0.12), "spiked": True, "status": "settled"}


def test_no_pre_market_trade_on_t_1_is_no_trade():
    regular_only = morning((T1, 9, 30, 1.0), (T1, 9, 35, 1.2))
    assert row_result(ROW, regular_only, {"AAA": []}, gave_up=False) == {"status": "no_trade", "spiked": False}


def without_closes(resp: dict, keep: int) -> dict:
    """`resp` with only its first `keep` closes (none at all when `keep` is negative)."""
    closes = resp["indicators"]["quote"][0]["close"]
    quote = {"close": closes[:keep]} if keep >= 0 else {}
    return {**resp, "indicators": {"quote": [quote]}}


@pytest.mark.parametrize(("resp", "events"), [
    (None, {"AAA": []}),  # Yahoo left it out
    (morning((T, 19, 55, 1.0)), {"AAA": []}),  # its answer does not reach T+1
    (without_closes(SPIKE, 3), {"AAA": []}),  # times on T+1 but fewer closes: no answer, not "no pre-market trade"
    (without_closes(SPIKE, -1), {"AAA": []}),  # ... or no closes at all
    (SPIKE, None),  # the split check failed
    (SPIKE, {"BBB": []}),  # ... or left it out
])
def test_a_row_without_an_answer_or_a_split_check_waits_then_is_no_price(resp, events):
    assert row_result(ROW, resp, events, gave_up=False) == {}
    assert row_result(ROW, resp, events, gave_up=True) == {"status": "no_price"}


@pytest.mark.parametrize(("split_day", "status"), [
    (T1, "void"),  # on T+1
    (T, "settled"),  # T's: the build left out a split T-5..T; one Yahoo shows late does not move T+1's bars
    (date(2026, 12, 9), "settled"),  # after T+1: its bars are scaled alike, their changes stand
])
def test_a_split_event_on_t_1_voids_the_row(split_day, status):
    assert row_result(ROW, SPIKE, {"AAA": [(split_day, 0.1)]}, gave_up=False)["status"] == status


# --- the settle's run: one unreadable answer, and a failure of any kind ---


class SettleDb:
    """A connection whose only use is a transaction; the settle's statements answered from `rows` and recorded."""

    def __init__(self, monkeypatch, rows: list[dict]) -> None:
        self.settled: dict[int, dict] = {}
        monkeypatch.setattr(forecast.store, "nights_to_settle", lambda conn, through: [{"day": T, "result_day": T1}])
        monkeypatch.setattr(forecast.store, "open_rows", lambda conn, through: rows)
        monkeypatch.setattr(forecast.store, "settle_row", lambda conn, row_id, **fields: self.settled.update({row_id: fields}))
        monkeypatch.setattr(forecast.store, "close_night", lambda conn, day: False)

    def transaction(self):
        return contextlib.nullcontext()


UNREADABLE = [
    {"meta": {}, "timestamp": [int(et(T1, 4, 0).timestamp())], "indicators": {"quote": [None]}},  # "quote": [null]
    {"meta": {}, "timestamp": [10**15], "indicators": {"quote": [{"close": [1.0]}]}},  # a time out of range
]


def no_splits(symbols, start, end):
    return {s: [DailyRow(T1, 1.0, 1.0)] for s in symbols}


@pytest.mark.parametrize("bad", UNREADABLE)
def test_an_answer_the_settle_cannot_read_leaves_its_row_open_and_the_others_settle(monkeypatch, caplog, bad):
    db = SettleDb(monkeypatch, [{**ROW, "id": 1}, {**ROW, "id": 2, "symbol": "BAD"}])
    asked: list[list[str]] = []

    def daily(symbols, start, end):
        asked.append(list(symbols))
        return no_splits(symbols, start, end)

    with caplog.at_level(logging.WARNING, logger=forecast.__name__):
        got = forecast.settle(db, et(T1, 19, 35).astimezone(UTC), lambda s, r: Scan({"AAA": SPIKE, "BAD": bad}), daily)
    assert (got["settled"], got["open"], got["settle_unreadable"]) == (1, 1, 1)
    assert list(db.settled) == [1] and asked == [["AAA"]]
    [line] = [r.getMessage() for r in caplog.records]  # one line, naming the symbol
    assert "BAD" in line and "\n" not in line and caplog.records[0].exc_info is None


def test_an_unreadable_answer_still_counts_toward_the_5_session_give_up(monkeypatch):
    db = SettleDb(monkeypatch, [{**ROW, "id": 2, "symbol": "BAD"}])
    fifth = date(2026, 12, 15)  # the 5th session after T+1
    got = forecast.settle(db, et(fifth, 19, 35).astimezone(UTC), lambda s, r: Scan({"BAD": UNREADABLE[0]}), no_splits)
    assert got["no_price"] == 1 and db.settled == {2: {"status": "no_price"}}


class Builds:
    """forecast.build recorded instead of run, with a night never stored, one stock listed and no overnight high due."""

    def __init__(self, monkeypatch) -> None:
        self.nights: list[date] = []
        monkeypatch.setattr(forecast.store, "night_stored", lambda conn, day: False)
        monkeypatch.setattr(forecast.store, "overnight_due", lambda conn: [])
        monkeypatch.setattr(forecast.repo, "daytrade_listings", lambda conn: listings("AAA"))
        monkeypatch.setattr(forecast, "build", self.build)

    def build(self, conn, night, universe, scanner, daily, now):
        self.nights.append(night.day)
        return {"built": night.day.isoformat(), "listed": 1}


def run_at(now: datetime) -> dict:
    return forecast.run_job(object(), now.astimezone(UTC), scanner=lambda s: Scan({}), spark=lambda s, r: Scan({}),
                            daily=no_splits, now=lambda: now.astimezone(UTC), clock=lambda: 0.0)


def test_a_settle_failure_is_named_and_that_nights_forecast_is_still_built(monkeypatch):
    def broken(conn, now_utc, spark, daily):
        raise RuntimeError("boom")

    monkeypatch.setattr(forecast, "settle", broken)
    builds = Builds(monkeypatch)
    assert run_at(et(T, 20, 10)) == {"settle_failed": "RuntimeError: boom", "built": "2026-12-07", "listed": 1,
                                     "seconds": 0.0}
    assert builds.nights == [T]


def test_an_overnight_failure_is_named_after_the_build_and_a_missing_column_is_a_skip(monkeypatch):
    builds = Builds(monkeypatch)
    monkeypatch.setattr(forecast, "settle", lambda conn, now_utc, spark, daily: {"settled": 0})

    def broken(conn, fetch):
        raise RuntimeError("boom")

    monkeypatch.setattr(forecast.overnight, "fill", broken)
    assert run_at(et(T, 20, 10)) == {"settled": 0, "built": "2026-12-07", "listed": 1, "seconds": 0.0,
                                     "overnight_failed": "RuntimeError: boom"}

    def missing(conn, fetch):
        raise psycopg.errors.UndefinedColumn('column "overnight_checked_at" does not exist')

    monkeypatch.setattr(forecast.overnight, "fill", missing)
    got = run_at(et(T, 20, 10))
    assert got["overnight_skipped"] == "columns missing: apply migration 0031" and "overnight_failed" not in got
    assert builds.nights == [T, T]


def test_missing_tables_still_reach_main_from_the_settle(monkeypatch):
    def missing(conn, now_utc, spark, daily):
        raise psycopg.errors.UndefinedTable('relation "extended_forecast_days" does not exist')

    monkeypatch.setattr(forecast, "settle", missing)
    builds = Builds(monkeypatch)
    with pytest.raises(psycopg.errors.UndefinedTable):
        run_at(et(T, 20, 10))
    assert builds.nights == []


# --- Yahoo's daily rows ---


def frame(data: dict[str, dict[str, list]], days: list[str]) -> pd.DataFrame:
    """yf.download's group_by="ticker" frame: (ticker, field) columns."""
    return pd.concat({t: pd.DataFrame(cols, index=pd.DatetimeIndex(days, name="Date")) for t, cols in data.items()},
                     axis=1)


def test_parse_daily_keeps_close_volume_and_splits_and_drops_rows_without_a_close():
    wide = frame({
        "BRK-B": {"Close": [2.0, float("nan"), 2.2], "Adj Close": [1.9, 2.0, 2.1], "Volume": [100, 200, 300],
                  "Dividends": [0.0, 0.0, 0.0], "Stock Splits": [0.0, 0.0, 0.04]},
        "OTHER": {"Close": [1.0, 1.0, 1.0], "Volume": [1, 1, 1], "Stock Splits": [0.0, 0.0, 0.0]},
    }, ["2026-12-03", "2026-12-04", "2026-12-07"])
    got = parse_daily(wide, {"BRK-B": "BRK.B"})
    assert got == {"BRK.B": [DailyRow(date(2026, 12, 3), 2.0, 100.0, 0.0), DailyRow(T, 2.2, 300.0, 0.04)]}


def test_parse_daily_keeps_the_through_days_row_without_a_close_with_its_volume_and_split():
    # Yahoo's bar for the day just closed carries its volume and any split before its close (2026-12-08, 8:20 PM)
    wide = frame({"AAA": {"Close": [2.0, float("nan"), float("nan")], "Volume": [100, 200, 300],
                          "Stock Splits": [0.0, 0.0, 0.5]}}, ["2026-12-03", "2026-12-04", "2026-12-07"])
    first, last = parse_daily(wide, {"AAA": "AAA"}, through=T)["AAA"]
    assert first == DailyRow(date(2026, 12, 3), 2.0, 100.0, 0.0)
    assert (last.day, last.volume, last.split) == (T, 300.0, 0.5) and math.isnan(last.close)
    # without `through`, or on another day, a row without a close is still left out
    assert parse_daily(wide, {"AAA": "AAA"})["AAA"] == [first]


def test_parse_daily_keeps_the_through_row_only_with_yahoos_volume_or_a_split():
    # yfinance's frame for a chunk: a failed ticker comes back all NaN on every day the others have, T included
    nan = float("nan")
    wide = frame({
        "GOOD": {"Close": [2.0, nan], "Volume": [100, 300], "Stock Splits": [0.0, 0.0]},
        "FAILED": {"Close": [nan, nan], "Volume": [nan, nan], "Stock Splits": [nan, nan]},
        "SPLIT": {"Close": [2.0, nan], "Volume": [100, nan], "Stock Splits": [0.0, 0.1]},
        "NOBAR": {"Close": [2.0, nan], "Volume": [100, nan], "Stock Splits": [0.0, 0.0]},
    }, ["2026-12-04", "2026-12-07"])
    got = parse_daily(wide, {t: t for t in ("GOOD", "FAILED", "SPLIT", "NOBAR")}, through=T)
    assert set(got) == {"GOOD", "SPLIT", "NOBAR"}  # FAILED is absent, as before: unanswered
    assert [(r.day, r.volume, r.split) for r in got["GOOD"][1:]] == [(T, 300.0, 0.0)]
    assert [(r.day, r.split) for r in got["SPLIT"][1:]] == [(T, 0.1)]  # the settle's split check sees it
    assert [r.day for r in got["NOBAR"]] == [FRI]  # no bar on T


def test_parse_daily_reads_a_single_tickers_flat_frame_and_missing_columns():
    flat = pd.DataFrame({"Close": [2.0, 0.0], "Volume": [float("nan"), 5.0]},
                        index=pd.DatetimeIndex(["2026-12-04", "2026-12-07"]))
    [row] = parse_daily(flat, {"AAA": "AAA"})["AAA"]
    assert (row.day, row.close, row.split) == (FRI, 2.0, 0.0) and math.isnan(row.volume)
    assert parse_daily(pd.DataFrame(), {"AAA": "AAA"}) == {} and parse_daily(None, {}) == {}


def test_yahoo_daily_asks_100_a_request_through_the_end_day_and_stops_after_3_empty_answers():
    asked: list[tuple[list[str], date, date]] = []

    def download(tickers, start, end):
        asked.append((tickers, start, end))
        if len(asked) == 1:
            return frame({t: {"Close": [1.0], "Volume": [10]} for t in tickers}, ["2026-12-07"])
        if len(asked) == 2:
            raise RuntimeError("blocked")  # counted as empty
        return pd.DataFrame()

    pauses: list[float] = []
    symbols = [f"S{k:03d}" for k in range(650)]
    got = yahoo_daily(symbols, date(2026, 9, 1), T, download=download, sleep=pauses.append, pause=3.0)
    assert len(got) == 100 and got["S000"] == [DailyRow(T, 1.0, 10.0, 0.0)]
    assert len(asked) == 4  # the 2nd, 3rd and 4th came back empty: the last 250 were not asked
    assert all(len(t) == 100 for t, _, _ in asked) and asked[0][1:] == (date(2026, 9, 1), T1)  # end exclusive
    assert pauses == [3.0, 3.0, 3.0]


def test_yahoo_daily_keeps_the_end_days_row_without_a_close():
    def download(tickers, start, end):
        return frame({t: {"Close": [1.0, float("nan")], "Volume": [10, 20]} for t in tickers}, ["2026-12-04", "2026-12-07"])

    fri, mon = yahoo_daily(["AAA"], date(2026, 9, 1), T, download=download, sleep=lambda _: None)["AAA"]
    assert fri == DailyRow(FRI, 1.0, 10.0, 0.0) and (mon.day, mon.volume) == (T, 20.0) and math.isnan(mon.close)


# --- main ---


@pytest.mark.parametrize(("summary", "code"), [
    ({"settled": 0, "skipped": "nothing due"}, 0),
    ({"settled": 3, "built": "2026-12-07", "listed": 34}, 0),
    ({"failed": "the build ran past 4:00 AM on the result session"}, 1),
    ({"settle_error": "HTTPError: 429", "built": "2026-12-07", "listed": 34}, 0),  # Yahoo: the rows wait, as the lists
    ({"settle_failed": "RuntimeError: boom", "built": "2026-12-07", "listed": 34}, 1),  # built, but the settle failed
    ({"settled": 3, "overnight_checked": 3, "overnight_high": 2}, 0),
    ({"settled": 3, "overnight_skipped": "no Alpaca keys"}, 0),
    ({"settled": 0, "overnight_checked": 0, "overnight_high": 0, "overnight_error": "HTTPStatusError: HTTP 403"}, 0),
    ({"settled": 3, "overnight_failed": "RuntimeError: boom"}, 1),
])
def test_main_prints_one_json_line_and_fails_only_on_a_failed_summary(monkeypatch, capsys, summary, code):
    asked: list = []
    monkeypatch.setattr(forecast, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(forecast, "run_job", lambda conn, now_utc, overnight_fetch: asked.append(overnight_fetch) or summary)
    monkeypatch.setattr(forecast.overnight, "from_env", lambda: "the fetch")
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert forecast.main() == code
    assert asked == ["the fetch"]  # Alpaca's keys are read from the environment
    out = capsys.readouterr().out
    assert len(out.splitlines()) == 1 and json.loads(out) == summary


def test_main_skips_with_exit_0_until_migration_0027(monkeypatch, capsys):
    def missing(conn, now_utc, overnight_fetch):
        raise psycopg.errors.UndefinedTable('relation "extended_forecast_days" does not exist')

    monkeypatch.setattr(forecast, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(forecast, "run_job", missing)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert forecast.main() == 0
    assert json.loads(capsys.readouterr().out) == {"skipped": "tables missing: apply migration 0027"}


def test_main_lets_any_other_error_fail_the_job(monkeypatch):
    def broken(conn, now_utc, overnight_fetch):
        raise RuntimeError("boom")

    monkeypatch.setattr(forecast, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(forecast, "run_job", broken)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    with pytest.raises(RuntimeError):
        forecast.main()
