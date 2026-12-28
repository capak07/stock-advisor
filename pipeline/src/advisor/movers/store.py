"""Every SQL statement of the Pre-market movers job (tables premarket_mover_builds and premarket_movers, migrations
0030 and 0042).

Functions take an open autocommit connection; the caller holds the transaction. SQL names come only from the
column tuples here, never from a caller's keys.
"""

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any

import psycopg

# Private on purpose: the Pre & after hours store is not edited, so its column check is shared from there.
from advisor.extended.store import _checked

# Every column the job sets when it stores a build's premarket_mover_builds row (first_time is set by insert_build).
# `source` (migration 0042) is where the build's pre-market bars came from: 'yahoo', or 'alpaca' on a morning when
# Yahoo sent none; a build stored without it is 'yahoo'.
BUILD_COLUMNS = (
    "day", "slot", "base_day", "cutoff", "universe", "answered", "matched", "dropped_split", "listed", "partial",
    "source",
)
# One listed stock as a build read it. A new premarket_movers row takes rank, price, price_at and move as both its
# first_* and its last_* columns, active as last_active, and the build's slot as first_slot, last_slot and slots.
# The news columns are optional: a row without them (no headline check, or this stock's check failed) keeps what is
# stored. A stored headline is replaced only by a newer one; news_checked_at keeps the latest check.
NEWS_COLUMNS = ("news_title", "news_url", "news_at", "news_checked_at")
ROW_COLUMNS = (
    "day", "symbol", "name", "base_close", "base_dollar", "rank", "price", "price_at", "move", "active", *NEWS_COLUMNS,
)
# The columns the settle may change.
SETTLE_FIELDS = (
    "r_open", "r_high", "r_low", "r_close", "high_change", "close_change", "up30", "up50", "status",
    "listed_high", "listed_high_at", "listed_high_change",
    "pre_high", "pre_high_at", "pre_high_change",  # the high from the listing to the open (migration 0043)
)

_UPSERT_ROW = """
insert into premarket_movers (day, symbol, name, base_close, base_dollar,
    first_slot, first_rank, first_price, first_price_at, first_move,
    last_slot, last_rank, last_price, last_price_at, last_move, last_active, slots,
    news_title, news_url, news_at, news_checked_at)
values (%(day)s, %(symbol)s, %(name)s, %(base_close)s, %(base_dollar)s,
    %(slot)s, %(rank)s, %(price)s, %(price_at)s, %(move)s,
    %(slot)s, %(rank)s, %(price)s, %(price_at)s, %(move)s, %(active)s, array[%(slot)s::text],
    %(news_title)s, %(news_url)s, %(news_at)s, %(news_checked_at)s)
on conflict (day, symbol) do update set
    last_slot = excluded.last_slot, last_rank = excluded.last_rank, last_price = excluded.last_price,
    last_price_at = excluded.last_price_at, last_move = excluded.last_move, last_active = excluded.last_active,
    slots = premarket_movers.slots || excluded.last_slot,
    news_title = case when excluded.news_at > coalesce(premarket_movers.news_at, '-infinity')
        then excluded.news_title else premarket_movers.news_title end,
    news_url = case when excluded.news_at > coalesce(premarket_movers.news_at, '-infinity')
        then excluded.news_url else premarket_movers.news_url end,
    news_at = greatest(excluded.news_at, premarket_movers.news_at),
    news_checked_at = greatest(excluded.news_checked_at, premarket_movers.news_checked_at)
returning first_slot
"""


def build_stored(conn: psycopg.Connection, day: date, slot: str) -> bool:
    """True once the build is stored (its premarket_mover_builds row, even for a build that listed nothing)."""
    return conn.execute(
        "select exists (select 1 from premarket_mover_builds where day = %s and slot = %s) as ok",
        (day, slot),
    ).fetchone()["ok"]


def insert_build(conn: psycopg.Connection, build: Mapping[str, Any], rows: Sequence[Mapping[str, Any]]) -> int | None:
    """Store a build once: its premarket_mover_builds row, then its stocks (a new row, or the last fields of the
    day's row already there). None when the build row was already there, or when a later slot of the same day is
    already stored (a run that ends after a later one: its older list would move the stocks' last fields back);
    nothing is written then. Otherwise how many of `rows` are first listed on this build, which is also written to
    the build's first_time."""
    cols = _checked(build, BUILD_COLUMNS, "premarket_mover_builds")
    later = conn.execute(
        "select exists (select 1 from premarket_mover_builds where day = %s and slot > %s) as later",
        (build["day"], build["slot"]),
    ).fetchone()["later"]
    if later:
        return None
    inserted = conn.execute(
        f"insert into premarket_mover_builds ({', '.join(cols)}, first_time)"
        f" values ({', '.join(['%s'] * len(cols))}, 0) on conflict (day, slot) do nothing",
        [build[c] for c in cols],
    ).rowcount
    if inserted != 1:
        return None
    slot = build["slot"]
    first_time = 0
    for row in rows:
        cols = _checked(row, ROW_COLUMNS, "premarket_movers")
        # A slot is stored once, so a row listed by an older build never has this build's slot as its first_slot.
        params = {**dict.fromkeys(NEWS_COLUMNS), **{c: row[c] for c in cols}, "slot": slot}
        first_slot = conn.execute(_UPSERT_ROW, params).fetchone()["first_slot"]
        first_time += first_slot == slot
    conn.execute(
        "update premarket_mover_builds set first_time = %s where day = %s and slot = %s",
        (first_time, build["day"], slot),
    )
    return first_time


def days_to_settle(conn: psycopg.Connection, through: date) -> list[date]:
    """The days on or before `through` with a build not yet settled, oldest first."""
    return [
        r["day"]
        for r in conn.execute(
            "select distinct day from premarket_mover_builds where settled_at is null and day <= %s order by day",
            (through,),
        ).fetchall()
    ]


def open_rows(conn: psycopg.Connection, through: date) -> list[dict]:
    """The open stocks of the days on or before `through`, each measured from its first-listed price with its first
    build's base day and the time that build was stored (`listed_at`, when the list first showed it): by day, then
    first slot, then first rank."""
    return conn.execute(
        "select m.id, m.symbol, m.day as result_day, b.base_day, m.first_price as price, b.created_at as listed_at"
        " from premarket_movers m join premarket_mover_builds b on b.day = m.day and b.slot = m.first_slot"
        " where m.status = 'open' and m.day <= %s order by m.day, m.first_slot, m.first_rank",
        (through,),
    ).fetchall()


def settle_row(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    cols = _checked(fields, SETTLE_FIELDS, "premarket_movers")
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(f"update premarket_movers set {sets} where id = %s", (*(fields[c] for c in cols), id))


def close_day(conn: psycopg.Connection, day: date) -> bool:
    """Mark every build of the day not yet settled once none of the day's stocks is open. True when any was marked
    now."""
    return conn.execute(
        "update premarket_mover_builds b set settled_at = now()"
        " where b.day = %s and b.settled_at is null"
        " and not exists (select 1 from premarket_movers m where m.day = b.day and m.status = 'open')",
        (day,),
    ).rowcount > 0
