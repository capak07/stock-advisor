"""The Pre-market movers job: settle the earlier mornings, then build the slot open now.

Twenty-five builds a US trading day, one per slot: every five minutes from 7:00 to 9:00 AM New York time (owner
2026-12-11: from 8:35, as news at 8:30 can make a stock match by 8:55; owner 2026-12-18: from 7:00 too, as a stock
that starts moving at 7:15 matches by 7:35, and the next half-hour list was 8:00). A slot is open from its time
until the next slot's (the 9:00 slot until LAST_START, 9:15). A run builds the open slot when it is not stored yet: the stocks moving in the pre-market as of the run, measured from the close of the session before
(advisor.movers.rule), the top TOP by move. The cutoff is when the scan starts, read after the settle, so a build
that starts late in its slot is built with its real "as of" time. A slot with no build by the next slot's time is
missed and never built later. A slot once stored is never rebuilt: an extra start does nothing. Nothing is due on a
day without a US session, or outside 7:00 to 9:15 New York time (a start in the other DST offset's hour included).

No build starts from LAST_START: a scan takes minutes, and once the regular session opens Yahoo's quote moves to the
new day. A scan that still ends at or after the 9:30 open writes nothing and fails. Nothing is written when Yahoo
answered for fewer than FAILED_BELOW of the universe (a failed scan, with no marker: a later start in the same slot
builds it as usual); a build with fewer than PARTIAL_BELOW answered is stored and marked partial.

Yahoo can answer for every stock and still send no pre-market bars (2026-12-24, an early close: all 25 builds stored
an empty list). When fewer than NO_BARS_BELOW of the answered stocks have a pre-market bar, the build is not an empty
list: with a five-minute fetch (`main` gives it Alpaca's consolidated bars when its keys are set) it is built on those
bars for the stocks whose base is in the rule's price band, as of `alpaca.LAG` before the cutoff (the free plan's
delay), and stored with that earlier cutoff and source 'alpaca'; the base, the volume and the name stay Yahoo's.
Without a fetch, when the fetch fails or when it too has bars for fewer than NO_BARS_BELOW of the stocks asked, the
build fails and nothing is written.

When `run_job` is given a news fetch (`main` gives it Yahoo Finance's headline feed), a build also looks up each listed
stock's newest headline published since the base day's close (`check_news`): a note for the page, never part of the
rule. A stock whose feed failed or did not answer within NEWS_BUDGET keeps the headline stored by an earlier build;
a stored headline is only ever replaced by a newer one.

Each run first settles every morning whose session closed at least 30 minutes ago (`evening_j`), as the Pre & after
hours job does: a stock with a bar on its day gets that session's open, high, low and close from Yahoo's daily bars
and its changes from its first-listed price (`settled`); a split dated after the first build's base day voids it
(`void`); still no bar GIVE_UP sessions after the day, or a later bar but none on it, is `no_price`. A morning's builds
are marked settled once none of its stocks is open. With a one-minute fetch (`main` gives it Alpaca's consolidated
bars when its keys are set), a settled stock also gets its high from the listing (`advisor.movers.rule.listed_high`:
from the first whole minute after its list first showed it to the close, pre-market included), and up30 and up50
count that high; a failed fetch makes the day's stocks wait (settled without it once they give up), and a stock the
answer leaves out keeps the regular-session high. The same bars give its high from the listing to the 9:30 AM open
(`advisor.movers.rule.pre_high`, owner 2026-12-28, migration 0043), which is only shown.

Run as `python -m advisor.movers.job` with DATABASE_URL set. It prints one JSON summary line and exits 0 when nothing
is due, when it built or settled, and while the tables are missing (`{"skipped": "tables missing: apply migration
0030"}`); 1 on a failed build (no stocks, too few answered, no pre-market bars, or past the open); an unexpected
error is raised. Display only: nothing here places an order or sends an alert, and nothing says what a price will do.

Spec: docs/superpowers/specs/2026-12-10-premarket-movers-design.md
"""

