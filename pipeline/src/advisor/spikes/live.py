"""The Spike watch stage of the pre-open run: store this morning's watch list (List A: heat and a recent reverse
split; List F: heat and a float under a million shares) and settle earlier mornings' lists.

Display only: nothing here places an order, sizes a position, sends an alert or feeds the model, Picks, Invest or
the holdings advice.
"""

import math
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timedelta

import psycopg

from advisor.models import ET, DailyBar, SymbolInfo
from advisor.plus5.live import _upto
from advisor.premarket import Premarket, quotes_for
from advisor.runners.live import Splits
from advisor.runners.rule import Series, split_days
from advisor.schedule import market_close_et, previous_sessions
from advisor.spikes.floats import (
    PARTIAL_BELOW,
    FloatLookup,
    FloatReading,
    coverage,
    reading_of,
    resolve,
)
from advisor.spikes.rule import (
    FLOAT_MAX,
    RS_SESSIONS,
    Heat,
    SplitEvents,
    eligible,
    heat_at,
    reverse_split_since,
    split_after,
)
from advisor.store import repo

MIN_PRICED = 0.80  # the share of the universe with a bar on J below which nothing is listed (a partial fetch)
MIN_ANSWERED = 0.80  # the share of the listed stocks `priced` or `no_trades` below which the pre-market is named thin
KEPT = timedelta(days=730)
GIVE_UP = 5  # US sessions after a row's day with still no bar on it before it is `no_price` (as +5% Chance)
SOURCES = ("yahoo", "saved", "none", "unknown")


def _finite(value: float | None) -> float | None:
    """None for a value that is missing or not a number, so no NaN is stored."""
    return value if value is not None and math.isfinite(value) else None


def _hot(series: Mapping[str, Series], universe: Sequence[SymbolInfo], j_day: date) -> dict[str, Series]:
    """Pass 1: the universe stocks whose last bar is J, in the universe on J and with heat on J (on `split_days`
    alone), by symbol A-Z. A stock whose J change or dollar volume is not a number (a bar without a usable price)
    is left out: those columns are never stored empty."""
    found = {}
    for symbol in sorted({info.symbol for info in universe}):
        s = series.get(symbol)
        if s is None or s.days[-1] != j_day:
            continue
        j, suspect = len(s.days) - 1, split_days(s)
        if not eligible(s, j, suspect):
            continue
        heat = heat_at(s, j, suspect)
        if heat.any and math.isfinite(heat.j_change) and math.isfinite(heat.dollar_volume):
            found[symbol] = s
    return found


def _listing(
    conn: psycopg.Connection,
    series: Mapping[str, Series],
    universe: Sequence[SymbolInfo],
    today: date,
    j_day: date,
    splits: Splits | None,
    premarket: Premarket | None,
    floats: FloatLookup | None,
) -> tuple[dict, dict | None, list[dict], list[dict]]:
    """This morning's summary keys, its spike_days row, its spike_watch rows and the fresh float readings to save,
    from the network fetches only (nothing is written here). No day row means nothing is to be stored."""
    symbols = {info.symbol for info in universe}  # a symbol listed twice counts once
    priced = sum(1 for symbol in symbols if symbol in series and series[symbol].days[-1] == j_day)
    counts: dict = {"day": today.isoformat(), "priced": priced}
    if priced < MIN_PRICED * len(symbols):
        counts["skipped"] = f"only {priced} of {len(symbols)} stocks priced for {j_day.isoformat()}"
        return counts, None, [], []

    kept = _hot(series, universe, j_day)
    events: Mapping[str, SplitEvents] = {}
    if splits is not None and kept:
        try:
            events = splits(list(kept))
        except Exception as exc:  # noqa: BLE001 - a list without its split check could list a split's fake heat
            counts["skipped"] = f"split check failed: {type(exc).__name__}: {exc}"[:200]
            return counts, None, [], []

    dropped, hot = 0, {}
    for symbol, s in kept.items():  # pass 2, with the split events
        found = list(events.get(symbol, []))
        if split_after(found, j_day):  # J's close may already be adjusted for it
            dropped += 1
            continue
        j, suspect = len(s.days) - 1, split_days(s)
        heat = heat_at(s, j, suspect, found)
        if heat.any:
            hot[symbol] = (s, heat, found, reverse_split_since(s, j, found))

    names = list(hot)
    saved = {symbol: reading_of(row) for symbol, row in repo.saved_floats(conn, names).items()} if names else {}
    fresh: Mapping[str, FloatReading] = {}
    if floats is not None and names:
        try:
            fresh = floats(names)
        except Exception as exc:  # noqa: BLE001 - display only: saved readings still stand in, the list still lists
            counts["float_error"] = f"{type(exc).__name__}: {exc}"[:200]
    resolved: dict[str, tuple[FloatReading | None, str]] = {}
    for symbol, (_, _, found, _) in hot.items():
        last_split = max((day for day, _ in found), default=None)
        resolved[symbol] = resolve(symbol, fresh, saved, last_split, today)
    tally = {source: sum(src == source for _, src in resolved.values()) for source in SOURCES}
    partial = coverage([src for _, src in resolved.values()]) < PARTIAL_BELOW

    names_of = {info.symbol: info.name for info in universe}
    rows = []
    for symbol, (s, heat, _, split) in hot.items():
        reading, source = resolved[symbol]
        on_a = split is not None and split[0] <= RS_SESSIONS
        on_f = (source in ("yahoo", "saved") and reading is not None and reading.float_shares is not None
                and reading.float_shares < FLOAT_MAX)
        if on_a or on_f:
            rows.append(_row(today, j_day, symbol, names_of.get(symbol), s, heat, split, reading, source, on_a, on_f))

    if premarket is not None and rows:
        closes = {row["symbol"]: row["j_close"] for row in rows}
        quotes, error = quotes_for(premarket, [row["symbol"] for row in rows], closes)
        for row, q in zip(rows, quotes, strict=True):
            row.update(premarket_status=q.status, premarket_price=q.price, premarket_move=_finite(q.move),
                       premarket_at=q.at)
        counts["premarket"] = {status: sum(q.status == status for q in quotes)
                               for status in ("priced", "no_trades", "failed")}
        answered = counts["premarket"]["priced"] + counts["premarket"]["no_trades"]
        if error is None and answered < MIN_ANSWERED * len(rows):
            error = f"only {answered} of {len(rows)} answered"
        if error is not None:
            counts["premarket_error"] = error

    on_a = sum(row["on_a"] for row in rows)
    on_f = sum(row["on_f"] for row in rows)
    counts.update(heat=len(hot), on_a=on_a, on_f=on_f, listed=len(rows), dropped_split=dropped,
                  float={**tally, "partial": partial})
    day = {"day": today, "j_day": j_day, "priced": priced, "heat": len(hot), "on_a": on_a, "on_f": on_f,
           "listed": len(rows), "dropped_split": dropped, "float_yahoo": tally["yahoo"], "float_saved": tally["saved"],
           "float_none": tally["none"], "float_unknown": tally["unknown"], "float_partial": partial}
    saves = [{"symbol": symbol, "float_shares": r.float_shares, "shares_out": r.shares_out,
              "market_cap": r.market_cap, "short_pct": r.short_pct, "read_on": r.read_on}
             for symbol, r in fresh.items()]
    return counts, day, rows, saves


