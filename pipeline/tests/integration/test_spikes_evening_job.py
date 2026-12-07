from datetime import UTC, date, datetime

from test_plus5_stage import infos, with_bar
from test_spikes_stage import WED, J, hot, quiet, wed_hot

from advisor.collectors.base import PartialFetch
from advisor.models import Market, SymbolInfo
from advisor.spikes.evening import RETRY_WAIT, evening_floats
from advisor.spikes.floats import FloatPass, FloatReading
from advisor.store import repo

EVENING = datetime(2026, 12, 3, 22, 30, tzinfo=UTC)  # Thursday 5:30 PM EST: J is Thu 2026-12-03


def reading(float_shares: float | None) -> FloatReading:
    return FloatReading(float_shares, 5_000_000.0, None, None, J)


def fetcher(bars: dict, calls: list | None = None):
    """A bar fetch returning the bars of the symbols asked."""

    def fetch(symbols, now_utc):
        if calls is not None:
            calls.append(list(symbols))
        return [bar for symbol in symbols for bar in bars.get(symbol, [])]

    return fetch


def evening(db, bars: dict, *passes: FloatPass, now: datetime = EVENING, fetch_bars=None):
    """The job with fakes: (its summary, each list the float lookup was asked, each wait). The lookup answers with
    `passes` in turn."""
    asked: list[list[str]] = []
    waits: list[float] = []
    answers = iter(passes)

    def lookup(symbols):
        asked.append(list(symbols))
        return next(answers)

    got = evening_floats(db, now, fetch_bars=fetch_bars or fetcher(bars), lookup=lookup, sleep=waits.append)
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
                   "without_float": 1, "refused": 0, "not_asked": 0, "retried": False, "saved": 2}
    assert list(got) == ["j_day", "universe", "priced", "heat", "asked", "with_float", "without_float", "refused",
                         "not_asked", "retried", "saved"]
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


def test_under_eighty_percent_priced_reads_nothing_and_fails(db):
    bars = {f"S{k}": hot(f"S{k}") for k in range(5)}
    store(db, bars)
    three = {s: bars[s] for s in ("S0", "S1", "S2")}
    got, asked, _ = evening(db, three)
    assert got == {"j_day": "2026-12-03", "universe": 5, "priced": 3,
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
    assert calls == [] and asked == []


def test_a_failed_price_fetch_fails_as_nothing_priced(db):
    bars = {"HOT": hot("HOT"), "QUIET": quiet("QUIET")}
    store(db, bars)

    def blocked(symbols, now_utc):
        raise RuntimeError("blocked")

    got, asked, _ = evening(db, bars, fetch_bars=blocked)
    assert got == {"j_day": "2026-12-03", "universe": 2, "priced": 0, "bars_error": "RuntimeError: blocked",
                   "failed": "only 0 of 2 stocks priced for 2026-12-03"}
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
                   "without_float": 0, "refused": 0, "not_asked": 0, "retried": False, "saved": 0}
    assert asked == [] and waits == []
