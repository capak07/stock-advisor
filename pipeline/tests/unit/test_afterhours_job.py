"""After-hours forecast job: when a night is due or missed, the build's failures and counts, the stored rows, the
settle of one row, the run's order and main. The job against a real database: tests/integration/test_afterhours_db.py.
"""

import contextlib
import dataclasses
import json
import logging
import math
from datetime import UTC, date, datetime, time

import psycopg
import pytest

from advisor.daytrade.scan import Listing
from advisor.extended import afterhours, afterhours_high, afterhours_model
from advisor.extended import afterhours_keep as keep
from advisor.extended.afterhours import (
    BUILD_BY,
    CHANCE_TOP,
    CHECK_NIGHTS,
    CUTOFF,
    DUE_FROM,
    MISSING,
    MOVERS_TOP,
    SCAN_FROM,
    SETTLE_FROM,
    Night,
    build,
    due_night,
    missed_night,
    night_rows,
    row_result,
    settled_through,
)
from advisor.extended.afterhours_rule import Scored410
from advisor.extended.forecast import DAILY_REACH
from advisor.extended.forecast_rule import DailyRow
from advisor.extended.scan import Reading, Scan
from advisor.flags.alpaca import SipBar
from advisor.models import ET, Market
from advisor.schedule import sessions_between

THU, FRI, T, T1 = date(2026, 12, 3), date(2026, 12, 4), date(2026, 12, 7), date(2026, 12, 8)
WED, THANKS, BLACK_FRI, MON = date(2026, 11, 25), date(2026, 11, 26), date(2026, 11, 27), date(2026, 11, 30)


