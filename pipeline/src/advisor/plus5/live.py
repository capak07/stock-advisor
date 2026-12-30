"""The +5% Chance stage of the pre-open run: store today's pool of 30, ranked by the pre-market move, and
settle earlier days' lists.

Display only: nothing here places an order or feeds the model, Picks, Invest or the holdings advice.
"""

import math
import time
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta

import httpx
import lightgbm as lgb
import numpy as np
import psycopg

from advisor.models import ET, DailyBar, SymbolInfo
from advisor.plus5.features import FEATURES, HIT_PCT, TARGET, features, in_universe, spreads
from advisor.plus5.model import likely_high
from advisor.plus5.news import NO_CONTACT
from advisor.plus5.news import TOP as NEWS_TOP
from advisor.plus5.news import readings as news_readings
from advisor.plus5.order_inputs import pool_inputs
from advisor.plus5.short import readings
from advisor.plus5.volume import NO_KEYS
from advisor.plus5.volume import readings as volume_readings
from advisor.premarket import Premarket, quotes_for
from advisor.runners.live import Splits
from advisor.runners.rule import Series, series_of
from advisor.schedule import market_close_et, previous_sessions, sessions_between
from advisor.store import repo

POOL = 30  # the first this many by chance (after the split check) are stored; the page shows the top 10
CHECKED = 40  # the top this many by chance are checked for a split after D, so a full pool is always checked
MIN_PRICED = 0.80  # the share of the universe with a bar on D below which nothing is listed (a partial fetch)
MIN_ANSWERED = 0.80  # the share of the pool `priced` or `no_trades` below which the model's order is kept
KEPT = timedelta(days=730)
INPUTS_KEPT = timedelta(days=30)  # the 9:25 order's stored inputs: read once, kept a month to look back at
GIVE_UP = 5  # US sessions after a pick's day with still no bar on it before it is `no_price` (as Runners)
SHORT_BUDGET_S = 60  # seconds the stage waits for FINRA's short volume, Alpaca's pre-market volume and SEC's news
#   (together)

Scorer = Callable[[np.ndarray], np.ndarray]
Clock = Callable[[], datetime]


def _utc_now() -> datetime:
    return datetime.now(UTC)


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


def settle_picks(
    conn: psycopg.Connection, series: Mapping[str, Series], through: date
) -> tuple[list[tuple[int, dict]], dict[str, int]]:
    """The grades of every open pick dated `through` or earlier, from `series` (bars on or before `through`): each
    graded pick's fields by id, and how many are `settled` and `no_price`. Reads only; the caller writes. A pick
    `_settled` leaves open (its stock missing from `series`) is tried again by a later run."""
    due = [row for row in repo.unsettled_plus5_picks(conn) if row["day"] <= through]
    sessions = sessions_between(min(row["day"] for row in due), through) if due else []
    updates: list[tuple[int, dict]] = []
    counts = {"settled": 0, "no_price": 0}
    for row in due:
        gave_up = bisect_right(sessions, row["day"]) + GIVE_UP - 1 < len(sessions)  # the 5th session after is <= it
        fields = _settled(row, series.get(row["symbol"]), gave_up)
        if not fields:
            continue
        updates.append((row["id"], fields))
        counts["no_price" if fields["status"] == "no_price" else "settled"] += 1
    return updates, counts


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


def _ranked(rows: list[dict], x: np.ndarray, scorer: Scorer, high_scorer: Scorer) -> list[dict]:
    """Every row with its chance and likely high, by chance (ties: symbol A-Z)."""
    if not rows:
        return []
    chance = np.asarray(scorer(x), dtype=float)
    high = likely_high(high_scorer(x))
    scored = [{**row, "chance": float(c), "high_mid_pct": float(h)} for row, c, h in zip(rows, chance, high, strict=True)]
    scored.sort(key=lambda row: (-row["chance"], row["symbol"]))
    return scored


