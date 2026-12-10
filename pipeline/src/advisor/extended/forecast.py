"""The Pre-market forecast job: settle the earlier nights, then build tonight's forecast when it is due.

Night T is a US session. Its forecast is due from DUE_FROM (8:05 PM ET) on T until PRE_OPEN (4:00 AM ET) on T+1, the
next session, and is built once; it reads the 5-minute bars through 8:00 PM on T (the 7:55 bar). A build that ends
at or after 4:00 AM on T+1 writes nothing and fails: T+1's pre-market has begun, so it would no longer be a forecast.

Build:
1. One Yahoo spark pass over the active US stocks (the Pre & after hours scan: two days of 5-minute closes with the
   pre- and after-hours bars). A stock is answered when Yahoo gives its close on T (`meta.regularMarketTime` on T, as
   the lists).
2. Daily bars for the answered stocks whose quote is near the band (ASK_*, a wide margin: the band itself is applied
   to the daily bars, as the study), DAILY_REACH back through T, from yfinance with auto_adjust=False and
   actions=True, the study's source: the morning run's daily bars (collectors.yfinance_bars) are dividend-adjusted
   (auto_adjust=True) and carry no split events, which the band (un-adjusted closes) and the split checks need.
   In the evening Yahoo's daily bar on T carries its volume and any split but often no close yet (live on 2026-12-08
   at 8:10 PM: 139 of 3,021 had one); such a bar, when it has Yahoo's volume, takes T's close from step 1's answer
   (regularMarketPrice on T; the quote's regularMarketVolume equalled the bar's volume on every stock checked that
   night). A row on T with neither (yfinance's all-NaN row for a stock the download did not answer) is no bar.
3. Each stock is scored (forecast_rule.score) and given its chance (forecast_model). Stored in one transaction: the
   CHANCE_TOP highest chances (chance_rank) and the MOVERS_TOP biggest after-hours movers (move_rank), one row per
   stock in either, and the night's row.
Nothing is written on a failed build: Yahoo answered for fewer than FAILED_BELOW of the universe, or its daily bars
held T for fewer than FAILED_BELOW of the stocks asked, or the build ended at or after 4:00 AM on T+1. Fewer than
PARTIAL_BELOW of either: stored and marked partial.

Settle, once T+1's pre-market is over and SETTLE_FROM has come (10:00 AM ET on T+1: 30 minutes after the 9:30 open,
the grace the lists give the close, so a late print that revises the 9:25 bar is in; in practice the 7:35 PM run):
one spark pass over the open rows' stocks, reaching back to the oldest open T+1, gives each row its T+1 pre-market
bars: forecast_rule.morning_result (R, spiked, end, high; no pre-market trade is `no_trade`, not a spike). A split
event dated T+1 (Yahoo's daily split events) voids the row. A row whose answer does not reach T+1 (or has fewer
closes than timestamps), whose answer cannot be read (one log line names the stock; counted under
`settle_unreadable`), or whose split check did not answer, waits; GIVE_UP sessions after T+1 it is `no_price`. A night
is marked settled once none of its rows is open.

A settle that fails all the same (a database error, a bug) is named under `settle_failed` and the night due is still
built: the build is due for hours only, the settle can wait for the next run.

Last, the overnight high (advisor.extended.overnight, migration 0031): every row settled or with no pre-market trade,
not checked yet, gets the highest five-minute close of Blue Ocean's overnight session (8 PM on T to 4 AM on T+1) from
Alpaca. A failed request is named under `overnight_error` and its rows wait; without Alpaca's keys the summary says
`overnight_skipped`; neither is a failure. Any other error there is named under `overnight_failed`.

Run as `python -m advisor.extended.forecast` with DATABASE_URL set. It prints one JSON summary line and exits 0 when
nothing is due, when it built or settled, and while the tables are missing (`{"skipped": "tables missing: apply
migration 0027"}`; the Pre & after hours lists keep working); 1 on a failed build, a failed settle (`settle_failed`)
or an unexpected error. Yahoo failing the settle's fetch (`settle_error`) is not a failure: the rows wait, as the
lists'. Display only: nothing here places an order or sends an alert.

Spec: docs/superpowers/specs/2026-12-08-premarket-forecast-design.md
"""

import json
import logging
import math
import os
import sys
import time
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any

import pandas as pd
import psycopg

