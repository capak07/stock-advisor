"""Every SQL statement of the After-hours forecast (tables afterhours_forecast_days and afterhours_forecast,
migration 0028; afterhours_forecast.likely_high, migration 0029; the kept nights, afterhours_training_nights,
migration 0045).

Functions take an open autocommit connection; the caller holds the transaction. SQL names come only from the
column tuples here, never from a caller's keys.
"""

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Any

import psycopg

# Every column the job sets when it stores a night's afterhours_forecast_days row.
DAY_COLUMNS = ("day", "cutoff", "universe", "answered", "in_band", "scored", "partial", "missed", "model_version")
# Every column the job sets when it stores a stock's afterhours_forecast row.
ROW_COLUMNS = (
    "day", "symbol", "name", "chance_rank", "move_rank", "chance", "raw_chance", "p0", "p0_at", "t_close",
    "day_change", "ah_move", "dollar_volume", "dollar_multiple", "likely_high",
)
# The columns the settle may change.
SETTLE_FIELDS = ("end_price", "end_change", "high_change", "spiked", "status")


def _checked(row: Mapping[str, Any], allowed: Sequence[str], table: str) -> list[str]:
    unknown = sorted(set(row) - set(allowed))
    if unknown:
        raise ValueError(f"unknown {table} columns: {', '.join(unknown)}")
    return [c for c in allowed if c in row]


def _insert(table: str, cols: Sequence[str]) -> str:
    return f"insert into {table} ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"


def night_stored(conn: psycopg.Connection, day: date) -> bool:
    """True once night `day` has its afterhours_forecast_days row: a built night (even one that scored nothing) or a
    missed marker."""
    return conn.execute(
        "select exists (select 1 from afterhours_forecast_days where day = %s) as ok", (day,)
    ).fetchone()["ok"]


def insert_night(conn: psycopg.Connection, night: Mapping[str, Any], rows: Sequence[Mapping[str, Any]]) -> int | None:
    """Store a night once: its afterhours_forecast_days row, then its stocks. None when the day row was already there
    (nothing is written then); otherwise how many stocks went in. Every column is checked before anything is
    written."""
    day_cols = _checked(night, DAY_COLUMNS, "afterhours_forecast_days")
    row_cols = [_checked(row, ROW_COLUMNS, "afterhours_forecast") for row in rows]
    inserted = conn.execute(
        _insert("afterhours_forecast_days", day_cols) + " on conflict (day) do nothing",
        [night[c] for c in day_cols],
    ).rowcount
    if inserted != 1:
        return None
    stored = 0
    for row, cols in zip(rows, row_cols, strict=True):
        stored += conn.execute(_insert("afterhours_forecast", cols), [row[c] for c in cols]).rowcount
    return stored


def mark_missed(conn: psycopg.Connection, day: date, cutoff: datetime, model_version: str) -> bool:
    """Store night `day` as missed (a marker with no stocks) unless the night is already there. True when the marker
    went in now."""
    return conn.execute(
        "insert into afterhours_forecast_days (day, cutoff, missed, model_version) values (%s, %s, true, %s)"
        " on conflict (day) do nothing",
        (day, cutoff, model_version),
    ).rowcount == 1


def nights_to_settle(conn: psycopg.Connection, through: date) -> list[dict]:
    """The built nights (never a missed marker) not yet settled, on or before `through`, oldest first."""
    return conn.execute(
        "select day from afterhours_forecast_days"
        " where not missed and settled_at is null and day <= %s order by day",
        (through,),
    ).fetchall()


def open_rows(conn: psycopg.Connection, through: date) -> list[dict]:
    """The open rows of nights on or before `through`, with their price by 4:10 (P0) as a float, oldest night first,
    then by symbol."""
    return conn.execute(
        "select id, day, symbol, p0::float8 as p0 from afterhours_forecast"
        " where status = 'open' and day <= %s order by day, symbol",
        (through,),
    ).fetchall()


def settle_row(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    cols = _checked(fields, SETTLE_FIELDS, "afterhours_forecast")
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(f"update afterhours_forecast set {sets} where id = %s", (*(fields[c] for c in cols), id))


def close_night(conn: psycopg.Connection, day: date) -> bool:
    """Mark a built night settled once none of its rows is open. True when marked now."""
    return conn.execute(
        "update afterhours_forecast_days d set settled_at = now()"
        " where d.day = %s and not d.missed and d.settled_at is null"
        " and not exists (select 1 from afterhours_forecast f where f.day = d.day and f.status = 'open')",
        (day,),
    ).rowcount == 1


def check_counts(conn: psycopg.Connection, model_version: str, nights: int = 20) -> dict:
    """The 20-night check's counts over the first `nights` built nights by day of the model `model_version` (a missed
    marker and a night of another model take no place), so a retrained model starts its own check.

    nights: how many there are. complete: how many are complete, a night being complete when it is settled, or when
    it has a row in the model's top 10 or the movers' top 10 and none of those rows is open. model / movers: the rows
    that spiked among chance ranks 1-10 / move ranks 1-10 of those nights."""
    return conn.execute(
        "with first as ("
        "  select day, settled_at from afterhours_forecast_days where not missed and model_version = %s"
        "  order by day limit %s"
        "), top as ("
        "  select f.day, f.status, f.spiked,"
        "    coalesce(f.chance_rank <= 10, false) as model, coalesce(f.move_rank <= 10, false) as mover"
        "  from afterhours_forecast f join first using (day)"
        "  where f.chance_rank <= 10 or f.move_rank <= 10"
        ") select"
        "  (select count(*) from first)::int as nights,"
        "  (select count(*) from first n where n.settled_at is not null"
        "    or (exists (select 1 from top t where t.day = n.day)"
        "        and not exists (select 1 from top t where t.day = n.day and t.status = 'open')))::int as complete,"
        "  (select count(*) from top where model and spiked)::int as model,"
        "  (select count(*) from top where mover and spiked)::int as movers",
        (model_version, nights),
    ).fetchone()


def keep_night(conn: psycopg.Connection, day: date, model_version: str, stocks: int, inputs: bytes) -> bool:
    """Keep night `day`'s scored stocks (afterhours_keep's packed inputs) once. True when the row went in now; a night
    already kept stands."""
    return conn.execute(
        "insert into afterhours_training_nights (day, model_version, stocks, inputs) values (%s, %s, %s, %s)"
        " on conflict (day) do nothing",
        (day, model_version, stocks, inputs),
    ).rowcount == 1


def nights_to_label(conn: psycopg.Connection, through: date) -> list[dict]:
    """The kept nights on or before `through` neither labelled nor closed yet, with their packed inputs, oldest
    first."""
    return conn.execute(
        "select day, inputs from afterhours_training_nights where labelled_at is null and day <= %s order by day",
        (through,),
    ).fetchall()


def label_night(conn: psycopg.Connection, day: date, outcomes: bytes | None, answered: int | None) -> bool:
    """Store a kept night's packed outcomes and how many stocks they label, once; both None closes the night without
    outcomes (it is never asked for again). True when written now."""
    return conn.execute(
        "update afterhours_training_nights set outcomes = %s, answered = %s, labelled_at = now()"
        " where day = %s and labelled_at is null",
        (outcomes, answered, day),
    ).rowcount == 1
