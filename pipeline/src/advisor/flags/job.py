"""The After-hours flags job: settle the nights due, read the thin mark's dollars, the 8:00 PM prices and the result
days' sessions, then build the night's list.

A night is a US session T and the next session D (`advisor.flags.rule`). Its list is built every five minutes while
its window is open: from T's close plus OPEN_AFTER to EVENING_END (8:10 PM), then on D from MORNING_FROM (4:00 AM) to
MORNING_END (7:10 AM) New York time, so a Friday night carries on at 4:00 AM on Monday. The bars still stop at 8:00 PM
and 7:00 AM (`rule.windows`): the ends leave ten minutes of slack so a late or lost last start (8:01 PM, 7:01 AM) is
made up by the next one. Nothing is due on a day without a US session or outside those hours, so a start in the other
DST offset's hour does nothing. Each build scans the US universe with Yahoo's spark pass, reads each stock's night at
the build's cutoff (the scan's start, read after the settle and the readings) and stores the stocks that met the rule
and are not on the night's list yet, each at the cutoff and its last price; a stock already listed keeps its first
row. A new stock with a split dated after T and on or before D is kept off; so is one up MOVE_CHECK or more that the
split check did not answer for. Nothing is written when Yahoo answered for fewer than FAILED_BELOW of the universe (a
later start tries again); under PARTIAL_BELOW the build is stored and marked partial.

On a morning when Yahoo sends no pre-market bars (2026-12-24, an early close: every morning build read
`morning_answers` 0 and added no flag), D's morning bars are read from Alpaca's consolidated five-minute bars: a
morning build whose answers hold a morning bar for fewer than NO_BARS_BELOW of the answered stocks asks Alpaca for
the stocks in the price band, from 4:00 AM to the cutoff less `alpaca.LAG` (the free plan's delay), from the build at
which Alpaca's first bar is that old (4:21 AM). A flag found so is listed at the build's cutoff, at the last price
Alpaca had by then (at least 16 minutes old). Such a build fails, and writes nothing, without Alpaca's keys, when
its request fails, or when Alpaca too has a morning bar for fewer than NO_BARS_BELOW of the stocks asked.

Each run, in this order:

1. `settle`: every open flag of a night whose D is past 9:50 AM New York (`results.settle_through`) is settled from
   Alpaca's consolidated one-minute bars (`results.result`: the high from the first whole minute after the listing;
   one request a night from T's close to D's 9:30 AM), voided by a
   split dated after T and on or before D, or `no_price` once its request has failed or its split check had no
   answer until GIVE_UP sessions after D. A night is marked settled once none of its flags is open.
2. `fill_dollars`: the dollars traded by each flag and Alpaca's price at its listing, read once the listing is at
   least `alpaca.LAG` old (one request a night, never past D's 9:30 AM), settled flags included.
3. `fill_eight`: the 8:00 PM reading of each open flag first listed before 8:00 PM, read once 8:00 PM is `alpaca.LAG`
   old (from 8:16 PM; one request a night, T's close to 8:00 PM): its price then and, only when that is EIGHT_MOVE or
   more over the base, its shares outstanding from Yahoo and whether it had a reverse split in the
   EIGHT_SHARES_SESSIONS sessions before.
4. `fill_day`: the open, the high with its time and the close of D's regular session for each settled flag, read once
   D's close is `alpaca.LAG` old (one request a night, the newest DAY_NIGHTS nights a run); skipped, and the summary
   says so, before migration 0048.
5. `build`, when a window is open.

Without Alpaca's keys flags are still listed and the summary says what was skipped. Run as `python -m
advisor.flags.job` with DATABASE_URL (and ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY) set. It prints one JSON summary
line and exits 0 when nothing is due, when it built, settled or read, and while the tables are missing
(`{"skipped": "tables missing: apply migration 0035"}`); 1 on a failed build (no stocks, too few answered, or a
morning without bars from Yahoo and from Alpaca); an
unexpected error is raised. Display only: nothing here places an order or sends an alert, and nothing says what a
price will do.

Specs: docs/superpowers/specs/2026-12-17-afterhours-flags-design.md ("The job and its schedule") and
docs/superpowers/specs/2026-12-29-flags-pre-open-design.md (`fill_day`).
"""

