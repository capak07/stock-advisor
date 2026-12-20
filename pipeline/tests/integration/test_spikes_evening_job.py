from datetime import UTC, date, datetime

import pytest
from test_plus5_stage import cheap_bars, infos, with_bar
from test_spikes_stage import (
    NOW,
    SETTLE,
    WED,
    J,
    d_bar,
    day_row,
    hot,
    listed_thursday,
    quiet,
    row_of,
    rows,
    spikes_stage,
    splits_of,
    wed_hot,
)

from advisor.collectors.base import PartialFetch
from advisor.models import Market, SymbolInfo
from advisor.spikes.evening import RETRY_WAIT, evening_floats
from advisor.spikes.floats import FloatPass, FloatReading
from advisor.store import repo

EVENING = datetime(2026, 12, 3, 22, 30, tzinfo=UTC)  # Thursday 5:30 PM EST: J is Thu 2026-12-03
NO_SETTLE = {"plus5": {"settled": 0, "no_price": 0},
             "spikes": {"settled": 0, "void": 0, "no_price": 0, "open": 0, "days_settled": 0}, "refetched": 0}


def reading(float_shares: float | None) -> FloatReading:
    return FloatReading(float_shares, 5_000_000.0, None, None, J)


def fetcher(bars: dict, calls: list | None = None):
    """A bar fetch returning the bars of the symbols asked."""

    def fetch(symbols, now_utc):
        if calls is not None:
            calls.append(list(symbols))
        return [bar for symbol in symbols for bar in bars.get(symbol, [])]

    return fetch


def evening(db, bars: dict, *passes: FloatPass, now: datetime = EVENING, fetch_bars=None, splits=None):
    """The job with fakes: (its summary, each list the float lookup was asked, each wait). The lookup answers with
    `passes` in turn."""
    asked: list[list[str]] = []
    waits: list[float] = []
    answers = iter(passes)

    def lookup(symbols):
        asked.append(list(symbols))
        return next(answers)

    got = evening_floats(db, now, fetch_bars=fetch_bars or fetcher(bars), lookup=lookup, splits=splits,
                         sleep=waits.append)
    return got, asked, waits


def store(db, bars: dict) -> None:
    repo.upsert_symbols(db, Market.US, infos(bars))


def floats(db) -> dict[str, tuple[float | None, date]]:
    rows = db.execute("select symbol, float_shares, read_on from spike_floats").fetchall()
    return {r["symbol"]: (None if r["float_shares"] is None else float(r["float_shares"]), r["read_on"]) for r in rows}


def count(db, table: str) -> int:
    return db.execute(f"select count(*) as n from {table}").fetchone()["n"]


def test_the_evening_reads_the_hot_stocks_floats_and_saves_them(db):
    bars = {"HOT1": hot("HOT1"), "HOT2": hot("HOT2"), "QUIET": quiet("QUIET")}
    store(db, bars)
    got, asked, waits = evening(db, bars, FloatPass({"HOT1": reading(500_000.0), "HOT2": reading(None)}, 2, None))
    assert asked == [["HOT1", "HOT2"]]
    assert got == {"j_day": "2026-12-03", "universe": 3, "priced": 3, "heat": 2, "asked": 2, "with_float": 1,
                   "without_float": 1, "refused": 0, "not_asked": 0, "retried": False, "saved": 2, "settled": NO_SETTLE}
    assert list(got) == ["j_day", "universe", "priced", "heat", "asked", "with_float", "without_float", "refused",
                         "not_asked", "retried", "saved", "settled"]
    assert floats(db) == {"HOT1": (500_000.0, J), "HOT2": (None, J)}
    assert count(db, "spike_watch") == 0 and count(db, "spike_days") == 0
    assert waits == []


