"""The Pre-market movers job without a database: the open slot, a build's rows, a scan past the open, and main."""

import contextlib
import json
from datetime import UTC, date, datetime, time
from time import sleep

import psycopg
import pytest

from advisor.daytrade.scan import Listing
from advisor.extended.scan import Reading, Scan
from advisor.models import Market
from advisor.movers import job
from advisor.movers.job import Due, build, due_build, list_rows
from advisor.movers.rule import Candidate
from movers_data import D, J, answer, et, every5

# --- which slot is open ---


def test_the_slots_the_last_start_and_the_missing_tables_message():
    assert job.SLOTS == (
        "07:00", "07:05", "07:10", "07:15", "07:20", "07:25", "07:30", "07:35", "07:40", "07:45", "07:50", "07:55",
        "08:00", "08:05", "08:10", "08:15", "08:20", "08:25", "08:30", "08:35", "08:40", "08:45", "08:50", "08:55",
        "09:00")
    assert job.LAST_START == time(9, 15)
    assert job.MISSING == "tables missing: apply migration 0030"


@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # Tuesdays: New York on EST, then on EDT
@pytest.mark.parametrize(("hh", "mm", "slot"), [
    (6, 59, None), (7, 0, "07:00"), (7, 4, "07:00"), (7, 5, "07:05"), (7, 29, "07:25"), (7, 30, "07:30"),
    (7, 36, "07:35"), (7, 59, "07:55"), (8, 0, "08:00"), (8, 17, "08:15"), (8, 30, "08:30"), (8, 34, "08:30"),
    (8, 35, "08:35"), (8, 44, "08:40"), (8, 55, "08:55"), (8, 59, "08:55"),
    (9, 0, "09:00"), (9, 14, "09:00"), (9, 15, None), (9, 30, None), (16, 35, None),
])
def test_the_slot_open_at_each_edge_in_both_dst_offsets(day, hh, mm, slot):
    now = et(day, hh, mm).astimezone(UTC)
    got = due_build(now)
    assert (got and got.slot) == slot
    assert got is None or (got.day, got.cutoff, got.label) == (day, now, f"{day.isoformat()} {slot}")


def test_the_last_second_of_a_slot_is_still_that_slot():
    assert due_build(et(D, 7, 4, 59).astimezone(UTC)).slot == "07:00"
    assert due_build(et(D, 7, 29, 59).astimezone(UTC)).slot == "07:25"
    assert due_build(et(D, 9, 14, 59).astimezone(UTC)).slot == "09:00"


@pytest.mark.parametrize(("now", "slot"), [
    (datetime(2026, 12, 8, 11, 1, tzinfo=UTC), None),  # 6:01 AM EST: summer's 7:01 start, in winter
    (datetime(2026, 12, 8, 12, 1, tzinfo=UTC), "07:00"),
    (datetime(2026, 12, 8, 14, 1, tzinfo=UTC), "09:00"),
    (datetime(2026, 7, 7, 11, 1, tzinfo=UTC), "07:00"),
    (datetime(2026, 7, 7, 13, 31, tzinfo=UTC), None),  # 9:31 AM EDT
    (datetime(2026, 7, 7, 14, 1, tzinfo=UTC), None),  # 10:01 AM EDT: winter's 9:01 start, in summer
])
def test_a_start_in_the_other_offsets_hour_is_judged_on_new_york_time(now, slot):
    got = due_build(now)
    assert (got and got.slot) == slot


@pytest.mark.parametrize(("day", "base"), [
    (date(2026, 12, 7), date(2026, 12, 4)),  # Monday: from Friday's close
    (date(2026, 11, 27), date(2026, 11, 25)),  # the day after Thanksgiving, a 1:00 PM close: from Wednesday's
    (date(2026, 7, 6), date(2026, 7, 2)),  # after the Friday July 3 holiday
])
def test_the_base_day_is_the_session_before(day, base):
    now = et(day, 8, 1).astimezone(UTC)
    assert due_build(now) == Due(day, "08:00", base, now)


@pytest.mark.parametrize("day", [date(2026, 11, 26), date(2026, 12, 5), date(2026, 12, 6)])  # Thanksgiving, Sat, Sun
def test_nothing_is_built_on_a_day_without_a_session(day):
    assert due_build(et(day, 8, 1).astimezone(UTC)) is None


# --- a build's rows ---


DUE = Due(D, "07:30", J, et(D, 7, 31))