def _without_splits(
    scored: list[dict], d: date, splits: Splits | None
) -> tuple[list[dict], Mapping[str, Sequence[tuple[date, float]]], str | None]:
    """`scored` less the stocks among its top CHECKED with a split dated after D, the split events of those checked,
    and the split fetch's error.

    Such a split may already be applied to D's close by the data source (a $0.10 stock after a 1-for-25 split
    reads $2.50), which training never sees. With no `splits`, or a failed fetch, nothing is dropped.
    """
    if splits is None or not scored:
        return scored, {}, None
    try:
        recorded = splits([row["symbol"] for row in scored[:CHECKED]])
    except Exception as exc:  # noqa: BLE001 - Yahoo throttling must not lose the day's list
        return scored, {}, f"{type(exc).__name__}: {exc}"[:200]
    split = {symbol for symbol, events in recorded.items() if any(day > d for day, _ in events)}
    return [row for row in scored if row["symbol"] not in split], recorded, None


def _with_order_inputs(
    pool: list[dict], rows: Sequence[Mapping], x: np.ndarray, names: Sequence[str], series: Mapping[str, Series],
    d: date, today: date, splits: Mapping[str, Sequence[tuple[date, float]]],
) -> tuple[list[dict], str | None]:
    """The pool's rows with `order_inputs`, the daily inputs the 9:25 order reads, and the error that left them out:
    the list never waits on them. `rows` and `x` are D's candidates, `series` the universe's bars."""
    try:
        got = pool_inputs(series, [row["symbol"] for row in rows], x, names, [row["symbol"] for row in pool], d, today,
                          splits)
    except Exception as exc:  # noqa: BLE001 - the 9:25 order goes without, and the page keeps the pre-market order
        return pool, f"{type(exc).__name__}: {exc}"[:200]
    return [{**row, "order_inputs": got[row["symbol"]]} for row in pool], None


def _ordered(pool: list[dict], premarket: Premarket | None) -> tuple[list[dict], dict]:
    """The pool's rows with `model_rank` (their order by chance) and `rank` (the order shown), and the
    summary's pre-market keys.

    `rank` follows the pre-market move, highest first; `no_trades` and `failed` count as 0, as the 58-morning
    study tested, and ties keep the model's order. When fewer than MIN_ANSWERED of the pool came back `priced`
    or `no_trades` (or the fetcher raised), the morning's moves are too thin to rank by, so `rank` is
    `model_rank` and `premarket_error` says why; each row still keeps what came back, so the page can tell
    that morning from its rows. With no fetcher, `rank` is `model_rank` and the pre-market fields stay null.
    """
    rows = [{**row, "model_rank": k} for k, row in enumerate(pool, start=1)]
    if premarket is None or not rows:
        return [{**row, "rank": row["model_rank"]} for row in rows], {}
    closes = {row["symbol"]: row["prev_close"] for row in rows}  # D's close, from this run's bars
    quotes, error = quotes_for(premarket, [row["symbol"] for row in rows], closes)
    tally = {status: sum(q.status == status for q in quotes) for status in ("priced", "no_trades", "failed")}
    answered = tally["priced"] + tally["no_trades"]
    if error is None and answered < MIN_ANSWERED * len(rows):
        error = f"only {answered} of {len(rows)} answered"
    rows = [{**row, "premarket_status": q.status, "premarket_price": q.price, "premarket_move": q.move,
             "premarket_at": q.at} for row, q in zip(rows, quotes, strict=True)]
    if error is None:
        rows.sort(key=lambda row: (-_move(row["premarket_move"]), row["model_rank"]))
    summary: dict = {"premarket": tally}
    if error is not None:
        summary["premarket_error"] = error
    return [{**row, "rank": rank} for rank, row in enumerate(rows, start=1)], summary


def _move(move: float | None) -> float:
    """A stock's move for ranking: none (no trades, a failed fetch, no previous close) or not a number is 0."""
    return move if move is not None and math.isfinite(move) else 0.0


