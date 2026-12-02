from dataclasses import replace
from datetime import UTC, date, datetime, timedelta

import pytest

from advisor.models import ET
from advisor.premarket import Quote
from advisor.runners.live import runners_stage
from advisor.runners.rule import STARTING, Bar
from advisor.store import repo
from fakes import FakeSec, info
from runner_data import AKAN, AKAN_AFTER, akan, daily, filing, more_flat_days, quiet, then

NOW = datetime(2026, 11, 16, 13, 15, tzinfo=UTC)  # Monday 8:15 a.m. in New York: D is Fri 2026-11-13


def test_an_ignition_yesterday_is_stored_waiting_with_a_preview_plan(db):
    got = runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    assert got == {"signals": 1, "split_suspect": 0, "entered": 0, "closed": 0, "open": 0, "unchecked": 1, "split_wait": 0}
    [row] = repo.unsettled_runner_signals(db)
    assert (row["symbol"], row["name"], row["status"], row["rule_version"]) == ("AKAN", info("AKAN").name, "waiting", 0)
    assert (float(row["stop"]), float(row["target"]), row["hold_by"]) == (1.02, 2.04, date(2026, 11, 30))
    assert row["entry"] is None and row["warnings_checked"] is False


def test_running_the_same_morning_twice_changes_nothing(db):
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    assert runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)["signals"] == 0
    assert len(repo.unsettled_runner_signals(db)) == 1


def test_the_next_mornings_run_fills_the_entry_then_the_target_closes_it(db):
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    day2 = [*akan(), daily("AKAN", AKAN_AFTER[0])]
    assert runners_stage(db, {"AKAN": day2}, [info("AKAN")], NOW + timedelta(days=1))["entered"] == 1
    [row] = repo.unsettled_runner_signals(db)
    assert (row["status"], float(row["entry"]), float(row["stop"]), float(row["target"])) == ("open", 1.92, 1.44, 2.88)
    day4 = [*day2, daily("AKAN", AKAN_AFTER[1]), daily("AKAN", AKAN_AFTER[2])]
    assert runners_stage(db, {"AKAN": day4}, [info("AKAN")], NOW + timedelta(days=3))["closed"] == 1
    row = db.execute("select status, exit_price, gross_r, net_r, cost_r from runner_signals").fetchone()
    assert (row["status"], float(row["exit_price"]), float(row["gross_r"])) == ("target", 2.88, 2.0)
    assert float(row["net_r"]) == pytest.approx(2.0 - float(row["cost_r"]))


def test_the_hold_is_counted_from_the_entry_day(db):
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    day2 = [*akan(), daily("AKAN", AKAN_AFTER[0])]
    runners_stage(db, {"AKAN": day2}, [info("AKAN")], NOW + timedelta(days=1))
    [row] = repo.unsettled_runner_signals(db)
    assert (row["entry_day"], row["hold_by"]) == (date(2026, 11, 16), date(2026, 11, 30))  # D+1: as previewed


def test_an_entry_after_a_halted_day_holds_10_sessions_from_its_own_day(db):
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    halted = [*akan(), daily("AKAN", AKAN_AFTER[1])]  # no bar on Mon 11-16; the first one after D is Tue 11-17
    runners_stage(db, {"AKAN": halted}, [info("AKAN")], NOW + timedelta(days=2))
    [row] = repo.unsettled_runner_signals(db)
    # Tue 11-17 is day 1; Thanksgiving (11-26) is closed, so day 10 is Tue 12-01
    assert (row["status"], row["entry_day"], row["hold_by"]) == ("open", date(2026, 11, 17), date(2026, 12, 1))


def test_a_bar_dated_today_is_ignored(db):  # Review Focus 3
    late = [*akan(), daily("AKAN", AKAN_AFTER[0])]  # Monday's bar present in Monday's run
    runners_stage(db, {"AKAN": late}, [info("AKAN")], NOW)
    [row] = repo.unsettled_runner_signals(db)
    assert (row["signal_day"], row["status"], row["entry"]) == (date(2026, 11, 13), "waiting", None)


def test_a_stale_last_bar_does_not_signal(db):
    assert runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW + timedelta(days=1))["signals"] == 0


def test_no_bars_for_5_sessions_after_the_signal_skips_it(db):  # Review Focus 2
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], datetime(2026, 11, 23, 13, 15, tzinfo=UTC))
    row = db.execute("select status, skip_reason from runner_signals").fetchone()
    assert (row["status"], row["skip_reason"]) == ("skipped", "no prices after the signal")