def test_an_early_stop_waits_five_minutes_and_asks_the_unanswered_once_more(db):
    bars = {s: hot(s) for s in ("A", "B", "C")}
    store(db, bars)
    got, asked, waits = evening(db, bars, FloatPass({"A": reading(500_000.0)}, 2, "refusals"),
                                FloatPass({"C": reading(800_000.0)}, 1, "budget"))
    assert asked == [["A", "B", "C"], ["C", "B"]]  # exactly two passes, the second for the unanswered only
    assert waits == [RETRY_WAIT] == [300.0]
    assert (got["asked"], got["refused"], got["not_asked"], got["with_float"], got["retried"], got["saved"]) == (
        3, 1, 0, 2, True, 2)
    assert "failed" not in got  # 2 of 3 answered


def test_the_retry_asks_the_never_asked_stocks_before_the_refused_ones(db):
    bars = {f"S{k}": hot(f"S{k}") for k in range(6)}
    store(db, bars)
    first = FloatPass({"S0": reading(500_000.0), "S2": reading(600_000.0)}, 4, "budget")  # S1 and S3 refused
    second = FloatPass({s: reading(700_000.0) for s in ("S4", "S5", "S1")}, 3, "budget")  # S3 not reached
    got, asked, waits = evening(db, bars, first, second)
    assert asked == [[f"S{k}" for k in range(6)], ["S4", "S5", "S1", "S3"]]
    assert waits == [RETRY_WAIT]
    assert {k: got[k] for k in ("heat", "asked", "with_float", "without_float", "refused", "not_asked", "retried",
                                "saved")} == {"heat": 6, "asked": 6, "with_float": 5, "without_float": 0,
                                              "refused": 1, "not_asked": 0, "retried": True, "saved": 5}
    assert "failed" not in got
    assert set(floats(db)) == {"S0", "S1", "S2", "S4", "S5"}


def test_fewer_than_half_answered_saves_what_it_got_and_fails(db):
    bars = {s: hot(s) for s in ("A", "B", "C")}
    store(db, bars)
    got, asked, waits = evening(db, bars, FloatPass({"A": reading(500_000.0)}, 3, "refusals"),
                                FloatPass({}, 2, None))
    assert asked == [["A", "B", "C"], ["B", "C"]]
    assert (got["asked"], got["refused"], got["not_asked"], got["retried"], got["saved"]) == (3, 2, 0, True, 1)
    assert got["failed"] == "only 1 of 3 stocks with heat answered"
    assert floats(db) == {"A": (500_000.0, J)}


def test_exactly_half_answered_does_not_fail(db):
    bars = {s: hot(s) for s in ("A", "B")}
    store(db, bars)
    got, asked, waits = evening(db, bars, FloatPass({"A": reading(500_000.0)}, 2, None))
    assert "failed" not in got
    assert (asked, waits, got["retried"], got["refused"]) == ([["A", "B"]], [], False, 1)


def test_under_eighty_percent_priced_reads_no_floats_and_fails(db):
    bars = {f"S{k}": hot(f"S{k}") for k in range(5)}
    store(db, bars)
    three = {s: bars[s] for s in ("S0", "S1", "S2")}
    got, asked, _ = evening(db, three)
    assert got == {"j_day": "2026-12-03", "universe": 5, "priced": 3, "settled": NO_SETTLE,
                   "failed": "only 3 of 5 stocks priced for 2026-12-03"}
    assert asked == [] and floats(db) == {}

    four = {s: bars[s] for s in ("S0", "S1", "S2", "S3")}
    got, asked, _ = evening(db, four, FloatPass({s: reading(500_000.0) for s in four}, 4, None))
    assert asked == [["S0", "S1", "S2", "S3"]]
    assert (got["priced"], got["heat"], got["saved"]) == (4, 4, 4) and "failed" not in got


def test_a_fresh_answer_without_a_float_keeps_the_saved_float(db):
    repo.save_floats(db, [{"symbol": "HOT", "float_shares": 400_000, "read_on": date(2026, 11, 20)}])
    bars = {"HOT": hot("HOT")}
    store(db, bars)
    got, _, _ = evening(db, bars, FloatPass({"HOT": reading(None)}, 1, None))
    assert floats(db) == {"HOT": (400_000.0, date(2026, 11, 20))}
    assert (got["without_float"], got["saved"]) == (1, 0)


