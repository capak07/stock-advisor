"""The Breakouts job (owner 2026-12-22): about every minute of the regular session, check the morning's list stocks and
Alpaca's movers against the Breakouts rule (advisor.breakouts.rule), store each stock's first alert of the day, follow
the alerted stocks' highs, and email the day's first breakout.

It runs as a second job of the daytrade workflow, started with it by pg_cron (supabase/manual/
daytrade_dispatch_cron.sql): `--job morning` checks from 9:30 to 12:38 New York time and `--job afternoon` from 12:38
to the close (1:00 PM on an early close), so the morning run ends before the afternoon one, queued behind it in the
workflow's concurrency group, can start. A start more than START_TOLERANCE before its window is the other
daylight-saving dispatch and does nothing; a start inside its window runs what is left, and the first check stores
every stock already over its bar, its alert time the check's. Each check asks Yahoo's chart (one-minute bars and the
meta's last price and day volume) for half the list stocks (each list stock every two minutes, as the watcher that
found the rule), every Alpaca mover up 25% or more (none without Alpaca's keys) and every stock already alerted.

Before the first check a run settles the earlier days: each alert's high after it and the session's close, read again
from Alpaca's consolidated one-minute bars (15 minutes delayed on the free plan, so only for days before today). A
stock Alpaca has no bars for keeps what the checks saw. Without Alpaca's keys nothing is settled.

After each check the job reads the float of the day's first alert when it has none yet, then sends the email, then reads
the other alerts' floats (advisor.breakouts.floats: a few a check, each stored once), so the email waits for one reading
at most, about 15 seconds when Yahoo hangs. A reading that fails is tried again at the next check and never stops a
check, an alert or the email: a single read that times out or is refused is logged as the float pass's warning, and a
lookup that raises (the session will not open, for example) as a `float_error` line. Before migration 0047 is applied no float is
read, and the summary says so (`floats_skipped`).

Run as `python -m advisor.breakouts --job morning|afternoon` with DATABASE_URL set (Alpaca's keys and the email
settings optional). It prints one JSON line per alert and a summary, and exits 0 when it ran, when nothing was due and
while the tables are missing; an error that repeats CHECK_FAILURES checks in a row is raised. Display only: nothing
here places an order, and nothing says what a price will do.
"""

import argparse
import json
import os
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any

import httpx
import psycopg

from advisor import alerts
from advisor.breakouts import floats, rule, store
from advisor.config import Settings
from advisor.daytrade.bars import YahooClient, YahooError
from advisor.flags.alpaca import SipBar, error_line, sip_bars
from advisor.models import ET
from advisor.schedule import market_close_et
from advisor.store.db import connect

WINDOWS: dict[str, tuple[dtime, dtime]] = {
    "morning": (dtime(9, 30), dtime(12, 38)),
    "afternoon": (dtime(12, 38), dtime(16, 0)),
}
START_TOLERANCE = timedelta(minutes=20)  # how early before its window a run may start (the daytrade job's)
FIRST_CHECK = timedelta(seconds=45)  # after the window opens: the open's first one-minute bar is done
EVERY = 60.0  # seconds from one check's start to the next
MIN_PAUSE = 5.0
THREADS = 6
LISTS_EVERY = 15  # checks between two reads of the morning's lists (a late list still counts)
CHECK_FAILURES = 5  # checks in a row that fail before the run gives up
SCREENER_URL = "https://data.alpaca.markets/v1beta1/screener/stocks/movers"
TOP_MOVERS = 50
TIMEOUT = 15.0
NOTE_CHARS = 200

Clock = Callable[[], datetime]
Sleep = Callable[[float], None]
Fetch = Callable[[str, date], rule.Quote | None]  # (symbol, day) -> the stock now, None when it has no trade today
Movers = Callable[[], list[str]]
SipFetch = Callable[[Sequence[str], datetime, datetime], Mapping[str, list[SipBar]]]
Log = Callable[[str], None]


def window(job: str, day: date) -> tuple[datetime, datetime] | None:
    """The job's checking window on `day` (ET), cut at the close; None without a US session or nothing left of it."""
    close_t = market_close_et(day)
    if close_t is None:
        return None
    begin_t, end_t = WINDOWS[job]
    begin = datetime.combine(day, begin_t, tzinfo=ET)
    end = min(datetime.combine(day, end_t, tzinfo=ET), datetime.combine(day, close_t, tzinfo=ET))
    return (begin, end) if begin < end else None


