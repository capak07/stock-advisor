"""The weekly +5% Chance training, run on the training build's files inside the training job.

Run as `python -m advisor.plus5.weekly --data DIR` after the training data is built. It runs the walk-forward
test, trains the chance and likely-high models on every row, and stores them with the test as one `plus5_models`
row, keeping the newest KEEP rows; the morning stage reads the newest. A failure is logged and exits 1; it never
fails the training job.
"""

import argparse
import json
import logging
import os
import sys
from pathlib import Path

import pandas as pd
import psycopg

from advisor.plus5.features import FEATURES
from advisor.plus5.model import (
    HIGH_PARAMS,
    PARAMS,
    ROUNDS,
    train,
    train_high,
    training_rows,
    walk_forward,
)
from advisor.runners.backtest import load_series, sessions_of
from advisor.runners.weekly import _prices
from advisor.store import repo
from advisor.store.db import connect

log = logging.getLogger(__name__)

KEEP = 4  # the newest model rows kept; the morning stage reads only the newest


def run(conn: psycopg.Connection, data: Path, rounds: int = ROUNDS) -> dict:
    """Test, train and store one model row. Returns its row count, last data day and test."""
    prices = _prices(data)
    events = pd.read_parquet(data / "events_US.parquet")
    sessions = sessions_of(prices)
    series = load_series(prices, events)
    del prices, events
    rows = training_rows(series, sessions)
    del series
    backtest = walk_forward(rows, sessions, rounds)
    model = train(rows, rounds).model_to_string()
    high_model = train_high(rows, rounds).model_to_string()
    settings = {"features": FEATURES, "params": PARAMS, "high_params": HIGH_PARAMS, "rounds": rounds}
    data_to = sessions[-1]
    repo.insert_plus5_model(conn, {"data_to": data_to, "settings": settings, "model": model,
                                   "high_model": high_model, "backtest": backtest})
    repo.prune_plus5_models(conn, keep=KEEP)
    return {"rows": len(rows), "data_to": data_to.isoformat(), "backtest": backtest}


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train and test the +5% Chance models on the training build's files.")
    parser.add_argument("--data", required=True, type=Path, help="the training data directory")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        with connect(os.environ["DATABASE_URL"]) as conn:
            result = run(conn, args.data)
    except Exception:
        log.exception("the +5% Chance training failed")
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
