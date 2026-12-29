"""The After-hours forecast job: build tonight's 4:10 PM list when it is due, else name a missed night once, then
settle the evenings that are over and label the nights it kept.

Night T is a full US session (a 4:00 PM close; no night on an early close). Its forecast is due from DUE_FROM
(4:10 PM ET) until BUILD_BY (4:45 PM ET) on T and is built once. The scan starts no earlier than SCAN_FROM (4:11 PM,
so Yahoo has closed the 4:05 bar: a run that starts sooner waits), and no bar starting at or after CUTOFF (4:10 PM)
is read. A build that would end at or after 4:45 PM writes nothing and fails: the list would arrive too far into the
evening it forecasts. Past 4:45 PM an unstored night is missed: the first run after it stores a marker (no stocks)
and its summary names the night under `missed`, once; later runs find it stored. The build runs before the settle:
it is due for 35 minutes, the settle can wait.

Build:
1. One Yahoo spark pass over the active US stocks (the lists' two days of 5-minute closes with the pre- and
   after-hours bars). A stock is answered when Yahoo gives its close on T (`meta.regularMarketTime` on T, as the
   lists). T's close is the scan's (`regularMarketPrice`), never the daily bars'; a close that is not a positive
   number is counted under `dropped["error"]` and never scored. The price by 4:10 (P0) is the last traded close of
   T's 4:00 and 4:05 PM bars (the lists' Reading cut at 4:10), else T's close.
2. Daily bars, DAILY_REACH back through T (forecast.yahoo_daily: auto_adjust=False, actions=True, the study's
   source), for the answered stocks with a regular trade by the 3:25 PM bar and P0 in the $0.20-$20 band.
3. Each stock is scored (afterhours_rule.score: the dollar-volume rule, no split T-5..T, the 15% checks; the inputs
   read T's bars through the 3:25 PM bar and the daily bars through T-1) and given its chance (afterhours_model). A
   stock passes the dollar-volume rule when T-1's dollar volume is a finite number >= 0 and either it or T's dollar
   volume (the scan's `regularMarketVolume` x T's close; no usable volume: T-1 alone) is at least $250,000. The
   summary counts, beside `scored`, `sameday` (scored stocks whose T-1 dollar volume is under $250,000: in on T's
   volume alone) and `no_day_volume` (stocks asked for daily bars whose answer has no usable volume, or a volume of
   0: each traded by 3:25 PM, so 0 is Yahoo not answering; such a stock qualifies on T-1 alone), with one warning
   line in the run's output when that is more than NO_DAY_VOLUME_WARN of the stocks asked; the night's
   `in_band` is still the scored stocks plus the split and check drops. Stored in one transaction: the CHANCE_TOP
   highest chances (chance_rank) and the MOVERS_TOP biggest movers at 3:30 PM (move_rank), one row per stock in
   either, each with P0 and its time and its likely high (afterhours_high, a fraction above P0; null when it cannot
   be computed: an error is logged, never fatal), and the night's row.
Nothing is written on a failed build: no active US stocks, Yahoo answered for fewer than FAILED_BELOW of the
universe, the daily fetch failed, its bars held T-1 for fewer than FAILED_BELOW of the stocks asked, or the build ran
past 4:45 PM. Fewer than PARTIAL_BELOW of either: stored and marked partial. One stock's answer of a shape not
foreseen, or a score that raises, is logged and counted under `dropped["error"]`, never fatal.

Yahoo can leave T-1's daily bar without a close through T's afternoon (2026-12-23: 12 of 3,079 stocks held it at
4:11 PM, and the night was missed). When its bars hold T-1 for fewer than PARTIAL_BELOW of the stocks asked and the
run has a fill (`main` gives it Alpaca's consolidated daily bars when its keys are set, as the morning run's), each
stock with daily bars but none on T-1 gets T-1's close and volume from it (raw prices: a split on T drops the stock
anyway), counted under `daily_filled`; the two limits then count Yahoo's bars and the filled ones together. A fill
that fails is named under `daily_fill_error` and changes nothing.

Settle, once T's after hours is over and SETTLE_FROM has come (8:30 PM ET on T; in practice the 9:10 PM dispatch, else
the next runs): one spark pass over the open rows' stocks gives each row T's traded bars from the 4:10 PM bar through
the 7:55 PM bar: afterhours_rule.evening_result (spiked, end, high; no trade from 4:10 on is `no_trade`, not a
spike). A row settled on a later day than T (late) also needs Yahoo's daily split events: one dated after T voids
it (on T itself none can be known, so no split check is asked). A row whose answer does not reach T, cannot be read
(one log line names the stock; counted under `settle_unreadable`), or, late, whose split check did not answer,
waits; GIVE_UP sessions after T it is `no_price`. A night is marked settled once none of its rows is open.

The check: over the first CHECK_NIGHTS (20) built nights of the running model (afterhours_model.VERSION; a night of
another model takes no place, so a retrained model starts its own check), once all are complete, the model's top 10
must have caught MORE spikes than the movers' top 10 (a tie fails). The run that completes them states it once, under
`check_20` (`model`, `movers`, `passed`).

A settle that fails all the same (a database error, a bug) is named under `settle_failed`; it never stops a build.

The kept nights (afterhours_keep, table afterhours_training_nights, migration 0045): once a night is stored, the
build keeps every stock it scored with its 16 inputs, not only the ones it lists (`kept`, how many), so the model can
be tested again on more nights. After the settle, each kept night whose evening is over and that has no outcomes yet
is labelled (`label`): one spark pass over its stocks, and the night is stored as labelled (`labelled`, the nights)
once the answers label at least keep.LABEL_MIN of them. With fewer it waits for a later run (`label_waiting`, how
many nights), and GIVE_UP sessions after T it is closed without outcomes (`label_gave_up`). A fetch that fails is
named under `label_error` and the night waits the same way. Neither step can stop a build or a settle: an error
from either is named under `keep_failed`, and while migration 0045 is missing both are skipped
(`keep_skipped`).

Run as `python -m advisor.extended.afterhours` with DATABASE_URL set. It prints one JSON summary line and exits 0
when nothing is due (a missed night included), when it built or settled, and while the tables are missing
(`{"skipped": "tables missing: apply migration 0028"}`); 1 on a failed build, a failed settle (`settle_failed`), a
night not kept or not labelled for an error of ours (`keep_failed`) or an unexpected error. Yahoo failing the
settle's fetch (`settle_error`) or the labels' (`label_error`) is not a failure: the rows and the night wait, as the
lists'. Display only: nothing here places an order, sizes a position or sends an alert.

Spec: docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md
"""