def et(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


# --- which night is due, missed, settled ---


@pytest.mark.parametrize(("now", "expected"), [
    (et(T, 15, 10), None), (et(T, 16, 9, 59), None),
    (et(T, 16, 10), Night(T, et(T, 16, 10))), (et(T, 16, 25), Night(T, et(T, 16, 10))),
    (et(T, 16, 44, 59), Night(T, et(T, 16, 10))), (et(T, 16, 45), None), (et(T, 17, 10), None),
    (et(BLACK_FRI, 16, 10), None),              # a 1 PM close: no list
    (et(THANKS, 16, 10), None), (et(date(2026, 12, 5), 16, 10), None),
    (et(date(2026, 7, 6), 16, 10), Night(date(2026, 7, 6), et(date(2026, 7, 6), 16, 10))),  # summer time
])
def test_the_night_due(now, expected):
    assert due_night(now.astimezone(UTC)) == expected


@pytest.mark.parametrize(("now", "expected"), [
    (et(T, 15, 10), FRI), (et(T, 16, 44, 59), FRI), (et(T, 16, 45), T), (et(T, 17, 10), T), (et(T1, 9, 0), T),
    (et(T1, 16, 45), T1), (et(BLACK_FRI, 17, 0), WED), (et(MON, 10, 0), WED),
])
def test_the_night_missed(now, expected):
    assert missed_night(now.astimezone(UTC)) == expected


@pytest.mark.parametrize(("now", "through"), [
    (et(T, 20, 29, 59), FRI), (et(T, 20, 30), T), (et(T1, 9, 0), T), (et(date(2026, 12, 5), 12, 0), FRI),
])
def test_a_night_settles_from_8_30_pm_on_t(now, through):
    assert settled_through(now.astimezone(UTC)) == through


def test_the_windows_and_the_sizes():
    assert (DUE_FROM, SCAN_FROM, BUILD_BY, SETTLE_FROM, CUTOFF) == (
        time(16, 10), time(16, 11), time(16, 45), time(20, 30), time(16, 10))
    assert (CHANCE_TOP, MOVERS_TOP, CHECK_NIGHTS, MISSING) == (30, 10, 20, "tables missing: apply migration 0028")


# --- the build ---

NIGHT = Night(T, et(T, 16, 10))
NOW = et(T, 16, 20)
SESSIONS = sessions_between(date(2026, 8, 20), T)


def regular(close: float, *extra: tuple[datetime, float]) -> list[tuple[datetime, float]]:
    """T's regular bars at `close` (9:30 AM, 3:00, 3:25 and 3:55 PM), then `extra` (start ET, close)."""
    return [(et(T, 9, 30), close), (et(T, 15, 0), close), (et(T, 15, 25), close), (et(T, 15, 55), close), *extra]


def answer(close: float, bars: list[tuple[datetime, float]], *, day: date = T, **meta) -> dict:
    """A spark response whose close (regularMarketPrice) is on `day`, with `bars` (start ET, close)."""
    return {"meta": {"regularMarketPrice": close, "regularMarketTime": int(et(day, 16, 0).timestamp()),
                     "previousClose": close, "regularMarketVolume": 1e6, "shortName": "Yahoo Name", **meta},
            "timestamp": [int(at.timestamp()) for at, _ in bars],
            "indicators": {"quote": [{"close": [c for _, c in bars]}]}}


def daily_rows(close: float, volume: float = 1e6, *, through: date = FRI) -> list[DailyRow]:
    return [DailyRow(d, close, volume) for d in SESSIONS if d <= through]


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
    """A connection whose only use is a transaction, and store.insert_night and store.keep_night recorded instead
    of written."""

    def __init__(self, monkeypatch) -> None:
        self.nights: list[tuple[dict, list[dict]]] = []
        self.kept: list[tuple] = []
        monkeypatch.setattr(afterhours.store, "insert_night", self.insert)
        monkeypatch.setattr(afterhours.store, "keep_night", self.keep)

    def transaction(self):
        return contextlib.nullcontext()

    def insert(self, conn, day, rows):
        self.nights.append((day, rows))
        return len(rows)

    def keep(self, conn, day, model_version, stocks, inputs):
        self.kept.append((day, model_version, stocks, inputs))
        return True


def built(monkeypatch, answers: dict, rows: dict, symbols=None) -> tuple[dict, dict[str, dict], Fetches]:
    """The build at 4:20 PM: its summary, its stored rows by symbol and the fetches."""
    fetches = Fetches(answers, rows)
    conn = Stored(monkeypatch)
    got = build(conn, NIGHT, listings(*(symbols or answers)), fetches.scanner, fetches.fetch, lambda: NOW)
    stored = {row["symbol"]: row for row in conn.nights[0][1]} if conn.nights else {}
    return got, stored, fetches


P0_ANSWERS = {
    "TWO": answer(2.0, regular(2.0, (et(T, 16, 0), 2.0), (et(T, 16, 5), 2.2))),
    "ONE": answer(3.0, regular(3.0, (et(T, 16, 0), 3.1))),
    "NONE": answer(4.0, regular(4.0)),
}
P0_ROWS = {"TWO": daily_rows(2.0), "ONE": daily_rows(3.0), "NONE": daily_rows(4.0)}


def test_p0_is_the_last_traded_close_of_the_4_00_and_4_05_bars_else_ts_close(monkeypatch):
    got, stored, _ = built(monkeypatch, P0_ANSWERS, P0_ROWS)
    assert got["scored"] == 3
    two, one, none = stored["TWO"], stored["ONE"], stored["NONE"]
    assert (two["p0"], two["p0_at"], two["t_close"]) == (2.2, et(T, 16, 10), 2.0)
    assert two["ah_move"] == pytest.approx(0.1)
    assert (one["p0"], one["p0_at"], one["ah_move"]) == (3.1, et(T, 16, 5), pytest.approx(3.1 / 3.0 - 1))
    assert (none["p0"], none["p0_at"], none["ah_move"]) == (4.0, et(T, 16, 0), None)


def test_a_bar_from_4_10_on_or_off_the_grid_changes_no_stored_row(monkeypatch):
    _, plain, _ = built(monkeypatch, P0_ANSWERS, P0_ROWS)
    later = {}
    for symbol, resp in P0_ANSWERS.items():
        price = resp["meta"]["regularMarketPrice"] * 5
        extra = [(et(T, 16, 10), price), (et(T, 16, 20), price), (et(T, 16, 12, 30), price)]  # the tick off the grid
        later[symbol] = {**resp, "timestamp": resp["timestamp"] + [int(at.timestamp()) for at, _ in extra],
                         "indicators": {"quote": [{"close": resp["indicators"]["quote"][0]["close"]
                                                   + [c for _, c in extra]}]}}
    _, with_later, _ = built(monkeypatch, later, P0_ROWS)
    assert with_later == plain


def test_daily_bars_are_asked_only_for_stocks_in_the_price_band_with_a_trade_by_3_25(monkeypatch):
    answers = {
        "IN": answer(2.0, regular(2.0)),
        "HIGH": answer(25.0, regular(25.0)),  # above the band
        "PENNY": answer(0.1, regular(0.1)),  # below it
        "AHIN": answer(20.5, regular(20.5, (et(T, 16, 5), 19.5))),  # T's close above the band, P0 in it
        "AHOUT": answer(19.5, regular(19.5, (et(T, 16, 5), 20.5))),  # ... and the other way round
        "LATE": answer(2.0, [(et(T, 15, 30), 2.0), (et(T, 15, 55), 2.0)]),  # the first regular trade at 3:30
    }
    _, _, fetches = built(monkeypatch, answers, {})
    assert fetches.daily == [(["AHIN", "IN"], T - DAILY_REACH, T)]
    assert T - DAILY_REACH == date(2026, 8, 29)


def test_ts_close_is_the_scans_and_never_the_daily_bars(monkeypatch):
    # Yahoo's daily bar on T says 2.6: as T's close, the 15% check would drop the stock
    got, stored, _ = built(monkeypatch, {"AAA": answer(2.0, regular(2.0))},
                           {"AAA": [*daily_rows(2.0), DailyRow(T, 2.6, 1e6)]})
    assert got["scored"] == 1 and (stored["AAA"]["t_close"], stored["AAA"]["p0"]) == (2.0, 2.0)


def test_a_stock_is_in_on_the_days_volume_from_the_scans_own_answer(monkeypatch):
    thin = daily_rows(2.0, 31_000.0)  # $62,000 every session through T-1
    answers = {
        "DAY": answer(2.0, regular(2.0), regularMarketVolume=7_000_000),  # $14M on T
        "THIN": answer(2.0, regular(2.0), regularMarketVolume=124_999),   # $249,998 on T
        "NOVOL": answer(2.0, regular(2.0), regularMarketVolume=None),     # no usable volume: T-1 only
        "NEG": answer(2.0, regular(2.0), regularMarketVolume=-5),         # the same
        "PREV": answer(2.0, regular(2.0), regularMarketVolume=None),      # in on T-1, with no volume on T
        "ZERO": answer(2.0, regular(2.0), regularMarketVolume=0),         # traded by 3:25, so 0 is no answer
    }
    rows = {"DAY": thin, "THIN": thin, "NOVOL": thin, "NEG": thin, "PREV": daily_rows(2.0), "ZERO": thin}
    got, stored, _ = built(monkeypatch, answers, rows)
    assert set(stored) == {"DAY", "PREV"}
    assert (got["asked_daily"], got["in_band"], got["scored"]) == (6, 2, 2)
    assert (got["sameday"], got["no_day_volume"]) == (1, 4)
    assert (stored["DAY"]["dollar_volume"], stored["DAY"]["dollar_multiple"]) == (62_000.0, 1.0)  # still T-1's
    assert stored["PREV"]["dollar_volume"] == 2e6


def test_a_volume_of_0_still_lets_a_stock_in_on_t_minus_1(monkeypatch):
    got, stored, _ = built(monkeypatch, {"AAA": answer(2.0, regular(2.0), regularMarketVolume=0)},
                           {"AAA": daily_rows(2.0)})
    assert set(stored) == {"AAA"} and (got["scored"], got["no_day_volume"]) == (1, 1)


def _no_volume_warnings(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records
            if r.levelno == logging.WARNING and "usable day's volume" in r.getMessage()]


def test_more_than_5_percent_of_the_asked_stocks_without_a_days_volume_logs_one_warning(monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=afterhours.log.name)
    symbols = [f"S{k:02d}" for k in range(20)]
    answers = {s: answer(2.0, regular(2.0)) for s in symbols}
    answers["S00"] = answer(2.0, regular(2.0), regularMarketVolume=None)
    answers["S01"] = answer(2.0, regular(2.0), regularMarketVolume=0)  # 2 of 20: 10%
    got, stored, _ = built(monkeypatch, answers, {s: daily_rows(2.0) for s in symbols})
    assert (got["asked_daily"], got["no_day_volume"], len(stored)) == (20, 2, 20)
    assert set(got) == {"universe", "answered", "asked_daily", "daily_on_prev", "in_band", "dropped", "scored",
                        "sameday", "no_day_volume", "partial", "built", "listed", "kept"}
    assert _no_volume_warnings(caplog) == [
        "after-hours forecast: 2 of the 20 stocks asked (10.0%) had no usable day's volume; they were scored on T-1's "
        "dollar volume alone"]


def test_5_percent_or_fewer_without_a_days_volume_logs_nothing(monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=afterhours.log.name)
    symbols = [f"S{k:02d}" for k in range(20)]
    answers = {s: answer(2.0, regular(2.0)) for s in symbols}
    answers["S00"] = answer(2.0, regular(2.0), regularMarketVolume=None)  # 1 of 20: 5%
    got, _, _ = built(monkeypatch, answers, {s: daily_rows(2.0) for s in symbols})
    assert got["no_day_volume"] == 1 and _no_volume_warnings(caplog) == []


def test_a_split_on_t_in_the_daily_bars_drops_the_stock(monkeypatch):
    answers = {"AAA": answer(2.0, regular(2.0)), "BBB": answer(2.0, regular(2.0))}
    rows = {"AAA": [*daily_rows(2.0), DailyRow(T, math.nan, 1e6, 0.5)], "BBB": daily_rows(2.0)}
    got, stored, _ = built(monkeypatch, answers, rows)
    assert (got["dropped"], got["in_band"], got["scored"], set(stored)) == ({"split": 1}, 2, 1, {"BBB"})


def test_too_few_answers_fails_and_writes_nothing():
    fetches = Fetches({"AAA": answer(2.0, regular(2.0))})
    # conn None: any write would fail, so none is attempted
    got = build(None, NIGHT, listings("AAA", *(f"N{k}" for k in range(5))), fetches.scanner, fetches.fetch,
                lambda: NOW)
    assert got["failed"] == "Yahoo answered for only 1 of 6 stocks" and fetches.daily == []


def test_too_few_daily_bars_on_t_minus_1_fails():
    answers = {f"S{k}": answer(2.0, regular(2.0)) for k in range(6)}
    rows = {s: [DailyRow(T, 2.0, 1e6)] for s in answers}  # T's bar only
    rows["S0"] = daily_rows(2.0)
    fetches = Fetches(answers, rows)
    got = build(None, NIGHT, listings(*answers), fetches.scanner, fetches.fetch, lambda: NOW)
    assert got["failed"] == "Yahoo's daily bars held T-1 for only 1 of 6 stocks" and got["daily_on_prev"] == 1


# Yahoo's blank T-1 bar (2026-12-23: at 4:11 PM its daily bars held Tuesday's close for 12 of 3,079 stocks)


class Fill:
    """Alpaca's day fill: T-1's bar at 2.0 on 3,000,000 shares for every stock asked but those in `without`."""

    def __init__(self, without: tuple[str, ...] = (), error: Exception | None = None) -> None:
        self.without, self.error = without, error
        self.asked: list[tuple[list[str], date]] = []

    def __call__(self, symbols, day):
        self.asked.append((list(symbols), day))
        if self.error is not None:
            raise self.error
        return {s: SipBar(et(day, 0, 0).astimezone(UTC), 2.1, 2.0, 3e6) for s in symbols if s not in self.without}


def blank_friday() -> tuple[dict, dict]:
    """Six stocks: S0 with Friday's bar, S1 to S4 with bars through Thursday and T's, S5 with no daily bars."""
    answers = {f"S{k}": answer(2.0, regular(2.0)) for k in range(6)}
    rows = {s: [*daily_rows(2.0, through=THU), DailyRow(T, math.nan, 1e6)] for s in answers}
    rows["S0"] = daily_rows(2.0)
    del rows["S5"]
    return answers, rows


def test_yahoos_blank_t_minus_1_bars_are_filled_from_alpaca_and_the_night_is_built(monkeypatch):
    answers, rows = blank_friday()
    fetches, conn, fill = Fetches(answers, rows), Stored(monkeypatch), Fill(without=("S4",))
    got = build(conn, NIGHT, listings(*answers), fetches.scanner, fetches.fetch, lambda: NOW, fill)
    assert fill.asked == [(["S1", "S2", "S3", "S4"], FRI)]  # with daily bars, without Friday's; S5 has none to add to
    assert (got["built"], got["daily_on_prev"], got["daily_filled"], got["scored"], got["partial"]) == (
        "2026-12-07", 1, 3, 4, True)  # 4 of 6 hold Friday now: over 20%, under 80%
    stored = {row["symbol"]: row for row in conn.nights[0][1]}
    assert set(stored) == {"S0", "S1", "S2", "S3"}
    assert (stored["S0"]["dollar_volume"], stored["S1"]["dollar_volume"]) == (2e6, 6e6)  # Friday's: Yahoo's, Alpaca's
    assert stored["S1"]["day_change"] == stored["S0"]["day_change"] == pytest.approx(0.0)  # from Friday's close, 2.0


def test_the_fill_is_not_asked_while_yahoo_holds_t_minus_1_for_80_percent(monkeypatch):
    answers = {f"S{k}": answer(2.0, regular(2.0)) for k in range(5)}
    rows = {s: daily_rows(2.0) for s in answers}
    rows["S4"] = daily_rows(2.0, through=THU)  # 4 of 5: one stock without Friday's bar is its own affair
    fetches, fill = Fetches(answers, rows), Fill()
    got = build(Stored(monkeypatch), NIGHT, listings(*answers), fetches.scanner, fetches.fetch, lambda: NOW, fill)
    assert fill.asked == [] and "daily_filled" not in got and (got["daily_on_prev"], got["partial"]) == (4, False)


def test_a_fill_that_fails_or_gives_too_little_leaves_the_build_failed():
    answers, rows = blank_friday()
    fetches = Fetches(answers, rows)
    down = Fill(error=RuntimeError("Alpaca down"))
    got = build(None, NIGHT, listings(*answers), fetches.scanner, fetches.fetch, lambda: NOW, down)
    assert got["failed"] == "Yahoo's daily bars held T-1 for only 1 of 6 stocks"
    assert got["daily_fill_error"] == "RuntimeError: Alpaca down" and "daily_filled" not in got
    none = Fill(without=("S1", "S2", "S3", "S4"))
    got = build(None, NIGHT, listings(*answers), fetches.scanner, fetches.fetch, lambda: NOW, none)
    assert (got["failed"], got["daily_filled"]) == ("Yahoo's daily bars held T-1 for only 1 of 6 stocks", 0)


def test_a_daily_fetch_error_fails_with_its_name():
    fetches = Fetches({"AAA": answer(2.0, regular(2.0))}, error=RuntimeError("Yahoo down"))
    got = build(None, NIGHT, listings("AAA"), fetches.scanner, fetches.fetch, lambda: NOW)
    assert got["failed"] == "daily bars: RuntimeError: Yahoo down"


def test_no_active_us_stocks_fails():
    assert build(None, NIGHT, [], None, None, None) == {"universe": 0, "failed": "no active US stocks in symbols"}


@pytest.mark.parametrize("ends", [
    [et(T, 16, 45)],  # the scan ended at 4:45 PM
    [et(T, 16, 44), et(T, 16, 45)],  # ... or the rest of the build did, just before the write
])
def test_a_build_past_4_45_writes_nothing(ends):
    fetches = Fetches({"AAA": answer(2.0, regular(2.0))}, {"AAA": daily_rows(2.0)})
    clock = iter(ends)
    got = build(None, NIGHT, listings("AAA"), fetches.scanner, fetches.fetch, lambda: next(clock))
    assert got["failed"] == "the build ran past 4:45 PM" and "built" not in got
    assert next(clock, None) is None  # the clock was read after the scan and just before the write


def test_under_80_percent_answered_is_stored_partial(monkeypatch):
    answers = {f"S{k}": answer(2.0, regular(2.0)) for k in range(4)}
    got, _, _ = built(monkeypatch, answers, {s: daily_rows(2.0) for s in answers}, [*answers, "N0", "N1"])
    assert (got["answered"], got["partial"], got["built"], got["listed"]) == (4, True, "2026-12-07", 4)


def test_one_stocks_odd_answer_is_counted_and_the_others_still_score(monkeypatch):
    answers = {f"S{k}": answer(2.0, regular(2.0)) for k in range(5)}
    answers["ODD"] = {**answer(2.0, regular(2.0)), "indicators": {"quote": [None]}}  # "quote": [null]
    got, stored, _ = built(monkeypatch, answers, {s: daily_rows(2.0) for s in answers})
    assert (got["answered"], got["dropped"], got["scored"], got["partial"]) == (5, {"error": 1}, 5, False)
    assert "ODD" not in stored


def test_a_t_close_that_is_not_a_positive_number_is_counted_and_never_scored(monkeypatch):
    # the scan's reading gives only a positive close today; the build must not rely on it (a NaN would be scored)
    real_reading, real_score = afterhours.reading, afterhours.score
    closes: list[float] = []

    def reading(resp, day, window):
        got = real_reading(resp, day, window)
        return got if "bad" not in resp else dataclasses.replace(got, base_close=resp["bad"])

    def score(t, t_close, *args):
        closes.append(t_close)
        return real_score(t, t_close, *args)

    monkeypatch.setattr(afterhours, "reading", reading)
    monkeypatch.setattr(afterhours, "score", score)
    answers = {f"S{k}": answer(2.0, regular(2.0)) for k in range(4)}
    answers |= {f"BAD{k}": {**answer(2.0, regular(2.0)), "bad": bad}
                for k, bad in enumerate([math.nan, math.inf, 0.0, -1.0, None])}
    got, stored, fetches = built(monkeypatch, answers, {s: daily_rows(2.0) for s in answers})
    assert (got["answered"], got["dropped"], got["scored"]) == (4, {"error": 5}, 4)
    assert closes == [2.0] * 4 and set(stored) == {"S0", "S1", "S2", "S3"}
    assert fetches.daily[0][0] == ["S0", "S1", "S2", "S3"]


# --- the stored rows ---


def scored(raw: float, day_change: float | None, p0: float = 1.0) -> Scored410:
    """A scored stock whose (patched) raw chance is `raw`."""
    features = {name: None for name in afterhours_model.FEATURES} | {"rel_dv": raw}
    return Scored410(features=features, p0=p0, has_ah=p0 != 1.0, t_close=1.0, day_change=day_change,
                     ah_move=p0 - 1.0 if p0 != 1.0 else None, dollar_volume=1e6, dollar_multiple=None)


def quote_of(s: Scored410, name: str | None = None) -> Reading:
    return Reading(base_close=s.t_close, base_at=et(T, 16, 0), prev_close=None, volume=None, name=name,
                   price=s.p0 if s.has_ah else None, price_at=et(T, 16, 10) if s.has_ah else None)


HIGH_STOCKS = {"AAA": scored(0.3, 0.1), "BBB": scored(0.2, 0.5), "CCC": scored(0.1, 0.2)}


def high_rows(monkeypatch) -> dict[str, dict]:
    monkeypatch.setattr(afterhours_model, "raw_chance", lambda features: features["rel_dv"])
    monkeypatch.setattr(afterhours_model, "linear", lambda features: 0.0)  # inside the likely high's tested range
    quotes = {s: quote_of(v) for s, v in HIGH_STOCKS.items()}
    return {r["symbol"]: r for r in night_rows(NIGHT, quotes, HIGH_STOCKS, {})}


def test_each_stored_row_carries_its_likely_high(monkeypatch):
    rows = high_rows(monkeypatch)
    assert set(rows) == set(HIGH_STOCKS)
    for symbol, r in rows.items():  # every stored row
        assert r["likely_high"] == afterhours_high.likely_high(HIGH_STOCKS[symbol].features) > -1


def test_a_likely_high_that_cannot_be_computed_is_none_and_the_row_is_still_stored(monkeypatch, caplog):
    real = afterhours_high.likely_high

    def flaky(features):
        if features["rel_dv"] == 0.2:
            raise ValueError("boom")
        return None if features["rel_dv"] == 0.1 else real(features)

    monkeypatch.setattr(afterhours_high, "likely_high", flaky)
    caplog.set_level(logging.WARNING, logger=afterhours.log.name)
    rows = high_rows(monkeypatch)
    assert rows["AAA"]["likely_high"] == real(HIGH_STOCKS["AAA"].features)
    assert rows["BBB"]["likely_high"] is None and rows["CCC"]["likely_high"] is None and len(rows) == 3
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]  # BBB raised; CCC's None is no error
    assert len(warnings) == 1 and "BBB" in warnings[0].getMessage()