import json
import logging
import os
import sys
import time
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any

import psycopg

from advisor.collectors.base import PartialFetch
from advisor.collectors.yfinance_bars import YFinanceBars
from advisor.daytrade.bars import OPEN, YahooClient, _http_get
from advisor.daytrade.news import latest_between
from advisor.daytrade.scan import Listing
from advisor.extended.job import ERROR_CHARS, BarFetch, Clock, Scanner, row_result
from advisor.extended.rule import (
    FAILED_BELOW,
    MOVE_CHECK,
    PARTIAL_BELOW,
    TOLERANCE,
    TOP,
    UP30_X,
    UP50_X,
    dollar_volume,
    move,
    split_between,
)
from advisor.extended.scan import Scan, Window, pre_window, yahoo_scan
from advisor.flags import alpaca
from advisor.flags.alpaca import SipBar, SipFetch, error_line
from advisor.models import ET, DailyBar, Market
from advisor.movers import store
from advisor.movers.rule import Candidate, candidate, listed_high, on_bars, pre_high, ranked
from advisor.run import runner_splits
from advisor.runners.live import Splits
from advisor.schedule import market_close_et, previous_sessions, sessions_after
from advisor.spikes.evening import evening_j
from advisor.spikes.live import GIVE_UP
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN, SplitEvents
from advisor.store import repo
from advisor.store.db import connect
from advisor.training.prices import training_download

log = logging.getLogger(__name__)

SLOTS = tuple(f"{7 + m // 60:02d}:{m % 60:02d}" for m in range(0, 121, 5))  # "07:00", "07:05", ... "09:00"
LAST_START = dtime(9, 15)  # no build is started from here until the open: the scan must end before 9:30
MISSING = "tables missing: apply migration 0030"
NO_BARS_BELOW = 0.02  # fewer than this share of the stocks with a pre-market bar: the source sent no pre-market
NEWS_WORKERS = 8  # feeds asked at once
NEWS_BUDGET = 40.0  # seconds: a headline is a note, and a slow feed must not hold the list back
TITLE_CHARS = 300

# The newest headline for a symbol published after `since` and at or before `until` (advisor.daytrade.news's
# latest_between shape: title, url, published_at), None when there is none; raises when the feed could not be read.
NewsFetch = Callable[[str, datetime, datetime], dict | None]

_SLOT_TIMES = tuple(dtime.fromisoformat(slot) for slot in SLOTS)


@dataclass(frozen=True)
class Due:
    """A build to make: its day, its slot, the session its moves are measured from and its cutoff (the scan's
    start)."""

    day: date
    slot: str
    base_day: date
    cutoff: datetime

    @property
    def label(self) -> str:
        return f"{self.day.isoformat()} {self.slot}"


def due_build(now_utc: datetime) -> Due | None:
    """The slot open at `now_utc` by the calendar alone (the caller checks whether it is stored), or None."""
    now = now_utc.astimezone(ET)
    today = now.date()
    if market_close_et(today) is None or not _SLOT_TIMES[0] <= now.time() < LAST_START:
        return None
    slot = next(slot for slot, at in zip(reversed(SLOTS), reversed(_SLOT_TIMES), strict=True) if at <= now.time())
    base = previous_sessions(today - timedelta(days=1), 1)[0]
    return Due(today, slot, base, now_utc)


def _read(symbol: str, resp: Mapping[str, Any], base_day: date, window: Window) -> Candidate | None:
    """`candidate`, or None (logged) when this symbol's answer is a shape not foreseen: the others still count."""
    try:
        return candidate(resp, base_day, window)
    except Exception:
        log.warning("pre-market movers answer for %s not understood", symbol, exc_info=True)
        return None


