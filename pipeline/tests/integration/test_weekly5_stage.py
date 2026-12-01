from datetime import UTC, date, datetime, timedelta

import lightgbm as lgb
import numpy as np
import pytest
from test_plus5_stage import cheap_bars, infos, with_bar

from advisor.models import DailyBar
from advisor.runners.rule import series_of
from advisor.store import repo
from advisor.weekly5.features import FEATURES, features
from advisor.weekly5.live import NO_BAR_REASON, NO_PRICES_HELD, SPLIT_REASON, weekly5_stage

MON = datetime(2026, 12, 7, 13, 15, tzinfo=UTC)  # Monday 8:15 a.m. in New York: D is Fri 2026-12-04
FRI = date(2026, 12, 4)
WEEK = date(2026, 12, 7)
TUE, WED, THU, NEXT_FRI = (date(2026, 12, k) for k in (8, 9, 10, 11))
COUNTS = {"listed": 0, "settled": 0, "no_price": 0, "open": 0}
RET_1 = FEATURES.index("ret_1")


def at(day: date) -> datetime:
    """The pre-open run on `day` (8:15 a.m. in New York in December)."""
    return datetime(day.year, day.month, day.day, 13, 15, tzinfo=UTC)


def established(symbol: str, last_day: date = FRI, last_change: float = 0.0) -> list[DailyBar]:
    """260 weekdays at $50 on 1M shares ($50M a day) ending `last_day`: in the universe on it."""
    return cheap_bars(symbol, last_day=last_day, n=260, price=50.0, last_change=last_change)


def ret_1(x: np.ndarray) -> np.ndarray:
    return x[:, RET_1].astype(float)


# S0 .. S6 gain 0% .. 6% on D. The chance of +10% rises with the gain; the drop risk jumps from 4.5% on, so
# by p_up the order is S6, S5, S4, S3, S2 and by p_up - p_drop it is S4, S3, S2, S1, S0, S6, S5.
UP = lambda x: 0.10 + 5 * ret_1(x)  # noqa: E731
DROP = lambda x: np.where(ret_1(x) >= 0.045, 0.40, 0.05)  # noqa: E731
FLAT_UP = lambda x: np.full(len(x), 0.3)  # noqa: E731
FLAT_DROP = lambda x: np.full(len(x), 0.1)  # noqa: E731


def seven(last_day: date = FRI) -> dict[str, list[DailyBar]]:
    return {f"S{k}": established(f"S{k}", last_day, last_change=k / 100) for k in range(7)}


def picks(db, week_of: date = WEEK) -> list[dict]:
    return db.execute("select * from weekly5_picks where week_of = %s order by rank", (week_of,)).fetchall()


def by_symbol(db, week_of: date = WEEK) -> dict[str, dict]:
    return {r["symbol"]: r for r in picks(db, week_of)}


def bar_on(symbol: str, day: date, open: float, high: float, low: float, close: float,
           volume: float = 1_000_000.0) -> DailyBar:
    return DailyBar(symbol=symbol, day=day, open=open, high=high, low=low, close=close, volume=volume,
                    source="yfinance")


def quiet(bars: list[DailyBar], *days: date, price: float = 50.0) -> list[DailyBar]:
    """`bars` with a quiet bar (within 2% of `price`) on each of `days`."""
    for day in days:
        bars = with_bar(bars, day, price, price * 1.02, price * 0.98, price * 1.01)
    return bars


def test_monday_lists_the_top_5_by_up_minus_drop(db):
    bars = seven()
    got = weekly5_stage(db, bars, infos(bars), MON, up_scorer=UP, drop_scorer=DROP)
    assert got == {**COUNTS, "listed": 5, "open": 5, "week_of": "2026-12-07"}
    rows = picks(db)
    assert [r["symbol"] for r in rows] == ["S4", "S3", "S2", "S1", "S0"]
    assert [r["rank"] for r in rows] == [1, 2, 3, 4, 5]
    assert {r["week_of"] for r in rows} == {date(2026, 12, 7)}
    top = rows[0]
    assert float(top["p_up"]) == pytest.approx(0.30, abs=1e-6)
    assert float(top["p_drop"]) == pytest.approx(0.05)
    assert float(top["prev_close"]) == pytest.approx(52.0)  # Friday's close
    assert top["name"] == "S4 Inc. Common Stock"
    assert float(top["spread_pct"]) >= 0.10
    assert {r["status"] for r in rows} == {"open"}


