from datetime import UTC, date, datetime, timedelta

import pytest
from test_plus5_stage import cheap_bars, infos, with_bar

from advisor.models import ET, DailyBar
from advisor.plus5.live import _upto
from advisor.premarket import Quote
from advisor.spikes import live
from advisor.spikes.floats import FloatReading
from advisor.store import repo

NOW = datetime(2026, 12, 4, 13, 15, tzinfo=UTC)  # Friday 8:15 a.m. in New York: J is Thu 2026-12-03
J = date(2026, 12, 3)
TODAY = date(2026, 12, 4)
SETTLE = {"settled": 0, "void": 0, "no_price": 0, "open": 0, "days_settled": 0, "seconds": 0.0}  # on a still clock
NO_FLOATS = {"yahoo": 0, "saved": 0, "none": 0, "unknown": 0, "partial": False}
AT = datetime(2026, 12, 4, 8, 20, tzinfo=ET)


def spikes_stage(*args, **kwargs) -> dict:
    """The stage on a clock that stands still, so every summary's `seconds` is 0.0."""
    return live.spikes_stage(*args, **{"clock": lambda: 1000.0, **kwargs})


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


def splits_missing(events: dict, missing: set[str]):
    """A split fetcher that leaves the `missing` symbols out of its answer (not checked), as a failed lookup does."""
    answer = splits_of(events)
    return lambda symbols: answer([s for s in symbols if s not in missing])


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


def test_the_summary_says_how_long_the_stage_took(db):
    ticks = iter([100.0, 112.34])
    bars = {"QUIET": quiet("QUIET")}
    assert spikes_stage(db, bars, infos(bars), NOW, clock=lambda: next(ticks))["seconds"] == 12.3


def test_a_split_before_the_first_loaded_bar_is_not_list_a(db):
    new = hot("NEW", n=31)  # a new listing: 31 bars, its split's session count unknown
    bars = {"NEW": new}
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({"NEW": [(new[0].day - timedelta(days=3), 0.1)]}))
    assert (got["heat"], got["on_a"], got["listed"]) == (1, 0, 0)
    assert rows(db) == []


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


def test_a_saved_float_survives_a_fresh_answer_without_a_float(db):
    repo.save_floats(db, [{"symbol": "KEEP", "float_shares": 400_000, "shares_out": 2_000_000,
                           "read_on": TODAY - timedelta(days=10)}])
    bars = {"KEEP": hot("KEEP")}
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of({"KEEP": None}))
    assert got["float"] == {**NO_FLOATS, "none": 1, "partial": True} and got["listed"] == 0  # today's source: none
    saved = repo.saved_floats(db, ["KEEP"])["KEEP"]
    assert (float(saved["float_shares"]), saved["read_on"]) == (400_000.0, TODAY - timedelta(days=10))


def test_a_float_of_zero_never_lists_a_stock_on_list_f(db):
    repo.save_floats(db, [{"symbol": "OLDZ", "float_shares": 0, "shares_out": 2_000_000,
                           "read_on": TODAY - timedelta(days=10)}])
    bars = {"ZERO": hot("ZERO"), "OLDZ": hot("OLDZ")}
    got = spikes_stage(db, bars, infos(bars), NOW, floats=floats_of({"ZERO": 0.0}))
    assert (got["on_f"], got["listed"]) == (0, 0)
    assert got["float"] == {**NO_FLOATS, "none": 2, "partial": True}
    assert repo.saved_floats(db, ["ZERO"])["ZERO"]["float_shares"] is None  # saved as no float, not as 0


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


def test_a_split_check_that_checks_some_stocks_leaves_the_rest_off_the_lists(db):
    bars = {f"S{k}": hot(f"S{k}") for k in range(10)} | {"QUIET": quiet("QUIET")}
    events = {s: [(back(b, 4), 0.1)] for s, b in bars.items()}
    asked = []
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_missing(events, {"S3"}),
                       floats=floats_of({"S3": 1.0}, asked))
    assert got == {"day": "2026-12-04", "priced": 11, "heat": 9, "on_a": 9, "on_f": 0, "listed": 9,
                   "dropped_split": 0, "unchecked": 1, "float": {**NO_FLOATS, "unknown": 9, "partial": True},
                   **SETTLE}
    assert "S3" not in [r["symbol"] for r in rows(db)] and len(rows(db)) == 9
    assert "S3" not in asked[0]  # an unchecked stock's float is not asked
    assert (day_row(db)["heat"], day_row(db)["listed"]) == (9, 9)


