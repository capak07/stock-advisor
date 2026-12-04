from datetime import UTC, date, datetime, timedelta

import pytest
from test_plus5_stage import cheap_bars, infos, with_bar

from advisor.models import ET
from advisor.premarket import Quote
from advisor.spikes.floats import FloatReading
from advisor.spikes.live import spikes_stage
from advisor.store import repo

NOW = datetime(2026, 12, 4, 13, 15, tzinfo=UTC)  # Friday 8:15 a.m. in New York: J is Thu 2026-12-03
J = date(2026, 12, 3)
TODAY = date(2026, 12, 4)
SETTLE = {"settled": 0, "void": 0, "no_price": 0, "open": 0, "days_settled": 0}
NO_FLOATS = {"yahoo": 0, "saved": 0, "none": 0, "unknown": 0, "partial": False}
AT = datetime(2026, 12, 4, 8, 20, tzinfo=ET)


def hot(symbol: str, last_change: float = 0.32, **kwargs):
    """60 weekdays at $2.00 on 1M shares ending J, the last close up `last_change` (+32%: heat)."""
    return cheap_bars(symbol, last_day=J, last_change=last_change, **kwargs)


def quiet(symbol: str):
    return cheap_bars(symbol, last_day=J)


def back(bars, sessions: int) -> date:
    """The day of the bar `sessions` bars before the last."""
    return bars[-1 - sessions].day


def splits_of(events: dict, asked: list | None = None):
    """A split fetcher: each symbol asked has a key, with the events given (none by default)."""

    def splits(symbols):
        if asked is not None:
            asked.append(list(symbols))
        return {s: list(events.get(s, [])) for s in symbols}

    return splits


def floats_of(table: dict[str, float | None], asked: list | None = None, read_on: date = TODAY):
    """A float fetcher answering the symbols in `table` (None: answered without a float); the rest refused."""

    def floats(symbols):
        if asked is not None:
            asked.append(list(symbols))
        return {s: FloatReading(table[s], 5_000_000.0, 1e7, 0.12, read_on) for s in symbols if s in table}

    return floats


def rows(db, day: date = TODAY) -> list[dict]:
    return db.execute("select * from spike_watch where day = %s order by symbol", (day,)).fetchall()


def day_row(db, day: date = TODAY) -> dict | None:
    return db.execute("select * from spike_days where day = %s", (day,)).fetchone()


def test_a_stock_with_heat_and_a_recent_reverse_split_is_on_list_a(db):
    govx = hot("GOVX")
    bars = {"GOVX": govx, "QUIET": quiet("QUIET")}
    split_day = back(govx, 15)
    asked = []
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({"GOVX": [(split_day, 0.0417)],
                                                                      "QUIET": [(split_day, 0.0417)]}, asked))
    assert asked == [["GOVX"]]  # the stocks with heat only, asked once
    assert got == {"day": "2026-12-04", "priced": 2, "heat": 1, "on_a": 1, "on_f": 0, "listed": 1,
                   "dropped_split": 0, "float": {**NO_FLOATS, "unknown": 1, "partial": True}, **SETTLE}
    [row] = rows(db)
    assert (row["symbol"], row["name"], row["on_a"], row["on_f"], row["j_day"]) == (
        "GOVX", "GOVX Inc. Common Stock", True, False, J)
    assert (row["split_day"], float(row["split_ratio"]), row["sessions_since_split"]) == (split_day, 0.0417, 15)
    assert float(row["j_close"]) == pytest.approx(2.64)
    assert float(row["j_change"]) == pytest.approx(0.32)
    assert float(row["run5_change"]) == pytest.approx(0.32)
    assert float(row["volume_x"]) == pytest.approx(1.0)
    assert float(row["dollar_volume"]) == pytest.approx(2.64e6)
    assert (row["up20"], row["prior100"], row["run5"], row["volx10"]) == (True, False, False, False)
    assert (row["float_source"], row["float_shares"], row["float_value"]) == ("unknown", None, None)
    assert (row["premarket_status"], row["status"]) == (None, "open")
    day = day_row(db)
    assert {k: day[k] for k in ("j_day", "priced", "heat", "on_a", "on_f", "listed", "dropped_split")} == {
        "j_day": J, "priced": 2, "heat": 1, "on_a": 1, "on_f": 0, "listed": 1, "dropped_split": 0}