import json
import logging
import math
import os
import sys
import time
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any

import psycopg

from advisor.collectors.yfinance_bars import DayFill, day_fill
from advisor.daytrade.bars import CLOSE, YahooClient
from advisor.daytrade.scan import Listing
from advisor.extended import afterhours_high, afterhours_model
from advisor.extended import afterhours_keep as keep
from advisor.extended import afterhours_store as store
from advisor.extended.afterhours_rule import (
    Day410,
    Scored410,
    chance_order,
    evening_bars,
    evening_result,
    intraday,
    movers_order,
    reaches,
    score,
)
from advisor.extended.forecast import (
    DAILY_REACH,
    ERROR_CHARS,
    MAX_RANGE_DAYS,
    SPLIT_REACH,
    Clock,
    DailyFetch,
    Scanner,
    Spark,
    yahoo_daily,
)
from advisor.extended.forecast_rule import DailyRow
from advisor.extended.rule import DOLLAR_MIN, FAILED_BELOW, PARTIAL_BELOW
from advisor.extended.scan import Reading, Scan, post_window, reading, yahoo_scan
from advisor.flags import alpaca
from advisor.flags.alpaca import error_line
from advisor.models import ET, Market
from advisor.schedule import market_close_et, previous_sessions, sessions_after, sessions_between
from advisor.spikes.live import GIVE_UP
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN, TOLERANCE
from advisor.store import repo
from advisor.store.db import connect

