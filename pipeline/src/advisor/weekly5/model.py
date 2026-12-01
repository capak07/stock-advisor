"""The weekly top 5's plan walk, training rows, its two LightGBM models and the walk-forward test.

Every rule is the research's (`.cache/diag/calm_study.py`, version "D rank by up - drop risk, -5% stop", top 5).
A row is a stock on a decision day D (the last session of its week) in the universe, whose next `HOLD` bars are the
next `HOLD` market sessions with no suspected unrecorded split (`rule.split_days`) and an open on E (the first of
them, the entry). Its labels: `up`, the target (`TARGET` x the entry) reached in the hold, as the research's walk
without a stop; `drop`, a low at or under `DROP` x the entry. Its result: the walk with the -5% stop (`walk`), the
one rule the live stage settles by. Training and the walk-forward pass the unrounded stop and target, as the
research did; the live stage rounds them to the cent with `plan_prices`. The spread is `features.spreads` at D.
The score is P(UP) - P(DROP); each week's top `TOP` by score (ties: symbol A-Z) are the picks.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal
from typing import Literal

import lightgbm as lgb
import numpy as np
import pandas as pd

from advisor.plus5.model import PARAMS
from advisor.runners.backtest import PRICES, _later_splits
from advisor.runners.rule import Series, split_days
from advisor.weekly5.features import FEATURES, MIN_BARS, MIN_PRICE, features, in_universe, spreads

HOLD = 5  # bars, E counted as the 1st: sold at the 5th session's close if neither the target nor the stop filled
TARGET = 1.10  # x the entry
STOP = 0.95
DROP = 0.93  # the drop label: a low at or under this multiple of the entry in the hold
TOP = 5
ROUNDS = 300
FIRST_TEST_YEAR = 2021
CUT = date(2024, 1, 1)  # the walk-forward's older (D before) and newer (D on or after) halves
CENT = Decimal("0.01")

COLUMNS = ["symbol", "day", "exit_day", *FEATURES, "up", "drop", "hit", "stopped", "result_pct", "spread_pct"]
LABELS = ["up", "drop", "hit", "stopped"]


@dataclass(frozen=True)
class Exit:
    index: int  # the bar it filled on, 0 = E
    price: float
    status: Literal["target", "stop", "closed"]


def walk(o, h, lo, c, stop: float, target: float, hold: int = HOLD) -> Exit | None:
    """The plan from bar 0 (E, bought at its open) through bar hold-1.

    An open at or under the stop fills at that open, a low at or under it at the stop; an open at or over the
    target fills at that open, a high at or over it at the target; a bar touching both is the stop. With no fill
    the plan sells at bar hold-1's close; with fewer bars than `hold` and no fill yet it is still open (None).
    """
    for j in range(min(len(o), hold)):
        if j > 0 and o[j] <= stop:
            return Exit(j, float(o[j]), "stop")
        if lo[j] <= stop:
            return Exit(j, float(stop), "stop")
        if j > 0 and o[j] >= target:
            return Exit(j, float(o[j]), "target")
        if h[j] >= target:
            return Exit(j, float(target), "target")
    if len(o) >= hold:
        return Exit(hold - 1, float(c[hold - 1]), "closed")
    return None


def plan_prices(entry: float) -> tuple[float, float]:
    """(stop, target) in cents: the stop `STOP` x entry floored, the target `TARGET` x entry rounded half up."""
    e = Decimal(str(entry))
    stop = (e * Decimal(str(STOP))).quantize(CENT, rounding=ROUND_FLOOR)
    target = (e * Decimal(str(TARGET))).quantize(CENT, rounding=ROUND_HALF_UP)
    return float(stop), float(target)


def _reached(o: np.ndarray, h: np.ndarray, target: float) -> bool:
    """The research's walk without a stop: a high at or over the target, or a later bar opening there."""
    return bool((h >= target).any() or (o[1:] >= target).any())