def test_an_open_runner_without_prices_past_its_hold_by_closes_at_the_last_close(db):  # Review Focus 2
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    day2 = [*akan(), daily("AKAN", AKAN_AFTER[0])]
    runners_stage(db, {"AKAN": day2}, [info("AKAN")], NOW + timedelta(days=1))
    runners_stage(db, {"AKAN": day2}, [info("AKAN")], datetime(2026, 12, 8, 13, 15, tzinfo=UTC))
    row = db.execute("select status, exit_price, skip_reason from runner_signals").fetchone()
    assert (row["status"], float(row["exit_price"]), row["skip_reason"]) == ("held", 2.21, "no prices: closed at the last close")


def test_a_frozen_rule_is_used_and_recorded(db):
    repo.freeze_runner_rule(db, replace(STARTING, volume_x=1000.0).settings(), None)
    assert runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)["signals"] == 0  # 892x is under 1000x
    repo.freeze_runner_rule(db, STARTING.settings(), None)
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    assert repo.unsettled_runner_signals(db)[0]["rule_version"] == 2


def test_warnings_and_splits_are_stored(db):
    sec = FakeSec(cik=1888014, filings=[filing("F-1/A", date(2026, 11, 13))])
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW, sec=sec, splits=lambda s: {"AKAN": [(date(2026, 10, 20), 0.2)]})
    row = repo.unsettled_runner_signals(db)[0]
    assert row["warnings_checked"] is True
    assert [w["kind"] for w in row["warnings"]] == ["share_sale", "reverse_split"]


def test_an_open_runner_missing_from_a_runs_prices_stays_open(db):
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    day2 = [*akan(), daily("AKAN", AKAN_AFTER[0])]
    runners_stage(db, {"AKAN": day2}, [info("AKAN")], NOW + timedelta(days=1))
    # D is Mon 11-23, 6 sessions after the signal: a waiting signal would be skipped by now
    got = runners_stage(db, {}, [info("AKAN")], datetime(2026, 11, 24, 13, 15, tzinfo=UTC))
    [row] = repo.unsettled_runner_signals(db)
    assert (row["status"], float(row["entry"]), got["open"]) == ("open", 1.92, 1)


def test_a_failed_split_fetch_stores_the_signal_unchecked(db):
    def throttled(symbols):
        raise RuntimeError("throttled")

    got = runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW, sec=FakeSec(cik=1888014), splits=throttled)
    assert (got["signals"], got["unchecked"], got["splits_error"]) == (1, 1, "RuntimeError: throttled")
    assert repo.unsettled_runner_signals(db)[0]["warnings_checked"] is False


def test_a_failed_write_inside_the_stage_changes_nothing(db, monkeypatch):
    def boom(*args):
        raise RuntimeError("the database went away")

    real = repo.prune_runner_signals
    monkeypatch.setattr(repo, "prune_runner_signals", boom)  # the last write, after the inserts and updates
    with pytest.raises(RuntimeError):
        runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    assert repo.unsettled_runner_signals(db) == []  # the insert went with it
    monkeypatch.setattr(repo, "prune_runner_signals", real)
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    monkeypatch.setattr(repo, "prune_runner_signals", boom)
    with pytest.raises(RuntimeError):
        runners_stage(db, {"AKAN": [*akan(), daily("AKAN", AKAN_AFTER[0])]}, [info("AKAN")], NOW + timedelta(days=1))
    [row] = repo.unsettled_runner_signals(db)
    assert (row["status"], row["entry"]) == ("waiting", None)  # and so did the update


def test_an_open_too_far_over_the_signal_close_is_skipped(db):
    repo.freeze_runner_rule(db, replace(STARTING, gap_skip=0.15).settings(), None)
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    runners_stage(db, {"AKAN": [*akan(), daily("AKAN", AKAN_AFTER[0])]}, [info("AKAN")], NOW + timedelta(days=1))
    row = db.execute("select status, skip_reason, entry from runner_signals").fetchone()
    assert (row["status"], row["skip_reason"], row["entry"]) == ("skipped", "gapped up at the open", None)  # +41%


def test_an_open_under_the_signal_days_low_with_no_stop_floor_is_skipped(db):
    repo.freeze_runner_rule(db, replace(STARTING, stop_floor=None).settings(), None)
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    under = Bar(date(2026, 11, 16), 0.70, 0.75, 0.68, 0.72, 5_000_000.0)  # D's low was 0.726
    runners_stage(db, {"AKAN": [*akan(), daily("AKAN", under)]}, [info("AKAN")], NOW + timedelta(days=1))
    row = db.execute("select status, skip_reason from runner_signals").fetchone()
    assert (row["status"], row["skip_reason"]) == ("skipped", "opened under the stop")