def check_start(job: str, now: datetime, win: tuple[datetime, datetime]) -> str | None:
    """None when `now` is a fair start; else the plain reason nothing is done."""
    begin, end = win
    now_et = now.astimezone(ET)
    if now_et >= end:
        return f"The breakouts {job} window ended at {end:%H:%M} ET; it is {now_et:%H:%M} ET. Nothing to do."
    if now_et < begin - START_TOLERANCE:
        return (
            f"The breakouts {job} window starts at {begin:%H:%M} ET and it is {now_et:%H:%M} ET: too early, this is"
            " the other daylight-saving start. Nothing to do."
        )
    return None


def yahoo_fetch(client: YahooClient) -> Fetch:
    def fetch(symbol: str, day: date) -> rule.Quote | None:
        return rule.parse_chart(client.chart_text(symbol, "1d", "1m"), symbol, day,
                                market_close_et(day) or rule.CLOSE)
    return fetch


def alpaca_movers(key_id: str, secret: str) -> Movers:
    def movers() -> list[str]:
        r = httpx.get(SCREENER_URL, params={"top": TOP_MOVERS}, timeout=TIMEOUT,
                      headers={"APCA-API-KEY-ID": key_id, "APCA-API-SECRET-KEY": secret})
        r.raise_for_status()
        return rule.mover_symbols(r.json().get("gainers") or [])
    return movers


def alpaca_minutes(key_id: str, secret: str) -> SipFetch:
    def fetch(symbols: Sequence[str], start: datetime, end: datetime) -> dict[str, list[SipBar]]:
        with httpx.Client(timeout=30.0) as client:
            return sip_bars(client, key_id, secret, list(symbols), start, end, timeframe="1Min")
    return fetch


def settle_days(conn: psycopg.Connection, today: date, sip: SipFetch | None) -> dict[str, Any]:
    """Settle the alerts of the days before `today` (see the module doc): {"settled": n}, or why not."""
    rows = store.unsettled(conn, today)
    if not rows:
        return {}
    if sip is None:
        return {"settle_skipped": "no Alpaca keys"}
    done: list[tuple[date, str, float, datetime, float | None]] = []
    by_day: dict[date, list[dict]] = {}
    for r in rows:
        by_day.setdefault(r["day"], []).append(r)
    for day, group in by_day.items():
        close_t = market_close_et(day) or rule.CLOSE
        start = datetime.combine(day, rule.OPEN, tzinfo=ET)
        end = datetime.combine(day, close_t, tzinfo=ET)
        try:
            bars = sip(sorted({r["symbol"] for r in group}), start, end)
        except Exception as exc:  # noqa: BLE001 - said in the summary; the next run tries again
            return {"settled": len(done), "settle_error": error_line(exc)[:NOTE_CHARS]} | _settle(conn, done)
        for r in group:
            minutes = [rule.MinuteBar(b.start.astimezone(ET), b.high, b.close) for b in bars.get(r["symbol"], [])
                       if b.start.astimezone(ET) < end]
            stored = None
            if r.get("high_after") is not None and r.get("high_at") is not None:
                stored = (float(r["high_after"]), r["high_at"])
            if minutes:
                high, high_at = rule.high_after(minutes, r["seen_at"], float(r["alert_price"]))
                done.append((day, r["symbol"], high, high_at, minutes[-1].close))
            else:  # Alpaca has no bars for it: what the checks saw stays
                high, high_at = stored or (float(r["alert_price"]), r["seen_at"])
                done.append((day, r["symbol"], high, high_at, None))
    return {"settled": len(done)} | _settle(conn, done)


def _settle(conn: psycopg.Connection, done: list[tuple[date, str, float, datetime, float | None]]) -> dict:
    if done:
        store.settle_rows(conn, done)
    return {}


