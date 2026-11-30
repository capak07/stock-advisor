"""The +5% Chance stage of the pre-open run: store today's top 10 and settle earlier days' lists.

Display only: nothing here places an order or feeds the model, Picks, Invest or the holdings advice.
"""

from bisect import bisect_left, bisect_right
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime, timedelta

import lightgbm as lgb
import numpy as np
import psycopg

from advisor.models import ET, DailyBar, SymbolInfo
from advisor.plus5.features import FEATURES, TARGET, features, in_universe, spreads
from advisor.plus5.model import likely_high
from advisor.runners.rule import Series, series_of
from advisor.schedule import market_close_et, previous_sessions, sessions_between
from advisor.store import repo

TOP_N = 10
KEPT = timedelta(days=730)
HIT_PCT = 5.0  # a hit's result: sold at +5%, stated exactly rather than as (TARGET - 1) * 100
GIVE_UP = 5  # US sessions after a pick's day with still no bar on it before it is `no_price` (as Runners)

Scorer = Callable[[np.ndarray], np.ndarray]


def _upto(bars: Mapping[str, Sequence[DailyBar]], day: date) -> dict[str, Series]:
    """Each symbol's bars dated on or before `day`; a later bar would be look-ahead."""
    kept = {symbol: [b for b in history if b.day <= day] for symbol, history in bars.items()}
    return {symbol: series_of(history) for symbol, history in kept.items() if history}


def _settled(row: Mapping, s: Series | None, gave_up: bool) -> dict:
    """The fields that grade one pick from its stock's bar on the pick's day E; {} leaves it open.

    No bar on E is `no_price` once the stock has a bar after E or `gave_up` (GIVE_UP sessions have passed
    since E); before that a stock missing from this run's prices waits for the next run.
    """
    i = bisect_left(s.days, row["day"]) if s is not None else 0
    if s is None or i == len(s.days) or s.days[i] != row["day"]:
        later = s is not None and i < len(s.days)  # a bar after E: E's bar will never come
        return {"status": "no_price"} if later or gave_up else {}
    o, h, c = float(s.open[i]), float(s.high[i]), float(s.close[i])
    if not (np.isfinite([o, h, c]).all() and o > 0):  # a bar without a usable open cannot be graded
        return {"status": "no_price"}
    hit = h >= TARGET * o
    return {"open": o, "high": h, "close": c, "status": "hit" if hit else "miss",
            "result_pct": HIT_PCT if hit else (c / o - 1) * 100}


def _scorers(model: Mapping | None, scorer: Scorer | None, high_scorer: Scorer | None) -> tuple[Scorer, Scorer]:
    """The chance and likely-high scorers: the given ones, else the stored models'; a given chance scorer
    without a high scorer gets a likely high of 0."""
    if scorer is None:
        scorer = lgb.Booster(model_str=model["model"]).predict
        if high_scorer is None:
            high_scorer = lgb.Booster(model_str=model["high_model"]).predict
    if high_scorer is None:
        high_scorer = lambda x: np.zeros(len(x))  # noqa: E731
    return scorer, high_scorer


def _candidates(
    series: Mapping[str, Series], universe: Sequence[SymbolInfo], d: date, names: Sequence[str]
) -> tuple[list[dict], np.ndarray]:
    """The universe stocks whose last bar is D and that are in the price and dollar-volume band on D:
    their rows (without the scores) and their features on D in `names` order."""
    rows, x = [], []
    for info in {info.symbol: info for info in universe}.values():  # a symbol listed twice is scored once
        s = series.get(info.symbol)
        if s is None or s.days[-1] != d or not in_universe(s)[-1]:
            continue
        f = features(s)
        x.append([f[name][-1] for name in names])
        close = float(s.close[-1])
        prev = float(s.close[-2]) if len(s.days) > 1 else 0.0
        rows.append({"symbol": info.symbol, "name": info.name, "prev_close": close,
                     "prev_change": close / prev - 1 if prev > 0 else None,
                     "spread_pct": float(spreads(s)[-1])})
    return rows, np.asarray(x, dtype=np.float32).reshape(len(rows), len(names))


def _listed(rows: list[dict], x: np.ndarray, today: date, scorer: Scorer, high_scorer: Scorer) -> list[dict]:
    """The top TOP_N rows by chance (ties: symbol A-Z), ranked, for `today`."""
    if not rows:
        return []
    chance = np.asarray(scorer(x), dtype=float)
    high = likely_high(high_scorer(x))
    scored = [{**row, "chance": float(c), "high_mid_pct": float(h)} for row, c, h in zip(rows, chance, high, strict=True)]
    scored.sort(key=lambda row: (-row["chance"], row["symbol"]))
    return [{"day": today, "rank": rank, **row} for rank, row in enumerate(scored[:TOP_N], start=1)]


def plus5_stage(
    conn: psycopg.Connection,
    bars: Mapping[str, Sequence[DailyBar]],
    universe: Sequence[SymbolInfo],
    now_utc: datetime,
    *,
    scorer: Scorer | None = None,
    high_scorer: Scorer | None = None,
) -> dict[str, int | str]:
    """Settle every earlier list from its day's bar, then store today's top TOP_N by the newest model.

    D is the last US session before the run's New York date; no bar after D is read. Nothing is listed on a
    day that is not a US session or that already has a list. Without a stored model (and no `scorer`) the
    listing is skipped; settling still runs. Every write happens in one transaction.
    """
    today = now_utc.astimezone(ET).date()
    d = previous_sessions(today - timedelta(days=1), 1)[0]
    series = _upto(bars, d)
    counts: dict[str, int | str] = {"scored": 0, "listed": 0, "settled": 0, "no_price": 0}
    with conn.transaction():
        due = [row for row in repo.unsettled_plus5_picks(conn) if row["day"] <= d]  # today's list has no bar yet
        sessions = sessions_between(min(row["day"] for row in due), d) if due else []
        for row in due:
            gave_up = bisect_right(sessions, row["day"]) + GIVE_UP - 1 < len(sessions)  # the 5th session after is <= D
            fields = _settled(row, series.get(row["symbol"]), gave_up)
            if not fields:  # missing from this run's prices: tried again next run
                continue
            repo.update_plus5_pick(conn, row["id"], **fields)
            counts["no_price" if fields["status"] == "no_price" else "settled"] += 1
        model = repo.latest_plus5_model(conn)
        skipped = model is None and scorer is None
        if not skipped and market_close_et(today) is not None and not repo.plus5_listed(conn, today):
            names = FEATURES if model is None else model["settings"]["features"]
            rows, x = _candidates(series, universe, d, names)
            chance, high = _scorers(model, scorer, high_scorer)
            counts["scored"] = len(rows)
            counts["listed"] = repo.insert_plus5_picks(conn, _listed(rows, x, today, chance, high))
        repo.prune_plus5_picks(conn, today - KEPT)
    return {"skipped": "no model yet"} if skipped else counts