import json
import logging
import os
import sys
import time
from collections import defaultdict
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any

import psycopg

from advisor.daytrade.bars import OPEN, YahooClient
from advisor.daytrade.scan import Listing
from advisor.extended.job import ERROR_CHARS, Clock, Scanner
from advisor.extended.rule import FAILED_BELOW, MOVE_CHECK, PARTIAL_BELOW, TOLERANCE, split_between
from advisor.extended.scan import BAR, PRE_START, Scan, yahoo_scan
from advisor.flags import alpaca, results, store
from advisor.flags.alpaca import LAG, SipBar, SipFetch, error_line
from advisor.flags.rule import Flag, Night, Seen, flag, in_band, on_bars, seen
from advisor.models import ET, Market
from advisor.run import runner_splits
from advisor.runners.live import Splits
from advisor.schedule import market_close_et, previous_sessions, sessions_after
from advisor.spikes.floats import (  # private on purpose: the share-count check is shared from there
    YahooSummary,
    _float_of,
)
from advisor.spikes.live import GIVE_UP
from advisor.spikes.rule import SplitEvents
from advisor.store import repo
from advisor.store.db import connect
from advisor.training.prices import training_download

log = logging.getLogger(__name__)

OPEN_AFTER = timedelta(minutes=5)  # T's list opens this long after its close: the first bar is complete then
EVENING_END = dtime(20, 10)  # no evening build from here: the 7:55 PM bar ended at 8:00; an 8:06 start still builds
MORNING_FROM = dtime(4, 0)
MORNING_END = dtime(7, 10)  # no morning build from here: the 6:55 AM bar ended at 7:00; a 7:06 start still builds
# A morning build with a morning bar for fewer of the answered stocks reads Alpaca's bars instead: 7.7% had one at
# the 4:21 AM build of 2026-12-23 and more at every later one, none on 2026-12-24.
NO_BARS_BELOW = 0.02
EIGHT_MOVE = 0.40  # a flag this far over its base at 8:00 PM has its shares and its splits read too
EIGHT_SHARES_SESSIONS = 60  # its reverse split counts when dated at most this many sessions before T, T included
DAY_NIGHTS = 3  # the day's result is read for at most this many nights a run, the newest first
MISSING = "tables missing: apply migration 0035"
DAY_MISSING = "apply migration 0048"
NO_KEYS = "no Alpaca keys"

# The day's result of a stock without a bar that session.
NO_DAY = {"day_open": None, "day_high": None, "day_high_at": None, "day_close": None}

# A symbol's shares outstanding, None when the source has none; it may raise.
Shares = Callable[[str], float | None]


@dataclass(frozen=True)
class Due:
    """A build to make: its night and its cutoff (the scan's start)."""

    night: Night
    cutoff: datetime

    @property
    def label(self) -> str:
        return f"{self.night.night.isoformat()} {self.cutoff.astimezone(ET):%H:%M}"


def due_build(now_utc: datetime) -> Due | None:
    """The night whose window is open at `now_utc`, New York time; None outside both windows or on a day without a
    US session. `cutoff` is `now_utc`."""
    now = now_utc.astimezone(ET)
    today = now.date()
    close = market_close_et(today)
    if close is None:
        return None
    if MORNING_FROM <= now.time() < MORNING_END:
        before = previous_sessions(today - timedelta(days=1), 1)[0]
        return Due(Night(before, today, market_close_et(before)), now_utc)
    if datetime.combine(today, close, tzinfo=ET) + OPEN_AFTER <= now and now.time() < EVENING_END:
        return Due(Night(today, sessions_after(Market.US, today, 1), close), now_utc)
    return None


