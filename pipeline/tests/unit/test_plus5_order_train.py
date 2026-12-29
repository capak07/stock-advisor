"""The 9:25 order's training: its pool of past mornings, their pre-market bars and the test beside the other orders."""
import math
from datetime import date, datetime, timedelta

import httpx
import numpy as np
import pandas as pd
import pytest

from advisor.flags.alpaca import SipBar
from advisor.models import ET
from advisor.plus5 import order_train
from advisor.plus5.features import FEATURES, features, in_universe
from advisor.plus5.order import INPUTS, MORNING
from advisor.plus5.order_inputs import DAILY, pool_inputs
from advisor.plus5.order_train import TRAINED, patient, pool_rows, with_mornings, year_by_year
from advisor.runners.rule import Series
from advisor.schedule import sessions_between

SESSIONS = sessions_between(date(2019, 9, 3), date(2021, 6, 30))


def stock(seed, days=SESSIONS) -> Series:
    rng = np.random.default_rng(seed)
    n = len(days)
    drift = np.zeros(n)
    for k in range(1, n):  # pulled back to $1.80, so it stays in the price band without ever sitting still
        drift[k] = 0.95 * drift[k - 1] + rng.normal(0, 0.05)
    close = 1.8 * np.exp(drift)
    open_ = np.r_[close[0], close[:-1]] * np.exp(rng.normal(0, 0.02, n))
    return Series(days=tuple(days), open=open_, high=np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.05, n))),
                  low=np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.03, n))), close=close,
                  volume=rng.uniform(2e6, 5e6, n), raw_close=close.copy())


@pytest.fixture(scope="module")
def series():
    return {f"S{k:02d}": stock(k) for k in range(45)}


@pytest.fixture(scope="module")
def pool(series):
    return pool_rows(series, SESSIONS, {"S03": [(date(2021, 6, 1), 0.1)]}, rounds=5)


def test_the_pool_is_each_mornings_top_forty_by_a_chance_from_earlier_years(pool):
    first = SESSIONS.index(date(2021, 1, 4))  # chances start in 2021
    assert sorted(pool["session"].unique()) == list(range(first, len(SESSIONS) - 1))  # the last day has no next one
    assert TRAINED == 40 and set(pool.groupby("session").size()) == {40}
    one = pool[pool["session"] == first + 9]
    assert one["model_rank"].tolist() == list(range(1, 41)) and one["chance"].is_monotonic_decreasing
    assert one["day"].unique().tolist() == [SESSIONS[first + 10]]  # the day it is a list for


def test_a_training_row_holds_what_the_morning_run_stores_for_that_day(series, pool):
    at = SESSIONS.index(date(2021, 6, 15))
    d, today = SESSIONS[at], SESSIONS[at + 1]
    seen = {s: Series(**{f: getattr(x, f)[max(0, at - 274):at + 1] for f in x.__dataclass_fields__})
            for s, x in series.items()}
    names = [s for s in sorted(seen) if in_universe(seen[s])[-1]]
    x = np.array([[features(seen[s])[f][-1] for f in FEATURES] for s in names], dtype=np.float32)
    rows = pool[pool["session"] == at].set_index("symbol")
    live = pool_inputs(seen, names, x, FEATURES, list(rows.index), d, today, {"S03": [(date(2021, 6, 1), 0.1)]})
    for symbol, values in live.items():
        for name in DAILY:
            want = math.nan if values[name] is None else values[name]
            assert rows.loc[symbol, name] == pytest.approx(want, rel=1e-4, abs=1e-6, nan_ok=True), (symbol, name)
    assert "S03" not in live or live["S03"]["rsplit_days"] == 14


def sip(day, hhmm, close, volume=1000.0):
    h, m = map(int, hhmm.split(":"))
    return SipBar(datetime(day.year, day.month, day.day, h, m, tzinfo=ET), close, close, volume, close, close, close)


def test_with_mornings_reads_one_request_a_morning_and_leaves_out_what_failed(pool):
    first = int(pool["session"].min())
    some = pool[pool["session"].isin(range(first, first + 30))]
    asked = []

    def bars(symbols, start, end):
        asked.append((sorted(symbols), start.astimezone(ET), end.astimezone(ET)))
        d, e = start.astimezone(ET).date(), end.astimezone(ET).date()
        if e == SESSIONS[first + 5]:
            raise RuntimeError("no answer")
        ran = [sip(e, "4:00", 2.1), sip(e, "7:00", 5.0), sip(e, "8:00", 9.0)]  # a run past four times is learnt from
        return {s: [sip(d, "15:55", 2.0), *(ran if s == symbols[1] else
                                            [sip(e, "8:00", 10.0 if s == symbols[0] else 2.2)])] for s in symbols}

    rows, failed = with_mornings(some, SESSIONS, bars)
    assert len(asked) == 30 and failed == 1
    symbols, start, end = next(a for a in asked if a[2].date() == SESSIONS[first + 1])
    assert (len(symbols), start.date(), start.hour, start.minute) == (40, SESSIONS[first], 12, 0)
    assert (end.hour, end.minute) == (9, 20)  # the last bar before 9:25
    assert set(rows["session"]) == set(range(first, first + 30)) - {first + 4}
    assert rows.columns.tolist() == [*some.columns, *MORNING]
    assert sorted(rows["pm_move"].round(6).unique()) == [0.1, 3.5]  # the overnight 5x are splits, never trained on
    assert len(rows) == 29 * 39


