"""The Spike watch stage of the pre-open run: store this morning's watch list (List A: heat and a recent reverse
split; List F: heat and a float under a million shares) and settle earlier mornings' lists.

Display only: nothing here places an order, sizes a position, sends an alert or feeds the model, Picks, Invest or
the holdings advice.
"""

import math
import time
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass, fields
from datetime import date, datetime, timedelta

import psycopg

from advisor.models import ET, DailyBar, SymbolInfo
from advisor.plus5.live import _upto
from advisor.premarket import Premarket, quotes_for
from advisor.runners.live import Splits
from advisor.runners.rule import Series, split_days
from advisor.schedule import market_close_et, previous_sessions, sessions_between
from advisor.spikes.floats import (
    PARTIAL_BELOW,
    FloatLookup,
    FloatReading,
    answered,
    coverage,
    reading_of,
    resolve,
)
from advisor.spikes.rule import (
    FLOAT_MAX,
    PRICE_MAX,
    PRICE_MIN,
    RS_SESSIONS,
    Heat,
    NextDay,
    SplitEvents,
    eligible,
    heat_at,
    next_day,
    reverse_split_since,
    split_after,
    voided,
)
from advisor.store import repo

MIN_PRICED = 0.80  # the share of the universe with a bar on J below which nothing is listed (a partial fetch)
MIN_CHECKED = 0.80  # the share of the stocks with heat the split check answered below which nothing is listed
MIN_ANSWERED = 0.80  # the share of the listed stocks `priced` or `no_trades` below which the pre-market is named thin
KEPT = timedelta(days=730)
GIVE_UP = 5  # US sessions after a row's day with still no bar on it before it is `no_price` (as +5% Chance)
SOURCES = ("yahoo", "saved", "none", "unknown")


def _finite(value: float | None) -> float | None:
    """None for a value that is missing or not a number, so no NaN is stored."""
    return value if value is not None and math.isfinite(value) else None


def hot_stocks(series: Mapping[str, Series], symbols: Iterable[str], j_day: date) -> dict[str, Series]:
    """Pass 1: the stocks among `symbols` (a symbol given twice counts once) whose last bar is J, in the universe on
    J and with heat on J (on `split_days` alone), by symbol A-Z. A stock without bars is left out, and so is one
    whose J change or dollar volume is not a number (a bar without a usable price): those columns are never stored
    empty."""
    found = {}
    for symbol in sorted(set(symbols)):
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

    kept = hot_stocks(series, symbols, j_day)
    events: Mapping[str, SplitEvents] = {}
    unchecked = 0
    if splits is not None and kept:
        try:
            events = splits(list(kept))
        except Exception as exc:  # noqa: BLE001 - a list without its split check could list a split's fake heat
            counts["skipped"] = f"split check failed: {type(exc).__name__}: {exc}"[:200]
            return counts, None, [], []
        checked = {symbol: s for symbol, s in kept.items() if symbol in events}  # a symbol left out: not checked
        if len(checked) < MIN_CHECKED * len(kept):
            counts["skipped"] = f"split check failed: only {len(checked)} of {len(kept)} checked"
            return counts, None, [], []
        unchecked, kept = len(kept) - len(checked), checked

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
                and 0 < reading.float_shares < FLOAT_MAX)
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
    counts.update(heat=len(hot), on_a=on_a, on_f=on_f, listed=len(rows), dropped_split=dropped)
    if unchecked:
        counts["unchecked"] = unchecked
    counts["float"] = {**tally, "partial": partial}
    day = {"day": today, "j_day": j_day, "priced": priced, "heat": len(hot), "on_a": on_a, "on_f": on_f,
           "listed": len(rows), "dropped_split": dropped, "float_yahoo": tally["yahoo"], "float_saved": tally["saved"],
           "float_none": tally["none"], "float_unknown": tally["unknown"], "float_partial": partial}
    return counts, day, rows, float_saves(fresh, saved)


def float_saves(fresh: Mapping[str, FloatReading], saved: Mapping[str, FloatReading]) -> list[dict]:
    """The fresh readings to save, as `repo.save_floats` rows in `fresh`'s order (a float of 0 or less as no float,
    refusals left out). A fresh answer without a float never overwrites a saved reading with one."""
    found = []
    for symbol, reading in fresh.items():
        r = answered(reading)
        if r is None:
            continue
        kept = saved.get(symbol)
        if r.float_shares is None and kept is not None and kept.float_shares is not None:
            continue
        found.append({"symbol": symbol, "float_shares": r.float_shares, "shares_out": r.shares_out,
                      "market_cap": r.market_cap, "short_pct": r.short_pct, "read_on": r.read_on})
    return found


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


@dataclass(frozen=True)
class _Move:
    """A priced stock's J and D, from this run's bars (indices into `s`), and how D traded from its own open."""

    symbol: str
    s: Series
    j: int
    d: int
    result: NextDay


@dataclass(frozen=True)
class Settling:
    """What the settle writes: the summary counts, each row's fields by id and each day's count."""

    counts: dict
    rows: list[tuple[int, dict]]
    days: list[tuple[date, dict]]


