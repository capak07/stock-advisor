"""The 9:25 order's training, run on the training build's files inside the training job.

Run as `python -m advisor.plus5.order_train --data DIR` with DATABASE_URL and Alpaca's keys set, on the first Saturday
of a month or by hand. It rebuilds each past morning since 2021 as the 9:25 job reads one: the TRAINED stocks with the
best chance, scored by a model of the years before, with their daily inputs from the build's bars and their pre-market
inputs from Alpaca's. It then tests the order year by year beside the two orders the pages have (the 8:15 pre-market
move, the chance), fits it and the likely highs on every morning and stores them with that test as one
`plus5_order_models` row, keeping the newest KEEP. Stocks outside the pages' 30 are trained on too, for more mornings
of the same kind.

The morning job reads the newest model. A failure is logged and exits 1, and leaves that model in use; it never fails
the training job.
"""

import argparse
import json
import logging
import os
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path
from threading import Lock

import httpx
import numpy as np
import pandas as pd
import psycopg

from advisor.daytrade.rule import session_for
from advisor.flags.alpaca import SipFetch, from_env
from advisor.models import ET, Market
from advisor.plus5.live import POOL
from advisor.plus5.model import ROUNDS as CHANCE_ROUNDS
from advisor.plus5.model import training_rows, walk_forward_chance, yearly
from advisor.plus5.order import (
    BAR,
    BARS_FROM,
    HIGH_CAP,
    HIGH_LEVELS,
    INPUTS,
    MORNING,
    PARAMS,
    PRICE_CUT,
    ROUNDS,
    SEEDS,
    fit,
    fit_highs,
    load,
    morning_inputs,
)
from advisor.plus5.order_inputs import (
    DAILY,
    MARKET,
    STOCK,
    day_ranks,
    market_days,
    reverse_split_days,
    stock_inputs,
    up_open,
)
from advisor.runners.backtest import load_series, sessions_of
from advisor.runners.rule import Series
from advisor.runners.weekly import _prices
from advisor.store import repo
from advisor.store.db import connect

log = logging.getLogger(__name__)

TRAINED = 40  # the morning's best chances the order learns from
FIRST_TEST_YEAR = 2022  # chances start in 2021, so the first year with a year of mornings before it
KEEP = 2  # the newest order models kept; the morning job reads only the newest
MAX_FAILED = 0.05  # the share of the mornings Alpaca may fail to answer for
PAUSE_S = 0.32  # between two requests: Alpaca's free plan takes 200 a minute
WORKERS = 4
TRIES = 5
RETRY_S = 3.0  # the first wait after a failed request; each next one is as much longer
TOPS = (1, 3)

SplitEvents = Mapping[str, Sequence[tuple[date, float]]]


def pool_rows(
    series: Mapping[str, Series], sessions: Sequence[date], splits: SplitEvents, rounds: int = CHANCE_ROUNDS,
) -> pd.DataFrame:
    """Each past morning's TRAINED best chances (ties: symbol A-Z): `session` (the position of the session before),
    `day` (the list day), `symbol`, `model_rank` from 1, `high_pct`, `chance` and DAILY."""
    rows = training_rows(series, sessions)
    sess = np.array(sessions, dtype="datetime64[D]")
    rows["bar"] = np.zeros(len(rows), dtype=np.int64)
    rows["up_open_0"] = np.nan
    for symbol, at in rows.groupby("symbol", sort=False).indices.items():
        s = series[symbol]
        bar = np.searchsorted(np.array(s.days, dtype="datetime64[D]"), sess[rows["session"].to_numpy()[at]])
        rows.iloc[at, rows.columns.get_loc("bar")] = bar
        rows.iloc[at, rows.columns.get_loc("up_open_0")] = up_open(s).to_numpy()[bar]
    rows = rows.join(day_ranks(rows)).drop(columns="up_open_0")
    rows["chance"] = walk_forward_chance(rows, sessions, rounds)
    rows = rows[rows["chance"].notna()].sort_values(
        ["session", "chance", "symbol"], ascending=[True, False, True], kind="stable")
    rows["model_rank"] = rows.groupby("session").cumcount() + 1
    rows = rows[rows["model_rank"] <= TRAINED].reset_index(drop=True)

    own = np.full((len(rows), len(STOCK)), np.nan, dtype=np.float32)
    for symbol, at in rows.groupby("symbol", sort=False).indices.items():
        got = stock_inputs(series[symbol], reverse_split_days(splits.get(symbol, ())))
        bar = rows["bar"].to_numpy()[at]
        own[at] = np.column_stack([got[name][bar] for name in STOCK])
    market = market_days(series, sessions)[MARKET].reindex(rows["session"]).reset_index(drop=True)
    rows = pd.concat([rows, pd.DataFrame(own, columns=STOCK), market], axis=1)
    rows["day"] = [sessions[k + 1] for k in rows["session"]]
    rows["dow"] = [day.weekday() for day in rows["day"]]
    return rows[["session", "day", "symbol", "model_rank", "high_pct", "chance", *DAILY]]