log = logging.getLogger(__name__)

DUE_FROM, SCAN_FROM, BUILD_BY, SETTLE_FROM = dtime(16, 10), dtime(16, 11), dtime(16, 45), dtime(20, 30)
CUTOFF = dtime(16, 10)  # no bar starting at or after it is read by the build
CHANCE_TOP, MOVERS_TOP, CHECK_NIGHTS = 30, 10, 20
MISSING = "tables missing: apply migration 0028"
KEEP_MISSING = "table missing: apply migration 0045"
RAN_LATE = "the build ran past 4:45 PM"
LOOK_BACK = 10  # sessions searched back for the latest 4:00 PM close
NO_DAY_VOLUME_WARN = 0.05  # more than this share of the stocks asked without a usable day's volume: one warning


@dataclass(frozen=True)
class Night:
    """A forecast to build: night T and its cutoff."""

    day: date
    cutoff: datetime  # 4:10 PM ET on T


def _at(day: date, at: dtime) -> datetime:
    return datetime.combine(day, at, tzinfo=ET)


def _full_day(day: date) -> bool:
    """A US session with a 4:00 PM close (not a holiday, not an early close)."""
    return market_close_et(day) == CLOSE


def due_night(now_utc: datetime) -> Night | None:
    """The night due at `now_utc` by the calendar alone (the caller leaves it out once stored): today, when it is a
    4:00 PM-close session and DUE_FROM <= now < BUILD_BY."""
    now = now_utc.astimezone(ET)
    today = now.date()
    if not _at(today, DUE_FROM) <= now < _at(today, BUILD_BY) or not _full_day(today):
        return None
    return Night(today, _at(today, CUTOFF))


def missed_night(now_utc: datetime) -> date | None:
    """The latest 4:00 PM-close session whose BUILD_BY (4:45 PM ET) has passed: the night missed if not stored."""
    now = now_utc.astimezone(ET)
    for day in reversed(previous_sessions(now.date(), LOOK_BACK)):
        if _at(day, BUILD_BY) <= now and _full_day(day):
            return day
    return None


def settled_through(now_utc: datetime) -> date:
    """The latest session whose evening settles at `now_utc`: from its SETTLE_FROM (8:30 PM ET), 30 minutes after
    after hours ends."""
    now = now_utc.astimezone(ET)
    earlier, latest = previous_sessions(now.date(), 2)
    return latest if _at(latest, SETTLE_FROM) <= now else earlier