def _at(s: Series | None, day: date) -> int | None:
    """The index of the stock's bar on `day`, or None without one."""
    if s is None:
        return None
    i = bisect_left(s.days, day)
    return i if i < len(s.days) and s.days[i] == day else None


def _usable(result: NextDay) -> bool:
    """Every number of D's result is finite, so nothing stored is NaN or infinite."""
    return all(math.isfinite(getattr(result, f.name)) for f in fields(result) if f.name not in ("doubled", "up50"))


def _given_up(days: Iterable[date], j_day: date) -> set[date]:
    """The days whose GIVE_UP-th session after them is on or before J (as +5% Chance)."""
    days = set(days)
    if not days:
        return set()
    sessions = sessions_between(min(days), j_day)
    return {day for day in days if bisect_right(sessions, day) + GIVE_UP - 1 < len(sessions)}


def _row_fields(row: Mapping, s: Series | None, events: SplitEvents, gave_up: bool) -> dict:
    """The settled fields of one listed row; {} leaves it open. No bar on D (or on J) is `no_price` once the stock
    has a bar after D or it `gave_up`; a split touching J-1, J or D is `void`. A bar on D with no volume (a stock
    halted all day) counts as no bar on D."""
    j, d = _at(s, row["j_day"]), _at(s, row["day"])
    if s is not None and d is not None and float(s.volume[d]) == 0:
        d = None
    if s is None or j is None or d is None:
        later = s is not None and s.days[-1] > row["day"]
        return {"status": "no_price"} if later or gave_up else {}
    if voided(s, j, d, split_days(s), events):
        return {"status": "void"}
    j_close = float(s.close[j])
    if not (math.isfinite(j_close) and j_close > 0):
        return {"status": "no_price"}
    result = next_day(s, j, d)
    if not _usable(result):
        return {"status": "no_price"}
    return {**asdict(result), "status": "settled"}


def _moves(
    series: Mapping[str, Series], symbols: Sequence[str], j_day: date, d_day: date
) -> tuple[int, list[_Move]]:
    """How many universe stocks have bars on both J and D (at any price: the fetch's coverage, comparable with the
    day's stored `priced`), and those of them with J's close in the price band: the day's whole market."""
    both, found = 0, []
    for symbol in symbols:
        s = series.get(symbol)
        j, d = _at(s, j_day), _at(s, d_day)
        if s is None or j is None or d is None:
            continue
        both += 1
        if PRICE_MIN <= float(s.close[j]) <= PRICE_MAX:
            found.append(_Move(symbol, s, j, d, next_day(s, j, d)))
    return both, found


def _on(move: _Move, marks: Mapping[str, tuple[bool, bool]], events: SplitEvents) -> str:
    """Where a doubler was the night before: on a list, else with heat on J, else after a recent reverse split."""
    if move.symbol in marks:
        a, f = marks[move.symbol]
        return "A+F" if a and f else "A" if a else "F"
    if move.j >= 1 and heat_at(move.s, move.j, split_days(move.s)).any:
        return "heat"
    split = reverse_split_since(move.s, move.j, events)
    return "split" if split is not None and split[0] <= RS_SESSIONS else "none"


def _day_count(moves: Sequence[_Move], marks: Mapping[str, tuple[bool, bool]],
               events: Mapping[str, SplitEvents]) -> dict:
    """A day's whole-market count: how many were priced, how many rose 50% and every doubler, biggest high first,
    each doubler's `high` and `close` from D's open (owner 2026-12-08), as every rise here is. A rise with a split
    touching J-1, J or D (an event, or `split_days` on D) is not real and counts in neither."""
    up50, doubled = 0, []
    for m in moves:
        found = events.get(m.symbol, [])
        if not (m.result.up50 and _usable(m.result)) or voided(m.s, m.j, m.d, split_days(m.s), found):
            continue
        up50 += 1
        if m.result.doubled:
            doubled.append({"symbol": m.symbol, "high": m.result.high_change, "close": m.result.close_change,
                            "on": _on(m, marks, found)})
    doubled.sort(key=lambda x: (-x["high"], x["symbol"]))
    return {"priced_d": len(moves), "up50_count": up50, "doubled": doubled}