def test_tuesday_does_not_list(db):
    bars = seven(last_day=WEEK)
    got = weekly5_stage(db, bars, infos(bars), at(TUE), up_scorer=UP, drop_scorer=DROP)
    assert got == COUNTS
    assert picks(db, TUE) == [] and picks(db) == []


def test_a_holiday_monday_lists_on_tuesday(db):
    bars = seven(last_day=date(2026, 1, 16))  # MLK Day is Mon 2026-01-19: D is Fri 01-16
    got = weekly5_stage(db, bars, infos(bars), datetime(2026, 1, 20, 13, 15, tzinfo=UTC), up_scorer=UP,
                        drop_scorer=DROP)
    assert got["week_of"] == "2026-01-20" and got["listed"] == 5
    rows = picks(db, date(2026, 1, 20))
    assert [r["symbol"] for r in rows] == ["S4", "S3", "S2", "S1", "S0"]
    assert float(rows[0]["prev_close"]) == pytest.approx(52.0)


def test_a_second_run_does_not_replace_the_list(db):
    bars = seven()
    weekly5_stage(db, bars, infos(bars), MON, up_scorer=UP, drop_scorer=DROP)
    before = picks(db)
    reverse = lambda x: 1 - UP(x)  # noqa: E731 - a second run that would rank them the other way
    got = weekly5_stage(db, bars, infos(bars), MON + timedelta(minutes=30), up_scorer=reverse, drop_scorer=DROP)
    assert got == {**COUNTS, "open": 5, "week_of": "2026-12-07"}
    assert picks(db) == before


def test_no_model_and_thin_prices_are_skipped(db):
    bars = seven()
    got = weekly5_stage(db, bars, infos(bars), MON)
    assert got == {**COUNTS, "week_of": "2026-12-07", "skipped": "no model yet"}
    assert picks(db) == []

    thin = {s: b if s in ("S0", "S1", "S2") else established(s, date(2026, 12, 3)) for s, b in bars.items()}
    got = weekly5_stage(db, thin, infos(thin), MON, up_scorer=UP, drop_scorer=DROP)
    assert got == {**COUNTS, "week_of": "2026-12-07", "skipped": "only 3 of 7 stocks priced for 2026-12-04"}
    assert picks(db) == []


def test_a_split_after_d_drops_the_stock_and_a_failed_check_drops_none(db):
    bars = seven()
    asked = []

    def splits(symbols):
        asked.append(list(symbols))
        return {s: [] for s in symbols} | {"S4": [(WEEK, 0.5)], "S3": [(FRI, 0.5)]}  # S3's split is on D

    got = weekly5_stage(db, bars, infos(bars), MON, up_scorer=UP, drop_scorer=DROP, splits=splits)
    assert asked == [["S4", "S3", "S2", "S1", "S0", "S6", "S5"]]  # all 7 (fewer than CHECKED), by score, once
    assert got["listed"] == 5 and "splits_error" not in got
    assert [r["symbol"] for r in picks(db)] == ["S3", "S2", "S1", "S0", "S6"]

    db.execute("delete from weekly5_picks")

    def failing(symbols):
        raise RuntimeError("Yahoo said no " + "x" * 300)

    got = weekly5_stage(db, bars, infos(bars), MON, up_scorer=UP, drop_scorer=DROP, splits=failing)
    assert got["splits_error"] == f"RuntimeError: Yahoo said no {'x' * 300}"[:200]
    assert [r["symbol"] for r in picks(db)] == ["S4", "S3", "S2", "S1", "S0"]


