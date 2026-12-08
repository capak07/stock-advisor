"""The Pre & after hours job: settle the earlier lists, then build the lists due.

Two lists a US trading day:

- `post` (After hours): session day J. The stocks moving in J's after-hours session as of POST_CUTOFF (7:30 PM ET) on
  J, measured from J's close; settled on the next session. Due from 7:30 PM on J until LAST_START (9:15 AM ET) on
  the next session's morning, so a late run (after midnight, or early the next morning) still builds the same list
  from the 5-minute bars.
- `pre` (Pre-market): session day D. The stocks moving in D's pre-market as of the run (due from 8:00 AM ET until
  LAST_START on a session day), measured from the close of the session before D; settled on D.

No list is started from LAST_START: a scan takes minutes, and once the regular session opens Yahoo's quote moves to
the new day, so a stock that has opened loses its base. A scan that still ends at or after the result session's 9:30
open writes nothing and fails. When both are due (8:00-9:15 AM with last evening's list missing) they share their
base and result days, so one Yahoo scan serves both. A list once stored is never rebuilt. Nothing is written when
Yahoo answered for fewer than FAILED_BELOW of the universe (a failed scan); a list with fewer than PARTIAL_BELOW
answered is stored and marked partial.

Each run first settles every list whose result session closed at least 30 minutes ago (`evening_j`): a row with a bar
on its result session gets that session's open, high, low and close from Yahoo's daily bars and its changes from the
listing price (`settled`); a split dated after J voids it (`void`, since the daily bars are then split-adjusted and
the listing price is not); still no bar GIVE_UP sessions after the result session, or a later bar but none on it,
is `no_price`. A list is marked settled once none of its rows is open.

Run as `python -m advisor.extended.job` with DATABASE_URL set. It prints one JSON summary line and exits 0 when
nothing is due, when it built or settled, and while the tables are missing (`{"skipped": "tables missing: apply
migration 0026"}`); 1 on a failed scan (too few answered, or past the open) or an unexpected error. Display only: nothing here places an order or sends an
alert, and nothing says what a price will do.

Spec: docs/superpowers/specs/2026-12-07-extended-hours-design.md
"""

import json
import logging
import os
import sys
import time
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any

import psycopg

from advisor.collectors.base import PartialFetch
from advisor.collectors.yfinance_bars import YFinanceBars
from advisor.daytrade.bars import CLOSE, OPEN, YahooClient
from advisor.daytrade.scan import Listing
from advisor.extended import store
from advisor.extended.rule import (
    FAILED_BELOW,
    MOVE_CHECK,
    PARTIAL_BELOW,
    TOLERANCE,
    TOP,
    base_change,
    dollar_volume,
    in_band,
    move,
    ranked,
    result,
    split_between,
)
from advisor.extended.scan import (
    Reading,
    Scan,
    Window,
    post_window,
    pre_window,
    reading,
    yahoo_scan,
)
from advisor.models import ET, DailyBar, Market
from advisor.run import runner_splits
from advisor.runners.live import Splits
from advisor.schedule import market_close_et, previous_sessions, sessions_after
from advisor.spikes.evening import evening_j
from advisor.spikes.live import GIVE_UP
from advisor.spikes.rule import SplitEvents
from advisor.store import repo
from advisor.store.db import connect
from advisor.training.prices import training_download

log = logging.getLogger(__name__)

PRE_FROM = dtime(8, 0)
LAST_START = dtime(9, 15)  # no list is started from here until the open: the scan must end before 9:30
POST_CUTOFF = dtime(19, 30)
MISSING = "tables missing: apply migration 0026"
ERROR_CHARS = 200

Scanner = Callable[[Sequence[str]], Scan]
Clock = Callable[[], datetime]
BarFetch = Callable[[Sequence[str], datetime], Sequence[DailyBar]]


@dataclass(frozen=True)
class Due:
    """A list to build: its session, its session day, the day its moves are measured from (J), the regular session
    that settles it and its snapshot time."""

    session: str  # "pre" or "post"
    session_day: date
    base_day: date
    result_day: date
    cutoff: datetime

    @property
    def label(self) -> str:
        return f"{self.session} {self.session_day.isoformat()}"