def run_check(
    conn: psycopg.Connection,
    day: date,
    now: datetime,
    watched: Mapping[str, str],
    half: Sequence[str],
    fetch: Fetch,
    movers: Movers | None,
    log: Log,
) -> dict[str, Any]:
    """One check (see the module doc): the stocks it newly stored, in order, and its counts."""
    alerted = {r["symbol"]: r for r in store.alerts_on(conn, day)}
    notes: list[str] = []
    found: list[str] = []
    if movers is not None:
        try:
            found = movers()
        except Exception as exc:  # noqa: BLE001 - the list stocks are still checked
            notes.append(f"Alpaca movers: {error_line(exc)}")
    symbols = sorted(set(half) | set(found) | set(alerted))
    failed: list[str] = []

    def one(symbol: str) -> rule.Quote | None:
        try:
            return fetch(symbol, day)
        except (YahooError, OSError, ValueError) as exc:
            failed.append(f"{symbol}: {exc}")
            return None

    with ThreadPoolExecutor(THREADS) as pool:
        quotes = dict(zip(symbols, pool.map(one, symbols), strict=True))
    answered = sum(q is not None for q in quotes.values())
    if symbols and answered == 0:
        notes.append(f"Yahoo answered none of {len(symbols)} ({failed[0] if failed else 'no trades yet'})")

    hits = [h for s, q in quotes.items() if q is not None and s not in alerted
            if (h := rule.hit(q, s in watched, now)) is not None]
    hits.sort(key=lambda h: (h.crossed_at or now, h.symbol))
    new: list[str] = []
    for h in hits:
        q = quotes[h.symbol]
        assert q is not None
        row = {
            "day": day, "symbol": h.symbol, "seen_at": now, "crossed_at": h.crossed_at, "listed": h.listed,
            "lists": watched.get(h.symbol), "open": h.open, "prev_close": h.prev_close, "alert_price": h.price,
            "move": h.move, "dollars": h.dollars, "high_after": h.price, "high_at": now, "last_price": h.price,
            "last_at": q.at,
        }
        if store.insert_alert(conn, row):
            new.append(h.symbol)
            log(json.dumps({"alert": h.symbol, "at": now.astimezone(ET).strftime("%H:%M"), "move": round(h.move, 4),
                            "price": h.price, "listed": h.listed, "lists": watched.get(h.symbol),
                            "crossed": h.crossed_at.astimezone(ET).strftime("%H:%M") if h.crossed_at else None}))
    for symbol, r in alerted.items():
        q = quotes.get(symbol)
        if q is None:
            continue
        stored = (float(r["high_after"]), r["high_at"]) if r["high_after"] is not None and r["high_at"] else None
        high, high_at = rule.high_after(q.bars, r["seen_at"], float(r["alert_price"]), stored, (q.price, q.at))
        store.track(conn, day, symbol, high, high_at, q.price, q.at)
    note = "; ".join(notes)[:NOTE_CHARS] or None
    store.checked(conn, day, now, watched=len(watched), movers=len(found), answered=answered, asked=len(symbols),
                  note=note)
    return {"new": new, "asked": len(symbols), "answered": answered, "note": note}