def test_the_stored_rows_are_the_30_highest_chances_and_the_10_biggest_movers_at_3_30(monkeypatch):
    monkeypatch.setattr(afterhours_model, "raw_chance", lambda features: features["rel_dv"])
    stocks = {f"C{k:02d}": scored((k + 1) / 100, 0.0) for k in range(32)}  # chances rise with k
    stocks["C30"] = scored(0.32, 0.0, p0=1.05)  # ties C31's 0.32: the bigger move from T's close first
    stocks["C31"] = scored(0.32, 0.0, p0=1.01)
    stocks |= {f"M{k:02d}": scored(0.0, 0.5 - k / 100) for k in range(11)}  # the movers, the lowest chances
    stocks["M08"] = scored(0.0, stocks["M07"].day_change)  # ties M07's change: by symbol
    stocks["NOCHG"] = scored(0.001, None)  # no change known: the movers' last
    stocks["BOTH"] = scored(0.9, 0.9)
    assert len(stocks) == 45
    quotes = {s: quote_of(v, "Yahoo Name" if s == "BOTH" else None) for s, v in stocks.items()}
    rows = night_rows(NIGHT, quotes, stocks, {s: f"{s} Inc." for s in stocks})
    by = {row["symbol"]: row for row in rows}
    assert len(rows) == CHANCE_TOP + MOVERS_TOP - 1 and len(by) == len(rows)  # BOTH is in both
    assert [row["chance_rank"] for row in rows[:CHANCE_TOP]] == list(range(1, CHANCE_TOP + 1))
    assert [row["symbol"] for row in rows[:4]] == ["BOTH", "C30", "C31", "C29"]
    assert rows[CHANCE_TOP - 1]["symbol"] == "C03" and "C02" not in by
    movers = [(row["symbol"], row["move_rank"]) for row in rows if row["chance_rank"] is None]
    assert movers == [(f"M{k:02d}", k + 2) for k in range(9)]  # M07 and M08 tie: by symbol
    assert "M09" not in by and "NOCHG" not in by
    assert (by["BOTH"]["chance_rank"], by["BOTH"]["move_rank"], by["BOTH"]["name"]) == (1, 1, "Yahoo Name")
    assert by["C30"]["name"] == "C30 Inc." and by["C30"]["p0_at"] == et(T, 16, 10)
    assert by["C29"]["p0_at"] == et(T, 16, 0)
    for row in rows:
        assert row["raw_chance"] == stocks[row["symbol"]].features["rel_dv"]
        assert row["chance"] == afterhours_model.calibrated(row["raw_chance"])


