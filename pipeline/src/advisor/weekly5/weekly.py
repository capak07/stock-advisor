"""The weekly top 5's training, run on the training build's files inside the Saturday training job.

Run as `python -m advisor.weekly5.weekly --data DIR` after the training data is built. It runs the walk-forward
test, trains the UP and DROP models on every row, and stores them with the test as one `weekly5_models` row,
keeping the newest KEEP rows; the pre-open stage reads the newest. A failure is logged and exits 1; it never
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

from advisor.plus5.model import PARAMS
from advisor.runners.backtest import sessions_of
from advisor.runners.weekly import _prices
from advisor.store import repo
from advisor.store.db import connect
from advisor.weekly5.features import FEATURES, MIN_ADV, MIN_BARS, MIN_PRICE
from advisor.weekly5.model import (
    DROP,
    HOLD,
    ROUNDS,
    STOP,
    TARGET,
    load_series,
    train,
    training_rows,
    walk_forward,
)

log = logging.getLogger(__name__)

KEEP = 4  # the newest model rows kept; the pre-open stage reads only the newest


def run(conn: psycopg.Connection, data: Path, rounds: int = ROUNDS) -> dict:
    """Test, train and store one model pair. Returns its row count, last data day and test."""
    prices = _prices(data)
    events = pd.read_parquet(data / "events_US.parquet")
    sessions = sessions_of(prices)
    series = load_series(prices, events)
    del prices, events
    rows = training_rows(series, sessions)
    del series
    backtest = walk_forward(rows, rounds)
    up_model = train(rows, "up", rounds).model_to_string()
    drop_model = train(rows, "drop", rounds).model_to_string()
    n = len(rows)
    del rows
    settings = {"features": FEATURES, "params": PARAMS, "rounds": rounds, "hold": HOLD, "target": TARGET,
                "stop": STOP, "drop": DROP, "min_price": MIN_PRICE, "min_adv": MIN_ADV, "min_bars": MIN_BARS}
    data_to = sessions[-1]
    repo.insert_weekly5_model(conn, {"data_to": data_to, "settings": settings, "up_model": up_model,
                                     "drop_model": drop_model, "backtest": backtest})
    repo.prune_weekly5_models(conn, keep=KEEP)
    return {"rows": n, "data_to": data_to.isoformat(), "backtest": backtest}


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train and test the weekly top 5 models on the training build's files.")
    parser.add_argument("--data", required=True, type=Path, help="the training data directory")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        with connect(os.environ["DATABASE_URL"]) as conn:
            result = run(conn, args.data)
    except Exception:
        log.exception("the weekly top 5 training failed")
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