def cand(base: float, price: float, *, active: int = 6, volume: float | None = 30_000.0,
         name: str | None = "Yahoo Name") -> Candidate:
    return Candidate(Reading(base, et(J, 16, 0), base, volume, name, price, et(D, 7, 30), 7, (price,) * 3), active)


def test_a_builds_rows_are_the_matched_stocks_ranked_by_move():
    found = {"BBB": cand(2.0, 2.6), "AAA": cand(1.0, 1.5, name=None, volume=None), "BIG": cand(30.0, 40.0),
             "FLAT": cand(2.0, 2.05), "QUIET": cand(2.0, 2.6, active=4)}
    counts, rows = list_rows(DUE, found, {"AAA": "Aaa Inc.", "BBB": "Bbb Inc."}, {})
    assert counts == {"matched": 2, "dropped_split": 0, "listed": 2}
    assert rows[0] == {"day": D, "symbol": "AAA", "name": "Aaa Inc.", "base_close": 1.0, "base_dollar": None,
                       "rank": 1, "price": 1.5, "price_at": et(D, 7, 30), "move": pytest.approx(0.5), "active": 6}
    assert (rows[1]["symbol"], rows[1]["rank"], rows[1]["name"], rows[1]["base_dollar"]) == (
        "BBB", 2, "Yahoo Name", 60_000.0)


def test_only_the_top_thirty_are_kept_and_a_split_is_dropped_before_the_cut():
    found = {f"S{k:02d}": cand(1.0, 1.2 + k / 100) for k in range(32)}
    events = {"S31": [(D, 0.1)], "S30": [(J, 0.1)]}  # dated today: dropped; dated on the base day: kept
    counts, rows = list_rows(DUE, found, {}, events)
    assert counts == {"matched": 32, "dropped_split": 1, "listed": 30}
    assert [r["rank"] for r in rows] == list(range(1, 31))
    assert (rows[0]["symbol"], rows[-1]["symbol"]) == ("S30", "S01")


def test_without_a_split_check_only_a_move_of_300_percent_or_more_is_dropped():
    found = {"AAA": cand(1.0, 1.5), "HUGE": cand(0.5, 12.5), "EDGE": cand(1.0, 4.0), "BIG": cand(1.0, 3.9)}
    counts, rows = list_rows(DUE, found, {}, None)  # the split check failed
    assert [r["symbol"] for r in rows] == ["BIG", "AAA"] and counts["dropped_split"] == 2
    counts, rows = list_rows(DUE, found, {}, {"HUGE": []})  # it answered for HUGE alone: EDGE (+300%) is unchecked
    assert [r["symbol"] for r in rows] == ["HUGE", "BIG", "AAA"] and counts["dropped_split"] == 1


def test_a_scan_that_ends_at_the_open_writes_nothing_and_fails():
    def splits(symbols):
        raise AssertionError("not asked after a scan past the open")

    # a trade in each of the six bars from 8:40 to 9:05, up 20%: matched at the 9:14 cutoff
    answers = {"AAA": answer(2.00, every5((8, 40), (9, 5), 2.40))}
    got = build(None, Due(D, "09:00", J, et(D, 9, 14)), [Listing("AAA", Market.US, "Aaa Inc.")],
                lambda symbols: Scan(answers), splits, lambda: et(D, 9, 30))  # conn None: any write would fail
    assert got == {"built": None, "universe": 1, "answered": 1, "partial": False,
                   "failed": "the scan ran past the 9:30 open"}


def test_an_empty_universe_fails_before_any_scan():
    def scanner(symbols):
        raise AssertionError("no scan without stocks")

    got = build(None, DUE, [], scanner, scanner, lambda: et(D, 7, 35))
    assert got == {"built": None, "universe": 0, "failed": "no active US stocks in symbols"}


# --- the headline check ---

SINCE, UNTIL = et(J, 16, 0), et(D, 8, 37)


def item(title: str, url: str, at: datetime) -> dict:
    return {"title": title, "url": url, "published_at": at.isoformat(), "outlet": "Yahoo Finance"}


def test_each_listed_stock_gets_its_newest_headline_or_a_checked_none():
    asked = []

    def latest(symbol, since, until):
        asked.append((symbol, since, until))
        return {"AAA": item("Aaa wins a contract", "https://finance.yahoo.com/a", et(D, 8, 30)), "BBB": None}[symbol]

    got = job.check_news(["AAA", "BBB"], SINCE, UNTIL, latest)
    assert sorted(asked) == [("AAA", SINCE, UNTIL), ("BBB", SINCE, UNTIL)]
    assert got == {
        "AAA": {"news_title": "Aaa wins a contract", "news_url": "https://finance.yahoo.com/a",
                "news_at": et(D, 8, 30), "news_checked_at": UNTIL},
        "BBB": {"news_title": None, "news_url": None, "news_at": None, "news_checked_at": UNTIL},
    }