def load_series(prices: pd.DataFrame, events: pd.DataFrame) -> dict[str, Series]:
    """Each symbol's adjusted bars, with the price it traded at rebuilt from its later splits.

    As `runners.backtest.load_series`: a row missing a price or its volume is dropped, prices are rounded to 6
    decimals. Only symbols with at least MIN_BARS + HOLD + 1 bars that ever traded at MIN_PRICE or more are kept.
    """
    prices = prices.dropna(subset=PRICES)
    prices = prices.assign(**{c: prices[c].astype(float).round(6) for c in ("open", "high", "low", "close")})
    prices = prices.assign(stamp=pd.to_datetime(prices["day"])).sort_values(["symbol", "stamp"], kind="stable")
    splits = events[events["split"] > 0]  # dividend rows carry a zero ratio
    splits = splits.assign(stamp=pd.to_datetime(splits["day"])).sort_values("stamp", kind="stable")
    later = {symbol: _later_splits(frame) for symbol, frame in splits.groupby("symbol", sort=False)}

    out = {}
    for symbol, frame in prices.groupby("symbol", sort=True):
        if len(frame) < MIN_BARS + HOLD + 1:
            continue
        close = frame["close"].to_numpy(dtype=float)
        raw_close = close.copy()
        if symbol in later:
            days, factor = later[symbol]
            raw_close *= factor[np.searchsorted(days, frame["stamp"].to_numpy("datetime64[D]"), side="right")]
        if not (raw_close >= MIN_PRICE).any():
            continue
        out[str(symbol)] = Series(
            days=tuple(frame["stamp"].dt.date), open=frame["open"].to_numpy(dtype=float),
            high=frame["high"].to_numpy(dtype=float), low=frame["low"].to_numpy(dtype=float), close=close,
            volume=frame["volume"].to_numpy(dtype=float), raw_close=raw_close,
        )
    return out


def decision_days(sessions: Sequence[date]) -> set[date]:
    """The last session of each ISO year-week."""
    last: dict[tuple[int, int], date] = {}
    for d in sessions:
        iso = d.isocalendar()
        key = (iso[0], iso[1])
        if key not in last or d > last[key]:
            last[key] = d
    return set(last.values())


def _empty() -> pd.DataFrame:
    cols = {name: pd.Series(dtype=np.float32) for name in FEATURES}
    cols.update({"symbol": pd.Series(dtype=object), "day": pd.Series(dtype=object),
                 "exit_day": pd.Series(dtype=object), "result_pct": pd.Series(dtype=float),
                 "spread_pct": pd.Series(dtype=float)})
    cols.update({name: pd.Series(dtype=np.int8) for name in LABELS})
    return pd.DataFrame(cols)[COLUMNS]


def training_rows(series: Mapping[str, Series], sessions: Sequence[date]) -> pd.DataFrame:
    """One row per stock and decision day D with a full, clean hold; `exit_day` is the hold's last session."""
    pos = {d: k for k, d in enumerate(sessions)}
    weekly = np.array(sorted(decision_days(sessions)), dtype="datetime64[D]")
    parts = []
    for symbol, s in series.items():
        n = len(s.days)
        if n <= HOLD:
            continue
        at = np.flatnonzero(np.isin(np.array(s.days, dtype="datetime64[D]"), weekly) & in_universe(s))
        at = at[at + HOLD < n]
        if not len(at):
            continue
        o, h, lo, c = (np.asarray(x, dtype=float) for x in (s.open, s.high, s.low, s.close))
        suspect = split_days(s)
        take, meta = [], []
        for i in at:
            k, last = pos[s.days[i]], i + HOLD
            if k + HOLD >= len(sessions) or s.days[i + 1] != sessions[k + 1] or s.days[last] != sessions[k + HOLD]:
                continue  # a session missing from the hold
            if suspect[i + 1:last + 1].any() or not o[i + 1] > 0:
                continue
            hold = slice(i + 1, last + 1)
            entry = o[i + 1]
            ex = walk(o[hold], h[hold], lo[hold], c[hold], stop=entry * STOP, target=entry * TARGET)
            meta.append((s.days[last], _reached(o[hold], h[hold], entry * TARGET),
                         lo[hold].min() <= entry * DROP, ex.status == "target", ex.status == "stop",
                         (ex.price / entry - 1) * 100))
            take.append(i)
        if not take:
            continue
        idx = np.asarray(take)
        exit_day, up, drop, hit, stopped, result = zip(*meta, strict=True)
        f = features(s)
        part = {"symbol": np.full(len(idx), symbol, dtype=object),
                "day": np.asarray(s.days, dtype=object)[idx], "exit_day": np.asarray(exit_day, dtype=object)}
        part.update({name: f[name][idx] for name in FEATURES})
        part.update({"up": np.asarray(up, dtype=np.int8), "drop": np.asarray(drop, dtype=np.int8),
                     "hit": np.asarray(hit, dtype=np.int8), "stopped": np.asarray(stopped, dtype=np.int8),
                     "result_pct": np.asarray(result, dtype=float), "spread_pct": spreads(s)[idx]})
        parts.append(pd.DataFrame(part))
    if not parts:
        return _empty()
    return pd.concat(parts, ignore_index=True)[COLUMNS]