def test_the_listing_run_leaves_the_new_picks_open(db):
    bars = seven()
    weekly5_stage(db, bars, infos(bars), MON, up_scorer=UP, drop_scorer=DROP)
    rows = picks(db)
    assert len(rows) == 5
    assert {(r["status"], r["entry"], r["last_day"], r["skip_reason"]) for r in rows} == {("open", None, None, None)}

    # a later run the same morning, with a bar dated today already in the prices, still leaves them alone
    asked = []
    early = {s: quiet(b, WEEK) for s, b in bars.items()}
    got = weekly5_stage(db, early, infos(early), MON + timedelta(hours=1), splits=asked.append)
    assert asked == []  # nothing is due: the new picks are not checked on their own morning
    assert got == {**COUNTS, "open": 5, "week_of": "2026-12-07"}
    assert {(r["status"], r["entry"]) for r in picks(db)} == {("open", None)}


def three_flat() -> dict[str, list[DailyBar]]:
    return {s: established(s) for s in ("QUIET", "STP", "TGT")}


def test_settling_target_stop_and_closed(db):
    bars = three_flat()
    assert weekly5_stage(db, bars, infos(bars), MON, up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)["listed"] == 3
    monday = {
        "TGT": with_bar(bars["TGT"], WEEK, 50.00, 55.10, 49.80, 54.00),
        "STP": with_bar(bars["STP"], WEEK, 50.00, 50.50, 47.40, 48.00),
        "QUIET": with_bar(bars["QUIET"], WEEK, 50.00, 51.00, 49.00, 50.50),
    }
    got = weekly5_stage(db, monday, infos(monday), at(TUE))
    assert got == {**COUNTS, "settled": 2, "open": 1}
    rows = by_symbol(db)
    tgt, stp, q = rows["TGT"], rows["STP"], rows["QUIET"]
    assert (tgt["status"], tgt["exit_day"], float(tgt["exit_price"])) == ("target", WEEK, 55.0)
    assert float(tgt["result_pct"]) == pytest.approx(10.0)
    assert (stp["status"], stp["exit_day"], float(stp["exit_price"])) == ("stop", WEEK, 47.5)
    assert float(stp["result_pct"]) == pytest.approx(-5.0)
    for row in (tgt, stp):
        assert (float(row["entry"]), float(row["stop"]), float(row["target"]), row["last_day"]) == (
            50.0, 47.5, 55.0, WEEK)
    assert q["status"] == "open"
    assert (float(q["entry"]), float(q["stop"]), float(q["target"])) == (50.0, 47.5, 55.0)
    assert (q["last_day"], float(q["last_close"])) == (WEEK, 50.5)
    assert (q["exit_day"], q["exit_price"], q["result_pct"]) == (None, None, None)

    week = {"QUIET": with_bar(quiet(monday["QUIET"], TUE, WED, THU), NEXT_FRI, 50.0, 50.5, 49.5, 49.0)}
    got = weekly5_stage(db, week, infos(week), at(date(2026, 12, 14)))  # Mon 12-14: no model, so no new list
    assert got == {**COUNTS, "settled": 1, "week_of": "2026-12-14", "skipped": "no model yet"}
    q = by_symbol(db)["QUIET"]
    assert (q["status"], q["exit_day"], float(q["exit_price"])) == ("closed", NEXT_FRI, 49.0)
    assert (q["last_day"], float(q["last_close"])) == (NEXT_FRI, 49.0)
    assert float(q["result_pct"]) == pytest.approx(-2.0)


def test_the_hold_ends_on_the_fifth_session_not_on_friday(db):
    # week_of Mon 2026-03-30; Good Friday 2026-04-03 is closed, so the 5th session is Mon 04-06
    week_of = date(2026, 3, 30)
    bars = {"QUIET": established("QUIET", date(2026, 3, 27))}
    weekly5_stage(db, bars, infos(bars), at(week_of), up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)
    through_thu = {"QUIET": quiet(bars["QUIET"], week_of, *(date(2026, 3, 31) + timedelta(days=k) for k in range(3)))}
    got = weekly5_stage(db, through_thu, infos(through_thu), at(date(2026, 4, 6)))  # D = Thu 04-02
    assert got["open"] == 1 and got["settled"] == 0
    assert picks(db, week_of)[0]["status"] == "open"
    monday = {"QUIET": with_bar(through_thu["QUIET"], date(2026, 4, 6), 50.0, 50.5, 49.5, 50.25)}
    got = weekly5_stage(db, monday, infos(monday), at(date(2026, 4, 7)))
    assert got["settled"] == 1
    row = picks(db, week_of)[0]
    assert (row["status"], row["exit_day"], float(row["exit_price"])) == ("closed", date(2026, 4, 6), 50.25)