from advisor.collectors.yfinance_bars import (
    MAX_CONSECUTIVE_EMPTY,
    MIN_SYMBOLS_FOR_EMPTY_CHECK,
    SYMBOLS_PER_DOWNLOAD,
    to_yahoo,
)
from advisor.daytrade.bars import CLOSE, YahooClient
from advisor.daytrade.scan import Listing
from advisor.extended import forecast_model, overnight
from advisor.extended import forecast_store as store
from advisor.extended.forecast_rule import (
    DailyRow,
    Intraday,
    Scored,
    chance_order,
    covers,
    intraday,
    morning_result,
    movers_order,
    premarket_bars,
    score,
)
from advisor.extended.rule import FAILED_BELOW, PARTIAL_BELOW
from advisor.extended.scan import Reading, Scan, post_window, reading, yahoo_scan
from advisor.models import ET, Market
from advisor.schedule import market_close_et, previous_sessions, sessions_after, sessions_between
from advisor.spikes.live import GIVE_UP
from advisor.store import repo
from advisor.store.db import connect
from advisor.training.prices import PAUSE_SECONDS

log = logging.getLogger(__name__)

DUE_FROM = dtime(20, 5)
CUTOFF = dtime(20, 0)  # the bars used end with the 7:55 PM bar
PRE_OPEN = dtime(4, 0)  # T+1's pre-market begins: no build may end at or after it
SETTLE_FROM = dtime(10, 0)  # T+1's pre-market settles from here: 30 minutes after the 9:30 open, as the lists' grace
CHANCE_TOP = 30
MOVERS_TOP = 10
DAILY_REACH = timedelta(days=100)  # daily bars asked: about 68 sessions, the inputs need 31
ASK_PRICE_MIN, ASK_PRICE_MAX = 0.10, 40.0  # daily bars are asked for quotes in this range ...
ASK_DOLLAR_MIN = 100_000.0  # ... with at least this dollar volume (a quote without a volume is asked too)
SPLIT_REACH = timedelta(days=10)  # the settle's split check asks daily bars from this long before T+1
MAX_RANGE_DAYS = 60  # Yahoo keeps 5-minute bars about 60 days
MISSING = "tables missing: apply migration 0027"
ERROR_CHARS = 200

Scanner = Callable[[Sequence[str]], Scan]  # the build's spark pass (the lists' two days)
Spark = Callable[[Sequence[str], str], Scan]  # the settle's spark pass: symbols, range ("3d")
DailyFetch = Callable[[Sequence[str], date, date], Mapping[str, Sequence[DailyRow]]]  # symbols, first, last day
Clock = Callable[[], datetime]


@dataclass(frozen=True)
class Night:
    """A forecast to build: night T, the session whose pre-market settles it, and its cutoff."""

    day: date
    result_day: date
    cutoff: datetime


def due_night(now_utc: datetime) -> Night | None:
    """The night due at `now_utc` by the calendar alone (the caller leaves it out once stored)."""
    now = now_utc.astimezone(ET)
    earlier, latest = previous_sessions(now.date(), 2)
    t = latest if datetime.combine(latest, DUE_FROM, tzinfo=ET) <= now else earlier
    result_day = sessions_after(Market.US, t, 1)
    if now >= datetime.combine(result_day, PRE_OPEN, tzinfo=ET):
        return None
    return Night(t, result_day, datetime.combine(t, CUTOFF, tzinfo=ET))


def settled_through(now_utc: datetime) -> date:
    """The latest session whose pre-market settles at `now_utc`: from its SETTLE_FROM (10:00 AM ET), 30 minutes after
    the pre-market ends."""
    now = now_utc.astimezone(ET)
    earlier, latest = previous_sessions(now.date(), 2)
    return latest if datetime.combine(latest, SETTLE_FROM, tzinfo=ET) <= now else earlier


def _near_band(r: Reading) -> bool:
    if not ASK_PRICE_MIN <= r.base_close <= ASK_PRICE_MAX:
        return False
    return r.volume is None or r.volume * r.base_close >= ASK_DOLLAR_MIN


def _quote(symbol: str, resp: Mapping[str, Any], night: Night, close: dtime) -> tuple[Reading | None, Intraday | None]:
    """A stock's quote (None without its close on T) and T's bars (None for no 5-minute answer); both None (logged)
    for an answer of a shape not foreseen: the others still count."""
    try:
        return (reading(resp, night.day, post_window(night.day, night.cutoff, close)),
                intraday(resp, night.day, close))
    except Exception:
        log.warning("forecast answer for %s not understood", symbol, exc_info=True)
        return None, None