def _row(
    today: date,
    j_day: date,
    symbol: str,
    name: str | None,
    s: Series,
    heat: Heat,
    split: tuple[int, date, float] | None,
    reading: FloatReading | None,
    source: str,
    on_a: bool,
    on_f: bool,
) -> dict:
    """One listed stock's spike_watch row (the pre-market fields are added after)."""
    j_close = float(s.close[-1])
    float_shares = reading.float_shares if reading is not None else None
    return {
        "day": today, "j_day": j_day, "symbol": symbol, "name": name, "on_a": on_a, "on_f": on_f,
        "j_close": j_close, "j_change": heat.j_change, "run5_change": _finite(heat.run5_change),
        "volume_x": _finite(heat.volume_x), "dollar_volume": heat.dollar_volume,
        "up20": heat.up20, "prior100": heat.prior100, "run5": heat.run5, "volx10": heat.volx10,
        "split_day": split[1] if split else None, "split_ratio": split[2] if split else None,
        "sessions_since_split": split[0] if split else None,
        "float_shares": float_shares, "float_source": source,
        "float_value": float_shares * j_close if float_shares is not None else None,
        "short_pct": reading.short_pct if reading is not None else None,
    }


def _settle(
    conn: psycopg.Connection,
    series: Mapping[str, Series],
    universe: Sequence[SymbolInfo],
    today: date,
    j_day: date,
    splits: Splits | None,
) -> dict:
    """Settle earlier mornings' rows and days from this run's bars. A stub until the settling is built: it settles
    nothing and returns its counts at zero, so the run summary's keys stay the same."""
    return {"settled": 0, "void": 0, "no_price": 0, "open": 0, "days_settled": 0}


def spikes_stage(
    conn: psycopg.Connection,
    bars: Mapping[str, Sequence[DailyBar]],
    universe: Sequence[SymbolInfo],
    now_utc: datetime,
    *,
    splits: Splits | None = None,
    premarket: Premarket | None = None,
    floats: FloatLookup | None = None,
) -> dict:
    """Settle every earlier list, then store this morning's watch list.

    J is the last US session before the run's New York date; no bar after J is read. Nothing is listed on a day
    that is not a US session or that already has a list (a list once stored never changes). With fewer than
    MIN_PRICED of the universe priced for J (a throttled fetch), or a split check that raised, nothing is listed or
    written for the morning and the summary says why under `skipped`, so a later run that morning lists; settling
    still runs. Otherwise the stocks with heat on J are checked for splits (`splits`, once), a stock with a split
    after J is dropped, their floats are read (`floats`, once, each fresh reading saved) and the listed stocks'
    pre-market prices fetched (`premarket`, once, display only: it neither filters nor orders the list), all
    before any write; a float fetch that raises is named under `float_error` and saved readings stand in. The
    morning's spike_days row, even with nothing listed, and its rows are stored with the settling in one
    transaction; a listed row the store turned away is named under `store_error`.
    """
    today = now_utc.astimezone(ET).date()
    j_day = previous_sessions(today - timedelta(days=1), 1)[0]
    series = _upto(bars, j_day)
    listing: dict = {}
    day: dict | None = None
    rows: list[dict] = []
    saves: list[dict] = []
    if market_close_et(today) is not None and not repo.spikes_listed(conn, today):
        listing, day, rows, saves = _listing(conn, series, universe, today, j_day, splits, premarket, floats)
    with conn.transaction():
        counts = _settle(conn, series, universe, today, j_day, splits)
        repo.save_floats(conn, saves)
        if day is not None:
            stored = repo.insert_spike_rows(conn, rows) if repo.insert_spike_day(conn, day) else 0
            if stored < len(rows):  # another run's list got there first; this run's list is not stored whole
                listing["store_error"] = f"stored {stored} of {len(rows)} rows"
            listing["listed"] = stored
    return {**listing, **counts}