def test_an_ignition_after_a_suspected_split_is_counted_not_stored(db):
    # 30 sessions at half the price, then an open at twice the last close on half the usual volume
    bars = quiet(price=0.672)
    bars = [b.model_copy(update={"open": 0.336, "high": 0.336, "low": 0.336, "close": 0.336}) for b in bars[:30]] + [
        bars[30].model_copy(update={"volume": 50_000.0}), *bars[31:]]
    got = runners_stage(db, {"AKAN": then(bars, **AKAN)}, [info("AKAN")], NOW)
    assert (got["signals"], got["split_suspect"]) == (0, 1)
    assert repo.unsettled_runner_signals(db) == []


def after_a_1_for_5_split(bars):
    """The same bars as Yahoo returns them after a 1-for-5 reverse split: prices x5, volume /5."""
    return [
        b.model_copy(update={"open": b.open * 5, "high": b.high * 5, "low": b.low * 5, "close": b.close * 5,
                             "volume": b.volume / 5})
        for b in bars
    ]


def test_a_split_while_waiting_plans_the_entry_on_the_new_price_scale(db):
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    # D's adjusted low is 3.63, within 25% of the 4.50 open: the stop is D's low on the new scale, not 4.50 x 0.75
    entry_day = Bar(date(2026, 11, 16), 0.90, 1.00, 0.80, 0.96, 1_000_000.0)
    rescaled = after_a_1_for_5_split([*akan(), daily("AKAN", entry_day)])
    runners_stage(db, {"AKAN": rescaled}, [info("AKAN")], NOW + timedelta(days=1))
    [row] = repo.unsettled_runner_signals(db)
    assert (row["status"], float(row["entry"]), float(row["stop"]), float(row["target"])) == ("open", 4.50, 3.63, 6.24)
    assert (float(row["signal_close"]), float(row["signal_low"])) == (1.36, 0.726)  # stored as traded


def test_a_split_while_waiting_is_not_taken_for_a_gap(db):
    repo.freeze_runner_rule(db, replace(STARTING, gap_skip=0.15).settings(), None)
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    # the adjusted open is 5% above D's adjusted close of 6.80; against the stored 1.36 it would look like 425%
    entry_day = Bar(date(2026, 11, 16), 1.428, 1.50, 1.38, 1.44, 1_000_000.0)
    rescaled = after_a_1_for_5_split([*akan(), daily("AKAN", entry_day)])
    runners_stage(db, {"AKAN": rescaled}, [info("AKAN")], NOW + timedelta(days=1))
    row = db.execute("select status, skip_reason, entry from runner_signals").fetchone()
    assert (row["status"], row["skip_reason"]) == ("open", None)
    assert float(row["entry"]) == pytest.approx(7.14)


def scaled(bars, ratio):
    """The bars with prices x ratio and volume / ratio: a 1-for-ratio reverse split."""
    return [
        b.model_copy(update={"open": b.open * ratio, "high": b.high * ratio, "low": b.low * ratio,
                             "close": b.close * ratio, "volume": b.volume / ratio})
        for b in bars
    ]


def test_an_unadjusted_reverse_split_bar_does_not_book_a_fake_target(db):  # the probe: target at 19.10, 35.79R
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)
    day2 = [*akan(), daily("AKAN", AKAN_AFTER[0])]
    runners_stage(db, {"AKAN": day2}, [info("AKAN")], NOW + timedelta(days=1))
    # Tue 11-17 as traded after a 1-for-10 split, 10x the price on volume under the 50-session average,
    # before Yahoo rescaled the history
    unadjusted = [*day2, *scaled([daily("AKAN", AKAN_AFTER[1])], 10)]
    got = runners_stage(db, {"AKAN": unadjusted}, [info("AKAN")], NOW + timedelta(days=2))
    assert (got["split_wait"], got["open"], got["closed"]) == (1, 1, 0)
    row = db.execute("select status, exit_day, exit_price, gross_r, last_day, last_close from runner_signals").fetchone()
    assert (row["status"], row["exit_day"], row["exit_price"], row["gross_r"]) == ("open", None, None, None)
    assert (row["last_day"], float(row["last_close"])) == (date(2026, 11, 16), 2.21)
    # the next morning Yahoo has rescaled every bar: the trade settles on one price scale
    adjusted = scaled([*day2, daily("AKAN", AKAN_AFTER[1]), daily("AKAN", AKAN_AFTER[2])], 10)
    got = runners_stage(db, {"AKAN": adjusted}, [info("AKAN")], NOW + timedelta(days=3))
    assert (got["split_wait"], got["closed"]) == (0, 1)
    row = db.execute("select status, entry, stop, exit_price, gross_r from runner_signals").fetchone()
    assert (row["status"], float(row["entry"]), float(row["stop"]), float(row["exit_price"])) == ("target", 19.2, 14.4, 28.8)
    assert float(row["gross_r"]) == pytest.approx(2.0)