def list_rows(
    due: Due,
    found: Mapping[str, Candidate],
    names: Mapping[str, str | None],
    events: Mapping[str, SplitEvents] | None,
) -> tuple[dict, list[dict]]:
    """One build's counts and its stocks' rows (store.ROW_COLUMNS; nothing is written here).

    Every matched stock is ranked by move. One with a split dated after the base day and on or before the build's day
    is dropped; so is one up MOVE_CHECK or more that the split check did not answer for (`events` None: the check
    failed; or a symbol it leaves out), since a reverse split on the listing morning may not be in Yahoo's events
    yet. Any other stock not checked is kept. The first TOP of the rest are the rows, ranked from 1. The name is
    Yahoo's, else the universe's; `base_dollar` is None when Yahoo gave no volume for the base day.
    """
    matched = ranked(found)

    def drop(symbol: str) -> bool:
        checked = None if events is None else events.get(symbol)
        if checked is None:
            return move(found[symbol].reading) >= MOVE_CHECK - TOLERANCE
        return split_between(checked, due.base_day, due.day)

    dropped = {s for s in matched if drop(s)}
    kept = [s for s in matched if s not in dropped][:TOP]
    rows = []
    for rank, symbol in enumerate(kept, 1):
        c = found[symbol]
        r = c.reading
        rows.append({
            "day": due.day, "symbol": symbol, "name": r.name or names.get(symbol), "base_close": r.base_close,
            "base_dollar": dollar_volume(r), "rank": rank, "price": r.price, "price_at": r.price_at, "move": move(r),
            "active": c.last_active,
        })
    counts = {"matched": len(matched), "dropped_split": len(dropped), "listed": len(kept)}
    return counts, rows


def _news_fields(found: dict | None, checked_at: datetime) -> dict:
    if found is None:
        return {"news_title": None, "news_url": None, "news_at": None, "news_checked_at": checked_at}
    url = found.get("url") or ""
    return {
        "news_title": found["title"][:TITLE_CHARS],
        "news_url": url if url.startswith(("https://", "http://")) else None,  # the page links only to the web
        "news_at": datetime.fromisoformat(found["published_at"]),
        "news_checked_at": checked_at,
    }


def check_news(
    symbols: Sequence[str],
    since: datetime,
    until: datetime,
    latest: NewsFetch,
    *,
    workers: int = NEWS_WORKERS,
    budget: float = NEWS_BUDGET,
) -> dict[str, dict]:
    """The news columns (store.NEWS_COLUMNS) of each symbol whose feed answered within `budget` seconds: its newest
    headline published after `since` and at or before `until`, or a checked none. A symbol whose fetch raised or did
    not finish in time is left out (not checked)."""
    out: dict[str, dict] = {}
    if not symbols:
        return out
    pool = ThreadPoolExecutor(max_workers=workers)
    try:
        futures = {pool.submit(latest, symbol, since, until): symbol for symbol in symbols}
        done, _ = wait(futures, timeout=budget)
        for future in done:
            symbol = futures[future]
            try:
                out[symbol] = _news_fields(future.result(), until)
            except Exception:  # noqa: BLE001 - a note only: this stock keeps what is stored
                log.warning("headline check for %s failed", symbol, exc_info=True)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return {symbol: out[symbol] for symbol in symbols if symbol in out}