def _read(symbol: str, resp: Mapping[str, Any], night: Night, cutoff: datetime) -> Seen | None:
    """`seen`, or None (logged) when this symbol's answer is a shape not foreseen: the others still count."""
    try:
        return seen(resp, night, cutoff)
    except Exception:
        log.warning("after-hours flags answer for %s not understood", symbol, exc_info=True)
        return None


def list_rows(
    due: Due,
    found: Mapping[str, Flag],
    names: Mapping[str, str | None],
    listed: Collection[str],
    events: Mapping[str, SplitEvents] | None,
) -> tuple[int, list[dict]]:
    """How many new stocks were dropped, and the store.FLAG_COLUMNS rows of the rest, by symbol (nothing is written
    here). A stock in `listed` is already on the night's list and is neither.

    A new stock with a split dated after T and on or before D is dropped; so is one whose met or listed price is up
    MOVE_CHECK or more and that the split check did not answer for (`events` None: the check failed; or a symbol it
    leaves out), since a reverse split may not be in Yahoo's events yet. The name is Yahoo's, else the universe's.
    """

    def drop(symbol: str) -> bool:
        f = found[symbol]
        checked = None if events is None else events.get(symbol)
        if checked is None:
            return max(f.met_price, f.listed_price) / f.base - 1 >= MOVE_CHECK - TOLERANCE
        return split_between(checked, due.night.night, due.night.result_day)

    new = [s for s in sorted(found) if s not in listed]
    dropped = {s for s in new if drop(s)}
    rows = []
    for symbol in new:
        if symbol in dropped:
            continue
        f = found[symbol]
        rows.append({
            "night": due.night.night, "symbol": symbol, "name": f.name or names.get(symbol), "base": f.base,
            "met_at": f.met_at, "met_price": f.met_price, "met_bars": f.met_bars, "listed_at": due.cutoff,
            "listed_price": f.listed_price, "listed_move": f.listed_move,
        })
    return len(dropped), rows