AT = datetime(2026, 11, 16, 8, 20, tzinfo=ET)
FOUR = ("AKAN", "UP", "QUIET", "DOWN")


def four_signals():
    """Four stocks that all ignited on D, each closing at $1.36."""
    bars = {s: then(quiet(price=0.672, symbol=s), **AKAN) for s in FOUR}
    return bars, [info(s) for s in FOUR]


def premarket_four(asked=None):
    def fetch(symbols):
        if asked is not None:
            asked.append(list(symbols))
        return {
            # Yahoo's previous close before the open is the close before D ($0.672), not D's $1.36 (owner
            # report 2026-12-02): the move must come from D's close, so AKAN is below it (fading).
            "AKAN": Quote("priced", 1.19, 0.672, AT),
            "UP": Quote("priced", 1.63, 0.672, AT),
            "QUIET": Quote("no_trades", prev_close=0.672),
            "DOWN": Quote("failed"),
        }

    return fetch


def premarket_rows(db):
    return {r["symbol"]: r for r in db.execute(
        "select symbol, premarket_status, premarket_price, premarket_move, premarket_at from runner_signals"
    ).fetchall()}


def test_each_new_signal_stores_its_premarket_status_price_move_and_time(db):
    bars, universe = four_signals()
    asked: list = []
    got = runners_stage(db, bars, universe, NOW, premarket=premarket_four(asked))
    assert got["signals"] == 4 and got["premarket"] == {"priced": 2, "no_trades": 1, "failed": 1}
    assert len(asked) == 1 and sorted(asked[0]) == sorted(FOUR)
    rows = premarket_rows(db)
    assert (rows["AKAN"]["premarket_status"], float(rows["AKAN"]["premarket_price"]), rows["AKAN"]["premarket_at"]) == (
        "priced", 1.19, AT)
    assert float(rows["AKAN"]["premarket_move"]) == pytest.approx(1.19 / 1.36 - 1)
    assert float(rows["UP"]["premarket_move"]) == pytest.approx(1.63 / 1.36 - 1) and float(rows["UP"]["premarket_move"]) > 0
    for symbol, status in (("QUIET", "no_trades"), ("DOWN", "failed")):
        assert (rows[symbol]["premarket_status"], rows[symbol]["premarket_price"], rows[symbol]["premarket_move"],
                rows[symbol]["premarket_at"]) == (status, None, None, None)


def test_without_a_fetcher_the_premarket_fields_stay_null(db):
    bars, universe = four_signals()
    got = runners_stage(db, bars, universe, NOW)
    assert "premarket" not in got
    assert {tuple(r.values())[1:] for r in premarket_rows(db).values()} == {(None, None, None, None)}


def test_a_raising_fetcher_marks_every_signal_failed_and_still_stores_them(db):
    def boom(symbols):
        raise RuntimeError("Yahoo fell over")

    bars, universe = four_signals()
    got = runners_stage(db, bars, universe, NOW, premarket=boom)
    assert got["signals"] == 4 and got["premarket"] == {"priced": 0, "no_trades": 0, "failed": 4}
    assert {r["premarket_status"] for r in premarket_rows(db).values()} == {"failed"}


def test_a_symbol_left_out_or_a_non_quote_counts_as_failed(db):
    bars, universe = four_signals()
    got = runners_stage(db, bars, universe, NOW, premarket=lambda symbols: {"AKAN": None, "UP": "oops"})
    assert got["premarket"] == {"priced": 0, "no_trades": 0, "failed": 4}
    assert {r["premarket_status"] for r in premarket_rows(db).values()} == {"failed"}


def test_no_request_without_new_signals_and_the_fields_are_written_once(db):
    asked: list = []
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW, premarket=premarket_four(asked))
    assert len(asked) == 1
    day2 = [*akan(), daily("AKAN", AKAN_AFTER[0])]
    got = runners_stage(db, {"AKAN": day2}, [info("AKAN")], NOW + timedelta(days=1), premarket=premarket_four(asked))
    assert len(asked) == 1 and "premarket" not in got  # D+1 has no new signal: nothing asked
    got = runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW, premarket=lambda s: {"AKAN": Quote("priced", 9.0, 1.36, AT)})
    assert got["signals"] == 0 and "premarket" not in got  # a re-run the same morning asks nothing and keeps the first
    row = premarket_rows(db)["AKAN"]
    assert (row["premarket_status"], float(row["premarket_price"])) == ("priced", 1.19)
    [open_row] = repo.unsettled_runner_signals(db)
    assert (open_row["status"], float(open_row["entry"])) == ("open", 1.92)  # tracking is unchanged