def test_a_split_older_than_thirty_sessions_is_not_list_a(db):
    old = hot("OLD")
    bars = {"OLD": old}
    spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({"OLD": [(back(old, 31), 0.1)]}))
    assert rows(db) == [] and day_row(db)["on_a"] == 0


def test_a_split_thirty_sessions_back_is_list_a_and_a_forward_split_is_not(db):
    edge, fwd = hot("EDGE"), hot("FWD")
    bars = {"EDGE": edge, "FWD": fwd}
    spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({"EDGE": [(back(edge, 30), 0.1)],
                                                               "FWD": [(back(fwd, 5), 2.0)]}))
    assert [(r["symbol"], r["sessions_since_split"]) for r in rows(db)] == [("EDGE", 30)]


def test_a_stock_with_heat_and_a_float_under_a_million_is_on_list_f(db):
    bars = {"TINY": hot("TINY"), "MILL": hot("MILL"), "QUIET": quiet("QUIET")}
    asked = []
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of(
        {"TINY": 495_741.0, "MILL": 1_000_000.0, "QUIET": 10.0}, asked))
    assert asked == [["MILL", "TINY"]]
    assert (got["heat"], got["on_a"], got["on_f"], got["listed"]) == (2, 0, 1, 1)
    assert got["float"] == {**NO_FLOATS, "yahoo": 2}
    [row] = rows(db)
    assert (row["symbol"], row["on_a"], row["on_f"], row["float_source"]) == ("TINY", False, True, "yahoo")
    assert float(row["float_shares"]) == 495_741.0
    assert float(row["float_value"]) == pytest.approx(495_741.0 * 2.64)
    assert float(row["short_pct"]) == pytest.approx(0.12)
    assert (row["split_day"], row["split_ratio"], row["sessions_since_split"]) == (None, None, None)
    saved = repo.saved_floats(db, ["TINY", "MILL", "QUIET"])  # every fresh reading is saved
    assert sorted(saved) == ["MILL", "TINY"]
    tiny = saved["TINY"]
    assert (float(tiny["float_shares"]), float(tiny["shares_out"]), float(tiny["market_cap"]), tiny["read_on"]) == (
        495_741.0, 5_000_000.0, 1e7, TODAY)
    day = day_row(db)
    assert (day["float_yahoo"], day["float_saved"], day["float_none"], day["float_unknown"], day["float_partial"]) == (
        2, 0, 0, 0, False)


def test_a_stock_on_both_lists_is_one_row_with_both_marks(db):
    both = hot("BOTH")
    bars = {"BOTH": both}
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({"BOTH": [(back(both, 3), 0.05)]}),
                       floats=floats_of({"BOTH": 300_000.0}))
    assert (got["on_a"], got["on_f"], got["listed"]) == (1, 1, 1)
    [row] = rows(db)
    assert (row["on_a"], row["on_f"], row["sessions_since_split"]) == (True, True, 3)


def test_a_saved_float_stands_in_when_yahoo_refuses(db):
    repo.save_floats(db, [{"symbol": "SAVED", "float_shares": 400_000, "shares_out": 2_000_000, "market_cap": None,
                           "short_pct": 0.05, "read_on": TODAY - timedelta(days=10)}])
    bars = {"SAVED": hot("SAVED")}
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of({}))
    assert got["float"] == {**NO_FLOATS, "saved": 1}
    [row] = rows(db)
    assert (row["on_f"], row["float_source"], float(row["float_shares"])) == (True, "saved", 400_000.0)
    assert float(row["float_value"]) == pytest.approx(400_000.0 * 2.64)
    assert repo.saved_floats(db, ["SAVED"])["SAVED"]["read_on"] == TODAY - timedelta(days=10)  # kept as it was


def test_a_raising_float_fetch_lists_with_saved_floats_and_names_the_error(db):
    repo.save_floats(db, [{"symbol": "SAVED", "float_shares": 400_000, "read_on": TODAY - timedelta(days=10)}])
    bars = {"SAVED": hot("SAVED"), "OTHER": hot("OTHER")}

    def broken(symbols):
        raise RuntimeError("Invalid Crumb " + "x" * 300)

    got = spikes_stage(db, bars, infos(bars), NOW, floats=broken)
    assert got["float_error"] == f"RuntimeError: Invalid Crumb {'x' * 300}"[:200]
    assert got["float"] == {**NO_FLOATS, "saved": 1, "unknown": 1, "partial": True}
    assert (got["listed"], got["on_f"]) == (1, 1)
    assert [(r["symbol"], r["float_source"]) for r in rows(db)] == [("SAVED", "saved")]
    assert day_row(db)["float_saved"] == 1