def build(
    conn: psycopg.Connection,
    due: Due,
    universe: Sequence[Listing],
    scanner: Scanner,
    splits: Splits,
    alpaca: bool,
    bars: SipFetch | None = None,
) -> dict:
    """Scan the universe and store the build `due` in one transaction after all reading. Returns the summary keys:
    `built` (the label, else None), `universe`, `answered`, `partial`, `evening_answers` and `morning_answers` (the
    answered stocks with a traded window bar in T's after hours, and in D's 4:00 to 7:00 AM: 0 in an evening build;
    summary only, never stored), `in_band`, `flagged` (every stock flagged at the cutoff, listed before or not),
    `dropped_split` and `listed` (new rows stored); `failed_requests`, `scan_stopped`, `split_error` and
    `split_unchecked` when they apply; `failed` on a failed build (no stocks, or too few answered): nothing is written
    then. `alpaca` is whether Alpaca's keys are set, stored on the night.

    A morning build that Yahoo gave no morning bars (`_morning_blank`) reads them with `bars`, Alpaca's five-minute
    fetch (`_morning_on_alpaca`): `morning_source` is then "alpaca" and `alpaca_bars` the stocks asked with a morning
    bar there (`morning_answers` stays Yahoo's count); `failed`, with `fallback_error` naming a failed request, when
    that cannot be done."""
    names = {listing.symbol: listing.name for listing in universe}
    symbols = sorted(names)
    summary: dict = {"built": None, "universe": len(symbols)}
    if not symbols:
        summary["failed"] = "no active US stocks in symbols"
        return summary

    scan = scanner(symbols)
    read = {s: _read(s, resp, due.night, due.cutoff) for s, resp in scan.answers.items() if s in names}
    answered_seen = {s: v for s, v in read.items() if v is not None}
    answered = len(answered_seen)
    partial = answered < PARTIAL_BELOW * len(symbols)
    # the window bars are in time order, T's evening before D's morning: the first and the last tell which parts traded
    evening = sum(1 for v in answered_seen.values() if v.bars and v.bars[0][0].date() == due.night.night)
    morning = sum(1 for v in answered_seen.values() if _has_morning(v, due.night))
    summary.update(answered=answered, partial=partial, evening_answers=evening, morning_answers=morning)
    if scan.failed:
        summary["failed_requests"] = scan.failed
    if scan.stopped:
        summary["scan_stopped"] = True
    if answered < FAILED_BELOW * len(symbols):
        summary["failed"] = f"Yahoo answered for only {answered} of {len(symbols)} stocks"
        return summary
    if _morning_blank(due, morning, answered):
        filled = _morning_on_alpaca(due, answered_seen, morning, bars, summary)
        if filled is None:
            return summary
        answered_seen = filled

    band = sum(1 for v in answered_seen.values() if in_band(v))
    flagged = {s: f for s, v in sorted(answered_seen.items()) if (f := flag(v)) is not None}
    listed = store.listed_symbols(conn, due.night.night)
    new = [s for s in flagged if s not in listed]
    events: dict[str, SplitEvents] | None = {}
    if new:
        try:
            events = dict(splits(new))
        except Exception as exc:  # noqa: BLE001 - display only: a failed split check drops only the unchecked +300%
            events = None
            summary["split_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
        else:
            unchecked = sum(1 for s in new if s not in events)
            if unchecked:
                summary["split_unchecked"] = unchecked

    dropped, rows = list_rows(due, flagged, names, listed, events)
    made = {"night": due.night.night, "result_day": due.night.result_day, "close_at": due.night.close_at,
            "cutoff": due.cutoff, "universe": len(symbols), "answered": answered, "in_band": band,
            "flagged": len(flagged), "dropped_split": dropped, "partial": partial, "alpaca": alpaca}
    with conn.transaction():
        stored = store.store_build(conn, made, rows)
    summary.update(built=due.label, in_band=band, flagged=len(flagged), dropped_split=dropped, listed=stored)
    return summary


def _has_morning(v: Seen, night: Night) -> bool:
    """Whether the stock has a window bar in D's morning (the bars are in time order, T's evening first)."""
    return bool(v.bars) and v.bars[-1][0].astimezone(ET).date() == night.result_day


def _morning_blank(due: Due, morning: int, answered: int) -> bool:
    """Whether Yahoo sent no morning bars to a build that should have them: `morning` is under NO_BARS_BELOW of the
    `answered` stocks at a cutoff by which Alpaca's first morning bar is complete and `LAG` old (4:21 AM on D; never
    in an evening build)."""
    first_done = datetime.combine(due.night.result_day, PRE_START, tzinfo=ET) + BAR
    return due.cutoff - LAG >= first_done and morning < NO_BARS_BELOW * answered


def _morning_on_alpaca(
    due: Due, read: Mapping[str, Seen], morning: int, bars: SipFetch | None, summary: dict,
) -> dict[str, Seen] | None:
    """`read` with D's morning bars of the stocks in the price band taken from Alpaca's five-minute bars, from 4:00 AM
    to the cutoff less `LAG` (`rule.on_bars`); None, with `summary["failed"]` set, when there is no fetch, when it
    raised (named under `fallback_error`), or when it has a morning bar for fewer than NO_BARS_BELOW of the stocks
    asked. A stock outside the band is never flagged and is not asked."""
    blank = f"Yahoo sent a morning bar for only {morning} of {len(read)} stocks"
    if bars is None:
        summary["failed"] = blank
        return None
    asked = sorted(s for s, v in read.items() if in_band(v))
    cutoff = due.cutoff - LAG
    try:
        got = bars(asked, datetime.combine(due.night.result_day, PRE_START, tzinfo=ET), cutoff)
    except Exception as exc:  # noqa: BLE001 - the build fails with both sources named, never the request
        summary.update(failed=blank, fallback_error=error_line(exc)[:ERROR_CHARS])
        return None
    filled = {s: on_bars(read[s], got.get(s) or (), due.night, cutoff) for s in asked}
    with_bars = sum(1 for v in filled.values() if _has_morning(v, due.night))
    summary.update(morning_source="alpaca", alpaca_bars=with_bars)
    if with_bars < max(1.0, NO_BARS_BELOW * len(asked)):
        summary["failed"] = f"{blank}, Alpaca for only {with_bars} of {len(asked)}"
        return None
    return {**read, **filled}


def _night_of(row: Mapping[str, Any]) -> Night:
    """The night of a stored row (with `night`, `result_day` and `close_at`)."""
    return Night(row["night"], row["result_day"], row["close_at"].astimezone(ET).time())


def _open_of(day: date) -> datetime:
    return datetime.combine(day, OPEN, tzinfo=ET)


def row_result(
    row: Mapping[str, Any], bars: Sequence[SipBar] | None, events: SplitEvents | None, gave_up: bool,
) -> dict:
    """A flag's settle fields (store.SETTLE_FIELDS), or {} while it waits. `void` on a split dated after T and on or
    before D; with no bars (no keys, or a failed request) or no split answer it waits, and is `no_price` once
    `gave_up`; otherwise its result from the bars (`results.result`, the flag price kept when there are none)."""
    if events is not None and split_between(events, row["night"], row["result_day"]):
        return {"status": "void"}
    if bars is None or events is None:
        return {"status": "no_price"} if gave_up else {}
    return results.result(bars, _night_of(row), row["listed_at"], float(row["listed_price"]))


def _by_night(rows: Sequence[Mapping[str, Any]]) -> dict[date, list[Mapping[str, Any]]]:
    out: dict[date, list[Mapping[str, Any]]] = defaultdict(list)
    for row in rows:
        out[row["night"]].append(row)
    return out


def settle(conn: psycopg.Connection, now_utc: datetime, fetch: SipFetch | None, splits: Splits) -> dict:
    """Settle the open flags of every night whose D is past 9:50 AM New York, and mark each such night settled once
    none of its flags is open (a night that flagged nothing is marked when it is due).

    One `fetch` a night, from T's close to D's 9:30 AM, for its open flags: a failed request is named under
    `settle_error` and that night's flags wait; without keys (`fetch` None) every flag waits, named under
    `settle_skipped`. One `splits` call for the flags that can settle now (bars answered, or given up): an error is
    named under `settle_split_error` and those flags wait (or are `no_price` once given up); a symbol its answer
    leaves out is counted under `settle_unchecked`. Writes in one transaction. The first statement reads
    afterhours_flag_nights, so missing tables raise psycopg.errors.UndefinedTable before any fetch."""
    through = results.settle_through(now_utc)
    nights = store.nights_to_settle(conn, through)
    rows = store.open_rows(conn, through)
    counts: dict = {"settled": 0, "void": 0, "no_price": 0, "open": 0, "nights_settled": 0}
    updates: list[tuple[int, dict]] = []
    if rows:
        answers: dict[date, Mapping[str, list[SipBar]] | None] = {}
        if fetch is None:
            counts["settle_skipped"] = NO_KEYS
        else:
            for night, its in _by_night(rows).items():
                symbols = sorted({row["symbol"] for row in its})
                try:
                    answers[night] = fetch(symbols, its[0]["close_at"], _open_of(its[0]["result_day"]))
                except Exception as exc:  # noqa: BLE001 - display only: the night's flags wait for a later run
                    counts["settle_error"] = error_line(exc)

        def bars_of(row: Mapping[str, Any]) -> list[SipBar] | None:
            got = answers.get(row["night"])
            return None if got is None else list(got.get(row["symbol"], []))

        give_up_day = {day: sessions_after(Market.US, day, GIVE_UP) for day in {row["result_day"] for row in rows}}
        gave_up = {row["id"]: give_up_day[row["result_day"]] <= through for row in rows}
        asked = sorted({row["symbol"] for row in rows if bars_of(row) is not None or gave_up[row["id"]]})
        events: Mapping[str, SplitEvents] | None = {}
        if asked:
            try:
                events = dict(splits(asked))
            except Exception as exc:  # noqa: BLE001 - the flags wait: a split's fake move must not be stored
                events = None
                counts["settle_split_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
            else:
                missing = sum(1 for s in asked if s not in events)
                if missing:
                    counts["settle_unchecked"] = missing
        for row in rows:
            checked = None if events is None else events.get(row["symbol"])
            fields = row_result(row, bars_of(row), checked, gave_up[row["id"]])
            if not fields:
                counts["open"] += 1
                continue
            updates.append((row["id"], fields))
            counts[fields["status"]] += 1
    with conn.transaction():
        for row_id, fields in updates:
            store.settle_row(conn, row_id, **fields)
        for night in nights:
            counts["nights_settled"] += store.close_night(conn, night["night"])
    return counts


def fill_dollars(conn: psycopg.Connection, now_utc: datetime, fetch: SipFetch | None) -> dict:
    """Read the thin mark of every open or settled flag listed at least `LAG` ago whose dollars are not read yet: the
    dollars traded by its met bar (`results.dollars_by`), Alpaca's price at its listing (`results.sip_price_at`), and
    its pullback and range by the met bar (`results.pullback_by`, `results.range_by`; None without a complete bar, the
    range also with only one), all in the same once-only write.

    One `fetch` a night, from T's close to `LAG` ago (never past D's 9:30 AM). Returns {} when nothing is due;
    `dollars_skipped` without keys; else `dollars_filled` (rows written, in one transaction) and `dollars_error`
    naming a night whose request failed (its flags wait for a later run)."""
    ready = now_utc - LAG
    rows = store.dollars_due(conn, ready)
    if not rows:
        return {}
    if fetch is None:
        return {"dollars_skipped": NO_KEYS}
    out: dict = {}
    writes: list[tuple[int, float, float | None, float | None, float | None]] = []
    for its in _by_night(rows).values():
        night = _night_of(its[0])
        symbols = sorted({row["symbol"] for row in its})
        try:
            got = fetch(symbols, its[0]["close_at"], min(ready, _open_of(night.result_day)))
        except Exception as exc:  # noqa: BLE001 - display only: the night's flags wait for a later run
            out["dollars_error"] = error_line(exc)
            continue
        for row in its:
            bars = got.get(row["symbol"], [])
            met_at = row["met_at"]
            writes.append((row["id"], results.dollars_by(bars, night, met_at),
                           results.sip_price_at(bars, night, row["listed_at"]),
                           results.pullback_by(bars, night, met_at), results.range_by(bars, night, met_at)))
    with conn.transaction():
        for row_id, dollars, price, pullback, ah_range in writes:
            store.set_dollars(conn, row_id, dollars, price, pullback, ah_range)
    return {"dollars_filled": len(writes), **out}


def yahoo_shares(open_summary: Callable[[], YahooSummary] = YahooSummary.open) -> Shares:
    """Yahoo's `sharesOutstanding`, on a session opened at the first symbol asked (most runs ask none). A session that
    does not open is that symbol's error, and the next symbol tries again."""
    summary: YahooSummary | None = None

    def shares(symbol: str) -> float | None:
        nonlocal summary
        if summary is None:
            summary = open_summary()
        return summary.info(symbol).get("sharesOutstanding")

    return shares


def reverse_split_by(events: SplitEvents, night: date) -> bool:
    """Whether a reverse split (a ratio under 1: 0.04 is 1-for-25) is dated from EIGHT_SHARES_SESSIONS sessions before
    `night` through `night`."""
    first = previous_sessions(night, EIGHT_SHARES_SESSIONS + 1)[0]
    return any(ratio < 1 and first <= day <= night for day, ratio in events)


def fill_eight(
    conn: psycopg.Connection, now_utc: datetime, fetch: SipFetch | None, splits: Splits, shares: Shares,
) -> dict:
    """Read each due flag (`store.eight_due`: open, first listed before 8:00 PM, 8:00 PM at least `LAG` ago) at
    8:00 PM, once: its price then (`results.price_at_eight`; None when nothing traded) and, only when that is
    EIGHT_MOVE or more over the base, its shares outstanding (`shares`; None unless a count above 0) and whether it
    had a reverse split (`reverse_split_by`).

    One `fetch` a night, from T's close to 8:00 PM, and one `splits` call for all the flags that need it. A flag whose
    shares could not be read waits for a later run, until D's 9:30 AM open: from then on it is stored without them. A
    failed split check, or a symbol its answer leaves out, is stored as unknown (None).

    Returns {} when nothing is due; `eight_skipped` without keys; else `eight_filled` (rows written, in one
    transaction) and `eight_up40` (those EIGHT_MOVE or more over the base), with `eight_error` naming a night whose
    request failed (its flags wait), `eight_split_error` a failed split check and `eight_waiting` the flags waiting
    for their shares, when they apply."""
    ready = now_utc - LAG
    rows = store.eight_due(conn, ready)
    if not rows:
        return {}
    if fetch is None:
        return {"eight_skipped": NO_KEYS}
    out: dict = {}
    waiting = 0
    writes: list[tuple[int, float | None, float | None, bool | None]] = []
    up: list[tuple[Mapping[str, Any], float, float | None]] = []  # the flags up enough: row, price, shares
    for its in _by_night(rows).values():
        night = _night_of(its[0])
        symbols = sorted({row["symbol"] for row in its})
        try:
            got = fetch(symbols, night.close_at, results.eight_pm(night))
        except Exception as exc:  # noqa: BLE001 - display only: the night's flags wait for a later run
            out["eight_error"] = error_line(exc)
            continue
        for row in its:
            price = results.price_at_eight(got.get(row["symbol"], []), night)
            if price is None or price / float(row["base"]) - 1 < EIGHT_MOVE - TOLERANCE:
                writes.append((row["id"], price, None, None))
                continue
            try:
                count = _float_of(shares(row["symbol"]))
            except Exception as exc:  # noqa: BLE001 - display only: the flag waits, or is stored without its shares
                log.warning("after-hours flags: no shares outstanding for %s: %s", row["symbol"],
                            f"{type(exc).__name__}: {exc}"[:ERROR_CHARS])
                if now_utc < _open_of(night.result_day):
                    waiting += 1
                    continue
                count = None
            up.append((row, price, count))
    if up:
        events: Mapping[str, SplitEvents] = {}
        try:
            events = dict(splits(sorted({row["symbol"] for row, _, _ in up})))
        except Exception as exc:  # noqa: BLE001 - display only: the split leg is stored as unknown
            out["eight_split_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
        for row, price, count in up:
            checked = events.get(row["symbol"])
            writes.append((row["id"], price, count,
                           None if checked is None else reverse_split_by(checked, row["night"])))
    if waiting:
        out["eight_waiting"] = waiting
    with conn.transaction():
        for write in writes:
            store.set_eight(conn, *write)
    return {"eight_filled": len(writes), "eight_up40": len(up), **out}


def fill_day(conn: psycopg.Connection, now_utc: datetime, fetch: SipFetch | None) -> dict:
    """Read the regular session of the result day (`results.day_result`) of every settled flag it is not read for yet
    (`store.day_due`), once: the newest DAY_NIGHTS nights whose result day's close (1:00 PM on an early close) is at least
    `LAG` old. A stock with no bar in an answered request is stored empty and not asked again.

    One `fetch` a night, from the result day's 9:30 AM to its close. Returns {} when nothing is due; `day_skipped`
    without keys or before migration 0048; else `day_filled` (rows written, in one transaction) and `day_error` naming a
    night whose request failed (its flags wait for a later run)."""
    try:
        rows = store.day_due(conn, now_utc.astimezone(ET).date())
    except psycopg.errors.UndefinedColumn:  # migration 0048 not applied yet: the rest of the job still runs
        return {"day_skipped": DAY_MISSING}
    due: list[tuple[date, dtime, list[Mapping[str, Any]]]] = []  # result day, its close, its flags; newest first
    for its in _by_night(rows).values():
        day = its[0]["result_day"]
        close = market_close_et(day)
        if close is not None and datetime.combine(day, close, tzinfo=ET) + LAG <= now_utc:
            due.append((day, close, its))
            if len(due) == DAY_NIGHTS:
                break
    if not due:
        return {}
    if fetch is None:
        return {"day_skipped": NO_KEYS}
    out: dict = {}
    writes: list[tuple[int, dict]] = []
    for day, close, its in due:
        symbols = sorted({row["symbol"] for row in its})
        try:
            got = fetch(symbols, _open_of(day), datetime.combine(day, close, tzinfo=ET))
        except Exception as exc:  # noqa: BLE001 - display only: the night's flags wait for a later run
            out["day_error"] = error_line(exc)
            continue
        writes.extend((row["id"], results.day_result(got.get(row["symbol"], []), day, close) or NO_DAY) for row in its)
    with conn.transaction():
        for row_id, fields in writes:
            store.set_day(conn, row_id, **fields)
    return {"day_filled": len(writes), **out}


def run_job(
    conn: psycopg.Connection,
    now_utc: datetime,
    *,
    scanner: Scanner | None = None,
    fetch: SipFetch | None = None,
    minutes: SipFetch | None = None,
    splits: Splits | None = None,
    shares: Shares | None = None,
    now: Clock | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> dict:
    """Settle, read the dollars, the 8:00 PM prices and the result days' sessions at `now_utc`, then build the night whose
    window is open; returns the summary (see the module docstring) with `seconds`. `fetch` asks the five-minute bars (the
    dollars, the pullback and the range, the 8:00 PM price, the result day's session, and D's morning bars on a morning
    Yahoo sends none), `minutes` the
    one-minute bars the settle reads; None means no Alpaca keys. `shares` answers a symbol's shares outstanding (by
    default Yahoo's, `yahoo_shares`). `now` is the wall clock (by default the real one), read after the settle and
    the readings for the night due and the cutoff. The first statement reads afterhours_flag_nights, so missing
    tables raise psycopg.errors.UndefinedTable before any fetch."""
    started = clock()
    wall = now or _wall_clock
    if splits is None:
        made = runner_splits(training_download, now_utc.astimezone(ET).date())
        assert made is not None  # runner_splits answers None only without a downloader
        splits = made
    summary = settle(conn, now_utc, minutes, splits)
    summary.update(fill_dollars(conn, now_utc, fetch))
    summary.update(fill_eight(conn, now_utc, fetch, splits, shares or yahoo_shares()))
    summary.update(fill_day(conn, now_utc, fetch))
    due = due_build(wall())  # the settle and the readings can take a while: the scan starts now
    if due is None:
        summary.update(built=None, skipped="nothing due")
    else:
        universe = [listing for listing in repo.daytrade_listings(conn) if listing.market is Market.US]
        summary.update(build(conn, due, universe, scanner or _yahoo_scanner, splits, fetch is not None, fetch))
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
            summary = run_job(conn, datetime.now(UTC), fetch=alpaca.from_env(), minutes=alpaca.from_env("1Min"))
    except psycopg.errors.UndefinedTable:  # migration 0035 not applied yet: not a failure
        summary = {"skipped": MISSING}
    print(json.dumps(summary))
    return 1 if "failed" in summary else 0


if __name__ == "__main__":
    sys.exit(main())