def test_an_empty_universe_fails_and_reads_nothing(db):
    calls: list = []
    got, asked, _ = evening(db, {}, fetch_bars=fetcher({}, calls))
    assert got == {"j_day": "2026-12-03", "universe": 0, "priced": 0, "failed": "no active US stocks in symbols"}
    assert count(db, "plus5_picks") == 0
    assert calls == [] and asked == []


def test_a_failed_price_fetch_fails_as_nothing_priced(db):
    bars = {"HOT": hot("HOT"), "QUIET": quiet("QUIET")}
    store(db, bars)

    def blocked(symbols, now_utc):
        raise RuntimeError("blocked")

    got, asked, _ = evening(db, bars, fetch_bars=blocked)
    assert got == {"j_day": "2026-12-03", "universe": 2, "priced": 0, "bars_error": "RuntimeError: blocked",
                   "settled": NO_SETTLE, "failed": "only 0 of 2 stocks priced for 2026-12-03"}
    assert asked == []


def test_a_partial_price_fetch_uses_its_bars(db):
    bars = {"HOT": hot("HOT"), "QUIET": quiet("QUIET")}
    store(db, bars)

    def partial(symbols, now_utc):
        raise PartialFetch([bar for history in bars.values() for bar in history], "1 of 2 downloads returned no bars")

    got, asked, _ = evening(db, bars, FloatPass({"HOT": reading(500_000.0)}, 1, None), fetch_bars=partial)
    assert (got["priced"], got["heat"], got["saved"]) == (2, 1, 1)
    assert asked == [["HOT"]]
    assert "bars_error" not in got and "failed" not in got


def test_only_active_us_stocks_are_read(db):
    bars = {"HOT": hot("HOT"), "OLD": hot("OLD"), "HOT.TO": hot("HOT.TO")}
    repo.upsert_symbols(db, Market.US, infos(["HOT", "OLD"]))
    repo.upsert_symbols(db, Market.US, infos(["HOT"]))  # OLD is no longer listed: deactivated
    repo.upsert_symbols(db, Market.TSX, [SymbolInfo(symbol="HOT.TO", market=Market.TSX, name="Hot Corp.",
                                                    exchange="TSX")])
    calls: list = []
    got, asked, _ = evening(db, bars, FloatPass({"HOT": reading(500_000.0)}, 1, None),
                            fetch_bars=fetcher(bars, calls))
    assert calls == [["HOT"]] and asked == [["HOT"]]
    assert (got["universe"], got["priced"], got["heat"]) == (1, 1, 1)


def test_a_bar_after_j_is_not_read(db):
    wedhot = with_bar(wed_hot("WEDHOT"), J, 2.64, 2.69, 2.59, 2.64)  # heat on Wednesday, a quiet Thursday
    bars = {"WEDHOT": wedhot, "THUHOT": hot("THUHOT")}  # THUHOT: heat on Thursday only
    store(db, bars)
    got, asked, _ = evening(db, bars, FloatPass({"WEDHOT": reading(500_000.0)}, 1, None),
                            now=datetime(2026, 12, 3, 20, 0, tzinfo=UTC))  # Thu 3 PM: J is Wednesday
    assert got["j_day"] == WED.isoformat() == "2026-12-02"
    assert asked == [["WEDHOT"]]
    assert (got["priced"], got["heat"]) == (2, 1)


def test_no_heat_asks_nothing_and_succeeds(db):
    bars = {"Q1": quiet("Q1"), "Q2": quiet("Q2")}
    store(db, bars)
    got, asked, waits = evening(db, bars)
    assert got == {"j_day": "2026-12-03", "universe": 2, "priced": 2, "heat": 0, "asked": 0, "with_float": 0,
                   "without_float": 0, "refused": 0, "not_asked": 0, "retried": False, "saved": 0, "settled": NO_SETTLE}
    assert asked == [] and waits == []


# The evening settle: Thursday's lists (+5% Chance picks dated Thu 2026-12-03, Spike watch listed on Thursday's
# run) get their results that evening from Thursday's bars, not on Friday's morning run.