def test_a_saved_float_read_before_the_last_split_does_not_count(db):
    repo.save_floats(db, [{"symbol": "STALE", "float_shares": 400_000, "read_on": TODAY - timedelta(days=10)}])
    stale = hot("STALE")
    bars = {"STALE": stale}
    split = [(TODAY - timedelta(days=5), 2.0)]  # a forward split after the reading (not list A)
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({"STALE": split}), floats=floats_of({}))
    assert got["float"] == {**NO_FLOATS, "unknown": 1, "partial": True} and got["listed"] == 0


def test_a_yahoo_answer_without_a_float_is_none_and_not_list_f(db):
    bars = {"NOFL": hot("NOFL")}
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of({"NOFL": None}))
    assert got["float"] == {**NO_FLOATS, "none": 1, "partial": True} and got["listed"] == 0
    assert repo.saved_floats(db, ["NOFL"])["NOFL"]["float_shares"] is None


def test_every_float_refused_marks_the_day_partial_and_list_a_still_lists(db):
    a1, a2 = hot("A1"), hot("A2")
    bars = {"A1": a1, "A2": a2, "F1": hot("F1"), "QUIET": quiet("QUIET")}
    splits = splits_of({"A1": [(back(a1, 2), 0.1)], "A2": [(back(a2, 20), 0.05)]})
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits, floats=floats_of({}))
    assert got == {"day": "2026-12-04", "priced": 4, "heat": 3, "on_a": 2, "on_f": 0, "listed": 2,
                   "dropped_split": 0, "float": {**NO_FLOATS, "unknown": 3, "partial": True}, **SETTLE}
    assert [(r["symbol"], r["on_a"], r["on_f"], r["float_source"]) for r in rows(db)] == [
        ("A1", True, False, "unknown"), ("A2", True, False, "unknown")]
    day = day_row(db)
    assert (day["heat"], day["listed"], day["float_unknown"], day["float_partial"]) == (3, 2, 3, True)


def test_a_split_dated_after_j_drops_the_stock(db):
    late, keep = hot("LATE"), hot("KEEP")
    bars = {"LATE": late, "KEEP": keep}
    asked = []
    splits = splits_of({"LATE": [(back(late, 10), 0.1), (TODAY, 0.04)], "KEEP": [(back(keep, 10), 0.1), (J, 2.0)]})
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits, floats=floats_of({}, asked))
    assert asked == [["KEEP"]]  # a dropped stock's float is not asked
    assert (got["heat"], got["on_a"], got["listed"], got["dropped_split"]) == (1, 1, 1, 1)
    assert [r["symbol"] for r in rows(db)] == ["KEEP"]  # a split dated J itself is not after J
    assert day_row(db)["dropped_split"] == 1


def test_a_failed_split_check_lists_nothing_and_a_later_run_lists(db):
    def broken(symbols):
        raise RuntimeError("Yahoo said no " + "x" * 300)

    a = hot("A")
    bars = {"A": a}
    asked = []
    got = spikes_stage(db, bars, infos(bars), NOW, splits=broken, floats=floats_of({"A": 10.0}, asked))
    assert got == {"day": "2026-12-04", "priced": 1,
                   "skipped": f"split check failed: RuntimeError: Yahoo said no {'x' * 300}"[:200], **SETTLE}
    assert len(got["skipped"]) == 200
    assert asked == [] and rows(db) == [] and day_row(db) is None
    assert repo.saved_floats(db, ["A"]) == {}
    assert not repo.spikes_listed(db, TODAY)

    later = spikes_stage(db, bars, infos(bars), NOW + timedelta(minutes=30),
                         splits=splits_of({"A": [(back(a, 4), 0.1)]}), floats=floats_of({"A": 10.0}))
    assert (later["listed"], later["on_a"], later["on_f"]) == (1, 1, 1) and "skipped" not in later
    assert [r["symbol"] for r in rows(db)] == ["A"]