def _positive(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def _in_band(price: float) -> bool:
    return PRICE_MIN - TOLERANCE <= price <= PRICE_MAX + TOLERANCE


def _held(rows: Sequence[DailyRow], day: date) -> bool:
    return any(row.day == day and row.close > 0 for row in rows)


def _fill_prev(rows: dict[str, Sequence[DailyRow]], asked: Sequence[str], prev: date, fill: DayFill) -> int:
    """Give each asked stock that has daily bars but none held on `prev` that day's close and volume from `fill`
    (in day order, in place of a row on `prev` without a close); returns how many it gave. A stock with no daily
    bars is not asked: one day is no history. Raises what `fill` raises."""
    missing = [s for s in asked if rows.get(s) and not _held(rows[s], prev)]
    got = fill(missing, prev) if missing else {}
    filled = 0
    for symbol in missing:
        bar = got.get(symbol)
        if bar is None or not bar.close > 0:
            continue
        kept = [row for row in rows[symbol] if row.day != prev]
        rows[symbol] = sorted([*kept, DailyRow(prev, bar.close, bar.volume)], key=lambda row: row.day)
        filled += 1
    return filled


def _likely_high(symbol: str, features: Mapping[str, float | None]) -> float | None:
    """The stock's likely high (afterhours_high), None when it cannot be computed. An error is logged and the row is
    stored without an estimate: the night's list is still built."""
    try:
        return afterhours_high.likely_high(features)
    except Exception:  # noqa: BLE001 - display only: one stock's estimate must not stop the night
        log.warning("after-hours forecast likely high for %s not computed", symbol, exc_info=True)
        return None


def night_rows(
    night: Night,
    quotes: Mapping[str, Reading],
    scored: Mapping[str, Scored410],
    names: Mapping[str, str | None],
) -> list[dict]:
    """The stored rows: the CHANCE_TOP highest chances and the MOVERS_TOP biggest movers at 3:30 PM, one row per
    stock in either, by chance rank then move rank (nothing is written here), each with its likely high (None when
    it cannot be computed). `quotes` give P0's time and Yahoo's name; `names` the universe's, used without Yahoo's."""
    raw = {symbol: afterhours_model.raw_chance(s.features) for symbol, s in scored.items()}
    movers = movers_order(scored)
    by_chance = chance_order(raw, scored)
    chance_rank = {symbol: k for k, symbol in enumerate(by_chance[:CHANCE_TOP], 1)}
    move_rank = {symbol: k for k, symbol in enumerate(movers[:MOVERS_TOP], 1)}
    listed = sorted(set(chance_rank) | set(move_rank),
                    key=lambda symbol: (chance_rank.get(symbol, CHANCE_TOP + 1), move_rank.get(symbol, 0)))
    closed_at = _at(night.day, CLOSE)
    rows = []
    for symbol in listed:
        s, quote = scored[symbol], quotes[symbol]
        rows.append({
            "day": night.day, "symbol": symbol, "name": quote.name or names.get(symbol),
            "chance_rank": chance_rank.get(symbol), "move_rank": move_rank.get(symbol),
            "chance": afterhours_model.calibrated(raw[symbol]), "raw_chance": raw[symbol],
            "p0": s.p0, "p0_at": quote.price_at if s.has_ah else closed_at, "t_close": s.t_close,
            "day_change": s.day_change, "ah_move": s.ah_move, "dollar_volume": s.dollar_volume,
            "dollar_multiple": s.dollar_multiple, "likely_high": _likely_high(symbol, s.features),
        })
    return rows


def _keep(conn: psycopg.Connection, day: date, scored: Mapping[str, Scored410]) -> dict:
    """Keep the stored night's scored stocks (afterhours_keep): `kept`, how many, when they went in now. Never fatal,
    the night is already stored: an error is named under `keep_failed`, a missing table under `keep_skipped`."""
    try:
        kept = store.keep_night(conn, day, afterhours_model.VERSION, len(scored), keep.pack(keep.inputs(scored)))
    except psycopg.errors.UndefinedTable:  # migration 0045 not applied yet
        return {"keep_skipped": KEEP_MISSING}
    except Exception as exc:  # noqa: BLE001 - a study's data: it must not fail the night's list
        log.exception("after-hours forecast: the night's scored stocks were not kept")
        return {"keep_failed": f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]}
    return {"kept": len(scored)} if kept else {}