def test_a_split_check_at_the_floor_lists_and_one_under_it_skips(db):
    bars = {f"S{k}": hot(f"S{k}") for k in range(5)}
    events = {s: [(back(b, 4), 0.1)] for s, b in bars.items()}
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_missing(events, {"S0", "S1"}))
    assert got == {"day": "2026-12-04", "priced": 5, "skipped": "split check failed: only 3 of 5 checked", **SETTLE}
    assert day_row(db) is None and rows(db) == []

    got = spikes_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), splits=splits_missing(events, {"S0"}))
    assert (got["listed"], got["unchecked"]) == (4, 1) and "skipped" not in got  # 4 of 5: exactly 80%
    assert [r["symbol"] for r in rows(db)] == ["S1", "S2", "S3", "S4"]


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


def test_hot_stocks_takes_plain_symbols_once_and_skips_ones_without_bars():
    series = _upto({"HOT": hot("HOT"), "QUIET": quiet("QUIET")}, J)

    assert list(live.hot_stocks(series, ["QUIET", "HOT", "NOBARS", "HOT"], J)) == ["HOT"]


def test_float_saves_are_store_rows_and_keep_a_saved_float():
    fresh = {"A": FloatReading(5e5, 2e6, None, 0.1, TODAY), "B": FloatReading(None, 2e6, None, None, TODAY),
             "C": FloatReading(None, None, None, None, TODAY), "D": FloatReading(0.0, 3e6, None, None, TODAY)}
    saved = {"B": FloatReading(4e5, 2e6, None, None, TODAY - timedelta(days=3))}

    assert live.float_saves(fresh, saved) == [
        {"symbol": "A", "float_shares": 5e5, "shares_out": 2e6, "market_cap": None, "short_pct": 0.1, "read_on": TODAY},
        {"symbol": "D", "float_shares": None, "shares_out": 3e6, "market_cap": None, "short_pct": None,
         "read_on": TODAY},
    ]  # B: no float over a saved float; C: a refusal; D: a float of 0 is no float


# Settling: list on Thursday's run (D = Thu 2026-12-03, J = Wed 2026-12-02), settle on Friday's run (NOW, J = Thu)
# with D's bar added.
THU = datetime(2026, 12, 3, 13, 15, tzinfo=UTC)
WED = date(2026, 12, 2)
D = date(2026, 12, 3)


def wed_hot(symbol: str):
    """Heat on Wed: closes $2.64 (+32%) on 1M shares."""
    return cheap_bars(symbol, last_day=WED, last_change=0.32)


def wed_quiet(symbol: str, price: float = 2.0):
    return cheap_bars(symbol, last_day=WED, price=price)


def on_a(bars: dict) -> dict:
    """A reverse split 4 sessions before Wed for each stock: list A when it has heat."""
    return {symbol: [(back(b, 4), 0.1)] for symbol, b in bars.items()}


def d_bar(bars, high: float, close: float, open: float | None = None, volume: float = 1_000_000.0, day: date = D):
    """The stock's bars with one more bar on `day` (opening at the last close unless `open` is given)."""
    o = bars[-1].close if open is None else open
    return [*bars, DailyBar(symbol=bars[-1].symbol, day=day, open=o, high=high, low=min(o, close) * 0.98,
                            close=close, volume=volume, source="yfinance")]


def listed_thursday(db, bars: dict, events: dict | None = None) -> None:
    got = spikes_stage(db, bars, infos(bars), THU, splits=splits_of(on_a(bars) if events is None else events))
    assert got["listed"] == len(rows(db, D)) > 0


def row_of(db, symbol: str, day: date = D) -> dict:
    return db.execute("select * from spike_watch where day = %s and symbol = %s", (day, symbol)).fetchone()


