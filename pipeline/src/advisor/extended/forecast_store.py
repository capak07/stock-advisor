"""Every SQL statement of the Pre-market forecast (tables extended_forecast_days and extended_forecast, migration 0027).

Functions take an open autocommit connection; the caller holds the transaction. SQL names come only from the
column tuples here, never from a caller's keys.
"""

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Any

import psycopg

# Every column the job sets when it stores a night's extended_forecast_days row.
DAY_COLUMNS = (
    "day", "result_day", "cutoff", "universe", "answered", "in_band", "scored", "partial", "model_version",
)
# Every column the job sets when it stores a stock's extended_forecast row.
ROW_COLUMNS = (
    "day", "symbol", "name", "chance_rank", "move_rank", "chance", "raw_chance", "t_close", "day_change",
    "dollar_volume", "dollar_multiple", "ah_move", "ah_high", "ah_bars", "ah_price", "ah_at",
)
# The columns the settle may change.
SETTLE_FIELDS = (
    "r_price", "r_at", "end_price", "end_change", "high_change", "spiked", "status",
)


def _checked(row: Mapping[str, Any], allowed: Sequence[str], table: str) -> list[str]:
    unknown = sorted(set(row) - set(allowed))
    if unknown:
        raise ValueError(f"unknown {table} columns: {', '.join(unknown)}")
    return [c for c in allowed if c in row]


def night_stored(conn: psycopg.Connection, day: date) -> bool:
    """True once night `day`'s forecast is stored (its extended_forecast_days row, even one that scored nothing)."""
    return conn.execute(
        "select exists (select 1 from extended_forecast_days where day = %s) as ok", (day,)
    ).fetchone()["ok"]


def insert_night(conn: psycopg.Connection, night: Mapping[str, Any], rows: Sequence[Mapping[str, Any]]) -> int | None:
    """Store a night once: its extended_forecast_days row, then its stocks. None when the day row was already there
    (nothing is written then); otherwise how many stocks went in."""
    cols = _checked(night, DAY_COLUMNS, "extended_forecast_days")
    inserted = conn.execute(
        f"insert into extended_forecast_days ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
        " on conflict (day) do nothing",
        [night[c] for c in cols],
    ).rowcount
    if inserted != 1:
        return None
    stored = 0
    for row in rows:
        cols = _checked(row, ROW_COLUMNS, "extended_forecast")
        stored += conn.execute(
            f"insert into extended_forecast ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})",
            [row[c] for c in cols],
        ).rowcount
    return stored


def nights_to_settle(conn: psycopg.Connection, through: date) -> list[dict]:
    """The nights not yet settled whose result session is on or before `through`, oldest first."""
    return conn.execute(
        "select day, result_day from extended_forecast_days"
        " where settled_at is null and result_day <= %s order by day",
        (through,),
    ).fetchall()


def open_rows(conn: psycopg.Connection, through: date) -> list[dict]:
    """The open rows of nights whose result session is on or before `through`, with their night's result day,
    oldest night first, then by symbol."""
    return conn.execute(
        "select f.id, f.day, f.symbol, d.result_day"
        " from extended_forecast f join extended_forecast_days d using (day)"
        " where f.status = 'open' and d.result_day <= %s order by f.day, f.symbol",
        (through,),
    ).fetchall()


def settle_row(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    cols = _checked(fields, SETTLE_FIELDS, "extended_forecast")
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(f"update extended_forecast set {sets} where id = %s", (*(fields[c] for c in cols), id))


def overnight_due(conn: psycopg.Connection) -> list[dict]:
    """The rows whose overnight high is due (migration 0031): settled or with no pre-market trade, not checked yet;
    with their night's result day, oldest night first, then by symbol."""
    return conn.execute(
        "select f.id, f.day, f.symbol, d.result_day"
        " from extended_forecast f join extended_forecast_days d using (day)"
        " where f.status in ('settled', 'no_trade') and f.overnight_checked_at is null order by f.day, f.symbol",
    ).fetchall()


def set_overnight(conn: psycopg.Connection, id: int, high: tuple[float, datetime] | None) -> None:
    """A row's overnight high and the end of its bar (None: no overnight trade), checked now."""
    price, at = high if high is not None else (None, None)
    conn.execute(
        "update extended_forecast set overnight_high = %s, overnight_high_at = %s, overnight_checked_at = now()"
        " where id = %s",
        (price, at, id),
    )


def close_night(conn: psycopg.Connection, day: date) -> bool:
    """Mark a night settled once none of its rows is open. True when marked now."""
    return conn.execute(
        "update extended_forecast_days d set settled_at = now()"
        " where d.day = %s and d.settled_at is null"
        " and not exists (select 1 from extended_forecast f where f.day = d.day and f.status = 'open')",
        (day,),
    ).rowcount == 1
