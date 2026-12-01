import json
from contextlib import nullcontext

import lightgbm as lgb
import numpy as np
import pandas as pd
import pytest

from advisor.plus5.model import PARAMS
from advisor.store import repo
from advisor.weekly5 import weekly
from advisor.weekly5.features import FEATURES

SYMBOLS = ("AAA", "BBB", "CCC", "DDD", "EEE", "FFF")


def write_training_files(out):
    """Six established stocks ($20-$60, $15M-$40M traded a day) over 2019-2022 as the training build writes
    them, with no events.

    Built during its last day's session, so that day's bar is partial. Returns the days, ascending.
    """
    rng = np.random.default_rng(7)
    days = [d.date() for d in pd.bdate_range("2019-01-01", "2022-12-30")]
    n = len(days)
    frames = []
    for symbol in SYMBOLS:
        close = np.clip(35.0 * np.exp(np.cumsum(rng.normal(0, 0.04, n))), 20.0, 60.0)
        prev = np.concatenate([[close[0]], close[:-1]])
        open_ = prev * np.exp(rng.normal(0, 0.02, n))
        high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.04, n)))
        low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.03, n)))
        volume = rng.uniform(15e6, 40e6, n) / close  # close x volume: $15M-$40M a day
        frames.append(pd.DataFrame({"symbol": symbol, "day": days, "open": open_, "high": high, "low": low,
                                    "close": close, "volume": volume}))
    pd.concat(frames, ignore_index=True).to_parquet(out / "prices_US.parquet", index=False)
    pd.DataFrame({"symbol": [], "day": [], "dividend": [], "split": []}).to_parquet(
        out / "events_US.parquet", index=False
    )
    (out / "manifest.json").write_text(json.dumps({"end": days[-1].isoformat()}))
    return days


def test_the_weekly_run_stores_both_models_and_the_test(db, tmp_path):
    days = write_training_files(tmp_path)
    got = weekly.run(db, tmp_path, rounds=5)
    row = repo.latest_weekly5_model(db)
    assert row["settings"] == {"features": FEATURES, "params": PARAMS, "rounds": 5, "hold": 5, "target": 1.10,
                               "stop": 0.95, "drop": 0.93, "min_price": 10.0, "min_adv": 10000000.0,
                               "min_bars": 250}
    assert lgb.Booster(model_str=row["up_model"]).num_feature() == 23
    assert lgb.Booster(model_str=row["drop_model"]).num_feature() == 23
    assert row["up_model"] != row["drop_model"]
    assert row["backtest"] == got["backtest"] and got["backtest"]["all"]["picks"] > 0 and got["rows"] > 0
    assert got["data_to"] == row["data_to"].isoformat() == days[-2].isoformat()  # the partial last day is left out


def test_the_weekly_run_keeps_the_newest_4_models(db, tmp_path):
    write_training_files(tmp_path)
    for _ in range(5):
        weekly.run(db, tmp_path, rounds=5)
    ids = [r["id"] for r in db.execute("select id from weekly5_models order by id").fetchall()]
    assert len(ids) == 4 == weekly.KEEP
    assert repo.latest_weekly5_model(db)["id"] == max(ids)
    assert db.execute("select count(*) as n from weekly5_models where id < %s", (min(ids),)).fetchone()["n"] == 0


def test_a_failed_build_stores_nothing(db, tmp_path):
    (tmp_path / "manifest.json").write_text(json.dumps({"failed": {"error": "x"}}))
    with pytest.raises(ValueError, match="the training data build failed"):
        weekly.run(db, tmp_path)
    assert repo.latest_weekly5_model(db) is None


def test_main_returns_1_and_stores_nothing_when_the_build_failed(db, tmp_path, monkeypatch):
    (tmp_path / "manifest.json").write_text(json.dumps({"failed": {"error": "boom"}}))
    monkeypatch.setattr(weekly, "connect", lambda url: nullcontext(db))  # main opens its own connection
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert weekly.main(["--data", str(tmp_path)]) == 1
    assert repo.latest_weekly5_model(db) is None