def _on(rows: Sequence[DailyRow], day: date) -> bool:
    return any(row.day == day and row.close > 0 for row in rows)


def _complete_t(rows: Sequence[DailyRow], day: date, quote: Reading) -> tuple[list[DailyRow], bool]:
    """A stock's daily rows with its bar on T given T's close from the scan when the bar has Yahoo's volume but no
    close yet, and whether that was done. Yahoo's daily bar on T carries its volume and any split before its close
    in the evening. A row on T without a volume is not Yahoo's bar (yfinance's all-NaN row for a stock the download
    did not answer): left as no bar. Rows on other days are as Yahoo gave them."""
    out: list[DailyRow] = []
    done = False
    for row in rows:
        if row.day == day and not row.close > 0 and math.isfinite(row.volume) and row.volume > 0:
            row = replace(row, close=quote.base_close)
            done = True
        out.append(row)
    return out, done


def night_rows(
    night: Night,
    scored: Mapping[str, Scored],
    names: Mapping[str, str | None],
) -> list[dict]:
    """The stored rows: the CHANCE_TOP highest chances and the MOVERS_TOP biggest after-hours movers, one row per
    stock in either, by chance rank then mover rank (nothing is written here)."""
    raw = {symbol: forecast_model.raw_chance(s.features) for symbol, s in scored.items()}
    movers = movers_order(scored)
    by_chance = chance_order(raw, movers)
    chance_rank = {symbol: k for k, symbol in enumerate(by_chance[:CHANCE_TOP], 1)}
    move_rank = {symbol: k for k, symbol in enumerate(movers[:MOVERS_TOP], 1)}
    listed = sorted(set(chance_rank) | set(move_rank),
                    key=lambda symbol: (chance_rank.get(symbol, CHANCE_TOP + 1), move_rank.get(symbol, 0)))
    rows = []
    for symbol in listed:
        s = scored[symbol]
        rows.append({
            "day": night.day, "symbol": symbol, "name": names.get(symbol),
            "chance_rank": chance_rank.get(symbol), "move_rank": move_rank.get(symbol),
            "chance": forecast_model.chance(s.features), "raw_chance": raw[symbol],
            "t_close": s.t_close, "day_change": s.day_change, "dollar_volume": s.dollar_volume,
            "dollar_multiple": s.dollar_multiple, "ah_move": s.ah_move, "ah_high": s.ah_high, "ah_bars": s.ah_bars,
            "ah_price": s.ah_price, "ah_at": s.ah_at,
        })
    return rows


