import json
from contextlib import nullcontext
from datetime import date

import numpy as np
import pandas as pd
import pytest

from advisor.flags.alpaca import SipBar
from advisor.models import ET
from advisor.plus5 import order_train
from advisor.plus5.order import INPUTS, PARAMS, load, load_highs
from advisor.schedule import sessions_between
from advisor.store import repo


def write_training_files(out):
    """Eight cheap, busy stocks over real sessions, as the training build writes them; the last day's bar is partial."""
    rng = np.random.default_rng(7)
    days = sessions_between(date(2020, 9, 1), date(2022, 2, 11))
    n = len(days)
    frames = []
    for k in range(8):
        close = np.clip(2.0 * np.exp(np.cumsum(rng.normal(0, 0.04, n))), 0.6, 4.5)
        open_ = np.r_[close[0], close[:-1]] * np.exp(rng.normal(0, 0.02, n))
        frames.append(pd.DataFrame({
            "symbol": f"S{k}", "day": days, "open": open_, "close": close,
            "high": np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.05, n))),
            "low": np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.03, n))), "volume": rng.uniform(2e6, 5e6, n)}))
    pd.concat(frames, ignore_index=True).to_parquet(out / "prices_US.parquet", index=False)
    pd.DataFrame({"symbol": ["S1", "S1"], "day": [days[200], days[210]], "dividend": [0.0, 0.1], "split": [0.1, 0.0]}
                 ).to_parquet(out / "events_US.parquet", index=False)
    (out / "manifest.json").write_text(json.dumps({"end": days[-1].isoformat()}))
    return days


def some_bars(symbols, start, end):
    """A little afternoon and pre-market trading for every stock."""
    rng = np.random.default_rng(end.toordinal())
    out = {}
    for symbol in symbols:
        a, b, c = 2 + rng.normal(0, 0.1, 3)
        noon, last = start.astimezone(ET), end.astimezone(ET)
        out[symbol] = [SipBar(t, p, p, 1000.0, p, p, p) for t, p in (
            (noon, a), (noon.replace(hour=12, minute=55), b), (last.replace(hour=8, minute=0), c), (last, c * 1.01))]
    return out


def test_the_run_stores_a_model_of_every_morning_with_its_test_and_keeps_the_newest_two(db, tmp_path):
    days = write_training_files(tmp_path)
    old = [repo.insert_plus5_order_model(
        db, {"data_to": date(2021, 1, 4), "settings": {}, "model": "[]", "backtest": {}}) for _ in range(2)]
    got = order_train.run(db, tmp_path, some_bars, chance_rounds=5, rounds=5)
    row = repo.latest_plus5_order_model(db)
    mornings = sum(d >= date(2021, 1, 4) for d in days) - 2  # the last day is partial, and one before is no list day
    assert row["settings"] == {
        "inputs": INPUTS, "params": PARAMS, "seeds": [19, 20, 21, 22, 23], "rounds": 5, "high_cap": 50.0,
        "high_levels": [0.5, 0.9],
        "trained_on": {"rows": got["rows"], "mornings": mornings, "mornings_failed": 0}}
    assert row["data_to"] == days[-2] and got["data_to"] == days[-2].isoformat()
    assert row["backtest"] == got["backtest"] and set(got["backtest"]["orders"]) == {"order", "premarket", "model"}
    assert got["backtest"]["mornings"] == sum(d >= date(2022, 1, 3) for d in days) - 2
    assert load(row["model"])(np.zeros((2, 127))).shape == (2,)
    assert load_highs(row["high_model"])(np.zeros((2, 127))).shape == (2, 2)
    assert json.dumps(got) and got["likely_highs"] is True
    assert [r["id"] for r in db.execute("select id from plus5_order_models order by id")] == [old[1], row["id"]]


def test_likely_highs_that_cannot_be_fitted_do_not_lose_the_new_order(db, tmp_path, monkeypatch):
    write_training_files(tmp_path)

    def broken(*args):
        raise RuntimeError("no fit")

    monkeypatch.setattr(order_train, "fit_highs", broken)
    got = order_train.run(db, tmp_path, some_bars, chance_rounds=2, rounds=2)
    row = repo.latest_plus5_order_model(db)
    assert load(row["model"])(np.zeros((2, 127))).shape == (2,)
    assert row["high_model"] is None and got["likely_highs"] is False


@pytest.fixture
def own_connection(db, monkeypatch):
    monkeypatch.setattr(order_train, "connect", lambda url: nullcontext(db))
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")


def test_main_without_alpaca_keys_stores_nothing(db, tmp_path, monkeypatch, own_connection):
    write_training_files(tmp_path)
    monkeypatch.delenv("ALPACA_API_KEY_ID", raising=False)
    monkeypatch.delenv("ALPACA_API_SECRET_KEY", raising=False)
    assert order_train.main(["--data", str(tmp_path)]) == 1
    assert repo.latest_plus5_order_model(db) is None


def test_main_with_alpaca_down_keeps_the_model_it_has(db, tmp_path, monkeypatch, own_connection):
    write_training_files(tmp_path)
    kept = repo.insert_plus5_order_model(
        db, {"data_to": date(2022, 1, 3), "settings": {}, "model": "[]", "backtest": {}})

    def down(symbols, start, end):
        raise RuntimeError("refused")

    monkeypatch.setattr(order_train, "from_env", lambda: down)
    pool_rows = order_train.pool_rows
    monkeypatch.setattr(order_train, "pool_rows", lambda series, sessions, splits, rounds: pool_rows(
        series, sessions, splits, 2))  # the chance's rounds do not matter here
    monkeypatch.setattr(order_train, "patient", lambda bars: bars)
    assert order_train.main(["--data", str(tmp_path)]) == 1
    assert repo.latest_plus5_order_model(db)["id"] == kept
