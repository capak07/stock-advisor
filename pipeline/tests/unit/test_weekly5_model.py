from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from advisor.plus5 import model as p5_model
from advisor.runners.rule import Series
from advisor.weekly5 import model as m
from advisor.weekly5.features import FEATURES, MIN_BARS
from advisor.weekly5.model import (
    CUT,
    DROP,
    HOLD,
    STOP,
    TARGET,
    TOP,
    Exit,
    decision_days,
    load_series,
    plan_prices,
    train,
    training_rows,
    walk,
    walk_forward,
)

SESSIONS = [d.date() for d in pd.bdate_range("2024-01-01", periods=400)]  # Mondays to Fridays, no holidays
NO_EVENTS = pd.DataFrame({"symbol": [], "day": [], "dividend": [], "split": []})


def arrays(*cols):
    return [np.asarray(c, dtype=float) for c in cols]


def test_the_plan_constants_are_the_global_constraints():
    assert (HOLD, TARGET, STOP, DROP, TOP) == (5, 1.10, 0.95, 0.93, 5)
    assert m.ROUNDS == 300 and m.FIRST_TEST_YEAR == 2021 and CUT == date(2024, 1, 1)
    assert m.PARAMS is p5_model.PARAMS


def test_walk_stop_first_when_one_bar_touches_both():
    assert walk(*arrays([100], [111], [94], [100]), stop=95, target=110) == Exit(0, 95, "stop")


def test_walk_gap_fills_at_the_open():
    o, h, lo, c = arrays([100, 93], [101, 94], [99, 92], [100, 93])
    assert walk(o, h, lo, c, stop=95, target=110) == Exit(1, 93, "stop")
    o, h, lo, c = arrays([100, 112], [101, 113], [99, 111], [100, 112])
    assert walk(o, h, lo, c, stop=95, target=110) == Exit(1, 112, "target")


def test_walk_fills_at_the_stop_or_the_target_inside_a_bar():
    o, h, lo, c = arrays([100, 100], [101, 101], [99, 94], [100, 96])
    assert walk(o, h, lo, c, stop=95, target=110) == Exit(1, 95, "stop")
    o, h, lo, c = arrays([100, 100], [101, 111], [99, 99], [100, 105])
    assert walk(o, h, lo, c, stop=95, target=110) == Exit(1, 110, "target")


def test_walk_closes_at_the_fifth_bar_and_waits_with_fewer():
    o, h, lo, c = arrays([100, 101, 102, 101, 100], [102, 103, 104, 103, 102], [99, 100, 101, 100, 99],
                         [101, 102, 101, 100, 103])
    assert walk(o, h, lo, c, stop=95, target=110) == Exit(4, 103, "closed")
    assert walk(o[:3], h[:3], lo[:3], c[:3], stop=95, target=110) is None
    got = walk(o, h, lo, c, stop=95, target=110)
    assert type(got.index) is int and type(got.price) is float


def test_plan_prices_round_to_the_cent():
    assert plan_prices(43.07) == (40.91, 47.38)  # 40.9165 floored; 47.377 rounded
    assert plan_prices(43.075) == (40.92, 47.38)  # 40.92125 floored; 47.3825 rounded
    assert plan_prices(20.0) == (19.0, 22.0)


def test_decision_days_are_the_last_session_of_each_week():
    sessions = [date(2026, 11, 23) + timedelta(days=k) for k in range(12)]
    sessions = [d for d in sessions if d.weekday() < 5 and d != date(2026, 11, 26)]
    assert decision_days(sessions) == {date(2026, 11, 27), date(2026, 12, 4)}


def flat(price: float, n: int = len(SESSIONS), days=SESSIONS) -> dict[str, np.ndarray]:
    p = np.full(n, price, dtype=float)
    return {"days": list(days), "open": p.copy(), "high": p.copy(), "low": p.copy(), "close": p.copy(),
            "volume": np.full(n, 1e6)}


def series(cols: dict) -> Series:
    return Series(days=tuple(cols["days"]), open=cols["open"], high=cols["high"], low=cols["low"],
                  close=cols["close"], volume=cols["volume"], raw_close=cols["close"].copy())


def usable_decision_days() -> list[int]:
    """The indexes of the decision days with 250 earlier bars and 5 bars after them: Fridays 254 .. 394."""
    weekly = decision_days(SESSIONS)
    return [i for i, d in enumerate(SESSIONS) if d in weekly and i >= MIN_BARS and i + HOLD < len(SESSIONS)]