def build(
    conn: psycopg.Connection,
    night: Night,
    universe: Sequence[Listing],
    scanner: Scanner,
    daily: DailyFetch,
    now: Clock,
) -> dict:
    """Scan, fetch the daily bars, score and store night T's forecast (one transaction, after all reading).

    Returns the summary keys: `built` (T, when stored), `universe`, `answered`, `asked_daily`, `daily_on_t`,
    `in_band`, `dropped` (by reason), `scored`, `partial`, `listed`; `failed` on a failed build (nothing is written
    then)."""
    names = {listing.symbol: listing.name for listing in universe}
    symbols = sorted(names)
    summary: dict = {"universe": len(symbols)}
    if not symbols:
        summary["failed"] = "no active US stocks in symbols"
        return summary
    pre_open = datetime.combine(night.result_day, PRE_OPEN, tzinfo=ET)
    close = market_close_et(night.day) or CLOSE

    scan = scanner(symbols)
    answered = 0
    quotes: dict[str, tuple[Reading, Intraday]] = {}
    for symbol, resp in scan.answers.items():
        if symbol not in names:
            continue
        quote, bars = _quote(symbol, resp, night, close)
        if quote is None:
            continue
        answered += 1  # Yahoo gave its close on T: the lists' answer
        if bars is not None:
            quotes[symbol] = (quote, bars)
    asked = sorted(s for s, (quote, _) in quotes.items() if _near_band(quote))
    summary.update(answered=answered, asked_daily=len(asked))
    if scan.failed:
        summary["failed_requests"] = scan.failed
    if scan.stopped:
        summary["scan_stopped"] = True
    if now() >= pre_open:
        summary["failed"] = "the build ran past 4:00 AM on the result session"
        return summary
    if answered < FAILED_BELOW * len(symbols):
        summary["failed"] = f"Yahoo answered for only {answered} of {len(symbols)} stocks"
        return summary

    start = night.day - DAILY_REACH
    try:
        rows = dict(daily(asked, start, night.day)) if asked else {}
    except Exception as exc:  # noqa: BLE001 - named in the summary: a failed build writes nothing
        summary["failed"] = f"daily bars: {type(exc).__name__}: {exc}"[:ERROR_CHARS]
        return summary
    from_scan = 0
    for symbol in asked:
        if symbol in rows:
            rows[symbol], done = _complete_t(rows[symbol], night.day, quotes[symbol][0])
            from_scan += done
    if from_scan:
        summary["t_from_scan"] = from_scan
    on_t = sum(1 for s in asked if _on(rows.get(s, ()), night.day))
    summary["daily_on_t"] = on_t
    if asked and on_t < FAILED_BELOW * len(asked):
        summary["failed"] = f"Yahoo's daily bars held T for only {on_t} of {len(asked)} stocks"
        return summary
    partial = answered < PARTIAL_BELOW * len(symbols) or (bool(asked) and on_t < PARTIAL_BELOW * len(asked))

    sessions = sessions_between(start, night.day)
    scored: dict[str, Scored] = {}
    out: Counter[str] = Counter()
    for symbol in asked:
        try:
            got = score(night.day, close, quotes[symbol][1], rows.get(symbol, ()), sessions)
        except Exception:
            log.warning("forecast inputs for %s not computed", symbol, exc_info=True)
            out["error"] += 1
            continue
        if isinstance(got, str):
            out[got] += 1
        else:
            scored[symbol] = got
    named = {s: quotes[s][0].name or names.get(s) for s in scored}
    stored_rows = night_rows(night, scored, named)
    in_band = len(scored) + out["split"] + out["check"]
    summary.update(in_band=in_band, dropped={k: out[k] for k in ("split", "check", "error") if out[k]},
                   scored=len(scored), partial=partial)
    if now() >= pre_open:
        summary["failed"] = "the build ran past 4:00 AM on the result session"
        return summary
    day = {"day": night.day, "result_day": night.result_day, "cutoff": night.cutoff, "universe": len(symbols),
           "answered": answered, "in_band": in_band, "scored": len(scored), "partial": partial,
           "model_version": forecast_model.VERSION}
    with conn.transaction():
        stored = store.insert_night(conn, day, stored_rows)
    if stored is None:  # another run stored it first: that forecast stands
        summary["already_stored"] = night.day.isoformat()
    else:
        summary.update(built=night.day.isoformat(), listed=stored)
    return summary


def row_result(
    row: Mapping[str, Any],
    resp: Mapping[str, Any] | None,
    events: Mapping[str, Sequence[tuple[date, float]]] | None,
    gave_up: bool,
) -> dict:
    """The settled fields of one open row; {} leaves it open.

    No answer reaching T+1 (`resp` None, no bar dated T+1 or later, or fewer closes than timestamps) waits,
    `no_price` once `gave_up`; so does a row whose split check did not answer (`events` None, or without the symbol).
    A split event dated T+1 is `void`. Otherwise forecast_rule.morning_result of T+1's traded pre-market bars. An
    answer of a shape not foreseen raises (the settle then treats it as no answer)."""
    day = row["result_day"]
    if resp is None or not covers(resp, day):
        return {"status": "no_price"} if gave_up else {}
    checked = None if events is None else events.get(row["symbol"])
    if checked is None:
        return {"status": "no_price"} if gave_up else {}
    if any(on == day for on, ratio in checked if ratio):
        return {"status": "void"}
    return morning_result(premarket_bars(resp, day) or [])