def test_the_next_morning_settles_a_double_a_fifty_and_a_fall(db):
    wed = {"DBL": wed_hot("DBL"), "F60": wed_hot("F60"), "FALL": wed_hot("FALL")}
    listed_thursday(db, wed)
    fri = {"DBL": d_bar(wed["DBL"], 5.28, 4.0), "F60": d_bar(wed["F60"], 2.64 * 1.6, 3.0),
           "FALL": d_bar(wed["FALL"], 2.64 * 1.1, 2.0)}
    got = spikes_stage(db, fri, infos(fri), NOW, splits=splits_of(on_a(wed)))
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "settled": 3, "days_settled": 1}
    assert "settle_splits_error" not in got
    by = {r["symbol"]: r for r in rows(db, D)}
    assert {s: (r["doubled"], r["up50"], r["status"]) for s, r in by.items()} == {
        "DBL": (True, True, "settled"), "F60": (False, True, "settled"), "FALL": (False, False, "settled")}
    dbl = by["DBL"]
    assert float(dbl["high_change"]) == pytest.approx(1.0)
    assert float(dbl["close_change"]) == pytest.approx(4.0 / 2.64 - 1)
    assert (float(dbl["d_open"]), float(dbl["d_high"]), float(dbl["d_close"])) == pytest.approx((2.64, 5.28, 4.0))
    assert float(dbl["d_low"]) == pytest.approx(2.64 * 0.98)
    assert float(dbl["d_dollar"]) == pytest.approx(4_000_000.0)
    assert float(by["F60"]["high_change"]) == pytest.approx(0.6)
    assert float(by["FALL"]["close_change"]) == pytest.approx(2.0 / 2.64 - 1)


def test_results_count_from_the_open_not_the_jump_before_it(db):
    # Owner 2026-12-08: a move before the open is Pre & after hours'; Spike watch counts D from its own open.
    wed = {"GAPUP": wed_hot("GAPUP"), "GAPDN": wed_hot("GAPDN"), "QUIET": wed_quiet("QUIET")}
    listed_thursday(db, wed, {s: on_a(wed)[s] for s in ("GAPUP", "GAPDN")})
    fri = {
        "GAPUP": d_bar(wed["GAPUP"], 5.40, 3.20, open=4.00),  # 2x J's 2.64 close, but +35% from the open
        "GAPDN": d_bar(wed["GAPDN"], 2.70, 2.00, open=1.32),  # barely over J's close, but doubled from the open
        "QUIET": d_bar(wed["QUIET"], 4.20, 3.00, open=2.20),  # off the lists: +91% from its open, not a doubler
    }
    got = spikes_stage(db, fri, infos(fri), NOW, splits=splits_of(on_a(wed)))
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "settled": 2, "days_settled": 1}
    up, down = row_of(db, "GAPUP"), row_of(db, "GAPDN")
    assert (up["doubled"], up["up50"], down["doubled"], down["up50"]) == (False, False, True, True)
    assert float(up["high_change"]) == pytest.approx(5.40 / 4.00 - 1)
    assert float(up["close_change"]) == pytest.approx(3.20 / 4.00 - 1)
    assert float(down["high_change"]) == pytest.approx(2.70 / 1.32 - 1)
    assert float(down["close_change"]) == pytest.approx(2.00 / 1.32 - 1)
    day = day_row(db, D)
    assert (day["priced_d"], day["up50_count"]) == (3, 2)
    assert [(d["symbol"], d["on"]) for d in day["doubled"]] == [("GAPDN", "A")]
    assert day["doubled"][0]["high"] == pytest.approx(2.70 / 1.32 - 1)
    assert day["doubled"][0]["close"] == pytest.approx(2.00 / 1.32 - 1)