# --- the kept night ---


def keeping(monkeypatch, conn: Stored | None = None) -> tuple[dict, Stored]:
    """The build of the three P0 stocks at 4:20 PM: its summary and the connection."""
    fetches = Fetches(P0_ANSWERS, P0_ROWS)
    conn = conn or Stored(monkeypatch)
    return build(conn, NIGHT, listings(*P0_ANSWERS), fetches.scanner, fetches.fetch, lambda: NOW), conn


def test_the_build_keeps_every_scored_stock_once_the_night_is_stored(monkeypatch):
    got, conn = keeping(monkeypatch)
    assert (got["built"], got["listed"], got["kept"]) == ("2026-12-07", 3, 3)
    ((day, version, stocks, inputs),) = conn.kept
    assert (day, version, stocks) == (T, afterhours_model.VERSION, 3)
    night = keep.unpack(inputs)
    assert night["symbols"] == ["NONE", "ONE", "TWO"] and night["p0"] == [4.0, 3.1, 2.2]
    assert night["has_ah"] == [False, True, True] and len(night["x"]) == 16


def test_a_night_another_run_stored_first_is_not_kept_again(monkeypatch):
    conn = Stored(monkeypatch)
    monkeypatch.setattr(afterhours.store, "insert_night", lambda conn, day, rows: None)
    got, conn = keeping(monkeypatch, conn)
    assert got["already_stored"] == "2026-12-07" and "kept" not in got and conn.kept == []


