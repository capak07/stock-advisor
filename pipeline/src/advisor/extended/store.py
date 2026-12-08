"""Every SQL statement of the Pre & after hours job (tables extended_days and extended_watch, migration 0026).

Functions take an open autocommit connection; the caller holds the transaction. SQL names come only from the
column tuples here, never from a caller's keys.
"""

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any

import psycopg

# Every column the job sets when it stores a list's extended_days row.
DAY_COLUMNS = (
    "session_day", "session", "base_day", "result_day", "cutoff", "universe", "answered", "in_band", "matched",
    "dropped_split", "partial",
)
# Every column the job sets when it stores a listed stock's extended_watch row.
ROW_COLUMNS = (
    "session_day", "session", "rank", "symbol", "name", "base_close", "base_change", "base_dollar", "price", "move",
    "price_at", "active",
)
# The columns the settle may change.
SETTLE_FIELDS = (
    "r_open", "r_high", "r_low", "r_close", "high_change", "close_change", "up30", "up50", "status",
)


def _checked(row: Mapping[str, Any], allowed: Sequence[str], table: str) -> list[str]:
    unknown = sorted(set(row) - set(allowed))
    if unknown:
        raise ValueError(f"unknown {table} columns: {', '.join(unknown)}")
    return [c for c in allowed if c in row]


def list_stored(conn: psycopg.Connection, session_day: date, session: str) -> bool:
    """True once the list is stored (its extended_days row, even for a list that matched nothing)."""
    return conn.execute(
        "select exists (select 1 from extended_days where session_day = %s and session = %s) as ok",
        (session_day, session),
    ).fetchone()["ok"]


def insert_list(conn: psycopg.Connection, day: Mapping[str, Any], rows: Sequence[Mapping[str, Any]]) -> int | None:
    """Store a list once: its extended_days row, then its stocks. None when the day row was already there (nothing
    is written then); otherwise how many stocks went in."""
    cols = _checked(day, DAY_COLUMNS, "extended_days")
    inserted = conn.execute(
        f"insert into extended_days ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
        " on conflict (session_day, session) do nothing",
        [day[c] for c in cols],
    ).rowcount
    if inserted != 1:
        return None
    stored = 0
    for row in rows:
        cols = _checked(row, ROW_COLUMNS, "extended_watch")
        stored += conn.execute(
            f"insert into extended_watch ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})",
            [row[c] for c in cols],
        ).rowcount
    return stored


def lists_to_settle(conn: psycopg.Connection, through: date) -> list[dict]:
    """The lists not yet settled whose result session is on or before `through`, oldest first."""
    return conn.execute(
        "select session_day, session, base_day, result_day from extended_days"
        " where settled_at is null and result_day <= %s order by session_day, session",
        (through,),
    ).fetchall()


def open_rows(conn: psycopg.Connection, through: date) -> list[dict]:
    """The open rows of lists whose result session is on or before `through`, with their list's base and result
    days, oldest list first, then by rank."""
    return conn.execute(
        "select w.id, w.session_day, w.session, w.symbol, w.price, d.base_day, d.result_day"
        " from extended_watch w join extended_days d using (session_day, session)"
        " where w.status = 'open' and d.result_day <= %s order by w.session_day, w.session, w.rank",
        (through,),
    ).fetchall()


def settle_row(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    cols = _checked(fields, SETTLE_FIELDS, "extended_watch")
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(f"update extended_watch set {sets} where id = %s", (*(fields[c] for c in cols), id))


def close_list(conn: psycopg.Connection, session_day: date, session: str) -> bool:
    """Mark a list settled once none of its rows is open. True when marked now."""
    return conn.execute(
        "update extended_days d set settled_at = now()"
        " where d.session_day = %s and d.session = %s and d.settled_at is null"
        " and not exists (select 1 from extended_watch w where w.session_day = d.session_day"
        " and w.session = d.session and w.status = 'open')",
        (session_day, session),
    ).rowcount == 1