def build(
    conn: psycopg.Connection,
    night: Night,
    universe: Sequence[Listing],
    scanner: Scanner,
    daily: DailyFetch,
    now: Clock,
    fill: DayFill | None = None,
) -> dict:
    """Scan, fetch the daily bars, score and store night T's forecast (one transaction, after all reading).

    Returns the summary keys: `built` (T, when stored), `universe`, `answered`, `asked_daily`, `daily_on_prev`
    (Yahoo's bars on T-1), `in_band`, `dropped` (by reason), `scored`, `sameday`, `no_day_volume`, `partial`,
    `listed`; `daily_filled` (T-1 bars given by `fill`) or `daily_fill_error` when the fill was asked; `failed` on a
    failed build (nothing is written then); `already_stored` when another run stored the night first. A stored
    night's scored stocks are then kept (`_keep`: `kept`, else `keep_failed` or `keep_skipped`)."""
    names = {listing.symbol: listing.name for listing in universe}
    symbols = sorted(names)
    summary: dict = {"universe": len(symbols)}
    if not symbols:
        summary["failed"] = "no active US stocks in symbols"
        return summary
    t = night.day
    build_by = _at(t, BUILD_BY)
    prev = previous_sessions(t - timedelta(days=1), 1)[-1]
    prev_close = market_close_et(prev) or CLOSE
    window = post_window(t, night.cutoff)

    scan = scanner(symbols)
    answered = 0
    out: Counter[str] = Counter()
    read: dict[str, tuple[Reading, Day410]] = {}
    for symbol, resp in scan.answers.items():
        if symbol not in names:
            continue
        try:
            quote = reading(resp, t, window)
            day = None if quote is None else intraday(resp, t, prev, prev_close)
        except Exception:
            log.warning("after-hours forecast answer for %s not understood", symbol, exc_info=True)
            out["error"] += 1
            continue
        if quote is None:
            continue
        if not _positive(quote.base_close):  # never scored: as an unanswered stock, counted
            log.warning("after-hours forecast: T's close for %s is not a positive number (%r)", symbol,
                        quote.base_close)
            out["error"] += 1
            continue
        answered += 1  # Yahoo gave its close on T: the lists' answer
        if day is not None:
            read[symbol] = (quote, day)
    asked = sorted(s for s, (quote, day) in read.items()
                   if day.reg_n > 0 and _in_band(quote.price if quote.price is not None else quote.base_close))
    summary.update(answered=answered, asked_daily=len(asked))
    if scan.failed:
        summary["failed_requests"] = scan.failed
    if scan.stopped:
        summary["scan_stopped"] = True
    if now() >= build_by:
        summary["failed"] = RAN_LATE
        return summary
    if answered < FAILED_BELOW * len(symbols):
        summary["failed"] = f"Yahoo answered for only {answered} of {len(symbols)} stocks"
        return summary

    start = t - DAILY_REACH
    try:
        rows = dict(daily(asked, start, t)) if asked else {}
    except Exception as exc:  # noqa: BLE001 - named in the summary: a failed build writes nothing
        summary["failed"] = f"daily bars: {type(exc).__name__}: {exc}"[:ERROR_CHARS]
        return summary
    on_prev = sum(1 for s in asked if _held(rows.get(s, ()), prev))
    summary["daily_on_prev"] = on_prev
    held = on_prev
    if fill is not None and on_prev < PARTIAL_BELOW * len(asked):  # Yahoo's blank T-1 bar
        try:
            summary["daily_filled"] = _fill_prev(rows, asked, prev, fill)
        except Exception as exc:  # noqa: BLE001 - named in the summary: the build goes on with Yahoo's bars alone
            summary["daily_fill_error"] = error_line(exc)[:ERROR_CHARS]
        else:
            held += summary["daily_filled"]
    if asked and held < FAILED_BELOW * len(asked):
        summary["failed"] = f"Yahoo's daily bars held T-1 for only {on_prev} of {len(asked)} stocks"
        return summary
    partial = answered < PARTIAL_BELOW * len(symbols) or (bool(asked) and held < PARTIAL_BELOW * len(asked))

    sessions = sessions_between(start, t)
    scored: dict[str, Scored410] = {}
    for symbol in asked:
        quote, day = read[symbol]
        try:
            got = score(t, quote.base_close, quote.price, day, rows.get(symbol, ()), sessions, quote.volume)
        except Exception:
            log.warning("after-hours forecast inputs for %s not computed", symbol, exc_info=True)
            out["error"] += 1
            continue
        if isinstance(got, str):
            out[got] += 1
        else:
            scored[symbol] = got
    stored_rows = night_rows(night, {s: read[s][0] for s in scored}, scored, names)
    in_band = len(scored) + out["split"] + out["check"]
    no_volume = sum(1 for symbol in asked if read[symbol][0].volume in (None, 0))  # 0: traded by 3:25, no answer
    summary.update(in_band=in_band, dropped={k: out[k] for k in ("split", "check", "error") if out[k]},
                   scored=len(scored), sameday=sum(1 for s in scored.values() if s.dollar_volume < DOLLAR_MIN),
                   no_day_volume=no_volume, partial=partial)
    if no_volume > NO_DAY_VOLUME_WARN * len(asked):
        log.warning("after-hours forecast: %d of the %d stocks asked (%.1f%%) had no usable day's volume; they were "
                    "scored on T-1's dollar volume alone", no_volume, len(asked), 100 * no_volume / len(asked))
    if now() >= build_by:
        summary["failed"] = RAN_LATE
        return summary
    day_row = {"day": t, "cutoff": night.cutoff, "universe": len(symbols), "answered": answered, "in_band": in_band,
               "scored": len(scored), "partial": partial, "missed": False,
               "model_version": afterhours_model.VERSION}
    with conn.transaction():
        stored = store.insert_night(conn, day_row, stored_rows)
    if stored is None:  # another run stored it first: that forecast stands
        summary["already_stored"] = t.isoformat()
    else:
        summary.update(built=t.isoformat(), listed=stored)
        summary.update(_keep(conn, t, scored))
    return summary


