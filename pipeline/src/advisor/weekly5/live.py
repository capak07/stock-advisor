"""The weekly top 5 stage of the pre-open run: on the week's first US session store that week's five, ranked by
the chance of +10% within the week less the risk of a 7% drop, and every morning follow the open picks through
their 5-session plan.

Display only: nothing here places an order or feeds the model, Picks, Invest or the holdings advice.
"""

from bisect import bisect_left, bisect_right
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timedelta

import lightgbm as lgb
import numpy as np
import psycopg

from advisor.models import ET, DailyBar, Market, SymbolInfo
from advisor.plus5.live import Scorer, _upto
from advisor.runners.live import Splits
from advisor.runners.rule import Series, split_days
from advisor.schedule import market_close_et, previous_sessions, sessions_after
from advisor.store import repo
from advisor.weekly5.features import FEATURES, features, in_universe, spreads
from advisor.weekly5.model import HOLD, TOP, plan_prices, walk

CHECKED = 15  # the top this many by score are checked for a split after D, so the five stored always are
MIN_PRICED = 0.80  # the share of the universe with a bar on D below which nothing is listed (a partial fetch)
KEPT = timedelta(days=730)
SPLIT_REASON = "split in the week"
NO_BAR_REASON = "no price on the first day"
NONE_QUALIFIED = "no stock qualified"
GIVE_UP = 5  # US sessions after hold_by that a followed pick waits for missing prices before closing
NO_PRICES_HELD = "no prices: closed at the last close"


def _listing_day(today: date, d: date) -> bool:
    """Today is a US session and the first of its ISO week (D, the session before, is in an earlier week)."""
    return market_close_et(today) is not None and d.isocalendar()[:2] < today.isocalendar()[:2]


def _scorers(model: Mapping | None, up: Scorer | None, drop: Scorer | None) -> tuple[Scorer, Scorer]:
    """The given scorers, else the stored model's."""
    if up is None:
        up = lgb.Booster(model_str=model["up_model"]).predict
    if drop is None:
        drop = lgb.Booster(model_str=model["drop_model"]).predict
    return up, drop


def _candidates(
    series: Mapping[str, Series], universe: Sequence[SymbolInfo], d: date, names: Sequence[str]
) -> tuple[list[dict], np.ndarray]:
    """The universe stocks whose last bar is D and that are in the universe on D: their rows (without the
    scores) and their features on D in `names` order."""
    rows, x = [], []
    for info in {info.symbol: info for info in universe}.values():  # a symbol listed twice is scored once
        s = series.get(info.symbol)
        if s is None or s.days[-1] != d or not in_universe(s)[-1]:
            continue
        f = features(s)
        x.append([f[name][-1] for name in names])
        rows.append({"symbol": info.symbol, "name": info.name, "prev_close": float(s.close[-1]),
                     "spread_pct": float(spreads(s)[-1])})
    return rows, np.asarray(x, dtype=np.float32).reshape(len(rows), len(names))


def _ranked(rows: list[dict], x: np.ndarray, up: Scorer, drop: Scorer) -> list[dict]:
    """Every row with its p_up and p_drop, by p_up - p_drop (ties: symbol A-Z)."""
    if not rows:
        return []
    p_up, p_drop = np.asarray(up(x), dtype=float), np.asarray(drop(x), dtype=float)
    scored = [{**row, "p_up": float(u), "p_drop": float(p)} for row, u, p in zip(rows, p_up, p_drop, strict=True)]
    scored.sort(key=lambda row: (-(row["p_up"] - row["p_drop"]), row["symbol"]))
    return scored


def _without_splits(scored: list[dict], d: date, splits: Splits | None) -> tuple[list[dict], str | None]:
    """`scored` less the stocks among its top CHECKED with a split dated after D, and the split fetch's error.

    Such a split may already be applied to D's close by the data source, which training never sees. With no
    `splits`, or a failed fetch, nothing is dropped.
    """
    if splits is None or not scored:
        return scored, None
    try:
        recorded = splits([row["symbol"] for row in scored[:CHECKED]])
    except Exception as exc:  # noqa: BLE001 - Yahoo throttling must not lose the week's list
        return scored, f"{type(exc).__name__}: {exc}"[:200]
    split = {symbol for symbol, events in recorded.items() if any(day > d for day, _ in events)}
    return [row for row in scored if row["symbol"] not in split], None


