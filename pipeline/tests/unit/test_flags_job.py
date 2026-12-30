"""The After-hours flags job without a database: the window open at each edge, a build's rows, a row's result, the
8:00 PM reading's split check and shares reader, and main."""

import contextlib
import json
from datetime import UTC, date, time, timedelta

import psycopg
import pytest

from advisor.flags import job
from advisor.flags.alpaca import SipBar
from advisor.flags.job import Due, due_build, list_rows, reverse_split_by, row_result, yahoo_shares
from advisor.flags.rule import Flag, Night, seen
from advisor.models import Market
from advisor.schedule import previous_sessions, sessions_after
from advisor.spikes.live import GIVE_UP
from flags_data import NIGHT, D, T, answer, et, every5


def sessions_before(day: date, n: int) -> date:
    """The session `n` sessions before the session `day`."""
    return previous_sessions(day, n + 1)[0]


def fl(base: float, listed_price: float, *, met_price: float | None = None) -> Flag:
    """A flag met at 4:30 PM on its 6th window bar, with no name."""
    met = listed_price if met_price is None else met_price
    return Flag(base, None, et(T, 16, 30), met, 6, listed_price, listed_price / base - 1)


# --- the window ---


def test_the_windows_edges_and_the_missing_tables_message():
    assert (job.OPEN_AFTER, job.EVENING_END, job.MORNING_FROM, job.MORNING_END) == (
        timedelta(minutes=5), time(20, 10), time(4, 0), time(7, 10))
    assert job.MISSING == "tables missing: apply migration 0035" and GIVE_UP == 5
    # on a normal morning 7.7% of the answered stocks had a morning bar at the 4:21 AM build (2026-12-23), 0 on the
    # morning Yahoo sent none (2026-12-24)
    assert job.NO_BARS_BELOW == 0.02


@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # Tuesdays: New York on EST, then on EDT
@pytest.mark.parametrize(("hh", "mm", "night"), [
    (3, 59, None), (4, 0, "before"), (7, 5, "before"), (7, 9, "before"), (7, 10, None), (9, 51, None),
    (16, 4, None), (16, 5, "today"), (20, 5, "today"), (20, 9, "today"), (20, 10, None)])
def test_the_window_open_at_each_edge_in_both_dst_offsets(day, hh, mm, night):
    now = et(day, hh, mm).astimezone(UTC)
    got = due_build(now)
    before = previous_sessions(day - timedelta(days=1), 1)[0]
    want = {None: None, "before": Night(before, day, time(16, 0)),
            "today": Night(day, sessions_after(Market.US, day, 1), time(16, 0))}[night]
    assert (got and got.night) == want and (got is None or got.cutoff == now)


def test_a_late_start_still_builds_and_its_bars_stop_at_the_windows_last_bar():
    """A start up to ten minutes late still builds (a missed run only delays a flag), on bars capped at 8:00 PM and
    7:00 AM; from 8:10 PM and 7:10 AM nothing is due."""
    resp = answer(2.0, [*every5(T, (19, 40), (20, 5), 2.5), *every5(D, (6, 40), (7, 5), 2.6)])
    evening = due_build(et(T, 20, 7).astimezone(UTC))
    assert evening is not None and evening.night == NIGHT
    assert seen(resp, evening.night, evening.cutoff).bars[-1][0] == et(T, 19, 55)
    morning = due_build(et(D, 7, 7).astimezone(UTC))
    assert morning is not None and morning.night == NIGHT
    assert seen(resp, morning.night, morning.cutoff).bars[-1][0] == et(D, 6, 55)
    assert due_build(et(T, 20, 10).astimezone(UTC)) is None and due_build(et(D, 7, 10).astimezone(UTC)) is None