def test_training_rows_follow_the_research_rules():
    weeks = usable_decision_days()
    assert len(weeks) == 29
    up_d, drop_d, split_d = weeks[2], weeks[5], weeks[3]
    clean = flat(20.0)
    clean["high"][up_d + 3] = 22.4  # +12% over the entry on the hold's 3rd bar
    clean["low"][drop_d + 2] = 18.4  # -8%: a 7% drop, and the -5% stop fills at 19
    split = flat(20.0)
    j = split_d + 2  # opens at more than twice the last close on half the usual volume: a split suspect
    split["open"][j], split["high"][j], split["volume"][j] = 45.0, 45.0, 5e5
    built = {"CHEAP": series(flat(5.0)), "CLEAN": series(clean), "SPLIT": series(split)}

    rows = training_rows(built, SESSIONS)
    assert list(rows.columns) == ["symbol", "day", "exit_day", *FEATURES, "up", "drop", "hit", "stopped",
                                  "result_pct", "spread_pct"]
    assert all(rows[f].dtype == np.float32 for f in FEATURES)
    assert all(rows[k].dtype == np.int8 for k in ("up", "drop", "hit", "stopped"))
    assert set(rows["symbol"]) == {"CLEAN", "SPLIT"}  # $5 is outside the universe
    assert set(rows["day"]) <= decision_days(SESSIONS)
    by = {sym: g.set_index("day") for sym, g in rows.groupby("symbol")}
    assert list(by["CLEAN"].index) == [SESSIONS[i] for i in weeks]
    assert list(by["SPLIT"].index) == [SESSIONS[i] for i in weeks if i != split_d]
    for i in weeks:
        assert by["CLEAN"].loc[SESSIONS[i], "exit_day"] == SESSIONS[i + HOLD]

    up = by["CLEAN"].loc[SESSIONS[up_d]]
    assert (up["up"], up["drop"], up["hit"], up["stopped"]) == (1, 0, 1, 0)
    assert up["result_pct"] == pytest.approx(10.0)
    down = by["CLEAN"].loc[SESSIONS[drop_d]]
    assert (down["up"], down["drop"], down["hit"], down["stopped"]) == (0, 1, 0, 1)
    assert abs(down["result_pct"] - (20.0 * 0.95 / 20.0 - 1) * 100) < 1e-9
    assert abs(down["result_pct"] - -5.0) < 1e-9
    quiet = by["CLEAN"].drop([SESSIONS[up_d], SESSIONS[drop_d]])
    assert (quiet[["up", "drop", "hit", "stopped"]] == 0).all().all() and (quiet["result_pct"] == 0.0).all()
    assert rows["spread_pct"].min() >= 0.10


def test_a_week_missing_a_session_is_not_a_row():
    weeks = usable_decision_days()
    gone = weeks[1] + 3
    keep = [k for k in range(len(SESSIONS)) if k != gone]
    cols = flat(20.0)
    cols = {k: [v[x] for x in keep] if k == "days" else v[keep] for k, v in cols.items()}
    rows = training_rows({"GAPPY": series(cols)}, SESSIONS)
    assert SESSIONS[weeks[1]] not in set(rows["day"]) and SESSIONS[weeks[0]] in set(rows["day"])
    assert len(rows) == len(weeks) - 1


def test_training_rows_with_no_symbol_are_empty_with_the_columns():
    rows = training_rows({}, SESSIONS)
    assert rows.empty and list(rows.columns) == ["symbol", "day", "exit_day", *FEATURES, "up", "drop", "hit",
                                                 "stopped", "result_pct", "spread_pct"]


def test_load_series_keeps_long_symbols_that_ever_traded_at_ten_dollars():
    n = MIN_BARS + HOLD + 1  # the fewest bars kept
    days = SESSIONS[:n + 1]

    def frame(symbol: str, price: float, bars: int = n) -> pd.DataFrame:
        return pd.DataFrame({"symbol": symbol, "day": days[:bars], "open": price, "high": price, "low": price,
                             "close": price, "volume": 1e6})

    prices = pd.concat([frame("BIG", 20.0, n + 1), frame("SHORT", 20.0, n - 1), frame("CHEAP", 9.0),
                        frame("WASBIG", 5.0), frame("WASSMALL", 40.0)], ignore_index=True)
    prices.loc[3, "volume"] = np.nan  # BIG: a missing volume drops that bar, leaving n
    after = date(2030, 1, 2)  # splits after the last bar: the price as traded was close x ratio throughout
    events = pd.DataFrame({"symbol": ["WASBIG", "WASSMALL"], "day": [after, after], "dividend": [0.0, 0.0],
                           "split": [4.0, 0.1]})
    got = load_series(prices, events)
    assert list(got) == ["BIG", "WASBIG"]
    assert len(got["BIG"].days) == n and days[3] not in got["BIG"].days
    assert got["WASBIG"].raw_close.tolist() == [20.0] * n and got["WASBIG"].close.tolist() == [5.0] * n


def test_training_is_deterministic_and_reads_the_label():
    rows = synthetic_rows(weeks=pd.date_range("2019-01-04", "2019-12-27", freq="W-FRI"), seed=3)
    a, b = train(rows, "up", rounds=5), train(rows, "up", rounds=5)
    assert a.model_to_string() == b.model_to_string()
    assert train(rows, "drop", rounds=5).model_to_string() != a.model_to_string()


