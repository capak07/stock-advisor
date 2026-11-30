import json
from contextlib import nullcontext

import lightgbm as lgb
import numpy as np
import pandas as pd

from advisor.plus5 import weekly
from advisor.plus5.features import FEATURES
from advisor.plus5.model import HIGH_PARAMS, PARAMS
from advisor.store import repo

SYMBOLS = ("AAA", "BBB", "CCC", "DDD", "EEE", "FFF")


def write_training_files(out):
    """Six cheap, busy stocks over 2019-2022 as the training build writes them, with no events.

    Built during its last day's session, so that day's bar is partial. Returns the days, ascending.
    """
    rng = np.random.default_rng(7)
    days = [d.date() for d in pd.bdate_range("2019-01-01", "2022-12-30")]
    n = len(days)
    frames = []
    for symbol in SYMBOLS:
        close = np.clip(2.0 * np.exp(np.cumsum(rng.normal(0, 0.04, n))), 0.6, 4.5)
        prev = np.concatenate([[close[0]], close[:-1]])
        open_ = prev * np.exp(rng.normal(0, 0.02, n))
        high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.04, n)))
        low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.03, n)))
        frames.append(pd.DataFrame({"symbol": symbol, "day": days, "open": open_, "high": high, "low": low,
                                    "close": close, "volume": rng.uniform(2e6, 5e6, n)}))
    pd.concat(frames, ignore_index=True).to_parquet(out / "prices_US.parquet", index=False)
    pd.DataFrame({"symbol": [], "day": [], "dividend": [], "split": []}).to_parquet(
        out / "events_US.parquet", index=False
    )
    (out / "manifest.json").write_text(json.dumps({"end": days[-1].isoformat()}))
    return days


def test_the_weekly_run_stores_a_model_and_its_test(db, tmp_path):
    days = write_training_files(tmp_path)
    got = weekly.run(db, tmp_path, rounds=5)
    row = repo.latest_plus5_model(db)
    assert row["settings"] == {"features": FEATURES, "params": PARAMS, "high_params": HIGH_PARAMS, "rounds": 5}
    assert row["backtest"] == got["backtest"] and row["model"].startswith("tree")
    assert got["backtest"]["top"]["1"]["picks"] > 0 and got["rows"] > 0
    assert got["data_to"] == row["data_to"].isoformat() == days[-2].isoformat()  # the partial last day is left out
    assert lgb.Booster(model_str=row["model"]).num_feature() == 19
    assert lgb.Booster(model_str=row["high_model"]).num_feature() == 19


def test_the_weekly_run_keeps_the_newest_4_models(db, tmp_path):
    write_training_files(tmp_path)
    for _ in range(5):
        weekly.run(db, tmp_path, rounds=5)
    ids = [r["id"] for r in db.execute("select id from plus5_models order by id").fetchall()]
    assert len(ids) == 4
    assert repo.latest_plus5_model(db)["id"] == max(ids)
    assert db.execute("select count(*) as n from plus5_models where id < %s", (min(ids),)).fetchone()["n"] == 0


def test_prune_plus5_models_keeps_the_newest_and_returns_how_many_went(db):
    for k in range(3):
        repo.insert_plus5_model(db, {"data_to": "2026-11-27", "settings": {"k": k}, "model": "m", "high_model": "h",
                                     "backtest": {}})
    newest = repo.latest_plus5_model(db)["id"]
    assert repo.prune_plus5_models(db, keep=1) == 2
    assert [r["id"] for r in db.execute("select id from plus5_models").fetchall()] == [newest]
    assert repo.prune_plus5_models(db, keep=1) == 0


def test_main_returns_1_and_stores_nothing_when_the_build_failed(db, tmp_path, monkeypatch):
    (tmp_path / "manifest.json").write_text(json.dumps({"failed": {"error": "boom"}}))
    monkeypatch.setattr(weekly, "connect", lambda url: nullcontext(db))  # main opens its own connection
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert weekly.main(["--data", str(tmp_path)]) == 1
    assert repo.latest_plus5_model(db) is None