def build(
    conn: psycopg.Connection,
    due: Due,
    universe: Sequence[Listing],
    scanner: Scanner,
    splits: Splits,
    now: Clock,
    news: NewsFetch | None = None,
    bars: SipFetch | None = None,
) -> dict:
    """Scan the universe and store the build `due` in one transaction after all reading. Returns the summary keys:
    `built` (the label stored, else None), `universe`, `answered`, `partial`, `matched`, `dropped_split`, `listed`
    and `first_time`; `news` (how many listed stocks were checked, had a headline, were not checked) when `news` is
    given and the build lists any; `skipped` when another run stored the slot first; `failed` on a failed build (no
    stocks, too few answered, no pre-market bars, or `now` after the reading at or past the 9:30 open): nothing is
    written then. When Yahoo sent no pre-market bars (`_on_alpaca`): `yahoo_bars`, and with `bars` given `alpaca_bars`
    and `source` ("alpaca") or `fallback_error`."""
    names = {listing.symbol: listing.name for listing in universe}
    symbols = sorted(names)
    summary: dict = {"built": None, "universe": len(symbols)}
    if not symbols:
        summary["failed"] = "no active US stocks in symbols"
        return summary

    scan = scanner(symbols)
    window = pre_window(due.day, due.cutoff)
    read = {s: _read(s, resp, due.base_day, window) for s, resp in scan.answers.items() if s in names}
    found = {s: c for s, c in read.items() if c is not None}
    answered = len(found)
    partial = answered < PARTIAL_BELOW * len(symbols)
    summary.update(answered=answered, partial=partial)
    if scan.failed:
        summary["failed_requests"] = scan.failed
    if scan.stopped:
        summary["scan_stopped"] = True
    if now() >= datetime.combine(due.day, OPEN, tzinfo=ET):  # stocks that opened lost their base mid-scan
        summary["failed"] = "the scan ran past the 9:30 open"
        return summary
    if answered < FAILED_BELOW * len(symbols):
        summary["failed"] = f"Yahoo answered for only {answered} of {len(symbols)} stocks"
        return summary
    source, cutoff = "yahoo", due.cutoff
    with_bars = sum(1 for c in found.values() if c.reading.active)
    if with_bars < NO_BARS_BELOW * answered:  # answers without the pre-market: not a morning with no movers
        summary["yahoo_bars"] = with_bars
        source, cutoff = "alpaca", due.cutoff - alpaca.LAG
        on_alpaca = _on_alpaca(due, found, Window(window.start, window.end, cutoff), bars, now, summary)
        if on_alpaca is None:
            return summary
        found = {**found, **on_alpaca}
        summary["source"] = source

    asked = ranked(found)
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

    counts, rows = list_rows(due, found, names, events)
    summary.update(counts)
    if news is not None and rows:
        since = datetime.combine(due.base_day, market_close_et(due.base_day), tzinfo=ET)
        checked = check_news([row["symbol"] for row in rows], since, now(), news)
        summary["news"] = {"checked": len(checked),
                           "headlines": sum(1 for f in checked.values() if f["news_title"] is not None),
                           "unchecked": len(rows) - len(checked)}
        for row in rows:
            row.update(checked.get(row["symbol"], {}))
    made = {"day": due.day, "slot": due.slot, "base_day": due.base_day, "cutoff": cutoff,
            "universe": len(symbols), "answered": answered, "matched": counts["matched"],
            "dropped_split": counts["dropped_split"], "listed": counts["listed"], "partial": partial,
            "source": source}
    with conn.transaction():
        first_time = store.insert_build(conn, made, rows)
    if first_time is None:  # another run stored it first: that build stands
        summary["skipped"] = f"{due.label} is stored"
    else:
        summary.update(built=due.label, first_time=first_time)
    return summary


def _on_alpaca(
    due: Due, found: Mapping[str, Candidate], window: Window, bars: SipFetch | None, now: Clock, summary: dict,
) -> dict[str, Candidate] | None:
    """The stocks whose base is in the rule's price band, read on Alpaca's five-minute bars from the pre-market's
    start to `window`'s cutoff (the build's, less Alpaca's delay); None, with `summary["failed"]` set, when there is
    no fetch, when it raised (named under `fallback_error`), when it ended at or past the 9:30 open, or when it has a
    bar for fewer than NO_BARS_BELOW of the stocks asked. A stock outside the band is never matched and is not
    asked."""
    blank = f"Yahoo sent a pre-market bar for only {summary['yahoo_bars']} of {len(found)} stocks"
    if bars is None:
        summary["failed"] = blank
        return None
    asked = sorted(s for s, c in found.items() if PRICE_MIN <= c.reading.base_close <= PRICE_MAX)
    try:
        got = bars(asked, window.start, window.cutoff)
    except Exception as exc:  # noqa: BLE001 - the build fails with both sources named, never the request
        summary.update(failed=blank, fallback_error=error_line(exc)[:ERROR_CHARS])
        return None
    if now() >= datetime.combine(due.day, OPEN, tzinfo=ET):
        summary["failed"] = "the scan ran past the 9:30 open"
        return None
    read = {s: on_bars(found[s], got.get(s) or (), window) for s in asked}
    with_bars = sum(1 for c in read.values() if c.reading.active)
    summary["alpaca_bars"] = with_bars
    if with_bars < max(1.0, NO_BARS_BELOW * len(asked)):
        summary["failed"] = f"{blank}, Alpaca for only {with_bars} of {len(asked)}"
        return None
    return read