def test_a_missing_stock_waits_then_gives_up(db):
    bars = {s: established(s) for s in ("GONE", "LIVE")}
    weekly5_stage(db, bars, infos(bars), MON, up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)
    live = {"LIVE": quiet(bars["LIVE"], WEEK)}  # GONE's fetch failed this run
    got = weekly5_stage(db, live, infos(live), at(TUE))
    assert got == {**COUNTS, "open": 2}
    assert by_symbol(db)["GONE"]["status"] == "open"
    live = {"LIVE": quiet(bars["LIVE"], WEEK, TUE, WED, THU)}
    got = weekly5_stage(db, live, infos(live), at(NEXT_FRI))  # D = Thu 12-10: the 5th session has not passed
    assert by_symbol(db)["GONE"]["status"] == "open" and got["no_price"] == 0
    live = {"LIVE": quiet(bars["LIVE"], WEEK, TUE, WED, THU, NEXT_FRI)}
    got = weekly5_stage(db, live, infos(live), at(date(2026, 12, 14)))  # D = Fri 12-11, the 5th session
    assert (got["no_price"], got["settled"]) == (1, 1)
    gone = by_symbol(db)["GONE"]
    assert (gone["status"], gone["skip_reason"], gone["entry"], gone["result_pct"]) == (
        "no_price", NO_BAR_REASON, None, None)


NEXT_MON = date(2026, 12, 14)  # the first run after the hold (hold_by is Fri 12-11)
GIVE_UP_RUN = date(2026, 12, 21)  # D = Fri 12-18, the 5th session after hold_by


def followed_mon_to_thu(db) -> tuple[list[DailyBar], dict]:
    """QUIET listed on Mon 12-07 and followed Mon-Thu by Friday's run (entry 50, last close 50.5 on Thu)."""
    bars = {"QUIET": established("QUIET")}
    weekly5_stage(db, bars, infos(bars), MON, up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)
    thu = quiet(bars["QUIET"], WEEK, TUE, WED, THU)
    weekly5_stage(db, {"QUIET": thu}, infos({"QUIET": thu}), at(NEXT_FRI))  # D = Thu 12-10
    row = picks(db)[0]
    assert (row["status"], float(row["entry"]), row["last_day"], float(row["last_close"])) == (
        "open", 50.0, THU, 50.5)
    return thu, row


def test_a_followed_pick_missing_from_one_run_waits_and_then_settles(db):
    thu, before = followed_mon_to_thu(db)
    got = weekly5_stage(db, {}, [], at(NEXT_MON))  # its fetch failed on the first run after the hold
    assert got == {**COUNTS, "open": 1, "week_of": "2026-12-14", "skipped": "no model yet"}
    assert picks(db)[0] == before  # still open, its stored fields untouched
    week = {"QUIET": with_bar(thu, NEXT_FRI, 50.0, 50.5, 49.5, 49.0)}
    got = weekly5_stage(db, week, infos(week), at(date(2026, 12, 15)))  # Tuesday: the full week is back
    assert got == {**COUNTS, "settled": 1}
    row = picks(db)[0]
    assert (row["status"], row["exit_day"], float(row["exit_price"]), row["skip_reason"]) == (
        "closed", NEXT_FRI, 49.0, None)
    assert float(row["result_pct"]) == pytest.approx(-2.0)


