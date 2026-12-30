"""Every SQL statement of the After-hours flags job (tables afterhours_flag_nights and afterhours_flags, migration
0035; the 8:00 PM reading and high_8pm, migration 0044; the day's result, migration 0048).

Functions take an open autocommit connection; the caller holds the transaction. SQL names come only from the
column tuples here, never from a caller's keys.
"""

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Any

import psycopg

# Private on purpose: the Pre & after hours store is not edited, so its column check is shared from there.
from advisor.extended.store import _checked

# One build's view of its night. `cutoff` is the build's cutoff: a new night row takes it as both first_cutoff and
# last_cutoff. Every key is required, so a newer build's counts replace all of the stored ones.
NIGHT_COLUMNS = (
    "night", "result_day", "close_at", "cutoff", "universe", "answered", "in_band", "flagged", "dropped_split",
    "partial", "alpaca",
)
# The columns only the newest build (by cutoff) sets.
_LATEST = ("universe", "answered", "in_band", "flagged", "dropped_split", "partial", "alpaca")
# One flagged stock as the build that first lists it stores it; a later build never moves it.
FLAG_COLUMNS = (
    "night", "symbol", "name", "base", "met_at", "met_price", "met_bars", "listed_at", "listed_price", "listed_move",
)
# The columns the settle may change (settle_row also sets settled_at).
SETTLE_FIELDS = ("status", "high", "high_at", "high_change", "end_925", "end_change", "high_8pm")

# A build whose cutoff is older than the stored last_cutoff (a run that ends after a newer one) still counts as a
# build and can move first_cutoff earlier, but the newer build's counts stand.
_UPSERT_NIGHT = (
    "insert into afterhours_flag_nights (night, result_day, close_at, first_cutoff, last_cutoff, "
    + ", ".join(_LATEST)
    + ") values (%(night)s, %(result_day)s, %(close_at)s, %(cutoff)s, %(cutoff)s, "
    + ", ".join(f"%({c})s" for c in _LATEST)
    + ") on conflict (night) do update set builds = afterhours_flag_nights.builds + 1,"
    " first_cutoff = least(afterhours_flag_nights.first_cutoff, excluded.first_cutoff),"
    " last_cutoff = greatest(afterhours_flag_nights.last_cutoff, excluded.last_cutoff), "
    + ", ".join(
        f"{c} = case when excluded.last_cutoff >= afterhours_flag_nights.last_cutoff"
        f" then excluded.{c} else afterhours_flag_nights.{c} end"
        for c in _LATEST
    )
)


def listed_symbols(conn: psycopg.Connection, night: date) -> set[str]:
    """The symbols already flagged on the night."""
    rows = conn.execute("select symbol from afterhours_flags where night = %s", (night,)).fetchall()
    return {r["symbol"] for r in rows}


def store_build(conn: psycopg.Connection, night: Mapping[str, Any], flags: Sequence[Mapping[str, Any]]) -> int:
    """Store one build: its night row (new, or one more build on it) and each of `flags` not yet stored that night.
    A stock already stored keeps its row as it is. Returns how many of `flags` were new."""
    _checked(night, NIGHT_COLUMNS, "afterhours_flag_nights")
    missing = [c for c in NIGHT_COLUMNS if c not in night]
    if missing:
        raise ValueError(f"missing afterhours_flag_nights columns: {', '.join(missing)}")
    conn.execute(_UPSERT_NIGHT, {c: night[c] for c in NIGHT_COLUMNS})
    new = 0
    for flag in flags:
        cols = _checked(flag, FLAG_COLUMNS, "afterhours_flags")
        new += conn.execute(
            f"insert into afterhours_flags ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
            " on conflict (night, symbol) do nothing",
            [flag[c] for c in cols],
        ).rowcount
    return new


def nights_to_settle(conn: psycopg.Connection, through: date) -> list[dict]:
    """The nights not yet settled whose result day is on or before `through`, oldest first."""
    return conn.execute(
        "select night, result_day, close_at from afterhours_flag_nights"
        " where settled_at is null and result_day <= %s order by night",
        (through,),
    ).fetchall()


def open_rows(conn: psycopg.Connection, through: date) -> list[dict]:
    """The open flags of the nights whose result day is on or before `through`: by night, then first listing."""
    return conn.execute(
        "select f.id, f.night, n.result_day, n.close_at, f.symbol, f.listed_at, f.listed_price"
        " from afterhours_flags f join afterhours_flag_nights n on n.night = f.night"
        " where f.status = 'open' and n.result_day <= %s order by f.night, f.listed_at, f.id",
        (through,),
    ).fetchall()