def test_a_night_already_kept_says_nothing(monkeypatch):
    conn = Stored(monkeypatch)
    monkeypatch.setattr(afterhours.store, "keep_night", lambda conn, *night: False)
    got, _ = keeping(monkeypatch, conn)
    assert got["built"] == "2026-12-07" and "kept" not in got and "keep_failed" not in got


@pytest.mark.parametrize(("error", "named"), [
    (RuntimeError("disk full"), {"keep_failed": "RuntimeError: disk full"}),
    (psycopg.errors.UndefinedTable("no such table"), {"keep_skipped": "table missing: apply migration 0045"}),
])
def test_keeping_that_fails_is_named_and_the_night_stays_built(monkeypatch, error, named):
    conn = Stored(monkeypatch)

    def broken(conn, *night):
        raise error

    monkeypatch.setattr(afterhours.store, "keep_night", broken)
    got, conn = keeping(monkeypatch, conn)
    assert (got["built"], got["listed"]) == ("2026-12-07", 3) and len(conn.nights) == 1
    assert {k: v for k, v in got.items() if k.startswith("keep")} == named


# --- settling one row ---

ROW = {"id": 1, "symbol": "AAA", "day": T, "p0": 1.0}


def evening(*bars: tuple[date, int, int, float | None]) -> dict:
    return {"meta": {}, "timestamp": [int(et(d, hh, mm).timestamp()) for d, hh, mm, _ in bars],
            "indicators": {"quote": [{"close": [c for *_, c in bars]}]}}


