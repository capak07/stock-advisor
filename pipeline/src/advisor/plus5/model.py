"""The +5% model's training rows, its two LightGBM models and the walk-forward test.

A row is a stock-day D in the universe whose next bar E is the next market session, is not a suspected unrecorded
split (`rule.split_days`) and has an open. Its label: E's high reached `TARGET` x E's open. Its result: `HIT_PCT`
(exactly 5.0) if so, else E's close against E's open; `high_pct` is E's high against E's open, the likely-high
model's target. The spread is `cost.spread_pct` at D, as the research (`.cache/diag/day5_model.py`) measured it.
"""

from bisect import bisect_left
from collections.abc import Iterator, Mapping, Sequence
from datetime import date

import lightgbm as lgb
import numpy as np
import pandas as pd

from advisor.plus5.features import FEATURES, HIT_PCT, TARGET, features, in_universe, spreads
from advisor.runners.backtest import cutoff_of
from advisor.runners.rule import Series, split_days

PARAMS = {"objective": "binary", "num_leaves": 31, "learning_rate": 0.05, "min_data_in_leaf": 200,
          "feature_fraction": 0.8, "bagging_fraction": 1.0, "bagging_freq": 0, "seed": 19, "deterministic": True,
          "force_row_wise": True, "verbose": -1}
HIGH_PARAMS = {**PARAMS, "objective": "quantile", "alpha": 0.5}  # the median of the day's high above the open
ROUNDS = 300
FIRST_TEST_YEAR = 2021
TOPS = (1, 3, 5, 10)

COLUMNS = ["symbol", "day", "session", *FEATURES, "label", "result_pct", "high_pct", "spread_pct"]


def training_rows(series: Mapping[str, Series], sessions: Sequence[date]) -> pd.DataFrame:
    """One row per stock-day D with a usable next session; `session` is D's index in `sessions`."""
    sess_np = np.array(sessions, dtype="datetime64[D]")
    parts = []
    for symbol, s in series.items():
        n = len(s.days)
        if n < 2:
            continue
        days = np.array(s.days, dtype="datetime64[D]")
        sess = np.searchsorted(sess_np, days)
        known = sess < len(sess_np)
        known[known] = sess_np[sess[known]] == days[known]  # the bar's day is a market session
        o, h, c = (np.asarray(x, dtype=float) for x in (s.open, s.high, s.close))
        ok = np.zeros(n, dtype=bool)
        with np.errstate(invalid="ignore"):
            ok[:-1] = (known[:-1] & known[1:] & (sess[1:] == sess[:-1] + 1) & (o[1:] > 0)
                       & ~split_days(s)[1:])
        ok &= in_universe(s)
        at = np.flatnonzero(ok)
        if not len(at):
            continue
        nxt = at + 1
        with np.errstate(all="ignore"):
            hit = h[nxt] >= TARGET * o[nxt]
            result = np.where(hit, HIT_PCT, (c[nxt] / o[nxt] - 1) * 100)
            high = (h[nxt] / o[nxt] - 1) * 100
        f = features(s)
        part = {"symbol": np.full(len(at), symbol, dtype=object), "session": sess[at].astype(np.int32)}
        part.update({name: f[name][at] for name in FEATURES})
        part.update({"label": hit.astype(np.int8), "result_pct": result, "high_pct": high,
                     "spread_pct": spreads(s)[at]})
        parts.append(pd.DataFrame(part))
    if not parts:
        empty = pd.DataFrame({name: pd.Series(dtype=np.float32) for name in FEATURES})
        out = empty.assign(symbol=pd.Series(dtype=object), day=pd.Series(dtype=object),
                           session=pd.Series(dtype=np.int32), label=pd.Series(dtype=np.int8),
                           result_pct=pd.Series(dtype=float), high_pct=pd.Series(dtype=float),
                           spread_pct=pd.Series(dtype=float))
        return out[COLUMNS]
    out = pd.concat(parts, ignore_index=True)
    out.insert(1, "day", np.asarray(sessions, dtype=object)[out["session"].to_numpy()])
    return out[COLUMNS]


def _fit(rows: pd.DataFrame, target: str, params: dict, rounds: int) -> lgb.Booster:
    data = lgb.Dataset(rows[FEATURES].to_numpy(np.float32), label=rows[target].to_numpy(), feature_name=FEATURES)
    return lgb.train(params, data, num_boost_round=rounds)