def due_lists(now_utc: datetime) -> list[Due]:
    """The lists due at `now_utc` by the calendar alone (the caller leaves out the ones stored), after hours first."""
    now = now_utc.astimezone(ET)
    found = []
    earlier, latest = previous_sessions(now.date(), 2)
    j_day = latest if datetime.combine(latest, POST_CUTOFF, tzinfo=ET) <= now else earlier
    after = sessions_after(Market.US, j_day, 1)
    if now < datetime.combine(after, LAST_START, tzinfo=ET):
        found.append(Due("post", j_day, j_day, after, datetime.combine(j_day, POST_CUTOFF, tzinfo=ET)))
    today = now.date()
    if market_close_et(today) is not None and PRE_FROM <= now.time() < LAST_START:
        base = previous_sessions(today - timedelta(days=1), 1)[0]
        found.append(Due("pre", today, base, today, now_utc))
    return found


def window_of(due: Due) -> Window:
    if due.session == "pre":
        return pre_window(due.session_day, due.cutoff)
    return post_window(due.session_day, due.cutoff, market_close_et(due.session_day) or CLOSE)


def _read(symbol: str, resp: Mapping[str, Any], base_day: date, window: Window) -> Reading | None:
    """`reading`, or None (logged) when this symbol's answer is a shape not foreseen: the others still count."""
    try:
        return reading(resp, base_day, window)
    except Exception:
        log.warning("extended-hours answer for %s not understood", symbol, exc_info=True)
        return None


def list_rows(
    due: Due,
    readings: Mapping[str, Reading],
    names: Mapping[str, str | None],
    events: Mapping[str, SplitEvents] | None,
) -> tuple[dict, list[dict]]:
    """One list's counts and its extended_watch rows (nothing is written here).

    Every matched stock is ranked by move. One with a split dated after J and on or before the result session is
    dropped; so is one up MOVE_CHECK or more that the split check did not answer for (`events` None: the check
    failed; or a symbol it leaves out), since a reverse split on the listing morning may not be in Yahoo's events
    yet. Any other stock not checked is kept. The first TOP of the rest are the rows, ranked from 1. The name is
    Yahoo's, else the universe's.
    """
    found = ranked(readings)

    def drop(symbol: str) -> bool:
        checked = None if events is None else events.get(symbol)
        if checked is None:
            return move(readings[symbol]) >= MOVE_CHECK - TOLERANCE
        return split_between(checked, due.base_day, due.result_day)

    dropped = {s for s in found if drop(s)}
    kept = [s for s in found if s not in dropped][:TOP]
    rows = []
    for rank, symbol in enumerate(kept, 1):
        r = readings[symbol]
        rows.append({
            "session_day": due.session_day, "session": due.session, "rank": rank, "symbol": symbol,
            "name": r.name or names.get(symbol), "base_close": r.base_close, "base_change": base_change(r),
            "base_dollar": dollar_volume(r), "price": r.price, "move": move(r), "price_at": r.price_at,
            "active": r.active,
        })
    counts = {"in_band": sum(in_band(r) for r in readings.values()), "matched": len(found),
              "dropped_split": len(dropped), "listed": len(kept)}
    return counts, rows