def train(rows: pd.DataFrame, label: str, rounds: int = ROUNDS) -> lgb.Booster:
    """A binary model of `label` ("up" or "drop") with the +5% model's settings."""
    data = lgb.Dataset(rows[FEATURES].to_numpy(np.float32), label=rows[label].to_numpy(), feature_name=FEATURES)
    return lgb.train(PARAMS, data, num_boost_round=rounds)


def _mean(x: pd.Series) -> float | None:
    return float(x.mean()) if len(x) else None


def _record(picks: pd.DataFrame) -> dict:
    """The pooled record of some picks; a mean over no picks is None."""
    hit = picks["hit"]
    result = picks["result_pct"].astype(float)
    net = result - picks["spread_pct"].astype(float)
    return {
        "picks": int(len(picks)),
        "reached": _mean(hit),
        "stopped": _mean(picks["stopped"]),
        "avg_gross_pct": _mean(result),
        "avg_net_pct": _mean(net),
        "miss_net_pct": _mean(net[(hit == 0).to_numpy()]),
        "worst_net_pct": float(net.min()) if len(net) else None,
    }


def walk_forward(rows: pd.DataFrame, rounds: int = ROUNDS, first_year: int = FIRST_TEST_YEAR) -> dict:
    """Each year Y from `first_year`: train UP and DROP on rows whose hold ended before Y's 1 January, score Y's D.

    Per D the scored rows rank by P(UP) - P(DROP) (ties: symbol A-Z); the top `TOP` of every week are pooled, and
    split into the older (D before `CUT`) and newer halves.
    """
    x = rows[FEATURES].to_numpy(np.float32)
    year = np.fromiter((d.year for d in rows["day"]), dtype=np.int32, count=len(rows))
    exit_day = np.array(list(rows["exit_day"]), dtype="datetime64[D]")
    keep = ["symbol", "day", "hit", "stopped", "result_pct", "spread_pct"]
    scored = []
    last_year = int(year.max()) if len(rows) else first_year - 1
    for y in range(first_year, last_year + 1):
        test = np.flatnonzero(year == y)
        finished = exit_day < np.datetime64(date(y, 1, 1), "D")
        if not len(test) or not finished.any():
            continue
        train_rows = rows[finished]
        p_up = train(train_rows, "up", rounds).predict(x[test])
        p_drop = train(train_rows, "drop", rounds).predict(x[test])
        del train_rows
        scored.append(rows.iloc[test][keep].assign(score=np.asarray(p_up) - np.asarray(p_drop)))
    sc = pd.concat(scored, ignore_index=True) if scored else pd.DataFrame(columns=[*keep, "score"])
    sc = sc.sort_values(["day", "score", "symbol"], ascending=[True, False, True], kind="stable")
    picks = sc[(sc.groupby("day").cumcount() < TOP).to_numpy()]
    older = np.fromiter((d < CUT for d in picks["day"]), dtype=bool, count=len(picks))
    return {
        "from": picks["day"].min().isoformat() if len(picks) else None,
        "to": picks["day"].max().isoformat() if len(picks) else None,
        "cut": CUT.isoformat(),
        "all": _record(picks),
        "older": _record(picks[older]),
        "newer": _record(picks[~older]),
    }