def test_a_double_on_thin_dollars_is_not_doubled(db):
    wed = {"THIN": wed_hot("THIN")}
    listed_thursday(db, wed)
    fri = {"THIN": d_bar(wed["THIN"], 5.28, 2.0, volume=100_000.0)}  # $200,000 traded on D
    got = spikes_stage(db, fri, infos(fri), NOW, splits=splits_of(on_a(wed)))
    assert got["settled"] == 1
    row = row_of(db, "THIN")
    assert (row["doubled"], row["up50"], row["status"]) == (False, False, "settled")
    assert float(row["d_dollar"]) == pytest.approx(200_000.0)
    assert float(row["high_change"]) == pytest.approx(1.0)
    assert day_row(db, D)["doubled"] == []


def test_a_halted_stock_waits_then_is_no_price(db):
    wed = {"HALT": wed_hot("HALT"), "GAP": wed_hot("GAP")}
    listed_thursday(db, wed)
    splits = splits_of(on_a(wed))
    got = spikes_stage(db, wed, infos(wed), NOW, splits=splits)  # Friday: no bar on Thursday for either
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "open": 2}
    assert got["days_waiting"] == 1  # nothing priced on D: the day's count waits too
    assert [(r["symbol"], r["status"], r["d_high"]) for r in rows(db, D)] == [
        ("GAP", "open", None), ("HALT", "open", None)]

    later = {"HALT": wed["HALT"], "GAP": d_bar(wed["GAP"], 3.0, 2.8, day=TODAY)}  # GAP trades again on Friday
    monday = datetime(2026, 12, 7, 14, 15, tzinfo=UTC)  # J is Fri 12-04
    got = spikes_stage(db, later, infos(later), monday, splits=splits)
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "no_price": 1, "open": 1}
    assert row_of(db, "GAP")["status"] == "no_price" and row_of(db, "HALT")["status"] == "open"

    fourth = datetime(2026, 12, 10, 14, 15, tzinfo=UTC)  # Thu 12-10: J is Wed 12-09, the 4th session after D
    assert spikes_stage(db, later, infos(later), fourth, splits=splits)["open"] == 1
    assert row_of(db, "HALT")["status"] == "open"

    fifth = datetime(2026, 12, 11, 14, 15, tzinfo=UTC)  # Fri 12-11: J is Thu 12-10, the 5th session after D
    got = spikes_stage(db, later, infos(later), fifth, splits=splits)
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "no_price": 1, "days_settled": 1}
    assert "days_waiting" not in got
    halt = row_of(db, "HALT")
    assert (halt["status"], halt["doubled"], halt["up50"], halt["d_high"]) == ("no_price", None, None, None)


def test_a_zero_volume_bar_on_d_is_no_bar_then_no_price(db):
    wed = {"ZERO": wed_hot("ZERO")}
    listed_thursday(db, wed)
    splits = splits_of(on_a(wed))
    fri = {"ZERO": d_bar(wed["ZERO"], 2.64, 2.64, volume=0.0)}  # halted all day: a flat bar on no shares
    got = spikes_stage(db, fri, infos(fri), NOW, splits=splits)
    assert (got["open"], got["settled"]) == (1, 0)
    assert (row_of(db, "ZERO")["status"], row_of(db, "ZERO")["d_high"]) == ("open", None)

    later = {"ZERO": d_bar(fri["ZERO"], 3.0, 2.8, day=TODAY)}  # it trades again on Friday
    monday = datetime(2026, 12, 7, 14, 15, tzinfo=UTC)  # J is Fri 12-04
    got = spikes_stage(db, later, infos(later), monday, splits=splits)
    assert (got["no_price"], got["open"], got["settled"]) == (1, 0, 0)
    row = row_of(db, "ZERO")
    assert (row["status"], row["doubled"], row["d_high"]) == ("no_price", None, None)


def test_a_split_on_d_voids_the_row(db):
    wed = {"VOID": wed_hot("VOID")}
    listed_thursday(db, wed)
    fri = {"VOID": d_bar(wed["VOID"], 5.28, 4.0)}
    events = {"VOID": [*on_a(wed)["VOID"], (D, 0.5)]}
    got = spikes_stage(db, fri, infos(fri), NOW, splits=splits_of(events))
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "void": 1, "days_settled": 1}
    row = row_of(db, "VOID")
    assert (row["status"], row["doubled"], row["d_high"]) == ("void", None, None)
    day = day_row(db, D)
    assert (day["doubled"], day["up50_count"], day["priced_d"]) == ([], 0, 1)  # a split is not a real rise