def test_with_mornings_raises_when_too_many_mornings_fail(pool):
    first = int(pool["session"].min())
    some = pool[pool["session"].isin(range(first, first + 30))]

    def bars(symbols, start, end):
        if end.astimezone(ET).date() <= SESSIONS[first + 3]:
            raise RuntimeError("no answer")
        return {s: [sip(start.astimezone(ET).date(), "15:55", 2.0)] for s in symbols}

    with pytest.raises(RuntimeError, match="3 of 30 mornings"):
        with_mornings(some, SESSIONS, bars)


def test_year_by_year_scores_a_year_from_the_years_before_and_counts_three_orders(monkeypatch):
    sessions = sessions_between(date(2021, 1, 4), date(2023, 3, 31))
    rows = []
    for at in range(len(sessions) - 1):
        for k in range(1, 41):  # the model's first, the pre-market's first (rank 2) and the order's first (rank 3)
            rows.append({"session": at, "day": sessions[at + 1], "symbol": f"S{k:02d}", "model_rank": k,
                         "high_pct": {1: 1.0, 2: 6.0, 3: 25.0, 31: 99.0}.get(k, 0.0), "chance": 1 - k / 100,
                         "pm_move": {2: 0.5, 3: 0.4}.get(k, math.nan),
                         "lt_move": {2: 0.0, 3: 0.4}.get(k, math.nan), "pm_hi": {3: 9.0, 31: 99.0}.get(k, 0.0)})
    frame = pd.DataFrame(rows).reindex(columns=[
        "session", "day", "symbol", "model_rank", "high_pct", *INPUTS])
    fitted = []

    def fit(x, high, rounds):
        fitted.append(len(x))
        return "scorer"

    monkeypatch.setattr(order_train, "fit", fit)
    monkeypatch.setattr(order_train, "load", lambda text: lambda x: x[:, INPUTS.index("pm_hi")])
    got = year_by_year(frame, sessions, rounds=5)
    at_2022, at_2023 = sessions.index(date(2022, 1, 3)), sessions.index(date(2023, 1, 3))
    assert fitted == [40 * (at_2022 - 1), 40 * (at_2023 - 1)]  # the list day is before the year's first session
    assert (got["from"], got["to"]) == ("2022-01-04", "2023-03-31")
    n = len(sessions) - 1 - at_2022
    assert got["mornings"] == n
    # rank 31 is outside the 30 the page stores
    assert got["orders"]["order"]["1"] == {"picks": n, "reached5": 1.0, "reached20": 1.0}
    assert got["orders"]["premarket"]["1"] == {"picks": n, "reached5": 1.0, "reached20": 0.0}
    assert got["orders"]["model"]["1"] == {"picks": n, "reached5": 0.0, "reached20": 0.0}
    third = {"picks": 3 * n, "reached5": pytest.approx(2 / 3), "reached20": pytest.approx(1 / 3)}
    assert [got["orders"][k]["3"] for k in ("order", "premarket", "model")] == [third] * 3
    assert list(got["years"]) == ["2022", "2023"]
    assert got["years"]["2023"]["order"]["1"]["picks"] == len(sessions) - 1 - at_2023


def test_patient_spaces_the_requests_and_retries_only_what_may_pass():
    clock, waits, calls = [100.0], [], []

    def sleep(seconds):
        waits.append(round(seconds, 2))
        clock[0] += seconds

    def status(code):
        request = httpx.Request("GET", "https://example.test")
        return httpx.HTTPStatusError("no", request=request, response=httpx.Response(code, request=request))

    answers = [status(429), httpx.ConnectTimeout("slow"), {"A": []}, {"B": []}, status(403)]

    def bars(symbols, start, end):
        calls.append(symbols)
        got = answers.pop(0)
        if isinstance(got, Exception):
            raise got
        return got

    fetch = patient(bars, pause=0.3, sleep=sleep, monotonic=lambda: clock[0])
    now = datetime(2026, 1, 5, tzinfo=ET)
    assert fetch(["A"], now, now) == {"A": []} and len(calls) == 3
    assert fetch(["B"], now, now + timedelta(days=1)) == {"B": []}
    assert waits == [3.0, 6.0, 0.3]
    with pytest.raises(httpx.HTTPStatusError):  # a refusal is not asked again
        fetch(["C"], now, now)
    assert len(calls) == 5