def _split_events(
    due: Sequence[Mapping], splits: Splits | None
) -> tuple[Mapping[str, list[tuple[date, float]]], str | None]:
    """The split source's events for the open picks due, fetched once, and its error; {} when not asked."""
    if splits is None or not due:
        return {}, None
    try:
        return splits(list(dict.fromkeys(row["symbol"] for row in due))), None
    except Exception as exc:  # noqa: BLE001 - a failed check settles on the bars alone
        return {}, f"{type(exc).__name__}: {exc}"[:200]


def _settled(
    row: Mapping, s: Series | None, events: Sequence[tuple[date, float]], d: date, today: date
) -> dict:
    """The fields that follow one open pick through its plan from its bars up to D; {} leaves it as it is.

    E is the pick's `week_of`, bought at E's open; the hold ends at the HOLD-th session from E (`hold_by`), not
    on the calendar Friday. A split from E to today (recorded, or a split-suspect bar from E through the hold)
    makes the prices unusable: `no_price`. No bar on E is `no_price` once the stock has a later bar or the hold
    has passed; before that a stock missing from this run's prices waits for the next run.

    A pick already followed (an `entry` stored) never turns `no_price` for want of prices: missing from a run,
    or with bars that end before `hold_by`, it waits until D is GIVE_UP sessions past `hold_by`, then closes at
    its last close (NO_PRICES_HELD).
    """
    e = row["week_of"]
    hold_by = sessions_after(Market.US, e, HOLD - 1)
    gave_up = sessions_after(Market.US, hold_by, GIVE_UP) <= d
    i = bisect_left(s.days, e) if s is not None else 0
    j = bisect_right(s.days, hold_by) if s is not None else 0  # the bars from E dated on or before hold_by
    if any(e <= day <= today for day, _ in events) or (s is not None and split_days(s)[i:j].any()):
        return {"status": "no_price", "skip_reason": SPLIT_REASON}
    if s is None and row["entry"] is not None:  # followed, then missing from this run's prices
        if not gave_up:
            return {}
        entry, price = float(row["entry"]), float(row["last_close"])
        return {"status": "closed", "exit_day": row["last_day"], "exit_price": price,
                "result_pct": (price / entry - 1) * 100, "skip_reason": NO_PRICES_HELD}
    if s is None or i == len(s.days) or s.days[i] != e or not (np.isfinite(s.open[i]) and s.open[i] > 0):
        later = s is not None and i < len(s.days)  # a bar after E (or an unusable one on it): E's bar will not come
        return {"status": "no_price", "skip_reason": NO_BAR_REASON} if later or hold_by <= d else {}
    entry = float(s.open[i])
    stop, target = plan_prices(entry)
    ex = walk(s.open[i:j], s.high[i:j], s.low[i:j], s.close[i:j], stop=stop, target=target)
    # the hold is over and its last bar is in (or a later one is: the bars in between will not come)
    ended = hold_by <= d and (s.days[j - 1] == hold_by or j < len(s.days))
    reason = None
    if ex is not None:
        exit_at, price, status = i + ex.index, ex.price, ex.status
    elif ended or gave_up:  # out at the last close within the hold
        exit_at, price, status = j - 1, float(s.close[j - 1]), "closed"
        reason = None if ended else NO_PRICES_HELD
    else:
        return {"entry": entry, "stop": stop, "target": target, "last_day": s.days[j - 1],
                "last_close": float(s.close[j - 1])}
    return {"entry": entry, "stop": stop, "target": target, "last_day": s.days[exit_at],
            "last_close": float(s.close[exit_at]), "status": status, "exit_day": s.days[exit_at],
            "exit_price": price, "result_pct": (price / entry - 1) * 100, "skip_reason": reason}