def _close_of(day: date) -> datetime:
    """The day's regular close, New York time (4:00 PM, 1:00 PM on an early close)."""
    return datetime.combine(day, market_close_et(day) or dtime(16, 0), tzinfo=ET)


def _minute_bars(
    minutes: SipFetch, rows: Sequence[Mapping[str, Any]], counts: dict,
) -> dict[date, Mapping[str, list[SipBar]] | None]:
    """One `minutes` call per day for its stocks, from its earliest listing to its close; None for a day whose call
    failed (its error named under `settle_minutes_error`)."""
    by_day: dict[date, list[Mapping[str, Any]]] = defaultdict(list)
    for row in rows:
        by_day[row["result_day"]].append(row)
    out: dict[date, Mapping[str, list[SipBar]] | None] = {}
    for day, its in sorted(by_day.items()):
        try:
            out[day] = minutes(sorted({r["symbol"] for r in its}), min(r["listed_at"] for r in its), _close_of(day))
        except Exception as exc:  # noqa: BLE001 - display only: the day's stocks wait for a later run
            out[day] = None
            counts["settle_minutes_error"] = error_line(exc)[:ERROR_CHARS]
    return out


def _with_listed_high(fields: dict, row: Mapping[str, Any], bars: Sequence[SipBar]) -> dict:
    """A settled row's fields with its high from the listing, up30 and up50 counted on that high, and its high from
    the listing to the 9:30 AM open (shown only: nothing is counted on it)."""
    price = float(row["price"])
    got = listed_high(bars, row["listed_at"], _close_of(row["result_day"]), price)
    before = pre_high(bars, row["listed_at"], datetime.combine(row["result_day"], OPEN, tzinfo=ET), price)
    x = 1 + got["listed_high_change"]
    return {**fields, **got, **before, "up30": x >= UP30_X - TOLERANCE, "up50": x >= UP50_X - TOLERANCE}


