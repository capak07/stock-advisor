"""Every SQL statement of the Breakouts job (tables breakout_days and breakout_alerts, migration 0040; an alert's float
reading, migration 0047; the morning's lists it reads). Functions take an open autocommit connection with dict rows."""

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Any

import psycopg

from advisor.schedule import previous_sessions

MISSING = "tables missing: apply migration 0040"
FLOATS_MISSING = "apply migration 0047"
ALERT_COLUMNS = (
    "day", "symbol", "seen_at", "crossed_at", "listed", "lists", "open", "prev_close", "alert_price", "move", "dollars",
    "high_after", "high_at", "last_price", "last_at",
)


def tables_ready(conn: psycopg.Connection) -> bool:
    """True once migration 0040 is applied."""
    row = conn.execute(
        "select to_regclass('public.breakout_alerts') is not null and to_regclass('public.breakout_days') is not null"
        " as ok"
    ).fetchone()
    return bool(row["ok"])


def floats_ready(conn: psycopg.Connection) -> bool:
    """True once migration 0047 is applied."""
    row = conn.execute(
        "select exists (select 1 from information_schema.columns where table_schema = 'public'"
        " and table_name = 'breakout_alerts' and column_name = 'float_source') as ok"
    ).fetchone()
    return bool(row["ok"])


def morning_lists(conn: psycopg.Connection, day: date) -> dict[str, Any]:
    """The morning's lists: the +5% Chance picks (rank, symbol, model_rank; the rank is the 9:25 order's when the
    day has one, as the page shows it), Spike watch's symbols, the Pre-market movers (symbol, last_rank) and the
    after-hours flags of the night before (the session before `day`)."""
    plus5 = conn.execute(
        "select coalesce(order_rank, rank) as rank, symbol, model_rank from plus5_picks where day = %s order by 1", (day,)
    ).fetchall()
    spikes = [r["symbol"] for r in conn.execute(
        "select symbol from spike_watch where day = %s order by symbol", (day,)).fetchall()]
    movers = conn.execute(
        "select symbol, last_rank from premarket_movers where day = %s order by last_rank nulls last, symbol", (day,)
    ).fetchall()
    night = previous_sessions(day, 2)[0]
    flags = [r["symbol"] for r in conn.execute(
        "select distinct symbol from afterhours_flags where night = %s order by symbol", (night,)).fetchall()]
    return {"plus5": plus5, "spikes": spikes, "movers": movers, "flags": flags}


def alerts_on(conn: psycopg.Connection, day: date) -> list[dict]:
    """The day's alerts in the page's order: seen first, then the earlier bar close over the level, then symbol. Never
    prepared: a prepared `select *` fails for the rest of the run once a migration adds a column to the table."""
    return conn.execute(
        "select * from breakout_alerts where day = %s order by seen_at, crossed_at nulls last, symbol", (day,),
        prepare=False,
    ).fetchall()


def insert_alert(conn: psycopg.Connection, row: Mapping[str, Any]) -> bool:
    """Store a stock's alert once a day; False (nothing written) when the day already has it."""
    missing = [c for c in ALERT_COLUMNS if c not in row]
    if missing:
        raise ValueError(f"breakout_alerts row without {', '.join(missing)}")
    cols = ", ".join(ALERT_COLUMNS)
    marks = ", ".join(["%s"] * len(ALERT_COLUMNS))
    return conn.execute(
        f"insert into breakout_alerts ({cols}) values ({marks}) on conflict (day, symbol) do nothing",
        [row[c] for c in ALERT_COLUMNS],
    ).rowcount == 1


def track(
    conn: psycopg.Connection, day: date, symbol: str, high: float, high_at: datetime, last: float, last_at: datetime,
) -> None:
    """A check's reading of an alerted stock: the high after the alert (only ever raised) and the last price (only a
    newer one). A settled row is never changed."""
    conn.execute(
        "update breakout_alerts set"
        " high_at = case when %(high)s > coalesce(high_after, 0) then %(high_at)s else high_at end,"
        " high_after = greatest(coalesce(high_after, 0), %(high)s),"
        " last_price = case when last_at is null or %(last_at)s > last_at then %(last)s else last_price end,"
        " last_at = greatest(last_at, %(last_at)s)"
        " where day = %(day)s and symbol = %(symbol)s and settled_at is null",
        {"day": day, "symbol": symbol, "high": high, "high_at": high_at, "last": last, "last_at": last_at},
    )


def without_float(conn: psycopg.Connection, day: date) -> list[dict]:
    """The day's alerts with no float reading yet (symbol, prev_close), in the page's order."""
    return conn.execute(
        "select symbol, prev_close from breakout_alerts where day = %s and float_source is null"
        " order by seen_at, crossed_at nulls last, symbol",
        (day,),
    ).fetchall()


def set_float(
    conn: psycopg.Connection, day: date, symbol: str, *, shares: float | None, source: str, value: float | None,
    at: datetime,
) -> None:
    """An alert's float reading, settled or not: written once, a later one changes nothing."""
    conn.execute(
        "update breakout_alerts set float_shares = %s, float_source = %s, float_value = %s, float_at = %s"
        " where day = %s and symbol = %s and float_source is null",
        (shares, source, value, at, day, symbol),
    )


def checked(conn: psycopg.Connection, day: date, at: datetime, **counts: Any) -> None:
    """Record a check of the day: its time and the last check's counts and note (watched, movers, answered, asked,
    note)."""
    fields = {"watched": 0, "movers": 0, "answered": 0, "asked": 0, "note": None, **counts}
    conn.execute(
        "insert into breakout_days (day, first_check_at, last_check_at, checks, watched, movers, answered, asked, note)"
        " values (%(day)s, %(at)s, %(at)s, 1, %(watched)s, %(movers)s, %(answered)s, %(asked)s, %(note)s)"
        " on conflict (day) do update set last_check_at = greatest(breakout_days.last_check_at, excluded.last_check_at),"
        " checks = breakout_days.checks + 1, watched = excluded.watched, movers = excluded.movers,"
        " answered = excluded.answered, asked = excluded.asked, note = excluded.note",
        {"day": day, "at": at, **fields},
    )


def unsettled(conn: psycopg.Connection, before: date) -> list[dict]:
    """The alerts of the days before `before` not settled yet: by day, then seen."""
    return conn.execute(
        "select day, symbol, seen_at, alert_price, high_after, high_at from breakout_alerts"
        " where settled_at is null and day < %s"
        " order by day, seen_at, symbol",
        (before,),
    ).fetchall()


def settle(
    conn: psycopg.Connection, day: date, symbol: str, high: float, high_at: datetime, close: float | None,
) -> None:
    """The alert's results read again from the whole session's consolidated bars: these replace what the checks saw."""
    conn.execute(
        "update breakout_alerts set high_after = %s, high_at = %s, close = %s, settled_at = now()"
        " where day = %s and symbol = %s and settled_at is null",
        (high, high_at, close, day, symbol),
    )


def settle_rows(conn: psycopg.Connection, rows: Sequence[tuple[date, str, float, datetime, float | None]]) -> None:
    with conn.transaction():
        for day, symbol, high, high_at, close in rows:
            settle(conn, day, symbol, high, high_at, close)