def test_a_morning_with_no_match_stores_an_empty_day(db):
    bars = {"BIG": hot("BIG"), "QUIET": quiet("QUIET")}
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({}), floats=floats_of({"BIG": 5_000_000.0}))
    assert got == {"day": "2026-12-04", "priced": 2, "heat": 1, "on_a": 0, "on_f": 0, "listed": 0,
                   "dropped_split": 0, "float": {**NO_FLOATS, "yahoo": 1}, **SETTLE}
    assert rows(db) == []
    day = day_row(db)
    assert (day["j_day"], day["priced"], day["heat"], day["listed"], day["float_partial"]) == (J, 2, 1, 0, False)
    assert repo.spikes_listed(db, TODAY)


def test_a_morning_without_heat_stores_an_empty_day_and_asks_nothing(db):
    def splits(symbols):
        raise AssertionError("nothing to ask")

    def floats(symbols):
        raise AssertionError("nothing to ask")

    bars = {"QUIET": quiet("QUIET")}
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits, floats=floats)
    assert (got["heat"], got["listed"], got["float"]) == (0, 0, NO_FLOATS)
    assert day_row(db)["heat"] == 0


def test_running_the_same_morning_twice_keeps_the_first_list(db):
    a, b = hot("A"), hot("B")
    bars = {"A": a, "B": b}
    spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({"A": [(back(a, 4), 0.1)]}))
    before, before_day = rows(db), day_row(db)

    def untouched(symbols):
        raise AssertionError("a listed morning asks nothing")

    got = spikes_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), splits=untouched,
                       floats=untouched, premarket=untouched)
    assert got == SETTLE
    assert rows(db) == before and [r["symbol"] for r in before] == ["A"]
    assert day_row(db) == before_day


def test_too_few_prices_lists_nothing(db):
    bars = {f"S{k}": hot(f"S{k}") for k in range(7)}
    bars |= {f"OLD{k}": cheap_bars(f"OLD{k}", last_day=date(2026, 12, 2), last_change=0.32) for k in range(3)}
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({}))
    assert got == {"day": "2026-12-04", "priced": 7, "skipped": "only 7 of 10 stocks priced for 2026-12-03", **SETTLE}
    assert day_row(db) is None and rows(db) == []


def test_exactly_eighty_percent_priced_lists(db):
    bars = {f"S{k}": hot(f"S{k}") for k in range(4)} | {"OLD": cheap_bars("OLD", last_day=date(2026, 12, 2), last_change=0.32)}
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of({"S0": 1.0}))
    assert (got["priced"], got["heat"], got["listed"]) == (4, 4, 1) and "skipped" not in got


def test_a_holiday_or_weekend_run_lists_nothing(db):
    bars = {"A": hot("A")}
    got = spikes_stage(db, bars, infos(bars), datetime(2026, 12, 5, 13, 15, tzinfo=UTC),  # Saturday
                       floats=floats_of({"A": 1.0}))
    assert got == SETTLE
    assert db.execute("select count(*) as n from spike_days").fetchone()["n"] == 0
    thanksgiving = datetime(2026, 11, 26, 13, 15, tzinfo=UTC)
    assert spikes_stage(db, bars, infos(bars), thanksgiving, floats=floats_of({"A": 1.0})) == SETTLE


def test_a_bar_dated_today_is_not_read(db):
    hot_a, flat = hot("HOT"), quiet("FLAT")
    bars = {"HOT": with_bar(hot_a, TODAY, 2.64, 6.0, 2.6, 5.0),  # today's bar, in the run before the open
            "FLAT": with_bar(flat, TODAY, 2.0, 5.0, 2.0, 5.0)}  # heat only if today's bar were read
    splits = splits_of({"HOT": [(back(hot_a, 4), 0.1)], "FLAT": [(back(flat, 4), 0.1)]})
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits)
    assert (got["priced"], got["heat"], got["listed"]) == (2, 1, 1)
    [row] = rows(db)
    assert (row["symbol"], row["j_day"], row["sessions_since_split"]) == ("HOT", J, 4)
    assert float(row["j_close"]) == pytest.approx(2.64) and float(row["j_change"]) == pytest.approx(0.32)