def test_a_followed_pick_missing_for_good_closes_at_its_last_close(db):
    _, before = followed_mon_to_thu(db)
    for day in (NEXT_MON, date(2026, 12, 16), date(2026, 12, 18)):  # D up to Thu 12-17: 4 sessions past
        got = weekly5_stage(db, {}, [], at(day))
        assert (got["open"], got["settled"], got["no_price"]) == (1, 0, 0)
        assert picks(db)[0] == before
    got = weekly5_stage(db, {}, [], at(GIVE_UP_RUN))
    assert (got["open"], got["settled"], got["no_price"]) == (0, 1, 0)
    row = picks(db)[0]
    assert (row["status"], row["exit_day"], float(row["exit_price"]), row["last_day"], row["skip_reason"]) == (
        "closed", THU, 50.5, THU, NO_PRICES_HELD)
    assert float(row["entry"]) == 50.0
    assert float(row["result_pct"]) == pytest.approx(1.0)


def test_bars_ending_mid_week_wait_then_close_at_the_last_bar(db):
    bars = {"QUIET": established("QUIET")}
    weekly5_stage(db, bars, infos(bars), MON, up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)
    wed = {"QUIET": quiet(bars["QUIET"], WEEK, TUE, WED)}  # no bar on Thursday or Friday
    for day in (NEXT_MON, date(2026, 12, 18)):  # the hold is over, but not GIVE_UP sessions past it
        got = weekly5_stage(db, wed, infos(wed), at(day))
        assert (got["open"], got["settled"]) == (1, 0)
        row = picks(db)[0]
        assert (row["status"], float(row["entry"]), row["last_day"], float(row["last_close"])) == (
            "open", 50.0, WED, 50.5)
    got = weekly5_stage(db, wed, infos(wed), at(GIVE_UP_RUN))
    assert (got["open"], got["settled"]) == (0, 1)
    row = picks(db)[0]
    assert (row["status"], row["exit_day"], float(row["exit_price"]), row["skip_reason"]) == (
        "closed", WED, 50.5, NO_PRICES_HELD)
    assert float(row["result_pct"]) == pytest.approx(1.0)


def test_a_listing_day_with_no_stock_in_the_universe_says_so(db):
    bars = {s: cheap_bars(s, last_day=FRI, n=260, price=5.0) for s in ("A", "B", "C")}  # all under $10
    got = weekly5_stage(db, bars, infos(bars), MON, up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)
    assert got == {**COUNTS, "week_of": "2026-12-07", "skipped": "no stock qualified"}
    assert picks(db) == []


def test_a_stock_with_a_later_bar_but_none_on_its_first_day_is_no_price(db):  # halted on E
    bars = {"HALT": established("HALT")}
    weekly5_stage(db, bars, infos(bars), MON, up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)
    after = {"HALT": quiet(bars["HALT"], TUE)}  # no bar on Mon 12-07
    got = weekly5_stage(db, after, infos(after), at(WED))
    assert got["no_price"] == 1
    assert (picks(db)[0]["status"], picks(db)[0]["skip_reason"]) == ("no_price", NO_BAR_REASON)


def test_a_split_in_the_week_is_no_price(db):
    bars = {s: established(s) for s in ("OLD", "SPL", "SUS")}
    weekly5_stage(db, bars, infos(bars), MON, up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)
    asked = []

    def splits(symbols):
        asked.append(list(symbols))
        return {"SPL": [(WED, 2.0)], "OLD": [(date(2026, 11, 2), 2.0)]}  # OLD's split is before the week

    after = {s: quiet(b, WEEK, TUE, WED) for s, b in bars.items()}
    # SUS opens Wednesday at twice Tuesday's close on half the usual volume: a split the source did not record
    after["SUS"] = [*quiet(bars["SUS"], WEEK, TUE), bar_on("SUS", WED, 102.0, 103.0, 101.0, 102.0, volume=500_000.0)]
    got = weekly5_stage(db, after, infos(after), at(THU), splits=splits)
    assert asked == [["OLD", "SPL", "SUS"]]  # the open picks due, once
    assert got == {**COUNTS, "no_price": 2, "open": 1}
    rows = by_symbol(db)
    for symbol in ("SPL", "SUS"):
        assert (rows[symbol]["status"], rows[symbol]["skip_reason"]) == ("no_price", SPLIT_REASON)
    assert rows["OLD"]["status"] == "open"