def patient(
    bars: SipFetch, *, pause: float = PAUSE_S, sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
) -> SipFetch:
    """`bars` with its requests started `pause` seconds apart, across threads, and one that Alpaca turned away for
    now (429, a server error, no answer) asked up to TRIES times."""
    lock, last = Lock(), [-np.inf]

    def fetch(symbols: Sequence[str], start: datetime, end: datetime):
        for attempt in range(1, TRIES + 1):
            with lock:
                wait = last[0] + pause - monotonic()
                if wait > 0:
                    sleep(wait)
                last[0] = monotonic()
            try:
                return bars(symbols, start, end)
            except httpx.HTTPError as exc:
                status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
                if attempt == TRIES or (status is not None and status != 429 and status < 500):
                    raise
                sleep(RETRY_S * attempt)

    return fetch


def with_mornings(pool: pd.DataFrame, sessions: Sequence[date], bars: SipFetch) -> tuple[pd.DataFrame, int]:
    """The pool's rows with MORNING, one `bars` request a morning, and how many mornings had to be left out because
    their request failed; raises when that is over MAX_FAILED of them. A row priced as a split is dropped."""

    def morning(item: tuple[int, pd.DataFrame]) -> pd.DataFrame | None:
        at, rows = item
        prev, day = session_for(sessions[at], Market.US), sessions[at + 1]
        try:
            got = bars(list(rows["symbol"]), datetime.combine(prev.day, BARS_FROM, tzinfo=ET),
                       datetime.combine(day, PRICE_CUT, tzinfo=ET) - BAR)
        except Exception as exc:  # noqa: BLE001 - one morning less to learn from; the request holds the keys
            log.warning("no pre-market bars for %s (%s)", day.isoformat(), type(exc).__name__)
            return None
        read = [morning_inputs(prev, day, got.get(symbol, ()), (), float(np.exp(log_dollars)))
                for symbol, log_dollars in zip(rows["symbol"], rows["log_dollar_vol"], strict=True)]
        values = pd.DataFrame([m.values for m in read], index=rows.index, columns=MORNING)
        return rows.join(values)[[not m.split for m in read]]

    mornings = list(pool.groupby("session", sort=True))
    with ThreadPoolExecutor(max_workers=WORKERS) as executor:
        parts = list(executor.map(morning, mornings))
    failed = sum(part is None for part in parts)
    if failed > MAX_FAILED * len(mornings):
        raise RuntimeError(f"Alpaca did not answer for {failed} of {len(mornings)} mornings")
    kept = [part for part in parts if part is not None]
    if not kept:
        raise RuntimeError("no past morning to train on")
    return pd.concat(kept, ignore_index=True), failed


def _reached(rows: pd.DataFrame, by: Sequence[str]) -> dict[str, dict]:
    """How often an order's first 1 and 3 stocks of a morning reached +5% and +20% over the open."""
    ordered = rows.sort_values(["session", *by], ascending=[True, *(name == "model_rank" for name in by)], kind="stable")
    place = ordered.groupby("session").cumcount()
    out = {}
    for k in TOPS:
        high = ordered["high_pct"][place < k]
        out[str(k)] = {"picks": int(len(high)), "reached5": float((high >= 5).mean()),
                       "reached20": float((high >= 20).mean())}
    return out