SPIKE = evening((T, 16, 0, 1.0), (T, 16, 5, 1.0), (T, 16, 10, 1.12), (T, 16, 15, 1.0), (T, 16, 20, 1.11),
                (T, 19, 55, 1.05))
SETTLED = {"end_price": 1.05, "end_change": pytest.approx(0.05), "high_change": pytest.approx(0.12),
           "spiked": True, "status": "settled"}


def without_closes(resp: dict, keep: int) -> dict:
    """`resp` with only its first `keep` closes (none at all when `keep` is negative)."""
    closes = resp["indicators"]["quote"][0]["close"]
    quote = {"close": closes[:keep]} if keep >= 0 else {}
    return {**resp, "indicators": {"quote": [quote]}}


def test_on_t_a_row_settles_without_a_split_check():
    assert row_result(ROW, SPIKE, None, gave_up=False, late=False) == SETTLED


@pytest.mark.parametrize("events", [None, {"BBB": []}])
def test_a_late_row_waits_without_the_split_check_and_is_no_price_once_given_up(events):
    assert row_result(ROW, SPIKE, events, gave_up=False, late=True) == {}
    assert row_result(ROW, SPIKE, events, gave_up=True, late=True) == {"status": "no_price"}
    assert row_result(ROW, SPIKE, {"AAA": []}, gave_up=False, late=True) == SETTLED


