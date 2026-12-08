import contextlib
import json
from datetime import UTC, date, datetime, time
from decimal import Decimal

import psycopg
import pytest

from advisor.daytrade.scan import Listing
from advisor.extended import job
from advisor.extended.job import Due, build, due_lists, list_rows, row_result, window_of
from advisor.extended.rule import TOP
from advisor.extended.scan import Reading, Scan
from advisor.models import ET, DailyBar, Market

FRI = date(2026, 12, 4)
J = date(2026, 12, 7)  # Monday
D = date(2026, 12, 8)  # Tuesday


def et(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def post(day: date, result_day: date) -> Due:
    return Due("post", day, day, result_day, et(day, 19, 30))


def pre(day: date, base_day: date, now: datetime) -> Due:
    return Due("pre", day, base_day, day, now)


# --- which lists are due ---


@pytest.mark.parametrize(("now", "expected"), [
    (et(J, 19, 29), []),  # Monday before 7:30 PM: Friday's after-hours list ran out at Monday's open
    (et(J, 19, 30), [post(J, D)]),
    (et(J, 23, 59), [post(J, D)]),
    (et(D, 0, 30), [post(J, D)]),  # a late run after midnight still builds Monday's list
    (et(D, 7, 59), [post(J, D)]),  # ... and before 8 AM only that one
    (et(D, 8, 0), [post(J, D), pre(D, J, et(D, 8, 0))]),
    (et(D, 8, 20), [post(J, D), pre(D, J, et(D, 8, 20))]),
    (et(D, 9, 14), [post(J, D), pre(D, J, et(D, 9, 14))]),
    (et(D, 9, 15), []),  # from 9:15 nothing starts: a scan must end before the 9:30 open
    (et(D, 9, 29, 59), []),
    (et(D, 9, 30), []),
    (et(D, 12, 0), []),
    (et(D, 19, 30), [post(D, date(2026, 12, 9))]),
])
def test_the_lists_due_on_a_weekday(now, expected):
    assert due_lists(now.astimezone(UTC)) == expected


@pytest.mark.parametrize(("now", "expected"), [
    (et(date(2026, 12, 5), 10, 0), [post(FRI, J)]),  # Saturday: Friday's list, settled Monday
    (et(date(2026, 12, 6), 23, 0), [post(FRI, J)]),  # Sunday night
    (et(date(2026, 12, 5), 8, 20), [post(FRI, J)]),  # no pre-market list on a weekend
    (et(J, 8, 20), [post(FRI, J), pre(J, FRI, et(J, 8, 20))]),  # Monday morning: based on Friday
    (et(J, 9, 14), [post(FRI, J), pre(J, FRI, et(J, 9, 14))]),  # Friday's list built late, the last minute
    (et(J, 9, 15), []),
    (et(J, 9, 31), []),
])
def test_the_lists_due_over_a_weekend(now, expected):
    assert due_lists(now.astimezone(UTC)) == expected


WED, THANKS, BLACK_FRI, MON = date(2026, 11, 25), date(2026, 11, 26), date(2026, 11, 27), date(2026, 11, 30)


@pytest.mark.parametrize(("now", "expected"), [
    (et(THANKS, 8, 20), [post(WED, BLACK_FRI)]),  # the market is shut: no pre-market list
    (et(THANKS, 19, 30), [post(WED, BLACK_FRI)]),
    (et(BLACK_FRI, 8, 20), [post(WED, BLACK_FRI), pre(BLACK_FRI, WED, et(BLACK_FRI, 8, 20))]),
    (et(BLACK_FRI, 9, 14), [post(WED, BLACK_FRI), pre(BLACK_FRI, WED, et(BLACK_FRI, 9, 14))]),
    (et(BLACK_FRI, 9, 15), []),  # Wednesday's list, built late over the holiday, ran out
    (et(BLACK_FRI, 19, 30), [post(BLACK_FRI, MON)]),  # a 1 PM close: the same 7:30 PM cutoff
    # summer time, and Friday July 3 2026 a holiday
    (et(date(2026, 7, 6), 8, 25), [post(date(2026, 7, 2), date(2026, 7, 6)),
                                   pre(date(2026, 7, 6), date(2026, 7, 2), et(date(2026, 7, 6), 8, 25))]),
    (et(date(2026, 7, 2), 19, 35), [post(date(2026, 7, 2), date(2026, 7, 6))]),
])
def test_the_lists_due_around_holidays_and_in_summer(now, expected):
    assert due_lists(now.astimezone(UTC)) == expected


def test_the_two_lists_due_together_share_their_base_day():
    first, second = due_lists(et(D, 8, 20).astimezone(UTC))
    assert first.base_day == second.base_day == J
    assert (first.label, second.label) == ("post 2026-12-07", "pre 2026-12-08")


def test_the_windows():
    after = window_of(post(J, D))
    assert (after.start, after.end, after.cutoff) == (et(J, 16, 0), et(J, 20, 0), et(J, 19, 30))
    early = window_of(post(BLACK_FRI, MON))
    assert early.start == et(BLACK_FRI, 13, 0)  # after hours starts at the 1 PM close
    before = window_of(pre(D, J, et(D, 8, 20)))
    assert (before.start, before.end, before.cutoff) == (et(D, 4, 0), et(D, 9, 30), et(D, 8, 20))


# --- one list's rows ---

AT = et(J, 19, 30)


def reading(close: float, price: float, *, active: int = 10, volume: float = 1_000_000.0,
            prev: float | None = 1.6, name: str | None = "Yahoo Name") -> Reading:
    return Reading(close, et(J, 16, 0), prev, volume, name, price, AT, active, (price,) * 3)


def test_a_lists_rows_are_the_matched_stocks_ranked_by_move():
    readings = {"BBB": reading(2.0, 2.6), "AAA": reading(1.0, 1.5, name=None), "OUT": reading(30.0, 40.0),
                "FLAT": reading(2.0, 2.05)}
    counts, rows = list_rows(post(J, D), readings, {"AAA": "Aaa Inc.", "BBB": "Bbb Inc."}, {})
    assert counts == {"in_band": 3, "matched": 2, "dropped_split": 0, "listed": 2}
    assert [(row["rank"], row["symbol"]) for row in rows] == [(1, "AAA"), (2, "BBB")]
    aaa, bbb = rows
    assert aaa == {
        "session_day": J, "session": "post", "rank": 1, "symbol": "AAA", "name": "Aaa Inc.",  # the universe's name
        "base_close": 1.0, "base_change": pytest.approx(-0.375), "base_dollar": 1_000_000.0, "price": 1.5,
        "move": pytest.approx(0.5), "price_at": AT, "active": 10,
    }
    assert bbb["name"] == "Yahoo Name"


def test_only_the_top_thirty_are_kept_and_the_count_is_all_matched():
    readings = {f"S{k:02d}": reading(1.0, 1.2 + k / 100) for k in range(TOP + 7)}
    counts, rows = list_rows(post(J, D), readings, {}, {})
    assert counts == {"in_band": 37, "matched": 37, "dropped_split": 0, "listed": 30}
    assert [row["rank"] for row in rows] == list(range(1, 31))
    assert rows[0]["symbol"] == "S36" and rows[-1]["symbol"] == "S07"


def test_a_split_after_j_through_the_result_session_is_dropped_before_the_cut():
    readings = {f"S{k:02d}": reading(1.0, 1.2 + k / 100) for k in range(TOP + 1)}
    events = {"S30": [(D, 0.1)], "S29": [(J, 0.1)], "S28": [(date(2026, 12, 9), 0.1)]}
    counts, rows = list_rows(post(J, D), readings, {}, events)
    assert counts == {"in_band": 31, "matched": 31, "dropped_split": 1, "listed": 30}
    assert rows[0]["symbol"] == "S29" and "S30" not in {row["symbol"] for row in rows}
    assert rows[-1]["symbol"] == "S00"  # the 31st moved up into the 30


def test_without_a_split_check_nothing_is_dropped_but_a_move_of_300_percent_or_more():
    readings = {"AAA": reading(1.0, 1.5), "HUGE": reading(0.5, 12.5), "EDGE": reading(1.0, 4.0)}
    counts, rows = list_rows(post(J, D), readings, {}, None)
    # +2400% and exactly +300% look like a reverse split Yahoo has not recorded yet: dropped
    assert counts == {"in_band": 3, "matched": 3, "dropped_split": 2, "listed": 1}
    assert [row["symbol"] for row in rows] == ["AAA"]


def test_a_move_of_300_percent_or_more_is_kept_only_when_the_split_check_answered_for_it():
    readings = {"HUGE": reading(0.5, 12.5), "BIG": reading(1.0, 3.9), "AAA": reading(1.0, 1.5)}
    # HUGE answered with no split: kept; BIG (+290%) and AAA not checked: kept
    counts, rows = list_rows(post(J, D), readings, {}, {"HUGE": []})
    assert [row["symbol"] for row in rows] == ["HUGE", "BIG", "AAA"] and counts["dropped_split"] == 0
    # HUGE left out of the answer: dropped
    counts, rows = list_rows(post(J, D), readings, {}, {"AAA": []})
    assert [row["symbol"] for row in rows] == ["BIG", "AAA"] and counts["dropped_split"] == 1
    # HUGE with a split on the result session: dropped
    counts, rows = list_rows(post(J, D), readings, {}, {"HUGE": [(D, 0.04)]})
    assert [row["symbol"] for row in rows] == ["BIG", "AAA"] and counts["dropped_split"] == 1


def test_a_scan_that_ends_at_the_open_writes_nothing_and_fails():
    morning = [post(J, D), pre(D, J, et(D, 9, 14))]
    answers = {"AAA": {"meta": {"regularMarketPrice": 1.0, "regularMarketVolume": 1_000_000,
                                "regularMarketTime": int(et(J, 16, 0).timestamp())}}}
    universe = [Listing("AAA", Market.US, "Aaa Inc.")]

    def splits(symbols):
        raise AssertionError("not asked after a scan past the open")

    # conn None: any write would fail, so none is attempted
    got = build(None, morning, universe, lambda symbols: Scan(answers), splits, lambda: et(D, 9, 30))
    assert got == {"built": [], "universe": 1, "answered": 1, "partial": False,
                   "failed": "the scan ran past the 9:30 open"}


# --- settling one row ---

ROW = {"id": 1, "symbol": "AAA", "price": Decimal("2.0"), "base_day": J, "result_day": D}


def bar(day: date, open: float = 2.1, high: float = 2.7, low: float = 1.9, close: float = 2.2,
        volume: float = 500_000.0) -> DailyBar:
    return DailyBar(symbol="AAA", day=day, open=open, high=high, low=low, close=close, volume=volume,
                    source="yfinance")


def test_a_row_with_a_bar_on_its_result_session_settles_from_the_listing_price():
    got = row_result(ROW, [bar(J), bar(D)], [], gave_up=False)
    assert got == {"r_open": 2.1, "r_high": 2.7, "r_low": 1.9, "r_close": 2.2,
                   "high_change": pytest.approx(0.35), "close_change": pytest.approx(0.1),
                   "up30": True, "up50": False, "status": "settled"}


def test_no_bar_yet_stays_open_until_a_later_bar_or_five_sessions():
    assert row_result(ROW, [bar(J)], [], gave_up=False) == {}
    assert row_result(ROW, [], [], gave_up=False) == {}
    assert row_result(ROW, [bar(J), bar(date(2026, 12, 9))], [], gave_up=False) == {"status": "no_price"}
    assert row_result(ROW, [bar(J)], [], gave_up=True) == {"status": "no_price"}


def test_a_bar_without_volume_on_the_result_session_is_no_bar():
    assert row_result(ROW, [bar(D, volume=0)], [], gave_up=False) == {}
    assert row_result(ROW, [bar(D, volume=0), bar(date(2026, 12, 9))], [], gave_up=False) == {"status": "no_price"}


@pytest.mark.parametrize(("split_day", "status"), [
    (D, "void"),  # on the result session
    (date(2026, 12, 9), "void"),  # after it but before this settle: the bars are already adjusted
    (J, "settled"),  # on J: the listing was measured on J's adjusted close
    (FRI, "settled"),
])
def test_a_split_after_j_voids_the_row(split_day, status):
    assert row_result(ROW, [bar(D)], [(split_day, 0.1)], gave_up=False)["status"] == status


def test_a_row_whose_splits_were_not_checked_waits_then_is_no_price():
    assert row_result(ROW, [bar(D)], None, gave_up=False) == {}
    assert row_result(ROW, [bar(D)], None, gave_up=True) == {"status": "no_price"}


# --- main ---


@pytest.mark.parametrize(("summary", "code"), [
    ({"built": [], "skipped": "nothing due"}, 0),
    ({"built": ["post 2026-12-07"], "settled": 3}, 0),
    ({"built": [], "failed": "Yahoo answered for only 10 of 5600 stocks"}, 1),
])
def test_main_prints_one_json_line_and_fails_only_on_a_failed_summary(monkeypatch, capsys, summary, code):
    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job, "run_job", lambda conn, now_utc: summary)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert job.main() == code
    out = capsys.readouterr().out
    assert len(out.splitlines()) == 1
    assert json.loads(out) == summary


def test_main_skips_with_exit_0_while_the_tables_are_missing(monkeypatch, capsys):
    def missing(conn, now_utc):
        raise psycopg.errors.UndefinedTable('relation "extended_days" does not exist')

    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job, "run_job", missing)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert job.main() == 0
    assert json.loads(capsys.readouterr().out) == {"skipped": "tables missing: apply migration 0026"}


def test_main_lets_any_other_error_fail_the_job(monkeypatch):
    def broken(conn, now_utc):
        raise RuntimeError("boom")

    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job, "run_job", broken)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    with pytest.raises(RuntimeError):
        job.main()


def test_the_post_cutoff_the_pre_market_start_and_the_last_start():
    assert (job.POST_CUTOFF, job.PRE_FROM, job.LAST_START) == (time(19, 30), time(8, 0), time(9, 15))