def _waited(future: Future, deadline: float, late: str) -> tuple[dict, str | None]:
    """The reading's (fields, error) if it answers by `deadline` (time.monotonic()), else ({}, `late`); a reading
    that raised gives ({}, the exception named, cut to 200 characters)."""
    try:
        return future.result(timeout=max(0.0, deadline - time.monotonic()))
    except TimeoutError:
        return {}, late
    except Exception as exc:  # noqa: BLE001 - neither reading may fail the stage
        return {}, f"{type(exc).__name__}: {exc}"[:200]


def _with_readings(
    rows: list[dict], d: date, today: date, clock: Clock, short_client: httpx.Client | None,
    volume_client: httpx.Client | None, news_client: httpx.Client | None = None,
) -> tuple[list[dict], dict[str, str]]:
    """The rows with each stock's FINRA `short_ratio` and `short_dev` for D, its Alpaca `pm_dollars`, `vol_ratio`
    and `pm_range` for the list day, and, for the model's top NEWS_TOP (3), its SEC `sec_news` (an 8-K or 6-K in
    the 72 hours before the reading), and the summary's keys for them.

    The three readings (one `readings` call each) start together and share one deadline, SHORT_BUDGET_S after the
    start; a reading not back by then gives every row none for its fields and is left to finish on its own. The
    Alpaca and SEC readings take their time from `clock` as they start, not the run's start, so a run begun at 8:15
    still counts the bars Alpaca serves and the filings SEC accepted by then. A stock a reading did not return gets
    none for its fields, and so does every stock below the model's top 3 for `sec_news`. FINRA's error is
    `short_error`, its own whenever it gave one, even when some rows still got values; Alpaca's is `volume_error`,
    or `volume_skipped` for the no-keys answer; SEC's is `news_error`, or `news_skipped` without SEC_USER_AGENT;
    each cut to 200 characters. A reading that raised is named the same way. No rows: nothing is fetched.
    """
    if not rows:
        return rows, {}
    symbols = sorted({row["symbol"] for row in rows})
    top = sorted({row["symbol"] for row in rows if row["model_rank"] <= NEWS_TOP})
    pool = ThreadPoolExecutor(max_workers=3)
    try:
        deadline = time.monotonic() + SHORT_BUDGET_S
        now = clock()
        short_future = pool.submit(readings, d, set(symbols), short_client)
        volume_future = pool.submit(volume_readings, d, today, symbols, now, volume_client)
        news_future = pool.submit(news_readings, top, now, news_client)
        short_fields, short_error = _waited(short_future, deadline, f"short volume timed out after {SHORT_BUDGET_S}s")
        volume_fields, volume_error = _waited(
            volume_future, deadline, f"pre-market volume timed out after {SHORT_BUDGET_S}s")
        news_fields, news_error = _waited(news_future, deadline, f"SEC news timed out after {SHORT_BUDGET_S}s")
    finally:
        pool.shutdown(wait=False)
    out = []
    for row in rows:
        ratio, dev = short_fields.get(row["symbol"], (None, None))
        pm_dollars, vol_ratio, pm_range = volume_fields.get(row["symbol"], (None, None, None))
        out.append({**row, "short_ratio": ratio, "short_dev": dev, "pm_dollars": pm_dollars, "vol_ratio": vol_ratio,
                    "pm_range": pm_range, "sec_news": news_fields.get(row["symbol"])})
    summary: dict[str, str] = {}
    if short_error is not None:
        summary["short_error"] = short_error[:200]
    if volume_error == NO_KEYS:
        summary["volume_skipped"] = volume_error
    elif volume_error is not None:
        summary["volume_error"] = volume_error[:200]
    if news_error == NO_CONTACT:
        summary["news_skipped"] = news_error
    elif news_error is not None:
        summary["news_error"] = news_error[:200]
    return out, summary