def pick(db, symbol: str, rank: int, day: date = J) -> None:
    repo.insert_plus5_picks(db, [{"day": day, "rank": rank, "symbol": symbol, "chance": 0.5, "high_mid_pct": 3.0,
                                  "prev_close": 2.0, "spread_pct": 0.5}])


def plus5_rows(db) -> dict[str, dict]:
    return {r["symbol"]: r for r in db.execute("select * from plus5_picks").fetchall()}


def thursday(db) -> dict:
    """DBL and FALL listed on Thursday's Spike watch, DBL, P5MISS and GONE on Thursday's +5% Chance; the bars through
    Thursday (DBL doubles from its open, FALL is flat, P5MISS falls 10%; GONE has none), every priced symbol stored
    as active."""
    wed = {"DBL": wed_hot("DBL"), "FALL": wed_hot("FALL")}
    listed_thursday(db, wed)
    pick(db, "DBL", 1)
    pick(db, "P5MISS", 2)
    pick(db, "GONE", 3)  # missing from the fetch: it waits for a later run
    bars = {"DBL": d_bar(wed["DBL"], 5.28, 4.0), "FALL": d_bar(wed["FALL"], 2.64 * 1.1, 2.64),
            "P5MISS": with_bar(cheap_bars("P5MISS", last_day=WED), J, 2.00, 2.05, 1.75, 1.80)}
    store(db, bars)
    return bars


def answered_all(bars: dict) -> FloatPass:
    return FloatPass({s: reading(None) for s in bars}, len(bars), None)


def test_the_evening_settles_the_days_plus5_picks_and_spike_watch(db):
    bars = thursday(db)
    got, _, _ = evening(db, bars, answered_all(bars), splits=splits_of({}))
    assert got["settled"] == {"plus5": {"settled": 2, "no_price": 0}, "refetched": 1,  # GONE, asked once more
                              "spikes": {"settled": 2, "void": 0, "no_price": 0, "open": 0, "days_settled": 1}}
    assert "settle_error" not in got and "failed" not in got
    p5 = plus5_rows(db)
    assert (p5["DBL"]["status"], float(p5["DBL"]["result_pct"])) == ("hit", 5.0)
    assert p5["P5MISS"]["status"] == "miss"
    assert float(p5["P5MISS"]["result_pct"]) == pytest.approx(-10.0)
    assert (float(p5["P5MISS"]["open"]), float(p5["P5MISS"]["high"]), float(p5["P5MISS"]["close"])) == (2.0, 2.05, 1.8)
    assert p5["GONE"]["status"] == "open"
    dbl, fall = row_of(db, "DBL"), row_of(db, "FALL")
    assert (dbl["status"], dbl["doubled"], fall["status"], fall["up50"]) == ("settled", True, "settled", False)
    day = db.execute("select * from spike_days where day = %s", (J,)).fetchone()
    assert day["settled_at"] is not None and (day["priced_d"], day["up50_count"]) == (3, 1)
    assert [d["symbol"] for d in day["doubled"]] == ["DBL"]


def test_the_next_morning_finds_nothing_left_to_settle_and_changes_nothing(db):
    bars = thursday(db)
    evening(db, bars, answered_all(bars), splits=splits_of({}))
    assert [r["symbol"] for r in repo.unsettled_plus5_picks(db)] == ["GONE"]
    assert repo.open_spike_rows(db, J) == [] and repo.unsettled_spike_days(db, J) == []
    before = [dict(r) for r in rows(db, J)], dict(day_row(db, J))
    got = spikes_stage(db, bars, infos(bars), NOW, splits=splits_of({}))  # Friday 8:15 AM, J = Thursday
    assert {k: got[k] for k in SETTLE} == SETTLE  # nothing left for the morning
    assert ([dict(r) for r in rows(db, J)], dict(day_row(db, J))) == before


def test_the_split_check_asks_the_spike_rows_with_a_bar_and_voids_a_split(db):
    bars = thursday(db)
    asked: list = []
    got, _, _ = evening(db, bars, answered_all(bars), splits=splits_of({"DBL": [(J, 2.0)]}, asked))
    assert asked == [["DBL", "FALL"]]  # DBL also rose 50%: asked once
    assert row_of(db, "DBL")["status"] == "void" and got["settled"]["spikes"]["void"] == 1