def build(
    conn: psycopg.Connection,
    lists: Sequence[Due],
    universe: Sequence[Listing],
    scanner: Scanner,
    splits: Splits,
    now: Clock,
) -> dict:
    """Scan the universe once and store every list in `lists` (they share their base and result days), in one
    transaction after all reading. Returns the summary keys: `built` (the labels stored), `universe`, `answered`,
    `partial`, and by label `in_band`, `matched`, `dropped_split` and `listed`; `failed` on a failed scan (too few
    answered, or `now` after the scan at or past the result session's 9:30 open): nothing is written then."""
    names = {listing.symbol: listing.name for listing in universe}
    symbols = sorted(names)
    summary: dict = {"built": [], "universe": len(symbols)}
    if not symbols:
        summary["failed"] = "no active US stocks in symbols"
        return summary
    base_day, result_day = lists[0].base_day, lists[0].result_day
    if any(due.base_day != base_day or due.result_day != result_day for due in lists):
        raise ValueError(f"the lists due do not share their base and result days: {[due.label for due in lists]}")

    scan = scanner(symbols)
    readings: dict[str, dict[str, Reading]] = {}
    for due in lists:
        window = window_of(due)
        found = {s: _read(s, resp, base_day, window) for s, resp in scan.answers.items() if s in names}
        readings[due.label] = {s: r for s, r in found.items() if r is not None}
    answered = len(readings[lists[0].label])  # the base alone decides, so every list counts the same
    partial = answered < PARTIAL_BELOW * len(symbols)
    summary.update(answered=answered, partial=partial)
    if scan.failed:
        summary["failed_requests"] = scan.failed
    if scan.stopped:
        summary["scan_stopped"] = True
    if now() >= datetime.combine(result_day, OPEN, tzinfo=ET):  # stocks that opened lost their base mid-scan
        summary["failed"] = "the scan ran past the 9:30 open"
        return summary
    if answered < FAILED_BELOW * len(symbols):
        summary["failed"] = f"Yahoo answered for only {answered} of {len(symbols)} stocks"
        return summary

    asked = sorted({s for found in readings.values() for s in ranked(found)})
    events: dict[str, SplitEvents] | None = {}
    if asked:
        try:
            events = dict(splits(asked))
        except Exception as exc:  # noqa: BLE001 - display only: a failed split check drops nothing, named here
            events = None
            summary["split_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
        else:
            unchecked = sum(1 for s in asked if s not in events)
            if unchecked:
                summary["split_unchecked"] = unchecked

    made = []
    for due in lists:
        counts, rows = list_rows(due, readings[due.label], names, events)
        day = {"session_day": due.session_day, "session": due.session, "base_day": due.base_day,
               "result_day": due.result_day, "cutoff": due.cutoff, "universe": len(symbols), "answered": answered,
               "in_band": counts["in_band"], "matched": counts["matched"], "dropped_split": counts["dropped_split"],
               "partial": partial}
        made.append((due, counts, day, rows))
    for key in ("in_band", "matched", "dropped_split", "listed"):
        summary[key] = {due.label: counts[key] for due, counts, _, _ in made}
    with conn.transaction():
        for due, _, day, rows in made:
            stored = store.insert_list(conn, day, rows)
            if stored is None:  # another run stored it first: that list stands
                summary.setdefault("already_stored", []).append(due.label)
                continue
            summary["built"].append(due.label)
            summary["listed"][due.label] = stored
    return summary


def row_result(
    row: Mapping[str, Any], bars: Sequence[DailyBar], events: SplitEvents | None, gave_up: bool
) -> dict:
    """The settled fields of one open row from its stock's daily bars; {} leaves it open.

    No bar on the result session (a bar without volume, a stock halted all day, counts as none) is `no_price` once the
    stock has a later bar or the row `gave_up`, else it waits. With a bar, `events` None (the splits were not checked)
    waits the same way; a split dated after J is `void`; otherwise the row is settled from the listing price.
    """
    day = row["result_day"]
    bar = next((b for b in bars if b.day == day and b.volume > 0), None)
    if bar is None:
        later = any(b.day > day for b in bars)
        return {"status": "no_price"} if later or gave_up else {}
    if events is None:
        return {"status": "no_price"} if gave_up else {}
    if split_between(events, row["base_day"], None):
        return {"status": "void"}
    return result(float(row["price"]), open=bar.open, high=bar.high, low=bar.low, close=bar.close)


def settle(conn: psycopg.Connection, now_utc: datetime, fetch_bars: BarFetch, splits: Splits) -> dict:
    """Settle every open row of the lists whose result session closed at least 30 minutes ago, and mark each such
    list settled once none of its rows is open (a list that matched nothing is marked when it is due).

    The daily bars come from one `fetch_bars` call for the open rows' stocks (one that raises PartialFetch is used for
    the bars it got; any other error is named under `settle_error` and every row waits), the splits from one `splits`
    call for the rows with a bar on their result session (an error is named under `settle_split_error`, and those rows
    wait; a symbol its answer leaves out waits too, counted under `settle_unchecked`). Writes in one transaction.
    """
    through = evening_j(now_utc)
    lists = store.lists_to_settle(conn, through)
    rows = store.open_rows(conn, through)
    counts: dict = {"settled": 0, "void": 0, "no_price": 0, "open": 0, "lists_settled": 0}
    updates: list[tuple[int, dict]] = []
    if rows:
        symbols = sorted({row["symbol"] for row in rows})
        records: list[DailyBar] | None
        try:
            records = list(fetch_bars(symbols, now_utc))
        except PartialFetch as exc:
            records = list(exc.records)
        except Exception as exc:  # noqa: BLE001 - display only: every row waits for a later run
            records = None
            counts["settle_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
        if records is None:
            counts["open"] = len(rows)
        else:
            bars: dict[str, list[DailyBar]] = defaultdict(list)
            for b in records:
                bars[b.symbol].append(b)
            priced = sorted({row["symbol"] for row in rows
                             if any(b.day == row["result_day"] and b.volume > 0 for b in bars[row["symbol"]])})
            events: Mapping[str, SplitEvents] = {}
            if priced:
                try:
                    events = dict(splits(priced))
                except Exception as exc:  # noqa: BLE001 - the rows wait: a split's fake move must not be stored
                    counts["settle_split_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
                else:
                    missing = sum(1 for s in priced if s not in events)
                    if missing:
                        counts["settle_unchecked"] = missing
            for row in rows:
                gave_up = sessions_after(Market.US, row["result_day"], GIVE_UP) <= through
                fields = row_result(row, bars[row["symbol"]], events.get(row["symbol"]), gave_up)
                if not fields:
                    counts["open"] += 1
                    continue
                updates.append((row["id"], fields))
                counts[fields["status"]] += 1
    with conn.transaction():
        for row_id, fields in updates:
            store.settle_row(conn, row_id, **fields)
        for listed in lists:
            counts["lists_settled"] += store.close_list(conn, listed["session_day"], listed["session"])
    return counts


def run_job(
    conn: psycopg.Connection,
    now_utc: datetime,
    *,
    scanner: Scanner | None = None,
    fetch_bars: BarFetch | None = None,
    splits: Splits | None = None,
    now: Clock | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> dict:
    """Settle, then build the lists due and not stored; returns the summary (see the module docstring). `now` is the
    time read after the scan (the wall clock by default). The first statement reads extended_days, so missing tables
    raise psycopg.errors.UndefinedTable before any fetch."""
    started = clock()
    if splits is None:
        splits = runner_splits(training_download, now_utc.astimezone(ET).date())
    summary = settle(conn, now_utc, fetch_bars or YFinanceBars().fetch, splits)
    lists = [due for due in due_lists(now_utc) if not store.list_stored(conn, due.session_day, due.session)]
    if lists:
        universe = [listing for listing in repo.daytrade_listings(conn) if listing.market is Market.US]
        summary.update(build(conn, lists, universe, scanner or _yahoo_scanner, splits, now or _wall_clock))
    else:
        summary.update(built=[], skipped="nothing due")
    summary["seconds"] = round(clock() - started, 1)
    return summary


def _yahoo_scanner(symbols: Sequence[str]) -> Scan:
    return yahoo_scan(YahooClient(), symbols)


def _wall_clock() -> datetime:
    return datetime.now(UTC)


def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)  # it logs an ERROR line per 404
    try:
        with connect(os.environ["DATABASE_URL"]) as conn:
            summary = run_job(conn, datetime.now(UTC))
    except psycopg.errors.UndefinedTable:  # migration 0026 not applied yet: not a failure
        summary = {"skipped": MISSING}
    print(json.dumps(summary))
    return 1 if "failed" in summary else 0


if __name__ == "__main__":
    sys.exit(main())