def test_a_split_day_by_shape_voids_the_row(db):
    wed = {"SHAPE": wed_hot("SHAPE")}
    listed_thursday(db, wed)
    fri = {"SHAPE": d_bar(wed["SHAPE"], 12.0, 11.0, open=5.6, volume=500_000.0)}  # opens 2x up on thin volume, then doubles from the open
    got = spikes_stage(db, fri, infos(fri), NOW, splits=splits_of(on_a(wed)))
    assert got["void"] == 1
    assert row_of(db, "SHAPE")["status"] == "void"
    day = day_row(db, D)
    assert (day["doubled"], day["up50_count"], day["priced_d"]) == ([], 0, 1)


def test_a_failed_split_check_at_settle_time_settles_on_split_days_alone(db):
    wed = {"DBL": wed_hot("DBL"), "SHAPE": wed_hot("SHAPE")}
    listed_thursday(db, wed)
    fri = {"DBL": d_bar(wed["DBL"], 5.28, 4.0), "SHAPE": d_bar(wed["SHAPE"], 12.0, 11.0, open=5.6, volume=500_000.0)}  # a double from the open, voided

    def broken(symbols):
        raise RuntimeError("Yahoo said no " + "x" * 300)

    got = spikes_stage(db, fri, infos(fri), NOW, splits=broken)
    assert got["settle_splits_error"] == f"RuntimeError: Yahoo said no {'x' * 300}"[:200]
    assert got["skipped"].startswith("split check failed")  # the listing is skipped; the settling still runs
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "settled": 1, "void": 1, "days_settled": 1}
    assert (row_of(db, "DBL")["status"], row_of(db, "SHAPE")["status"]) == ("settled", "void")
    assert [d["symbol"] for d in day_row(db, D)["doubled"]] == ["DBL"]


def test_a_split_answer_naming_no_stock_lists_nothing_and_still_settles(db):
    wed = {"DBL": wed_hot("DBL")}
    listed_thursday(db, wed)
    fri = {"DBL": d_bar(wed["DBL"], 5.28, 4.0), "NEW": hot("NEW")}  # both with heat on Thursday
    got = spikes_stage(db, fri, infos(fri), NOW, splits=lambda symbols: {})
    assert got == {"day": "2026-12-04", "priced": 2, "skipped": "split check failed: only 0 of 2 checked",
                   **SETTLE, "settled": 1, "days_settled": 1, "settle_unchecked": 1}
    assert day_row(db) is None and rows(db) == [] and not repo.spikes_listed(db, TODAY)
    assert row_of(db, "DBL")["status"] == "settled"


def test_a_settle_time_answer_missing_a_stock_is_counted_and_the_row_settles(db):
    wed = {"DBL": wed_hot("DBL"), "MISS": wed_hot("MISS")}
    listed_thursday(db, wed)
    fri = {"DBL": d_bar(wed["DBL"], 5.28, 4.0), "MISS": d_bar(wed["MISS"], 2.64 * 1.6, 3.0)}
    got = spikes_stage(db, fri, infos(fri), NOW, splits=splits_missing(on_a(wed), {"MISS"}))
    assert got["settle_unchecked"] == 1
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "settled": 2, "days_settled": 1}
    assert (row_of(db, "DBL")["status"], row_of(db, "MISS")["status"]) == ("settled", "settled")