def _listing(
    conn: psycopg.Connection, series: Mapping[str, Series], universe: Sequence[SymbolInfo], d: date, today: date,
    up_scorer: Scorer | None, drop_scorer: Scorer | None, splits: Splits | None,
) -> tuple[list[dict], dict[str, str]]:
    """The week's rows to store (ranks 1 to TOP), and the summary's `skipped` or `splits_error`."""
    model = repo.latest_weekly5_model(conn)
    if model is None and (up_scorer is None or drop_scorer is None):
        return [], {"skipped": "no model yet"}
    symbols = {info.symbol for info in universe}  # a symbol listed twice counts once
    priced = sum(1 for symbol in symbols if symbol in series and series[symbol].days[-1] == d)
    if priced < MIN_PRICED * len(symbols):
        return [], {"skipped": f"only {priced} of {len(symbols)} stocks priced for {d.isoformat()}"}
    names = FEATURES if model is None else model["settings"]["features"]
    rows, x = _candidates(series, universe, d, names)
    kept, error = _without_splits(_ranked(rows, x, *_scorers(model, up_scorer, drop_scorer)), d, splits)
    listing = [{"week_of": today, "rank": rank, **row} for rank, row in enumerate(kept[:TOP], start=1)]
    summary = {} if error is None else {"splits_error": error}
    if not listing:  # nothing in the universe on D (or every candidate split): the page says why
        summary["skipped"] = NONE_QUALIFIED
    return listing, summary


def weekly5_stage(
    conn: psycopg.Connection,
    bars: Mapping[str, Sequence[DailyBar]],
    universe: Sequence[SymbolInfo],
    now_utc: datetime,
    *,
    up_scorer: Scorer | None = None,
    drop_scorer: Scorer | None = None,
    splits: Splits | None = None,
) -> dict[str, int | str]:
    """On the week's first US session store the week's TOP by the newest models; every run, follow the open
    picks through their plan.

    D is the last US session before the run's New York date; no bar after D is read. The list is stored once a
    week, on the first US session of the ISO week (a holiday Monday moves it to Tuesday), under `week_of`, that
    day. Without a stored model (and no scorers) the listing is skipped; with fewer than MIN_PRICED of the
    universe priced for D (a throttled fetch) nothing is listed, so a later run that morning lists; either way
    `skipped` says why, as it does when no stock qualifies. The top CHECKED by score are checked for a split
    after D (`splits`, fetched once, before any write); a failed check lists as is and is named under
    `splits_error`. The open picks whose week began on or before D are followed from their own bars, after one
    `splits` fetch for their symbols (a failure is named the same way and they settle on the bars alone). A list row the store turned away is named under
    `store_error`. Every write happens in one transaction.
    """
    today = now_utc.astimezone(ET).date()
    d = previous_sessions(today - timedelta(days=1), 1)[0]
    series = _upto(bars, d)
    counts: dict[str, int | str] = {"listed": 0, "settled": 0, "no_price": 0, "open": 0}
    listing: list[dict] = []
    if _listing_day(today, d):
        counts["week_of"] = today.isoformat()
        if not repo.weekly5_listed(conn, today):
            listing, summary = _listing(conn, series, universe, d, today, up_scorer, drop_scorer, splits)
            counts.update(summary)
    due = [row for row in repo.unsettled_weekly5_picks(conn) if row["week_of"] <= d]  # this week's has no bar yet
    recorded, error = _split_events(due, splits)
    if error is not None:
        counts.setdefault("splits_error", error)
    with conn.transaction():
        for row in due:
            fields = _settled(row, series.get(row["symbol"]), recorded.get(row["symbol"], []), d, today)
            repo.update_weekly5_pick(conn, row["id"], **fields)
            status = fields.get("status", "open")
            if status == "no_price":
                counts["no_price"] += 1
            elif status != "open":
                counts["settled"] += 1
        stored = repo.insert_weekly5_picks(conn, listing)
        if stored < len(listing):  # another run's rows got there first; the list is not what this run ranked
            counts["store_error"] = f"stored {stored} of {len(listing)} rows"
        counts["listed"] = stored
        repo.prune_weekly5_picks(conn, today - KEPT)
        counts["open"] = len(repo.unsettled_weekly5_picks(conn))
    return counts