def test_a_failed_or_slow_check_leaves_the_stock_unchecked():
    def latest(symbol, since, until):
        if symbol == "BAD":
            raise OSError("feed down")
        if symbol == "SLOW":
            sleep(0.5)
        return None

    got = job.check_news(["BAD", "SLOW", "OK"], SINCE, UNTIL, latest, budget=0.2)
    assert list(got) == ["OK"]


def test_only_a_web_link_is_kept_and_a_long_title_is_cut():
    def latest(symbol, since, until):
        return item("x" * 500, "javascript:alert(1)", et(D, 8, 0))

    got = job.check_news(["AAA"], SINCE, UNTIL, latest)["AAA"]
    assert got["news_url"] is None and got["news_title"] == "x" * job.TITLE_CHARS


def test_a_build_checks_the_news_of_its_listed_stocks_from_the_base_days_close():
    stored = {}

    class Conn:
        def transaction(self):
            return contextlib.nullcontext()

    def insert(conn, made, rows):
        stored.update(made=made, rows=rows)
        return len(rows)

    asked = []

    def latest(symbol, since, until):
        asked.append((symbol, since, until))
        if symbol == "BBB":
            raise OSError("feed down")
        return None

    answers = {"AAA": answer(2.00, every5((7, 0), (7, 25), 2.40)), "BBB": answer(1.00, every5((7, 0), (7, 25), 1.50))}
    universe = [Listing("AAA", Market.US, "Aaa Inc."), Listing("BBB", Market.US, "Bbb Inc.")]
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(job.store, "insert_build", insert)
        got = build(Conn(), DUE, universe, lambda symbols: Scan(answers), lambda symbols: {}, lambda: et(D, 7, 33),
                    news=latest)
    assert got["news"] == {"checked": 1, "headlines": 0, "unchecked": 1}
    assert sorted(asked) == [("AAA", et(J, 16, 0), et(D, 7, 33)), ("BBB", et(J, 16, 0), et(D, 7, 33))]
    rows = {r["symbol"]: r for r in stored["rows"]}
    assert rows["AAA"]["news_checked_at"] == et(D, 7, 33) and rows["AAA"]["news_title"] is None
    assert "news_checked_at" not in rows["BBB"]  # not checked: the stored news stays as it was


# --- main ---


@pytest.mark.parametrize(("summary", "code"), [
    ({"built": None, "skipped": "nothing due"}, 0),
    ({"built": "2026-12-08 07:30", "listed": 8}, 0),
    ({"built": None, "failed": "Yahoo answered for only 10 of 5600 stocks"}, 1),
])
def test_main_prints_one_json_line_and_fails_only_on_a_failed_summary(monkeypatch, capsys, summary, code):
    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job, "run_job", lambda conn, now_utc, **kw: summary)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert job.main() == code
    out = capsys.readouterr().out
    assert len(out.splitlines()) == 1
    assert json.loads(out) == summary


def test_main_gives_the_settle_alpacas_one_minute_bars_and_the_build_yahoos_headlines(monkeypatch, capsys):
    seen = {}
    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job.alpaca, "from_env", lambda timeframe="5Min": f"the {timeframe} fetch")

    def fake(conn, now_utc, **kw):
        seen.update(kw)
        return {"built": None, "skipped": "nothing due"}

    monkeypatch.setattr(job, "run_job", fake)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert job.main() == 0
    assert seen == {"news": job._yahoo_news, "minutes": "the 1Min fetch"}


def test_main_skips_with_exit_0_while_the_tables_are_missing(monkeypatch, capsys):
    def missing(conn, now_utc, **kw):
        raise psycopg.errors.UndefinedTable('relation "premarket_mover_builds" does not exist')

    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job, "run_job", missing)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert job.main() == 0
    assert json.loads(capsys.readouterr().out) == {"skipped": "tables missing: apply migration 0030"}


def test_main_lets_any_other_error_fail_the_job(monkeypatch):
    def broken(conn, now_utc, **kw):
        raise RuntimeError("boom")

    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job, "run_job", broken)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    with pytest.raises(RuntimeError):
        job.main()