def run_job(
    conn: psycopg.Connection,
    job: str,
    win: tuple[datetime, datetime],
    *,
    clock: Clock,
    sleep: Sleep,
    fetch: Fetch,
    movers: Movers | None,
    sip: SipFetch | None,
    mail: alerts.Send | None,
    app_url: str | None,
    log: Log = print,
    float_lookup: floats.Lookup | None = None,
) -> dict[str, Any]:
    begin, end = win
    day = begin.date()
    out: dict[str, Any] = {"job": job, "day": day.isoformat()}
    try:
        out |= settle_days(conn, day, sip)
    except Exception as exc:  # noqa: BLE001 - the settle never stops the day's checks
        out["settle_error"] = f"{type(exc).__name__}: {exc}"[:NOTE_CHARS]
    if movers is None:
        out["movers_skipped"] = "no Alpaca keys"
    if mail is None:
        out["email_skipped"] = "email settings missing"
    if float_lookup is not None:
        out["floats"] = 0
    tries: dict[str, int] = {}
    sent_here: set[str] = set()
    watched: dict[str, str] = {}
    checks = failures = 0

    def read_floats(now: datetime, *, first: bool) -> None:
        """The day's first alert's float (before the email), or the others' (after it)."""
        if float_lookup is None:
            return
        try:
            alerted = store.alerts_on(conn, day)
            if not alerted:
                return
            which = {"only" if first else "skip": alerted[0]["symbol"]}
            read = floats.fill(conn, day, now, float_lookup, tries, **which)
            out["floats"] += read["floats"]
            error = read.get("float_error")
        except Exception as exc:  # noqa: BLE001 - a float never stops the checks or the email
            error = f"{type(exc).__name__}: {exc}"
        if error:
            log(json.dumps({"float_error": error[:NOTE_CHARS]}))

    while True:
        now = clock()
        if now >= end:
            break
        if now < begin + FIRST_CHECK:
            sleep(min((begin + FIRST_CHECK - now).total_seconds(), EVERY))
            continue
        try:
            if checks % LISTS_EVERY == 0:
                watched = rule.labels(**store.morning_lists(conn, day))
            order = sorted(watched)
            result = run_check(conn, day, now, watched, order[checks % 2::2], fetch, movers, log)
            failures = 0
        except Exception as exc:
            failures += 1
            log(json.dumps({"check_error": f"{type(exc).__name__}: {exc}"[:NOTE_CHARS]}))
            if failures >= CHECK_FAILURES:
                raise
            result = None
        checks += 1
        if result is not None:
            read_floats(now, first=True)
        if mail is not None and result is not None:
            try:
                first = next(iter(store.alerts_on(conn, day)), None)
                if alerts.breakout_email(conn, day, first, mail, app_url, sent_here):
                    out["emailed"] = first["symbol"] if first else None
            except Exception as exc:  # noqa: BLE001 - an email never stops the checks
                out["email_error"] = f"{type(exc).__name__}: {exc}"[:NOTE_CHARS]
        if result is not None:
            read_floats(now, first=False)
        sleep(max(MIN_PAUSE, EVERY - (clock() - now).total_seconds()))
    out |= {"checks": checks, "alerts": len(store.alerts_on(conn, day))}
    return out


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="python -m advisor.breakouts", description="The Breakouts job.")
    p.add_argument("--job", required=True, choices=sorted(WINDOWS))
    p.add_argument("--now", help="pretend the job starts at this ISO time (the clock runs on from it)")
    return p.parse_args(argv)


def main(
    argv: list[str] | None = None,
    *,
    clock: Clock | None = None,
    sleep: Sleep = time.sleep,
    fetch: Fetch | None = None,
    env: Mapping[str, str] | None = None,
) -> int:
    args = parse_args(argv)
    base = clock or (lambda: datetime.now(UTC))
    if args.now:
        start = datetime.fromisoformat(args.now)
        if start.tzinfo is None:
            start = start.replace(tzinfo=UTC)
        offset = start - base()

        def now_fn() -> datetime:
            return base() + offset
    else:
        now_fn = base
    now = now_fn()
    day = now.astimezone(ET).date()
    win = window(args.job, day)
    if win is None:
        print(f"No US session to check on {day.isoformat()} for the {args.job} job. Nothing to do.")
        return 0
    refusal = check_start(args.job, now, win)
    if refusal:
        print(refusal)
        return 0
    env = os.environ if env is None else env
    key_id, secret = env.get("ALPACA_API_KEY_ID", ""), env.get("ALPACA_API_SECRET_KEY", "")
    keys = bool(key_id and secret)
    with connect(Settings.from_env().database_url) as conn:
        if not store.tables_ready(conn):
            print(json.dumps({"skipped": store.MISSING}))
            return 0
        floats_ready = store.floats_ready(conn)
        out = run_job(
            conn, args.job, win, clock=now_fn, sleep=sleep, fetch=fetch or yahoo_fetch(YahooClient()),
            movers=alpaca_movers(key_id, secret) if keys else None,
            sip=alpaca_minutes(key_id, secret) if keys else None,
            mail=alerts.mailer_from_env(env), app_url=alerts.app_url_from_env(env),
            log=lambda line: print(line, flush=True),
            float_lookup=floats.yahoo_lookup() if floats_ready else None,
        )
        if not floats_ready:
            out["floats_skipped"] = store.FLOATS_MISSING
    print(json.dumps(out), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