def settle_row(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    """Write a flag's result (SETTLE_FIELDS only) and mark it settled now."""
    cols = _checked(fields, SETTLE_FIELDS, "afterhours_flags")
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(
        f"update afterhours_flags set {sets}, settled_at = now() where id = %s",
        (*(fields[c] for c in cols), id),
    )


def close_night(conn: psycopg.Connection, night: date) -> bool:
    """Mark the night settled once none of its flags is open (a night that flagged nothing closes at once). True when
    it was marked now."""
    return conn.execute(
        "update afterhours_flag_nights n set settled_at = now()"
        " where n.night = %s and n.settled_at is null"
        " and not exists (select 1 from afterhours_flags f where f.night = n.night and f.status = 'open')",
        (night,),
    ).rowcount > 0


def dollars_due(conn: psycopg.Connection, listed_by: datetime) -> list[dict]:
    """The open or settled flags listed at or before `listed_by` whose dollars are not read yet: by night, then
    first listing."""
    return conn.execute(
        "select f.id, f.night, n.result_day, n.close_at, f.symbol, f.met_at, f.listed_at"
        " from afterhours_flags f join afterhours_flag_nights n on n.night = f.night"
        " where f.dollars_at is null and f.status in ('open', 'settled') and f.listed_at <= %s"
        " order by f.night, f.listed_at, f.id",
        (listed_by,),
    ).fetchall()


def set_dollars(
    conn: psycopg.Connection,
    id: int,
    dollars: float,
    sip_listed_price: float | None,
    pullback: float | None,
    ah_range: float | None,
) -> None:
    """Store a flag's US$ traded by the flag, Alpaca's price at the listing, and its pullback and after-hours range by
    the flag (migration 0038), once: a stored value is fixed."""
    conn.execute(
        "update afterhours_flags set dollars_by_flag = %s, sip_listed_price = %s, pullback = %s, ah_range = %s,"
        " dollars_at = now() where id = %s and dollars_at is null",
        (dollars, sip_listed_price, pullback, ah_range, id),
    )


def eight_due(conn: psycopg.Connection, ready: datetime) -> list[dict]:
    """The open flags first listed before 8:00 PM New York on their night whose 8:00 PM reading is not made yet, of the
    nights whose 8:00 PM is at or before `ready`: by night, then first listing."""
    return conn.execute(
        "select f.id, f.night, n.result_day, n.close_at, f.symbol, f.base"
        " from afterhours_flags f join afterhours_flag_nights n on n.night = f.night"
        " where f.eight_at is null and f.status = 'open'"
        " and f.listed_at < (n.night + time '20:00') at time zone 'America/New_York'"
        " and (n.night + time '20:00') at time zone 'America/New_York' <= %s"
        " order by f.night, f.listed_at, f.id",
        (ready,),
    ).fetchall()


def set_eight(
    conn: psycopg.Connection, id: int, price_8pm: float | None, shares_out: float | None, rsplit_60: bool | None,
) -> None:
    """Store a flag's price at 8:00 PM, its shares outstanding and whether it had a reverse split in the 60 sessions
    before (migration 0044), once: a stored reading is fixed, an empty one too."""
    conn.execute(
        "update afterhours_flags set price_8pm = %s, shares_out = %s, rsplit_60 = %s, eight_at = now()"
        " where id = %s and eight_at is null",
        (price_8pm, shares_out, rsplit_60, id),
    )


def day_due(conn: psycopg.Connection, through: date) -> list[dict]:
    """The settled flags with a 9:25 AM price whose day's result is not read yet, of the nights whose result day is on or
    before `through`: the newest night first, then first listing. Raises psycopg.errors.UndefinedColumn before
    migration 0048."""
    return conn.execute(
        "select f.id, f.night, n.result_day, f.symbol"
        " from afterhours_flags f join afterhours_flag_nights n on n.night = f.night"
        " where f.day_at is null and f.status = 'settled' and f.end_925 is not null and n.result_day <= %s"
        " order by f.night desc, f.listed_at, f.id",
        (through,),
    ).fetchall()


def set_day(
    conn: psycopg.Connection,
    id: int,
    day_open: float | None,
    day_high: float | None,
    day_high_at: datetime | None,
    day_close: float | None,
) -> None:
    """Store the open, the high with its time and the close of a flag's result day (migration 0048), once: a stored
    reading is fixed, an empty one (a stock without a bar) too."""
    conn.execute(
        "update afterhours_flags set day_open = %s, day_high = %s, day_high_at = %s, day_close = %s, day_at = now()"
        " where id = %s and day_at is null",
        (day_open, day_high, day_high_at, day_close, id),
    )