def plus5_stage(
    conn: psycopg.Connection,
    bars: Mapping[str, Sequence[DailyBar]],
    universe: Sequence[SymbolInfo],
    now_utc: datetime,
    *,
    scorer: Scorer | None = None,
    high_scorer: Scorer | None = None,
    splits: Splits | None = None,
    premarket: Premarket | None = None,
    short_client: httpx.Client | None = None,
    volume_client: httpx.Client | None = None,
    news_client: httpx.Client | None = None,
    clock: Clock | None = None,
) -> dict[str, int | str | dict[str, int]]:
    """Settle every earlier list from its day's bar, then store today's pool of POOL by the newest model,
    ranked by the pre-market move.

    D is the last US session before the run's New York date; no bar after D is read. Nothing is listed on a
    day that is not a US session or that already has a list. Without a stored model (and no `scorer`) the
    listing is skipped; settling still runs. With fewer than MIN_PRICED of the universe priced for D (a
    throttled fetch) nothing is listed and the summary says so under `skipped`, so a later run that morning
    lists. The top CHECKED by chance are checked for a split after D (`splits`, fetched once, before any
    write); a failed check lists as is and is named under `splits_error`. The pool is the first POOL left, each
    with the daily inputs the 9:25 order reads (`order_inputs`; a failure leaves them out, named under
    `order_inputs_error`), ranked by `_ordered` from one `premarket` fetch, also before any write. Each pool row
    then gets its FINRA short-volume reading for D and its Alpaca pre-market volume and range for today, and the
    model's top 3 their SEC
    news, read at `clock()` (the real UTC time by default) when the readings start, not at `now_utc`, which sets
    only today and D (`_with_readings`, through `short_client`, `volume_client` and `news_client` or clients of
    their own, side by side within one SHORT_BUDGET_S, also before any write); a failed, raising or timed-out
    reading lists as is and is named under `short_error`, `volume_error` or `news_error`, a run without the Alpaca
    keys under `volume_skipped` and one without SEC_USER_AGENT under `news_skipped`. A pool row the store
    turned away (its day and symbol, rank or model rank taken) is named under `store_error`. Every write
    happens in one transaction.
    """
    today = now_utc.astimezone(ET).date()
    d = previous_sessions(today - timedelta(days=1), 1)[0]
    series = _upto(bars, d)
    counts: dict[str, int | str | dict[str, int]] = {"scored": 0, "listed": 0, "settled": 0, "no_price": 0}
    model = repo.latest_plus5_model(conn)
    skipped = model is None and scorer is None
    listing: list[dict] = []
    if not skipped and market_close_et(today) is not None and not repo.plus5_listed(conn, today):
        symbols = {info.symbol for info in universe}  # a symbol listed twice counts once
        priced = sum(1 for symbol in symbols if symbol in series and series[symbol].days[-1] == d)
        counts.update(priced=priced, universe=len(symbols))
        if priced < MIN_PRICED * len(symbols):
            counts["skipped"] = f"only {priced} of {len(symbols)} stocks priced for {d.isoformat()}"
        else:
            names = FEATURES if model is None else model["settings"]["features"]
            rows, x = _candidates(series, universe, d, names)
            chance, high = _scorers(model, scorer, high_scorer)
            counts["scored"] = len(rows)
            kept, recorded, error = _without_splits(_ranked(rows, x, chance, high), d, splits)
            if error is not None:
                counts["splits_error"] = error
            pool, error = _with_order_inputs(
                kept[:POOL], rows, x, names, {s: series[s] for s in symbols if s in series}, d, today, recorded)
            if error is not None:
                counts["order_inputs_error"] = error
            ordered, summary = _ordered(pool, premarket)
            counts.update(summary)
            listing, read = _with_readings(
                [{"day": today, **row} for row in ordered], d, today, clock or _utc_now, short_client, volume_client,
                news_client)
            counts.update(read)
    with conn.transaction():
        updates, settled = settle_picks(conn, series, d)  # today's list has no bar yet
        for row_id, fields in updates:
            repo.update_plus5_pick(conn, row_id, **fields)
        counts.update(settled)
        stored = repo.insert_plus5_picks(conn, listing)
        if stored < len(listing):  # another run's rows got there first; the list is not what this run ranked
            counts["store_error"] = f"stored {stored} of {len(listing)} rows"
        counts["listed"] = stored
        repo.prune_plus5_picks(conn, today - KEPT)
        repo.clear_plus5_order_inputs(conn, today - INPUTS_KEPT)
    return {"skipped": "no model yet"} if skipped else counts