@pytest.mark.parametrize(("split_day", "status"), [
    (T1, "void"), (date(2026, 12, 9), "void"),  # after T: T's bars as Yahoo now gives them are scaled
    (T, "settled"), (FRI, "settled"),  # on T or before: the build left such a stock out; the evening's bars stand
])
def test_a_split_dated_after_t_voids_a_late_row(split_day, status):
    assert row_result(ROW, SPIKE, {"AAA": [(split_day, 0.1)]}, gave_up=False, late=True)["status"] == status


@pytest.mark.parametrize("resp", [
    None,  # Yahoo left it out
    evening((T1, 16, 10, 1.0)),  # its answer holds no bar dated T
    without_closes(SPIKE, 3),  # bars on T but fewer closes: no answer, not "no trade from 4:10"
    without_closes(SPIKE, -1),  # ... or no closes at all
])
@pytest.mark.parametrize("late", [False, True])
def test_an_answer_that_does_not_reach_t_waits_then_is_no_price_never_no_trade(resp, late):
    assert row_result(ROW, resp, {"AAA": []}, gave_up=False, late=late) == {}
    assert row_result(ROW, resp, {"AAA": []}, gave_up=True, late=late) == {"status": "no_price"}


def test_bars_only_before_4_10_give_no_trade():
    early = evening((T, 15, 55, 1.0), (T, 16, 0, 1.5), (T, 16, 5, 1.5))
    assert row_result(ROW, early, None, gave_up=False, late=False) == {"status": "no_trade", "spiked": False}


# --- the run's order and main ---


class Job:
    """afterhours.build, afterhours.settle and afterhours.label recorded instead of run, a night never stored, one
    stock listed."""

    def __init__(self, monkeypatch, settle=None, label=None) -> None:
        self.events: list[tuple] = []
        monkeypatch.setattr(afterhours.store, "night_stored", lambda conn, day: False)
        monkeypatch.setattr(afterhours.repo, "daytrade_listings", lambda conn: listings("AAA"))
        monkeypatch.setattr(afterhours, "build", self.build)
        monkeypatch.setattr(afterhours, "settle", settle or self.settle)
        monkeypatch.setattr(afterhours, "label", label or self.label)

    def build(self, conn, night, universe, scanner, daily, now, fill=None):
        self.events.append(("build", night.day))
        self.fill = fill
        return {"built": night.day.isoformat(), "listed": 1}

    def settle(self, conn, now_utc, spark, daily):
        self.events.append(("settle",))
        return {"settled": 0}

    def label(self, conn, now_utc, spark):
        self.events.append(("label",))
        return {}

    def sleep(self, seconds):
        self.events.append(("sleep", seconds))

    def run(self, now: datetime, **more) -> dict:
        return afterhours.run_job(object(), now.astimezone(UTC), scanner=lambda s: Scan({}),
                                  spark=lambda s, r: Scan({}), daily=lambda s, a, b: {},
                                  now=lambda: now.astimezone(UTC), sleep=self.sleep, clock=lambda: 0.0, **more)


def test_it_waits_until_4_11_before_the_scan(monkeypatch):
    job = Job(monkeypatch)
    job.run(et(T, 16, 10, 20))
    assert job.events == [("sleep", 40.0), ("build", T), ("settle",), ("label",)]