def row_result(
    row: Mapping[str, Any],
    resp: Mapping[str, Any] | None,
    events: Mapping[str, Sequence[tuple[date, float]]] | None,
    gave_up: bool,
    late: bool,
) -> dict:
    """The settled fields of one open row; {} leaves it open.

    No answer reaching T (`resp` None, no bar dated T, or fewer closes than timestamps) waits, `no_price` once
    `gave_up`. A `late` row (settled after T's own date) also needs its split check: none (`events` None, or
    without the symbol) waits the same way; a split event dated after T is `void`. Otherwise
    afterhours_rule.evening_result of T's traded bars from 4:10 PM, against P0. An answer of a shape not foreseen
    raises (the settle then treats it as no answer)."""
    day = row["day"]
    wait = {"status": "no_price"} if gave_up else {}
    if resp is None or not reaches(resp, day):
        return wait
    if late:
        checked = None if events is None else events.get(row["symbol"])
        if checked is None:
            return wait
        if any(on > day for on, ratio in checked if ratio):
            return {"status": "void"}
    return evening_result(evening_bars(resp, day) or [], row["p0"])


def _check_ready(counts: Mapping[str, int]) -> bool:
    return counts["nights"] == CHECK_NIGHTS and counts["complete"] == CHECK_NIGHTS