def test_a_stock_outside_the_universe_band_or_history_is_not_listed(db):
    bars = {"DEAR": hot("DEAR", price=20.0), "PENNY": hot("PENNY", price=0.15), "YOUNG": hot("YOUNG", n=25),
            "OK": hot("OK"), "OUT": hot("OUT")}
    events = {s: [(J - timedelta(days=7), 0.1)] for s in bars}
    universe = infos({s: None for s in bars if s != "OUT"})
    got = spikes_stage(db, bars, universe, NOW, splits=splits_of(events))
    assert (got["priced"], got["heat"], got["listed"]) == (4, 1, 1)  # DEAR closes $26.40 on J
    assert [r["symbol"] for r in rows(db)] == ["OK"]


def test_the_premarket_move_is_stored_but_does_not_filter(db):
    down, up, other = hot("DOWN"), hot("UP"), hot("OTHER")
    bars = {"DOWN": down, "UP": up, "OTHER": other}
    asked = []

    def premarket(symbols):
        asked.append(list(symbols))
        return {"DOWN": Quote("priced", 2.64 * 0.7, 2.0, AT), "UP": Quote("priced", 2.64 * 1.1, 2.0, AT)}

    splits = splits_of({"DOWN": [(back(down, 4), 0.1)], "UP": [(back(up, 4), 0.1)]})
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits, premarket=premarket)
    assert asked == [["DOWN", "UP"]]  # the listed stocks only
    assert got["listed"] == 2
    assert got["premarket"] == {"priced": 2, "no_trades": 0, "failed": 0} and "premarket_error" not in got
    by = {r["symbol"]: r for r in rows(db)}
    assert (by["DOWN"]["premarket_status"], by["DOWN"]["premarket_at"]) == ("priced", AT)
    assert float(by["DOWN"]["premarket_price"]) == pytest.approx(2.64 * 0.7)
    assert float(by["DOWN"]["premarket_move"]) == pytest.approx(-0.30)  # from J's close, not Yahoo's
    assert float(by["UP"]["premarket_move"]) == pytest.approx(0.10)


def test_a_thin_premarket_answer_is_named_and_the_list_stands(db):
    a, b = hot("A"), hot("B")
    bars = {"A": a, "B": b}
    splits = splits_of({"A": [(back(a, 4), 0.1)], "B": [(back(b, 4), 0.1)]})
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits,
                       premarket=lambda symbols: {"A": Quote("no_trades")})
    assert got["premarket"] == {"priced": 0, "no_trades": 1, "failed": 1}
    assert got["premarket_error"] == "only 1 of 2 answered" and got["listed"] == 2
    assert [r["premarket_status"] for r in rows(db)] == ["no_trades", "failed"]


def test_a_failed_premarket_fetch_is_named_and_the_list_stands(db):
    def broken(symbols):
        raise RuntimeError("Yahoo fell over " + "x" * 300)

    bars = {"A": hot("A"), "B": hot("B")}
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of({"A": 1.0}), premarket=broken)
    assert got["premarket_error"] == f"RuntimeError: Yahoo fell over {'x' * 300}"[:200]
    assert got["premarket"] == {"priced": 0, "no_trades": 0, "failed": 1} and got["listed"] == 1
    assert [(r["symbol"], r["premarket_status"]) for r in rows(db)] == [("A", "failed")]


def test_a_shortfall_in_the_stored_rows_is_named(db, monkeypatch):
    stored = repo.insert_spike_rows
    monkeypatch.setattr(repo, "insert_spike_rows", lambda conn, rows: stored(conn, rows[:-1]))  # one clashes
    bars = {"A": hot("A"), "B": hot("B")}
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of({"A": 1.0, "B": 1.0}))
    assert (got["listed"], got["store_error"]) == (1, "stored 1 of 2 rows")
    assert day_row(db)["listed"] == 2


def test_a_stock_with_a_zero_close_before_j_is_not_listed(db):
    bad = hot("BAD")
    bad[-2] = bad[-2].model_copy(update={"close": 0.0})  # an infinite J change: never stored
    bars = {"BAD": bad, "OK": hot("OK")}
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of({"BAD": 1.0, "OK": 1.0}))
    assert (got["heat"], got["listed"]) == (1, 1)
    assert [r["symbol"] for r in rows(db)] == ["OK"]


def test_a_symbol_listed_twice_in_the_universe_counts_once(db):
    bars = {"A": hot("A"), "B": quiet("B")}
    got = spikes_stage(db, bars, [*infos(bars), *infos({"A": None})], NOW, floats=floats_of({"A": 1.0}))
    assert (got["priced"], got["heat"], got["listed"]) == (2, 1, 1)