def test_started_after_4_11_it_does_not_wait(monkeypatch):
    job = Job(monkeypatch)
    assert job.run(et(T, 16, 11, 30)) == {"built": "2026-12-07", "listed": 1, "settled": 0, "seconds": 0.0}
    assert job.events == [("build", T), ("settle",), ("label",)]


def test_the_run_gives_the_build_its_fill_and_none_without_one(monkeypatch):
    job = Job(monkeypatch)
    job.run(et(T, 16, 12))
    assert job.fill is None
    job.run(et(T, 16, 12), fill="the fill")
    assert job.fill == "the fill"


def test_a_failed_settle_is_named_and_the_night_is_still_built(monkeypatch):
    def broken(conn, now_utc, spark, daily):
        raise RuntimeError("boom")

    job = Job(monkeypatch, settle=broken)
    assert job.run(et(T, 16, 12)) == {"built": "2026-12-07", "listed": 1, "settle_failed": "RuntimeError: boom",
                                      "seconds": 0.0}
    assert job.events == [("build", T), ("label",)]  # the kept nights are still labelled


@pytest.mark.parametrize(("error", "named"), [
    (RuntimeError("boom"), {"keep_failed": "RuntimeError: boom"}),
    (psycopg.errors.UndefinedTable("no such table"), {"keep_skipped": "table missing: apply migration 0045"}),
])
def test_a_failed_label_is_named_and_the_night_is_still_built_and_settled(monkeypatch, error, named):
    def broken(conn, now_utc, spark):
        raise error

    job = Job(monkeypatch, label=broken)
    assert job.run(et(T, 16, 12)) == {"built": "2026-12-07", "listed": 1, "settled": 0, **named, "seconds": 0.0}
    assert job.events == [("build", T), ("settle",)]


def test_the_labels_are_read_with_the_settles_spark(monkeypatch):
    seen = []
    job = Job(monkeypatch, label=lambda conn, now_utc, spark: seen.append(spark("symbols", "2d")) or {})
    job.run(et(T, 16, 12))
    assert seen == [Scan({})]


def run_main(monkeypatch, capsys, run_job) -> tuple[int, dict]:
    monkeypatch.setattr(afterhours, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(afterhours, "run_job", run_job)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    code = afterhours.main()
    out = capsys.readouterr().out
    assert len(out.splitlines()) == 1
    return code, json.loads(out)


def test_main_gives_the_run_alpacas_daily_bars_as_the_fill(monkeypatch, capsys):
    seen = {}
    monkeypatch.setattr(afterhours.alpaca, "from_env", lambda timeframe: f"the {timeframe} fetch")
    monkeypatch.setattr(afterhours, "day_fill", lambda fetch: ("a fill on", fetch))

    def run_job(conn, now_utc, **more):
        seen.update(more)
        return {"skipped": "nothing due"}

    assert run_main(monkeypatch, capsys, run_job) == (0, {"skipped": "nothing due"})
    assert seen == {"fill": ("a fill on", "the 1Day fetch")}


def test_main_exits_0_and_says_so_while_the_tables_are_missing(monkeypatch, capsys):
    def missing(conn, now_utc, **more):
        raise psycopg.errors.UndefinedTable('relation "afterhours_forecast_days" does not exist')

    assert run_main(monkeypatch, capsys, missing) == (0, {"skipped": "tables missing: apply migration 0028"})


def test_main_exits_1_on_a_failed_build(monkeypatch, capsys):
    summary = {"universe": 6, "failed": "the build ran past 4:45 PM", "settled": 0}
    assert run_main(monkeypatch, capsys, lambda conn, now_utc, **more: summary) == (1, summary)


def test_main_exits_1_on_a_failed_settle(monkeypatch, capsys):
    summary = {"built": "2026-12-07", "listed": 34, "settle_failed": "RuntimeError: boom"}
    assert run_main(monkeypatch, capsys, lambda conn, now_utc, **more: summary) == (1, summary)


def test_main_exits_1_when_a_night_was_not_kept_or_not_labelled(monkeypatch, capsys):
    summary = {"built": "2026-12-07", "listed": 34, "settled": 0, "keep_failed": "RuntimeError: boom"}
    assert run_main(monkeypatch, capsys, lambda conn, now_utc, **more: summary) == (1, summary)


@pytest.mark.parametrize("summary", [
    {"skipped": "nothing due", "settled": 0},
    {"missed": "2026-12-07", "skipped": "nothing due", "settled": 0},  # a missed night is not a failure
    {"skipped": "nothing due", "settle_error": "HTTPError: 429", "open": 3},  # Yahoo: the rows wait
    {"skipped": "nothing due", "settled": 0, "label_error": "HTTPError: 429", "label_waiting": 1},  # as the night
    {"built": "2026-12-07", "listed": 34, "keep_skipped": "table missing: apply migration 0045"},  # before 0045
])
def test_main_exits_0_when_nothing_is_due(monkeypatch, capsys, summary):
    assert run_main(monkeypatch, capsys, lambda conn, now_utc, **more: summary) == (0, summary)