def test_the_day_counts_every_doubler_and_marks_the_misses(db):
    wed = {"LIST": wed_hot("LIST"), "HEAT": wed_hot("HEAT"), "NONE": wed_quiet("NONE"), "SPLT": wed_quiet("SPLT"),
           "UP60": wed_quiet("UP60"), "SPLD": wed_quiet("SPLD"), "QUIET": wed_quiet("QUIET"),
           "HALT": wed_quiet("HALT"), "DEAR": wed_quiet("DEAR", price=25.0), "UPSP": wed_quiet("UPSP")}
    events = {"LIST": on_a(wed)["LIST"], "SPLT": [(back(wed["SPLT"], 10), 0.1)], "UPSP": [(D, 0.5)]}
    listed_thursday(db, wed, events)
    assert [r["symbol"] for r in rows(db, D)] == ["LIST"]  # HEAT has heat but no split and no float
    fri = {
        "LIST": d_bar(wed["LIST"], 2.64 * 2.5, 5.0),
        "HEAT": d_bar(wed["HEAT"], 2.64 * 2.2, 4.0),
        "NONE": d_bar(wed["NONE"], 4.2, 3.0),  # no heat on J, no split: a miss with nothing to see
        "SPLT": d_bar(wed["SPLT"], 4.1, 2.5),  # no heat on J, a reverse split 10 sessions before
        "UP60": d_bar(wed["UP60"], 3.2, 2.2),  # up 60%, not doubled
        "UPSP": d_bar(wed["UPSP"], 3.2, 2.2),  # up 60% with a split dated D: not counted
        "SPLD": d_bar(wed["SPLD"], 6.4, 6.0, open=4.2, volume=500_000.0),  # up 52% from its open, a split by shape: not counted
        "QUIET": d_bar(wed["QUIET"], 2.04, 2.0),
        "HALT": wed["HALT"],  # no bar on D: not priced
        "DEAR": d_bar(wed["DEAR"], 60.0, 55.0),  # $25 on J: outside the band
    }
    asked = []
    got = spikes_stage(db, fri, infos(fri), NOW, splits=splits_of(events, asked))
    # one settle-time call: the row and every stock up 50%
    assert ["HEAT", "LIST", "NONE", "SPLD", "SPLT", "UP60", "UPSP"] in asked
    assert (got["settled"], got["days_settled"]) == (1, 1)
    day = day_row(db, D)
    assert day["settled_at"] is not None
    assert (day["priced_d"], day["up50_count"]) == (8, 5)
    assert [(d["symbol"], d["on"]) for d in day["doubled"]] == [
        ("LIST", "A"), ("HEAT", "heat"), ("NONE", "none"), ("SPLT", "split")]
    assert [d["high"] for d in day["doubled"]] == pytest.approx([1.5, 1.2, 1.1, 1.05])
    assert [d["close"] for d in day["doubled"]] == pytest.approx([5.0 / 2.64 - 1, 4.0 / 2.64 - 1, 0.5, 0.25])
    assert row_of(db, "LIST")["doubled"] is True


def test_a_doubler_on_both_lists_is_marked_a_plus_f(db):
    wed = {"BOTH": wed_hot("BOTH"), "ONLYF": wed_hot("ONLYF")}
    spikes_stage(db, wed, infos(wed), THU, splits=splits_of({"BOTH": on_a(wed)["BOTH"]}),
                 floats=floats_of({"BOTH": 300_000.0, "ONLYF": 300_000.0}))
    fri = {"BOTH": d_bar(wed["BOTH"], 6.0, 5.0), "ONLYF": d_bar(wed["ONLYF"], 5.5, 5.0)}
    spikes_stage(db, fri, infos(fri), NOW, splits=splits_of({"BOTH": on_a(wed)["BOTH"]}))
    assert [(d["symbol"], d["on"]) for d in day_row(db, D)["doubled"]] == [("BOTH", "A+F"), ("ONLYF", "F")]


def test_todays_list_is_not_settled_the_same_morning(db):
    a = hot("A")
    bars = {"A": with_bar(a, TODAY, 2.64, 6.0, 2.6, 5.0)}  # a bar dated today is never read
    splits = splits_of({"A": [(back(a, 4), 0.1)]})
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits)
    assert got["listed"] == 1 and {k: got[k] for k in SETTLE} == SETTLE
    assert spikes_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), splits=splits) == SETTLE
    [row] = rows(db)
    assert (row["status"], row["d_high"], row["doubled"]) == ("open", None, None)
    day = day_row(db)
    assert (day["settled_at"], day["priced_d"], day["doubled"]) == (None, None, None)