def train(rows: pd.DataFrame, rounds: int = ROUNDS) -> lgb.Booster:
    """The +5% chance: a binary model of `label`."""
    return _fit(rows, "label", PARAMS, rounds)


def train_high(rows: pd.DataFrame, rounds: int = ROUNDS) -> lgb.Booster:
    """The likely high: the median (quantile 0.5) of `high_pct`."""
    return _fit(rows, "high_pct", HIGH_PARAMS, rounds)


def likely_high(raw: np.ndarray) -> np.ndarray:
    """The high model's predictions in percent, floored at 0 (the high is never below the open)."""
    return np.maximum(np.asarray(raw, dtype=float), 0.0)


def _mean(x: pd.Series) -> float | None:
    return float(x.mean()) if len(x) else None


def _record(picks: pd.DataFrame, first_newer: int) -> dict:
    """The pooled record of one top-k; a mean over no picks is None."""
    label, result = picks["label"], picks["result_pct"]
    newer = picks["session"] >= first_newer
    return {
        "picks": int(len(picks)),
        "reached": _mean(label),
        "avg_gross_pct": _mean(result),
        "avg_net_pct": _mean(result - picks["spread_pct"]),
        "miss_avg_pct": _mean(result[label == 0]),
        "reached_older": _mean(label[~newer]),
        "reached_newer": _mean(label[newer]),
        "avg_mid_pct": _mean(picks["mid"]),
        "reached_mid": _mean((picks["high_pct"] >= picks["mid"]).astype(float)),
    }


def yearly(
    rows: pd.DataFrame, sessions: Sequence[date], first_year: int
) -> Iterator[tuple[int, np.ndarray, np.ndarray]]:
    """Each year Y from `first_year` with rows to score: Y, which rows to train on (True: their E is before Y's first
    session) and the positions of Y's rows. A year with nothing before it is left out."""
    years = np.fromiter((d.year for d in sessions), dtype=np.int32, count=len(sessions))
    session = rows["session"].to_numpy()
    row_year = years[session]
    for y in range(first_year, (int(row_year.max()) if len(rows) else first_year - 1) + 1):
        test = np.flatnonzero(row_year == y)
        earlier = session + 1 < int(np.searchsorted(years, y))
        if len(test) and earlier.any():
            yield y, earlier, test


def walk_forward_chance(rows: pd.DataFrame, sessions: Sequence[date], rounds: int = ROUNDS,
                        first_year: int = FIRST_TEST_YEAR) -> np.ndarray:
    """Each row's chance from a model of the years before its own; NaN before `first_year`."""
    x, out = rows[FEATURES].to_numpy(np.float32), np.full(len(rows), np.nan)
    for _, earlier, test in yearly(rows, sessions, first_year):
        out[test] = train(rows[earlier], rounds).predict(x[test])
    return out


def walk_forward(rows: pd.DataFrame, sessions: Sequence[date], rounds: int = ROUNDS,
                 first_year: int = FIRST_TEST_YEAR) -> dict:
    """Each year Y from `first_year`: train on rows whose E is before Y's first session, score Y's days.

    Per day the scored rows rank by chance (ties: symbol A-Z); the top k of every test day are pooled.
    """
    cutoff = cutoff_of(sessions)
    first_newer = bisect_left(list(sessions), cutoff)
    x = rows[FEATURES].to_numpy(np.float32)
    keep = ["symbol", "session", "label", "result_pct", "high_pct", "spread_pct"]
    scored = []
    for _, earlier, test in yearly(rows, sessions, first_year):
        train_rows = rows[earlier]
        chance = train(train_rows, rounds).predict(x[test])
        mid = likely_high(train_high(train_rows, rounds).predict(x[test]))
        del train_rows
        scored.append(rows.iloc[test][keep].assign(score=chance, mid=mid))
    sc = pd.concat(scored, ignore_index=True) if scored else pd.DataFrame(columns=[*keep, "score", "mid"])
    sc = sc.sort_values(["session", "score", "symbol"], ascending=[True, False, True], kind="stable")
    rank = sc.groupby("session").cumcount().to_numpy()
    return {
        "from": sessions[int(sc["session"].min())].isoformat() if len(sc) else None,
        "to": sessions[int(sc["session"].max())].isoformat() if len(sc) else None,
        "cutoff": cutoff.isoformat(),
        "top": {str(k): _record(sc[rank < k], first_newer) for k in TOPS},
    }