def settling(
    conn: psycopg.Connection,
    series: Mapping[str, Series],
    universe: Iterable[str],
    j_day: date,
    splits: Splits | None,
) -> Settling:
    """Settle earlier lists from this run's bars (reads and the one split fetch only; nothing is written here). The
    morning's stage calls it with the run's universe, the evening job (spikes.evening) with the active US stocks.

    Every open row dated J or earlier is graded on its D, from D's open (`settled`, `void`, `no_price`, or left
    `open`), and every unsettled day dated J or earlier gets its whole-market count over the `universe` symbols once
    at least MIN_PRICED of the day's `priced` stocks have bars on both its J and D in this run (a thin fetch waits for
    a later run, counted under `days_waiting`), or regardless once GIVE_UP sessions after D are on or before J. The
    split events of the rows with a bar on D and of the counted days' up-50% stocks are fetched in one `splits` call;
    one that raises is named under `settle_splits_error` and the settling goes on with `split_days` alone; the symbols
    asked that its answer leaves out (not checked) settle the same way and are counted under `settle_unchecked`.
    """
    open_rows = repo.open_spike_rows(conn, j_day)
    days = repo.unsettled_spike_days(conn, j_day)
    symbols = sorted(set(universe))
    gave_up = _given_up([row["day"] for row in open_rows] + [day["day"] for day in days], j_day)
    moves, waiting_days = {}, 0
    for day in days:
        both, found = _moves(series, symbols, day["j_day"], day["day"])
        if both >= MIN_PRICED * day["priced"] or day["day"] in gave_up:
            moves[day["day"]] = found
        else:  # a thin fetch: counted by a later run
            waiting_days += 1

    asked = {row["symbol"] for row in open_rows if _at(series.get(row["symbol"]), row["day"]) is not None}
    asked |= {m.symbol for found in moves.values() for m in found if m.result.up50}
    counts: dict = {"settled": 0, "void": 0, "no_price": 0, "open": 0, "days_settled": len(moves)}
    if waiting_days:
        counts["days_waiting"] = waiting_days
    events: Mapping[str, SplitEvents] = {}
    if splits is not None and asked:
        try:
            events = splits(sorted(asked))
        except Exception as exc:  # noqa: BLE001 - display only: split_days still voids a split by its shape
            counts["settle_splits_error"] = f"{type(exc).__name__}: {exc}"[:200]
        else:
            missing = sum(1 for symbol in asked if symbol not in events)  # not checked: settled on split_days alone
            if missing:
                counts["settle_unchecked"] = missing

    updates = []
    for row in open_rows:
        found = events.get(row["symbol"], [])
        settled = _row_fields(row, series.get(row["symbol"]), found, row["day"] in gave_up)
        if not settled:  # no bar on D yet: tried again next run
            counts["open"] += 1
            continue
        updates.append((row["id"], settled))
        counts[settled["status"]] += 1
    counted = [(day, _day_count(found, repo.spike_marks(conn, day), events)) for day, found in moves.items()]
    return Settling(counts, updates, counted)


def spikes_stage(
    conn: psycopg.Connection,
    bars: Mapping[str, Sequence[DailyBar]],
    universe: Sequence[SymbolInfo],
    now_utc: datetime,
    *,
    splits: Splits | None = None,
    premarket: Premarket | None = None,
    floats: FloatLookup | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> dict:
    """Settle every earlier list, then store this morning's watch list.

    J is the last US session before the run's New York date; no bar after J is read. Nothing is listed on a day
    that is not a US session or that already has a list (a list once stored never changes). With fewer than
    MIN_PRICED of the universe priced for J (a throttled fetch), or a split check that raised or checked fewer than
    MIN_CHECKED of the stocks with heat (a symbol its answer leaves out was not checked), nothing is listed or
    written for the morning and the summary says why under `skipped`, so a later run that morning lists; settling
    still runs. Otherwise the stocks with heat on J are checked for splits (`splits`, once), the ones not checked
    are left off both lists (counted under `unchecked`), a stock with a split after J is dropped, their floats are
    read (`floats`, once, each fresh reading saved unless it has no float and the saved one has) and the listed
    stocks' pre-market prices fetched (`premarket`, once, display only: it neither filters nor orders the list),
    all before any write; a float fetch that raises is named under `float_error` and saved readings stand in.

    Every run settles the rows and days dated J or earlier from this run's bars (see `settling`; its split fetch
    also happens before any write) and prunes rows and days older than KEPT. The settling, the pruning, the
    morning's spike_days row (even with nothing listed) and its rows are written in one transaction; a listed row
    the store turned away is named under `store_error`. The stage's time on `clock`, in seconds to 0.1, goes under
    `seconds`.
    """
    started = clock()
    today = now_utc.astimezone(ET).date()
    j_day = previous_sessions(today - timedelta(days=1), 1)[0]
    series = _upto(bars, j_day)
    listing: dict = {}
    day: dict | None = None
    rows: list[dict] = []
    saves: list[dict] = []
    if market_close_et(today) is not None and not repo.spikes_listed(conn, today):
        listing, day, rows, saves = _listing(conn, series, universe, today, j_day, splits, premarket, floats)
    settled_lists = settling(conn, series, [info.symbol for info in universe], j_day, splits)
    with conn.transaction():
        for row_id, settled in settled_lists.rows:
            repo.update_spike_row(conn, row_id, **settled)
        for settled_day, count in settled_lists.days:
            repo.settle_spike_day(conn, settled_day, **count)
        repo.prune_spikes(conn, today - KEPT)
        repo.save_floats(conn, saves)
        if day is not None:
            stored = repo.insert_spike_rows(conn, rows) if repo.insert_spike_day(conn, day) else 0
            if stored < len(rows):  # another run's list got there first; this run's list is not stored whole
                listing["store_error"] = f"stored {stored} of {len(rows)} rows"
            listing["listed"] = stored
    return {**listing, **settled_lists.counts, "seconds": round(clock() - started, 1)}