def test_old_days_are_pruned(db):
    old, edge = TODAY - timedelta(days=731), TODAY - timedelta(days=730)
    for day in (old, edge):
        repo.insert_spike_day(db, {"day": day, "j_day": day - timedelta(days=1), "priced": 1, "heat": 1, "on_a": 1,
                                   "on_f": 0, "listed": 1})
        repo.insert_spike_rows(db, [{
            "day": day, "j_day": day - timedelta(days=1), "symbol": "OLD", "on_a": True, "on_f": False,
            "j_close": 2.64, "j_change": 0.32, "dollar_volume": 2.64e6, "up20": True, "prior100": False,
            "run5": False, "volx10": False, "float_source": "unknown"}])
    bars = {"QUIET": quiet("QUIET")}
    spikes_stage(db, bars, infos(bars), NOW)
    assert day_row(db, old) is None and rows(db, old) == []
    assert day_row(db, edge) is not None and [r["symbol"] for r in rows(db, edge)] == ["OLD"]


def thin_thursday(db) -> dict:
    """List LIST (list A) among five stocks on Thursday's run; Wed's bars."""
    wed = {"LIST": wed_hot("LIST")} | {f"Q{k}": wed_quiet(f"Q{k}") for k in range(4)}
    listed_thursday(db, wed, {"LIST": on_a(wed)["LIST"]})
    return wed


def with_d(wed: dict, missing: tuple[str, ...]) -> dict:
    """D's bars: LIST and Q0 double, the other quiet ones flat; the `missing` ones have no bar on D."""
    moves = {"LIST": (2.64 * 2.5, 5.0), "Q0": (4.2, 3.0)}
    return {s: b if s in missing else d_bar(b, *moves.get(s, (2.04, 2.0))) for s, b in wed.items()}


def test_a_thin_price_fetch_leaves_the_day_count_for_the_next_run(db):
    wed = thin_thursday(db)
    splits = splits_of({"LIST": on_a(wed)["LIST"]})
    thin = with_d(wed, ("Q1", "Q2", "Q3"))  # 2 of the day's 5 priced on D: under 80%
    got = spikes_stage(db, thin, infos(thin), NOW, splits=splits)
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "settled": 1}  # the row still settles
    assert got["days_waiting"] == 1
    day = day_row(db, D)
    assert (day["settled_at"], day["priced_d"], day["up50_count"], day["doubled"]) == (None, None, None, None)

    full = with_d(wed, ("Q3",))  # 4 of 5: exactly 80%
    got = spikes_stage(db, full, infos(full), NOW + timedelta(minutes=30), splits=splits)
    assert {k: got[k] for k in SETTLE} == {**SETTLE, "days_settled": 1} and "days_waiting" not in got
    day = day_row(db, D)
    assert day["settled_at"] is not None
    assert (day["priced_d"], day["up50_count"]) == (4, 2)
    assert [(d["symbol"], d["on"]) for d in day["doubled"]] == [("LIST", "A"), ("Q0", "none")]


def test_a_day_count_settles_anyway_after_five_sessions(db):
    wed = thin_thursday(db)
    splits = splits_of({"LIST": on_a(wed)["LIST"]})
    thin = with_d(wed, ("Q1", "Q2", "Q3"))
    fourth = datetime(2026, 12, 10, 14, 15, tzinfo=UTC)  # J is Wed 12-09, the 4th session after D
    got = spikes_stage(db, thin, infos(thin), fourth, splits=splits)
    assert (got["days_settled"], got["days_waiting"]) == (0, 1)
    assert day_row(db, D)["settled_at"] is None

    fifth = datetime(2026, 12, 11, 14, 15, tzinfo=UTC)  # J is Thu 12-10, the 5th session after D
    got = spikes_stage(db, thin, infos(thin), fifth, splits=splits)
    assert got["days_settled"] == 1 and "days_waiting" not in got
    day = day_row(db, D)
    assert day["settled_at"] is not None
    assert (day["priced_d"], day["up50_count"]) == (2, 2)  # what this run has
    assert [d["symbol"] for d in day["doubled"]] == ["LIST", "Q0"]