def settle(conn: psycopg.Connection, now_utc: datetime, spark: Spark, daily: DailyFetch) -> dict:
    """Settle every open row of the nights whose evening is over; mark each such night settled once none of its rows
    is open. One `spark` pass for the open rows' stocks (an error is named under `settle_error` and every row waits)
    and, for the late rows answered, one `daily` call for their split events (an error is named under
    `settle_split_error`, and those rows wait). An answer that cannot be read is no answer for its rows (they wait,
    and count toward the give-up): one log line names the stock, and `settle_unreadable` counts them. Writes in one
    transaction. The 20-night check (the running model's nights) is read before and after: `check_20` when it becomes
    ready in this run."""
    through = settled_through(now_utc)
    nights = store.nights_to_settle(conn, through)
    rows = store.open_rows(conn, through)
    counts: dict = {"settled": 0, "no_trade": 0, "void": 0, "no_price": 0, "open": 0, "nights_settled": 0}
    updates: list[tuple[int, dict]] = []
    if rows:
        today = now_utc.astimezone(ET).date()
        oldest = min(row["day"] for row in rows)
        reach = min(len(sessions_between(oldest, today)) + 1, MAX_RANGE_DAYS)
        symbols = sorted({row["symbol"] for row in rows})
        answers: dict[str, Mapping[str, Any]] = {}
        try:
            scan = spark(symbols, f"{reach}d")
        except Exception as exc:  # noqa: BLE001 - display only: every row waits for a later run
            counts["settle_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
        else:
            answers = dict(scan.answers)
            if scan.failed:
                counts["settle_failed_requests"] = scan.failed
        unreadable: list[str] = []

        def not_understood(symbol: str, exc: Exception) -> None:
            """The stock's answer is dropped: its rows wait as with no answer. Logged once, on one line."""
            answers.pop(symbol, None)
            unreadable.append(symbol)
            log.warning("after-hours forecast settle: the answer for %s was not understood (%s: %s); its rows wait",
                        symbol, type(exc).__name__, str(exc)[:ERROR_CHARS])

        def reached(row: Mapping[str, Any]) -> bool:
            resp = answers.get(row["symbol"])
            if resp is None:
                return False
            try:
                return reaches(resp, row["day"])
            except Exception as exc:  # noqa: BLE001 - one stock's odd answer must not stop the others
                not_understood(row["symbol"], exc)
                return False

        late_reached = sorted({row["symbol"] for row in rows if row["day"] < today and reached(row)})
        events: dict[str, list[tuple[date, float]]] | None = {}
        if late_reached:
            try:
                got = daily(late_reached, oldest - SPLIT_REACH, today)
            except Exception as exc:  # noqa: BLE001 - the rows wait: a split's fake move must not be stored
                events = None
                counts["settle_split_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
            else:
                events = {s: [(r.day, r.split) for r in got[s] if r.split] for s in got if got[s]}
                missing = sum(1 for s in late_reached if s not in events)
                if missing:
                    counts["settle_unchecked"] = missing
        for row in rows:
            gave_up = sessions_after(Market.US, row["day"], GIVE_UP) <= through
            late = row["day"] < today
            try:
                fields = row_result(row, answers.get(row["symbol"]), events, gave_up, late)
            except Exception as exc:  # noqa: BLE001 - one stock's odd answer must not stop the others
                not_understood(row["symbol"], exc)
                fields = row_result(row, None, events, gave_up, late)
            if not fields:
                counts["open"] += 1
                continue
            updates.append((row["id"], fields))
            counts[fields["status"]] += 1
        if unreadable:
            counts["settle_unreadable"] = len(unreadable)
    before = store.check_counts(conn, afterhours_model.VERSION, CHECK_NIGHTS)
    with conn.transaction():
        for row_id, fields in updates:
            store.settle_row(conn, row_id, **fields)
        for night in nights:
            counts["nights_settled"] += store.close_night(conn, night["day"])
    after = store.check_counts(conn, afterhours_model.VERSION, CHECK_NIGHTS)
    if _check_ready(after) and not _check_ready(before):
        counts["check_20"] = {"model": after["model"], "movers": after["movers"],
                              "passed": after["model"] > after["movers"]}
    return counts


def label(conn: psycopg.Connection, now_utc: datetime, spark: Spark) -> dict:
    """Label every kept night whose evening is over and that has no outcomes yet, oldest first (the module
    docstring): one `spark` pass a night over its stocks, read by afterhours_keep.outcomes. Returns {} when no night
    is due; else `labelled` (the nights stored with their outcomes now), `label_waiting` (how many nights wait for a
    later run), `label_gave_up` (the nights closed without outcomes, GIVE_UP sessions after T) and `label_error` (a
    fetch that failed: that night waits, or is closed once given up)."""
    through = settled_through(now_utc)
    today = now_utc.astimezone(ET).date()
    out: dict = {}
    for night in store.nights_to_label(conn, through):
        day = night["day"]
        kept = keep.unpack(night["inputs"])
        reach = min(len(sessions_between(day, today)) + 1, MAX_RANGE_DAYS)
        answers: Mapping[str, Any] | None = None
        try:
            answers = spark(kept["symbols"], f"{reach}d").answers
        except Exception as exc:  # noqa: BLE001 - display only: the night waits for a later run
            out["label_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
        outcomes, answered = keep.outcomes(kept, answers or {}, day)
        if answers is not None and answered >= keep.LABEL_MIN * len(kept["symbols"]):
            store.label_night(conn, day, keep.pack(outcomes), answered)
            out.setdefault("labelled", []).append(day.isoformat())
        elif sessions_after(Market.US, day, GIVE_UP) <= through:
            store.label_night(conn, day, None, None)
            out.setdefault("label_gave_up", []).append(day.isoformat())
        else:
            out["label_waiting"] = out.get("label_waiting", 0) + 1
    return out


def run_job(
    conn: psycopg.Connection,
    now_utc: datetime,
    *,
    scanner: Scanner | None = None,
    spark: Spark | None = None,
    daily: DailyFetch | None = None,
    now: Clock | None = None,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
    fill: DayFill | None = None,
) -> dict:
    """Build the night due if not stored (waiting for SCAN_FROM first), else name a missed night once; then settle,
    then label the kept nights (an error there is named under `keep_failed`, a missing table under `keep_skipped`).
    Returns the summary (see the module docstring). `now` is the wall clock (read before the wait, after the scan and
    just before the write). `fill` None (no Alpaca keys) leaves Yahoo's blank T-1 bars blank. The first statement
    reads afterhours_forecast_days, so missing tables raise
    psycopg.errors.UndefinedTable before any fetch. Any other error from the settle is named under `settle_failed`
    (main then exits 1)."""
    started = clock()
    daily = daily or yahoo_daily
    now = now or _wall_clock
    summary: dict = {}
    night = due_night(now_utc)
    if night is not None and not store.night_stored(conn, night.day):
        wait = (_at(night.day, SCAN_FROM) - now()).total_seconds()
        if wait > 0:
            sleep(wait)
        universe = [listing for listing in repo.daytrade_listings(conn) if listing.market is Market.US]
        summary.update(build(conn, night, universe, scanner or _yahoo_scanner, daily, now, fill))
    else:
        missed = missed_night(now_utc)
        if (missed is not None and not store.night_stored(conn, missed)
                and store.mark_missed(conn, missed, _at(missed, CUTOFF), afterhours_model.VERSION)):
            summary["missed"] = missed.isoformat()
        summary["skipped"] = "nothing due"
    try:
        summary.update(settle(conn, now_utc, spark or _yahoo_spark, daily))
    except psycopg.errors.UndefinedTable:
        raise  # migration 0028 not applied yet: main's skip
    except Exception as exc:  # noqa: BLE001 - named in the summary and the exit code; the build came first
        log.exception("after-hours forecast settle failed")
        summary["settle_failed"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
    try:
        summary.update(label(conn, now_utc, spark or _yahoo_spark))
    except psycopg.errors.UndefinedTable:  # migration 0045 not applied yet: the list and the settle do not need it
        summary["keep_skipped"] = KEEP_MISSING
    except Exception as exc:  # noqa: BLE001 - named in the summary and the exit code; the build and settle came first
        log.exception("after-hours forecast: the kept nights were not labelled")
        summary["keep_failed"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
    summary["seconds"] = round(clock() - started, 1)
    return summary


# ---------------------------------------------------------------- Yahoo


def _yahoo_scanner(symbols: Sequence[str]) -> Scan:
    return yahoo_scan(YahooClient(), symbols)


def _yahoo_spark(symbols: Sequence[str], reach: str) -> Scan:
    return yahoo_scan(YahooClient(), symbols, f"range={reach}&interval=5m&includePrePost=true")


def _wall_clock() -> datetime:
    return datetime.now(UTC)


def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)  # it logs an ERROR line per 404
    try:
        with connect(os.environ["DATABASE_URL"]) as conn:
            summary = run_job(conn, datetime.now(UTC), fill=day_fill(alpaca.from_env("1Day")))
    except psycopg.errors.UndefinedTable:  # migration 0028 not applied yet: not a failure
        summary = {"skipped": MISSING}
    print(json.dumps(summary))
    return 1 if any(key in summary for key in ("failed", "settle_failed", "keep_failed")) else 0


if __name__ == "__main__":
    sys.exit(main())