def test_before_the_close_has_settled_the_days_lists_stay_open(db):
    bars = thursday(db)
    got, _, _ = evening(db, bars, FloatPass({}, 0, None), now=datetime(2026, 12, 3, 21, 29, tzinfo=UTC))  # 4:29 PM
    assert got["j_day"] == WED.isoformat() and got["settled"] == NO_SETTLE  # J is Wednesday: Thursday's lists wait
    assert {r["status"] for r in plus5_rows(db).values()} == {"open"}
    assert row_of(db, "DBL")["status"] == "open"


def test_a_throttled_universe_fetch_still_settles_the_lists_from_a_second_fetch(db):
    bars = thursday(db)
    others = {f"X{k}": quiet(f"X{k}") for k in range(10)}
    store(db, {**bars, **others})  # 13 active stocks
    db.execute("update spike_days set priced = 13 where day = %s", (J,))  # the morning priced the whole market
    calls: list = []

    def throttled(symbols, now_utc):  # the universe: 3 of 13 answer, none of the lists' stocks; then all asked
        calls.append(list(symbols))
        return [b for s in (("X0", "X1", "X2") if len(calls) == 1 else symbols) for b in {**bars, **others}.get(s, [])]

    got, asked, _ = evening(db, bars, fetch_bars=throttled, splits=splits_of({}))
    assert got["failed"] == "only 3 of 13 stocks priced for 2026-12-03" and asked == []  # no floats from it
    assert calls[1] == ["DBL", "FALL", "GONE", "P5MISS"]  # the open rows' stocks it missed, once
    assert got["settled"] == {"plus5": {"settled": 2, "no_price": 0}, "refetched": 4,
                              "spikes": {"settled": 2, "void": 0, "no_price": 0, "open": 0, "days_settled": 0,
                                         "days_waiting": 1}}  # the whole-market count waits for a full fetch
    p5 = plus5_rows(db)
    assert (p5["DBL"]["status"], p5["P5MISS"]["status"], p5["GONE"]["status"]) == ("hit", "miss", "open")
    assert row_of(db, "DBL")["status"] == "settled"
    assert db.execute("select settled_at from spike_days where day = %s", (J,)).fetchone()["settled_at"] is None


def test_a_failed_second_fetch_is_named_and_its_stocks_wait(db):
    bars = thursday(db)
    store(db, {**bars, "X0": quiet("X0")})
    calls: list = []

    def flaky(symbols, now_utc):
        calls.append(list(symbols))
        if len(calls) > 1:
            raise RuntimeError("throttled")
        return [b for s in symbols if s != "P5MISS" for b in {**bars, "X0": quiet("X0")}.get(s, [])]

    got, _, _ = evening(db, bars, answered_all(bars), fetch_bars=flaky, splits=splits_of({}))
    assert calls[1] == ["GONE", "P5MISS"]
    assert got["settled"]["refetch_error"] == "RuntimeError: throttled" and "settle_error" not in got
    assert got["settled"]["plus5"] == {"settled": 1, "no_price": 0}
    assert plus5_rows(db)["P5MISS"]["status"] == "open"


def test_a_settle_that_raises_midway_writes_nothing_and_the_floats_stand(db, monkeypatch):
    bars = thursday(db)

    def broken(conn, day, **count):  # the last of the settle's writes
        raise RuntimeError("bad day")

    monkeypatch.setattr(repo, "settle_spike_day", broken)
    got, asked, _ = evening(db, bars, answered_all(bars), splits=splits_of({}))
    assert got["settle_error"] == "RuntimeError: bad day" and "settled" not in got
    assert asked and floats(db) and "failed" not in got  # saved before the settle
    assert {r["status"] for r in plus5_rows(db).values()} == {"open"}  # the picks graded before it are rolled back
    assert row_of(db, "DBL")["status"] == "open"