@pytest.mark.parametrize(("now", "night"), [
    (et(date(2026, 12, 4), 18, 0), Night(date(2026, 12, 4), date(2026, 12, 7), time(16, 0))),  # Friday evening
    (et(date(2026, 12, 5), 5, 0), None), (et(date(2026, 12, 5), 18, 0), None),                 # Saturday
    (et(date(2026, 12, 7), 4, 1), Night(date(2026, 12, 4), date(2026, 12, 7), time(16, 0))),   # Monday morning
    (et(date(2026, 11, 26), 5, 0), None), (et(date(2026, 11, 26), 17, 0), None),               # Thanksgiving
    (et(date(2026, 11, 27), 13, 4), None),                                                     # a 1:00 PM close
    (et(date(2026, 11, 27), 13, 5), Night(date(2026, 11, 27), date(2026, 11, 30), time(13, 0))),
    (et(date(2026, 11, 30), 6, 0), Night(date(2026, 11, 27), date(2026, 11, 30), time(13, 0))),
])
def test_the_night_over_a_weekend_a_holiday_and_an_early_close(now, night):
    got = due_build(now.astimezone(UTC))
    assert (got and got.night) == night


def test_the_label_is_the_night_and_the_cutoffs_new_york_time():
    assert Due(NIGHT, et(T, 16, 36).astimezone(UTC)).label == "2026-12-07 16:36"
    assert Due(Night(date(2026, 12, 4), T, time(16, 0)), et(T, 4, 6)).label == "2026-12-04 04:06"


# --- a build's rows ---


def test_a_split_drops_a_new_stock_and_one_already_listed_is_left_alone():
    due = Due(NIGHT, et(T, 16, 36))
    found = {s: fl(2.0, 2.4) for s in ("ZAA", "ZBB", "ZCC", "ZDD")}
    events = {"ZAA": [(D, 0.1)], "ZBB": [(T, 0.1)], "ZCC": [], "ZDD": [(D, 0.1)]}  # dated T: before the night
    dropped, rows = list_rows(due, found, {"ZBB": "Zbb Inc."}, {"ZDD"}, events)
    assert dropped == 1 and [r["symbol"] for r in rows] == ["ZBB", "ZCC"]
    assert rows[0] == {"night": T, "symbol": "ZBB", "name": "Zbb Inc.", "base": 2.0, "met_at": et(T, 16, 30),
                       "met_price": 2.4, "met_bars": 6, "listed_at": et(T, 16, 36), "listed_price": 2.4,
                       "listed_move": pytest.approx(0.2)}


def test_without_a_split_answer_only_a_move_of_300_percent_or_more_is_dropped():
    due = Due(NIGHT, et(T, 16, 36))
    found = {"ZBIG": fl(1.0, 3.9), "ZEDGE": fl(1.0, 4.0), "ZMET": fl(1.0, 2.0, met_price=4.5)}
    assert [r["symbol"] for r in list_rows(due, found, {}, set(), None)[1]] == ["ZBIG"]
    assert [r["symbol"] for r in list_rows(due, found, {}, set(), {"ZEDGE": []})[1]] == ["ZBIG", "ZEDGE"]


def test_yahoos_name_comes_before_the_universes():
    due = Due(NIGHT, et(T, 16, 36))
    named = Flag(2.0, "Yahoo Name", et(T, 16, 30), 2.4, 6, 2.4, 0.2)
    _, rows = list_rows(due, {"ZAA": named}, {"ZAA": "Universe Name"}, set(), {"ZAA": []})
    assert rows[0]["name"] == "Yahoo Name"


# --- a row's result ---


@pytest.mark.parametrize(("bars", "events", "gave_up", "status"), [
    ([], [], False, "settled"), ([], [(D, 0.1)], False, "void"), (None, [(D, 0.1)], False, "void"),
    ([], [(T, 0.1)], False, "settled"), (None, [], False, None), ([], None, False, None),
    (None, [], True, "no_price"), ([], None, True, "no_price")])
def test_a_rows_result_waits_voids_gives_up_or_settles(bars, events, gave_up, status):
    row = {"night": T, "result_day": D, "close_at": et(T, 16, 0), "listed_at": et(T, 16, 36), "listed_price": 2.4}
    assert row_result(row, bars, events, gave_up).get("status") == status


def test_a_settled_row_with_no_bar_keeps_the_flag_price():
    row = {"night": T, "result_day": D, "close_at": et(T, 16, 0).astimezone(UTC), "listed_at": et(T, 16, 36),
           "listed_price": 2.4}
    got = row_result(row, [], [], False)
    assert (got["status"], got["high"], got["end_925"], got["high_change"]) == ("settled", 2.4, 2.4, 0.0)