def _orders(rows: pd.DataFrame) -> dict[str, dict]:
    return {"order": _reached(rows, ["score", "model_rank"]), "premarket": _reached(rows, ["early", "model_rank"]),
            "model": _reached(rows, ["model_rank"])}


def year_by_year(rows: pd.DataFrame, sessions: Sequence[date], rounds: int = ROUNDS) -> dict:
    """Each year from FIRST_TEST_YEAR ordered by a model of the mornings before it, on the POOL stocks the page would
    store, beside the pre-market order (the move at 8:15, none counts as 0) and the model's."""
    x = rows[INPUTS].to_numpy(np.float32)
    parts = []
    for year, earlier, test in yearly(rows, sessions, FIRST_TEST_YEAR):
        score = load(fit(x[earlier], rows["high_pct"].to_numpy()[earlier], rounds))(x[test])
        parts.append(rows.iloc[test][["session", "day", "model_rank", "high_pct", "pm_move", "lt_move"]].assign(
            year=year, score=score))
    if not parts:
        return {"from": None, "to": None, "mornings": 0, "orders": {}, "years": {}}
    sc = pd.concat(parts, ignore_index=True).sort_values(["session", "model_rank"], kind="stable")
    sc = sc[sc.groupby("session").cumcount() < POOL]
    sc["early"] = ((1 + sc["pm_move"]) / (1 + sc["lt_move"]) - 1).fillna(0.0)
    return {"from": sc["day"].min().isoformat(), "to": sc["day"].max().isoformat(),
            "mornings": int(sc["session"].nunique()), "orders": _orders(sc),
            "years": {str(year): _orders(part) for year, part in sc.groupby("year")}}


def run(
    conn: psycopg.Connection, data: Path, bars: SipFetch, *, chance_rounds: int = CHANCE_ROUNDS, rounds: int = ROUNDS,
) -> dict:
    """Rebuild the mornings, test, fit and store one order model with its likely highs. Returns what it was trained on
    and its test."""
    prices = _prices(data)
    events = pd.read_parquet(data / "events_US.parquet")
    sessions = sessions_of(prices)
    series = load_series(prices, events)
    splits = {str(symbol): list(zip(rows["day"], rows["split"].astype(float), strict=True))
              for symbol, rows in events[events["split"] > 0].groupby("symbol")}
    del prices, events
    pool = pool_rows(series, sessions, splits, chance_rounds)
    del series
    log.info("%d past mornings to read", pool["session"].nunique())
    rows, failed = with_mornings(pool, sessions, bars)
    backtest = year_by_year(rows, sessions, rounds)
    x, high_pct = rows[INPUTS].to_numpy(np.float32), rows["high_pct"].to_numpy()
    model = fit(x, high_pct, rounds)
    try:
        high_model = fit_highs(x, high_pct, rounds)
    except Exception:  # noqa: BLE001 - the order is stored without them; the pages keep the evening's likely high
        log.exception("the likely highs were not trained")
        high_model = None
    data_to, trained = rows["day"].max(), {"rows": len(rows), "mornings": int(rows["session"].nunique()),
                                           "mornings_failed": failed}
    settings = {"inputs": INPUTS, "params": PARAMS, "seeds": list(SEEDS), "rounds": rounds, "high_cap": HIGH_CAP,
                "high_levels": list(HIGH_LEVELS), "trained_on": trained}
    with conn.transaction():
        repo.insert_plus5_order_model(conn, {"data_to": data_to, "settings": settings, "model": model,
                                             "high_model": high_model, "backtest": backtest})
        repo.prune_plus5_order_models(conn, keep=KEEP)
    return {**trained, "data_to": data_to.isoformat(), "likely_highs": high_model is not None, "backtest": backtest}


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train and test the 9:25 order on the training build's files.")
    parser.add_argument("--data", required=True, type=Path, help="the training data directory")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # its request lines are of no use a thousand times over
    args = parse_args(argv)
    bars = from_env()
    if bars is None:
        log.error("the 9:25 order was not trained: no Alpaca keys")
        return 1
    try:
        with connect(os.environ["DATABASE_URL"]) as conn:
            result = run(conn, args.data, patient(bars))
    except Exception:
        log.exception("the 9:25 order's training failed")
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