def synthetic_rows(weeks, seed: int, per_week: int = 8) -> pd.DataFrame:
    """training_rows-shaped rows: one per symbol and Friday D, the hold ending the next Friday."""
    rng = np.random.default_rng(seed)
    d = np.repeat(np.asarray([w.date() for w in weeks], dtype=object), per_week)
    n = len(d)
    x = rng.uniform(0, 1, (n, len(FEATURES))).astype(np.float32)
    out = pd.DataFrame(x, columns=FEATURES)
    out.insert(0, "symbol", [f"S{k:02d}" for k in range(per_week)] * len(weeks))
    out.insert(1, "day", d)
    out.insert(2, "exit_day", [day + timedelta(days=7) for day in d])
    out["up"] = (x[:, 0] + rng.normal(0, 0.1, n) > 0.6).astype(np.int8)
    out["drop"] = (x[:, 1] + rng.normal(0, 0.1, n) > 0.6).astype(np.int8)
    out["hit"] = out["up"]
    out["stopped"] = ((out["hit"] == 0) & (rng.uniform(0, 1, n) < 0.4)).astype(np.int8)
    out["result_pct"] = np.where(out["hit"] == 1, 10.0, np.where(out["stopped"] == 1, -5.0, rng.normal(0, 3, n)))
    out["spread_pct"] = rng.uniform(0.1, 0.5, n)
    return out


def test_walk_forward_trains_only_on_finished_weeks(monkeypatch):
    rows = synthetic_rows(weeks=pd.date_range("2019-01-04", "2025-12-26", freq="W-FRI"), seed=19)
    seen = []

    class Flat:
        def predict(self, x):
            return np.zeros(len(x))

    def fake(rows_in, label, rounds=m.ROUNDS):
        seen.append((label, rows_in["exit_day"].max(), len(rows_in)))
        return Flat()

    monkeypatch.setattr(m, "train", fake)
    got = walk_forward(rows, rounds=5)
    assert len(seen) == 2 * 5  # 2021-2025, the UP and the DROP model each
    for k, y in enumerate(range(2021, 2026)):
        finished = rows[rows["exit_day"] < date(y, 1, 1)]
        for _label, last_exit, count in seen[2 * k: 2 * k + 2]:
            assert last_exit < date(y, 1, 1) and last_exit == finished["exit_day"].max()
            assert count == len(finished)
        assert {seen[2 * k][0], seen[2 * k + 1][0]} == {"up", "drop"}

    tested = rows[[d.year >= 2021 for d in rows["day"]]]
    n_weeks = tested["day"].nunique()
    older_weeks = sum(d < CUT for d in tested["day"].unique())
    assert got["all"]["picks"] == TOP * n_weeks
    assert got["older"]["picks"] == TOP * older_weeks and got["newer"]["picks"] == TOP * (n_weeks - older_weeks)
    assert got["from"] == "2021-01-01" and got["to"] == "2025-12-26" and got["cut"] == "2024-01-01"

    picks = tested[tested["symbol"].isin([f"S{k:02d}" for k in range(TOP)])]  # all scores tie: A-Z
    net = picks["result_pct"] - picks["spread_pct"]
    rec = got["all"]
    assert rec["reached"] == pytest.approx(picks["hit"].mean())
    assert rec["stopped"] == pytest.approx(picks["stopped"].mean())
    assert rec["avg_gross_pct"] == pytest.approx(picks["result_pct"].mean())
    assert rec["avg_net_pct"] == pytest.approx(net.mean())
    assert rec["miss_net_pct"] == pytest.approx(net[picks["hit"] == 0].mean())
    assert rec["worst_net_pct"] == pytest.approx(net.min())


def test_walk_forward_ranks_by_up_minus_drop(monkeypatch):
    rows = synthetic_rows(weeks=pd.date_range("2020-01-03", "2021-12-31", freq="W-FRI"), seed=5)

    class ByFeature:
        def __init__(self, col):
            self.col = col

        def predict(self, x):
            return x[:, self.col].astype(float)

    # P(UP) = f0, P(DROP) = f1: the score is f0 - f1
    monkeypatch.setattr(m, "train", lambda r, label, rounds=m.ROUNDS: ByFeature(0 if label == "up" else 1))
    got = walk_forward(rows, rounds=5)
    tested = rows[[d.year == 2021 for d in rows["day"]]].copy()
    tested["score"] = tested[FEATURES[0]].astype(float) - tested[FEATURES[1]].astype(float)
    top = tested.sort_values(["day", "score", "symbol"], ascending=[True, False, True]).groupby("day").head(TOP)
    assert got["all"]["picks"] == len(top)
    assert got["all"]["avg_gross_pct"] == pytest.approx(top["result_pct"].mean())
    assert got["newer"]["picks"] == 0 and got["newer"]["avg_net_pct"] is None