def settle(conn: psycopg.Connection, now_utc: datetime, spark: Spark, daily: DailyFetch) -> dict:
    """Settle every open row of the nights whose T+1 pre-market is over; mark each such night settled once none of
    its rows is open. One `spark` pass for the open rows' stocks (an error is named under `settle_error` and every
    row waits) and one `daily` call for the split events of the rows answered (an error is named under
    `settle_split_error`, and those rows wait). An answer that cannot be read is no answer for its rows (they wait,
    and count toward the give-up): one log line names the stock, and `settle_unreadable` counts them. Writes in one
    transaction."""
    through = settled_through(now_utc)
    nights = store.nights_to_settle(conn, through)
    rows = store.open_rows(conn, through)
    counts: dict = {"settled": 0, "no_trade": 0, "void": 0, "no_price": 0, "open": 0, "nights_settled": 0}
    updates: list[tuple[int, dict]] = []
    if rows:
        today = now_utc.astimezone(ET).date()
        oldest = min(row["result_day"] for row in rows)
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
            log.warning("forecast settle: the answer for %s was not understood (%s: %s); its rows wait", symbol,
                        type(exc).__name__, str(exc)[:ERROR_CHARS])

        def reaches(row: Mapping[str, Any]) -> bool:
            resp = answers.get(row["symbol"])
            if resp is None:
                return False
            try:
                return covers(resp, row["result_day"])
            except Exception as exc:  # noqa: BLE001 - one stock's odd answer must not stop the others
                not_understood(row["symbol"], exc)
                return False

        reached = sorted({row["symbol"] for row in rows if reaches(row)})
        events: dict[str, list[tuple[date, float]]] | None = {}
        if reached:
            try:
                got = daily(reached, oldest - SPLIT_REACH, today)
            except Exception as exc:  # noqa: BLE001 - the rows wait: a split's fake move must not be stored
                events = None
                counts["settle_split_error"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
            else:
                events = {s: [(r.day, r.split) for r in got[s] if r.split] for s in got if got[s]}
                missing = sum(1 for s in reached if s not in events)
                if missing:
                    counts["settle_unchecked"] = missing
        for row in rows:
            gave_up = sessions_after(Market.US, row["result_day"], GIVE_UP) <= through
            try:
                fields = row_result(row, answers.get(row["symbol"]), events, gave_up)
            except Exception as exc:  # noqa: BLE001 - one stock's odd answer must not stop the others
                not_understood(row["symbol"], exc)
                fields = row_result(row, None, events, gave_up)
            if not fields:
                counts["open"] += 1
                continue
            updates.append((row["id"], fields))
            counts[fields["status"]] += 1
        if unreadable:
            counts["settle_unreadable"] = len(unreadable)
    with conn.transaction():
        for row_id, fields in updates:
            store.settle_row(conn, row_id, **fields)
        for night in nights:
            counts["nights_settled"] += store.close_night(conn, night["day"])
    return counts


def run_job(
    conn: psycopg.Connection,
    now_utc: datetime,
    *,
    scanner: Scanner | None = None,
    spark: Spark | None = None,
    daily: DailyFetch | None = None,
    now: Clock | None = None,
    clock: Callable[[], float] = time.monotonic,
    overnight_fetch: overnight.OvernightFetch | None = None,
) -> dict:
    """Settle, then build the night due if not stored, then fill the overnight highs due (`overnight_fetch`: None
    is no Alpaca keys); returns the summary (see the module docstring). `now` is the time read after the fetches (the
    wall clock by default). The first statement reads extended_forecast_days, so missing tables raise
    psycopg.errors.UndefinedTable before any fetch. Any other error from the settle is named under `settle_failed`
    (main then exits 1) and the night due is still built."""
    started = clock()
    daily = daily or yahoo_daily
    try:
        summary = settle(conn, now_utc, spark or _yahoo_spark, daily)
    except psycopg.errors.UndefinedTable:
        raise  # migration 0027 not applied yet: main's skip
    except Exception as exc:  # noqa: BLE001 - named in the summary and the exit code; tonight's forecast comes first
        log.exception("forecast settle failed; the night due is still built")
        summary = {"settle_failed": f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]}
    night = due_night(now_utc)
    if night is not None and not store.night_stored(conn, night.day):
        universe = [listing for listing in repo.daytrade_listings(conn) if listing.market is Market.US]
        summary.update(build(conn, night, universe, scanner or _yahoo_scanner, daily, now or _wall_clock))
    else:
        summary["skipped"] = "nothing due"
    try:
        summary.update(overnight.fill(conn, overnight_fetch))
    except psycopg.errors.UndefinedColumn:  # migration 0031 not applied yet: not a failure
        summary["overnight_skipped"] = overnight.MISSING
    except Exception as exc:  # noqa: BLE001 - named in the summary and the exit code; the rows wait
        log.exception("forecast overnight highs failed")
        summary["overnight_failed"] = f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]
    summary["seconds"] = round(clock() - started, 1)
    return summary


# ---------------------------------------------------------------- Yahoo