def settle(
    conn: psycopg.Connection, now_utc: datetime, fetch_bars: BarFetch, splits: Splits, minutes: SipFetch | None = None,
) -> dict:
    """Settle every open stock of the mornings whose session closed at least 30 minutes ago, and mark each such
    morning's builds settled once none of its stocks is open (a morning that listed nothing is marked when it is due).

    The daily bars come from one `fetch_bars` call for the open stocks (one that raises PartialFetch is used for the
    bars it got; any other error is named under `settle_error` and every stock waits), the splits from one `splits`
    call for the stocks with a bar on their day (an error is named under `settle_split_error`, and those stocks wait;
    a symbol its answer leaves out waits too, counted under `settle_unchecked`). Writes in one transaction.
    """
    through = evening_j(now_utc)
    days = store.days_to_settle(conn, through)
    rows = store.open_rows(conn, through)
    counts: dict = {"settled": 0, "void": 0, "no_price": 0, "open": 0, "days_settled": 0}
    updates: list[tuple[int, dict]] = []
    if rows:
        symbols = sorted({row["symbol"] for row in rows})
        records: list[DailyBar] | None
        try:
            records = list(fetch_bars(symbols, now_utc))
        except PartialFetch as exc:
            records = list(exc.records)
        except Exception as exc:  # noqa: BLE001 - display only: every stock waits for a later run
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
                except Exception as exc:  # noqa: BLE001 - the stocks wait: a split's fake move must not be stored
                    counts["settle_split_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
                else:
                    missing = sum(1 for s in priced if s not in events)
                    if missing:
                        counts["settle_unchecked"] = missing
            results = {}
            for row in rows:
                gave_up = sessions_after(Market.US, row["result_day"], GIVE_UP) <= through
                results[row["id"]] = (row_result(row, bars[row["symbol"]], events.get(row["symbol"]), gave_up), gave_up)
            settled = [row for row in rows if results[row["id"]][0].get("status") == "settled"]
            day_bars = _minute_bars(minutes, settled, counts) if minutes is not None and settled else {}
            for row in rows:
                fields, gave_up = results[row["id"]]
                if fields.get("status") == "settled" and minutes is not None:
                    got = day_bars.get(row["result_day"])
                    if got is None and not gave_up:
                        fields = {}  # the one-minute fetch failed: wait for a later run
                    elif got is not None and got.get(row["symbol"]):
                        fields = _with_listed_high(fields, row, got[row["symbol"]])
                if not fields:
                    counts["open"] += 1
                    continue
                updates.append((row["id"], fields))
                counts[fields["status"]] += 1
    with conn.transaction():
        for row_id, fields in updates:
            store.settle_row(conn, row_id, **fields)
        for day in days:
            counts["days_settled"] += store.close_day(conn, day)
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
    news: NewsFetch | None = None,
    minutes: SipFetch | None = None,
    bars: SipFetch | None = None,
) -> dict:
    """Settle at `now_utc`, then build the slot open when the settle is done, if it is not stored; returns the
    summary (see the module docstring). `news` None checks no headlines; `minutes` None (no Alpaca keys) settles
    without the high from the listing; `bars` None leaves a morning without Yahoo's pre-market bars not built (a
    failed build). `now` is the wall clock (by default the real one): read after the settle for the slot due and its
    cutoff, and again after the scan. The first statement reads premarket_mover_builds, so missing tables raise
    psycopg.errors.UndefinedTable before any fetch."""
    started = clock()
    wall = now or _wall_clock
    if splits is None:
        splits = runner_splits(training_download, now_utc.astimezone(ET).date())
    summary = settle(conn, now_utc, fetch_bars or YFinanceBars().fetch, splits, minutes)
    due = due_build(wall())  # the settle can take a while: the scan starts now, not at `now_utc`
    if due is None:
        summary.update(built=None, skipped="nothing due")
    elif store.build_stored(conn, due.day, due.slot):
        summary.update(built=None, skipped=f"{due.label} is stored")
    else:
        universe = [listing for listing in repo.daytrade_listings(conn) if listing.market is Market.US]
        summary.update(build(conn, due, universe, scanner or _yahoo_scanner, splits, wall, news, bars))
    summary["seconds"] = round(clock() - started, 1)
    return summary


def _yahoo_scanner(symbols: Sequence[str]) -> Scan:
    return yahoo_scan(YahooClient(), symbols)


def _wall_clock() -> datetime:
    return datetime.now(UTC)


def _yahoo_news(symbol: str, since: datetime, until: datetime) -> dict | None:
    return latest_between(_http_get, symbol, since, until)


def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)  # it logs an ERROR line per 404
    try:
        with connect(os.environ["DATABASE_URL"]) as conn:
            summary = run_job(conn, datetime.now(UTC), news=_yahoo_news, minutes=alpaca.from_env("1Min"),
                              bars=alpaca.from_env("5Min"))
    except psycopg.errors.UndefinedTable:  # migration 0030 not applied yet: not a failure
        summary = {"skipped": MISSING}
    print(json.dumps(summary))
    return 1 if "failed" in summary else 0


if __name__ == "__main__":
    sys.exit(main())