def test_a_failed_split_check_settles_on_the_bars_alone(db):
    bars = {"TGT": established("TGT")}
    weekly5_stage(db, bars, infos(bars), MON, up_scorer=FLAT_UP, drop_scorer=FLAT_DROP)

    def splits(symbols):
        raise RuntimeError("throttled")

    after = {"TGT": with_bar(bars["TGT"], WEEK, 50.0, 56.0, 49.9, 55.5)}
    got = weekly5_stage(db, after, infos(after), at(TUE), splits=splits)
    assert got == {**COUNTS, "settled": 1, "splits_error": "RuntimeError: throttled"}
    assert picks(db)[0]["status"] == "target"


def test_no_split_check_runs_when_nothing_is_due(db):
    def splits(symbols):
        raise AssertionError("not asked")

    bars = seven(last_day=WEEK)
    got = weekly5_stage(db, bars, infos(bars), at(TUE), splits=splits)
    assert got == COUNTS


def test_a_shortfall_in_the_stored_rows_is_named(db, monkeypatch):
    stored = repo.insert_weekly5_picks
    monkeypatch.setattr(repo, "insert_weekly5_picks", lambda conn, rows: stored(conn, rows[:-2]))  # 2 clash
    bars = seven()
    got = weekly5_stage(db, bars, infos(bars), MON, up_scorer=UP, drop_scorer=DROP)
    assert (got["listed"], got["store_error"]) == (3, "stored 3 of 5 rows")


def test_the_stored_models_score_the_list_in_their_feature_order(db):
    # ret_1 and vol_x50 swap places: the stored order is the scoring order. Under FEATURES order column 3 is
    # vol_x50, the same for every stock here, so scoring in the wrong order would rank by symbol alone.
    order = list(FEATURES)
    order[0], order[3] = order[3], order[0]
    rng = np.random.default_rng(5)
    x = rng.normal(0, 0.05, size=(600, len(order))).astype(np.float32)
    params = {"num_leaves": 4, "min_data_in_leaf": 20, "verbose": -1, "seed": 1, "objective": "binary"}
    up = lgb.train(params, lgb.Dataset(x, label=(x[:, 3] > 0).astype(int)), 20)
    drop = lgb.train(params, lgb.Dataset(x, label=(x[:, 3] < -0.03).astype(int)), 20)
    repo.insert_weekly5_model(db, {"data_to": FRI, "settings": {"features": order}, "up_model": up.model_to_string(),
                                   "drop_model": drop.model_to_string(), "backtest": {}})
    bars = {f"S{k}": established(f"S{k}", last_change=(k - 3) / 50) for k in range(7)}
    got = weekly5_stage(db, bars, infos(bars), MON)
    assert got["listed"] == 5

    def expected(names):
        x = np.array([[features(series_of(b))[n][-1] for n in names] for b in bars.values()], dtype=np.float32)
        score = up.predict(x) - drop.predict(x)
        return sorted(bars, key=lambda s: (-score[list(bars).index(s)], s))[:5], dict(zip(bars, up.predict(x), strict=True))

    right, right_up = expected(order)
    wrong, _ = expected(FEATURES)
    assert right != wrong  # the test can tell the two orders apart
    rows = picks(db)
    assert [r["symbol"] for r in rows] == right
    assert {r["symbol"]: float(r["p_up"]) for r in rows} == pytest.approx({s: right_up[s] for s in right})


def test_old_picks_are_pruned(db):
    old, kept = date(2024, 11, 4), date(2024, 12, 9)
    for week_of in (old, kept):
        repo.insert_weekly5_picks(db, [{"week_of": week_of, "rank": 1, "symbol": "OLD", "p_up": 0.3, "p_drop": 0.1,
                                        "prev_close": 50.0, "spread_pct": 0.2}])
    db.execute("update weekly5_picks set status = 'target'")
    weekly5_stage(db, {}, [], at(TUE))  # 2026-12-08 less 730 days is 2024-12-08
    assert not repo.weekly5_listed(db, old) and repo.weekly5_listed(db, kept)