def test_only_a_settled_row_carries_the_high_from_8_pm():
    row = {"night": T, "result_day": D, "close_at": et(T, 16, 0), "listed_at": et(T, 16, 36), "listed_price": 2.4}
    bars = [SipBar(et(T, 20, 0).astimezone(UTC), 3.1, 3.0, 100.0)]
    assert row_result(row, bars, [], False)["high_8pm"] == 3.1
    assert row_result(row, bars, [(D, 0.1)], False) == {"status": "void"}
    assert row_result(row, None, [], True) == {"status": "no_price"}


# --- the 8:00 PM reading ---


def test_the_8_pm_readings_numbers():
    assert (job.EIGHT_MOVE, job.EIGHT_SHARES_SESSIONS) == (0.40, 60)


def test_a_reverse_split_counts_from_60_sessions_before_the_night_through_the_night():
    first, before = sessions_before(T, 60), sessions_before(T, 61)
    assert reverse_split_by([(first, 0.1)], T) and reverse_split_by([(T, 0.04)], T)
    assert not reverse_split_by([(before, 0.1)], T) and not reverse_split_by([(D, 0.1)], T)
    assert not reverse_split_by([], T)


def test_a_forward_split_never_counts():
    assert not reverse_split_by([(T, 10.0), (sessions_before(T, 5), 1.5)], T)
    assert reverse_split_by([(T, 10.0), (sessions_before(T, 5), 0.5)], T)


class Summary:
    """A fake of Yahoo's quoteSummary reader: `infos` by symbol."""

    def __init__(self, infos: dict[str, dict]) -> None:
        self.infos = infos

    def info(self, symbol: str) -> dict:
        return self.infos[symbol]


def test_yahoos_shares_reader_opens_on_the_first_symbol_and_once():
    opened = []

    def open_summary():
        opened.append(1)
        return Summary({"ZAA": {"sharesOutstanding": 4e6, "floatShares": 1e6}, "ZNO": {}})

    shares = yahoo_shares(open_summary)
    assert opened == []
    assert (shares("ZAA"), shares("ZNO"), opened) == (4e6, None, [1])


def test_a_session_that_does_not_open_is_the_symbols_error_and_is_tried_again():
    answers = [RuntimeError("no crumb"), Summary({"ZAA": {"sharesOutstanding": 4e6}})]

    def open_summary():
        got = answers.pop(0)
        if isinstance(got, Exception):
            raise got
        return got

    shares = yahoo_shares(open_summary)
    with pytest.raises(RuntimeError, match="no crumb"):
        shares("ZAA")
    assert shares("ZAA") == 4e6


# --- the day's result ---


def test_the_days_result_reads_at_most_3_nights_a_run():
    assert job.DAY_NIGHTS == 3


# --- main ---


@pytest.mark.parametrize(("summary", "code"), [
    ({"built": None, "skipped": "nothing due"}, 0),
    ({"built": "2026-12-07 16:36", "listed": 2}, 0),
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


def test_main_skips_with_exit_0_while_the_tables_are_missing(monkeypatch, capsys):
    def missing(conn, now_utc, **kw):
        raise psycopg.errors.UndefinedTable('relation "afterhours_flag_nights" does not exist')

    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job, "run_job", missing)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert job.main() == 0
    assert capsys.readouterr().out.strip() == '{"skipped": "tables missing: apply migration 0035"}'


def test_main_lets_any_other_error_fail_the_job(monkeypatch):
    def broken(conn, now_utc, **kw):
        raise RuntimeError("boom")

    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job, "run_job", broken)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    with pytest.raises(RuntimeError):
        job.main()


def test_main_asks_alpaca_with_the_keys_from_the_environment(monkeypatch, capsys):
    seen = {}
    monkeypatch.setattr(job, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(job.alpaca, "from_env", lambda timeframe="5Min": f"the {timeframe} fetch")
    monkeypatch.setattr(job, "run_job", lambda conn, now_utc, **kw: seen.update(kw) or {"built": None})
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert job.main() == 0 and seen == {"fetch": "the 5Min fetch", "minutes": "the 1Min fetch"}  # the settle: 1-minute