def daily_download(tickers: list[str], start: date, end: date) -> pd.DataFrame:
    """yfinance's daily bars as the study read them: Close split-adjusted only, with the split events."""
    import yfinance as yf  # imported lazily: slow import, and tests inject a fake

    return yf.download(
        tickers=tickers,
        start=start.isoformat(),
        end=end.isoformat(),
        interval="1d",
        group_by="ticker",
        auto_adjust=False,
        actions=True,
        threads=True,
        progress=False,
    )


def _column(x: pd.DataFrame, name: str, default: float) -> list[float]:
    """One column as floats, `default` for a missing column or a value that is not a finite number."""
    if name not in x.columns:
        return [default] * len(x)
    values = pd.to_numeric(x[name], errors="coerce").astype(float).tolist()
    return [v if math.isfinite(v) else default for v in values]


def parse_daily(
    frame: pd.DataFrame | None,
    yahoo_to_symbol: Mapping[str, str],
    through: date | None = None,
) -> dict[str, list[DailyRow]]:
    """yf.download's wide frame as each symbol's rows; a row without a Close above 0 is left out (as the study),
    except on `through` when it has a volume or a split: kept with a NaN close (Yahoo's bar for the day just closed
    has them before its close; the build gives it T's close from the scan, the settle reads its split). A row with
    neither is yfinance's all-NaN row for a ticker it did not answer: left out, so the stock stays unanswered."""
    if frame is None or frame.empty:
        return {}
    if not isinstance(frame.columns, pd.MultiIndex):
        (only,) = yahoo_to_symbol  # yfinance returns flat columns for a single ticker
        frame = pd.concat({only: frame}, axis=1)
    found: dict[str, list[DailyRow]] = {}
    for ticker in frame.columns.get_level_values(0).unique():
        symbol = yahoo_to_symbol.get(ticker)
        if symbol is None:
            continue
        x = frame[ticker]
        closes = _column(x, "Close", math.nan)
        volumes = _column(x, "Volume", math.nan)
        splits = _column(x, "Stock Splits", 0.0)
        rows = [DailyRow(day, c if c > 0 else math.nan, v, s)
                for day, c, v, s in zip((pd.Timestamp(stamp).date() for stamp in x.index), closes, volumes, splits,
                                        strict=True)
                if c > 0 or (day == through and ((math.isfinite(v) and v > 0) or s != 0))]
        if rows:
            found[symbol] = rows
    return found


def yahoo_daily(
    symbols: Sequence[str],
    start: date,
    end: date,
    *,
    download: Callable[[list[str], date, date], pd.DataFrame] = daily_download,
    sleep: Callable[[float], None] = time.sleep,
    pause: float = PAUSE_SECONDS,
) -> dict[str, list[DailyRow]]:
    """Yahoo's daily rows from `start` through `end` for each symbol it answers, SYMBOLS_PER_DOWNLOAD a request (the
    row on `end` kept without a close: parse_daily). A request that fails or comes back empty is counted; MAX_CONSECUTIVE_EMPTY in a row and the rest is not asked
    (Yahoo is refusing): the caller counts what came back."""
    unique = sorted(set(symbols))
    found: dict[str, list[DailyRow]] = {}
    streak = 0
    for k in range(0, len(unique), SYMBOLS_PER_DOWNLOAD):
        if k:
            sleep(pause)
        chunk = unique[k : k + SYMBOLS_PER_DOWNLOAD]
        mapping = {to_yahoo(s): s for s in chunk}
        try:
            got = parse_daily(download(list(mapping), start, end + timedelta(days=1)), mapping, end)  # end exclusive
        except Exception:  # noqa: BLE001 - counted as an empty answer below
            log.warning("daily bars for %d stocks failed", len(chunk), exc_info=True)
            got = {}
        found.update(got)
        if got:
            streak = 0
        elif len(chunk) >= MIN_SYMBOLS_FOR_EMPTY_CHECK:
            streak += 1
            if streak >= MAX_CONSECUTIVE_EMPTY:
                log.warning("daily bars: %d empty answers in a row; %d stocks not asked", streak,
                            len(unique) - k - len(chunk))
                break
    return found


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
            summary = run_job(conn, datetime.now(UTC), overnight_fetch=overnight.from_env())
    except psycopg.errors.UndefinedTable:  # migration 0027 not applied yet: not a failure
        summary = {"skipped": MISSING}
    print(json.dumps(summary))
    return 1 if {"failed", "settle_failed", "overnight_failed"} & summary.keys() else 0


if __name__ == "__main__":
    sys.exit(main())