THANKSGIVING = datetime(2026, 11, 26, 13, 15, tzinfo=UTC)  # 8:15 a.m.: the TSX is open, the US is not; D is Wed 11-25
FRIDAY = THANKSGIVING + timedelta(days=1)  # the next US session (an early close): D is still Wed 11-25
FRIDAY_AT = datetime(2026, 11, 27, 8, 20, tzinfo=ET)


def signals_before_thanksgiving():
    """AKAN, UP, QUIET and DOWN all igniting on Wed 2026-11-25 (68 quiet weekdays, then AKAN's bar)."""
    bars = {s: then(more_flat_days(quiet(price=0.672, symbol=s), 8), **AKAN) for s in FOUR}
    return bars, [info(s) for s in FOUR]


def premarket_friday(asked):
    def fetch(symbols):
        asked.append(list(symbols))
        return {"AKAN": Quote("priced", 1.19, 0.672, FRIDAY_AT), "UP": Quote("priced", 1.63, 0.672, FRIDAY_AT),
                "QUIET": Quote("no_trades", prev_close=0.672)}  # DOWN left out: failed; $0.672 is Yahoo's close
                # before D, which the stage must not measure from

    return fetch


def test_a_morning_with_no_us_session_fetches_nothing_and_stores_nulls(db):
    bars, universe = signals_before_thanksgiving()
    asked: list = []
    got = runners_stage(db, bars, universe, THANKSGIVING, premarket=premarket_friday(asked))
    assert got["signals"] == 4 and "premarket" not in got and asked == []
    rows = premarket_rows(db)
    assert set(rows) == set(FOUR)
    assert {tuple(r.values())[1:] for r in rows.values()} == {(None, None, None, None)}


def test_the_next_us_morning_gives_the_waiting_signals_their_reading_once(db):
    bars, universe = signals_before_thanksgiving()
    asked: list = []
    runners_stage(db, bars, universe, THANKSGIVING, premarket=premarket_friday(asked))
    got = runners_stage(db, bars, universe, FRIDAY, premarket=premarket_friday(asked))
    assert got["signals"] == 0 and got["premarket"] == {"priced": 2, "no_trades": 1, "failed": 1}
    assert len(asked) == 1 and sorted(asked[0]) == sorted(FOUR)  # one fetch, for the stored signals
    rows = premarket_rows(db)
    assert (rows["AKAN"]["premarket_status"], float(rows["AKAN"]["premarket_price"]), rows["AKAN"]["premarket_at"]) == (
        "priced", 1.19, FRIDAY_AT)
    assert float(rows["AKAN"]["premarket_move"]) == pytest.approx(1.19 / 1.36 - 1)
    assert (rows["QUIET"]["premarket_status"], rows["DOWN"]["premarket_status"]) == ("no_trades", "failed")
    assert {r["status"] for r in repo.unsettled_runner_signals(db)} == {"waiting"}
    # a re-run that morning asks nothing: every signal has its reading, the failed one too, and keeps it
    got = runners_stage(db, bars, universe, FRIDAY, premarket=lambda s: {"AKAN": Quote("priced", 9.0, 1.36, FRIDAY_AT)})
    assert "premarket" not in got
    assert float(premarket_rows(db)["AKAN"]["premarket_price"]) == 1.19


def test_open_and_closed_signals_with_no_reading_are_not_fetched(db):
    runners_stage(db, {"AKAN": akan()}, [info("AKAN")], NOW)  # stored with no fetcher: no reading
    asked: list = []
    day2 = [*akan(), daily("AKAN", AKAN_AFTER[0])]
    got = runners_stage(db, {"AKAN": day2}, [info("AKAN")], NOW + timedelta(days=1), premarket=premarket_four(asked))
    assert got["entered"] == 1 and asked == [] and "premarket" not in got  # open: past its entry morning
    day4 = [*day2, daily("AKAN", AKAN_AFTER[1]), daily("AKAN", AKAN_AFTER[2])]
    got = runners_stage(db, {"AKAN": day4}, [info("AKAN")], NOW + timedelta(days=3), premarket=premarket_four(asked))
    assert got["closed"] == 1 and asked == []
    assert premarket_rows(db)["AKAN"]["premarket_status"] is None
