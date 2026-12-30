"""The float (the shares free to trade) of each Breakouts alert, read once and stored on the alert's row (migration
0047), so the page's "Small float" mark and its record never change afterwards (design
2026-12-29-breakouts-small-float).

Each check asks Yahoo for the day's alerts without a reading, at most FLOATS_A_CHECK of them, the first alert first; the
others wait for the next check. An alert Yahoo does not answer for is asked again, FLOAT_TRIES checks of a run at most;
after the last one a saved Spike watch reading (spike_floats, only read here) stands in when it is at most 30 days old,
else the source is `unknown`. Yahoo is read as Spike watch does (advisor.spikes.floats). Display only: nothing here
places an order.
"""

from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime
from typing import Any

import psycopg

from advisor.breakouts import store
from advisor.models import ET
from advisor.spikes.floats import (
    FloatReading,
    YahooSummary,
    answered,
    reading_of,
    resolve,
    yahoo_float_pass,
)
from advisor.store import repo

FLOAT_TRIES = 3  # checks of one run that may ask Yahoo for an alert's float
FLOATS_A_CHECK = 8  # alerts asked for in one check: the first check can store 10 to 30, and the email waits for them
LOOKUP_BUDGET = 20.0  # seconds after which one check asks a slow Yahoo for no further float

Lookup = Callable[[Sequence[str]], Mapping[str, FloatReading]]  # answered symbols only; may raise


def float_value(shares: float | None, prev_close: float | None) -> float | None:
    """What the float was worth at the last close, in US dollars; None without both or when either is not positive."""
    if shares is None or prev_close is None or shares <= 0 or prev_close <= 0:
        return None
    return float(shares) * float(prev_close)


def yahoo_lookup(opener: Callable[[], YahooSummary] = YahooSummary.open) -> Lookup:
    """Yahoo's floats on a session of its own, opened at the first read and kept; a session that fails to open raises
    and is tried again at the next read."""
    summary: YahooSummary | None = None

    def lookup(symbols: Sequence[str]) -> Mapping[str, FloatReading]:
        nonlocal summary
        if summary is None:
            summary = opener()
        return yahoo_float_pass(info=summary.info, budget=LOOKUP_BUDGET)(symbols).found

    return lookup


def fill(
    conn: psycopg.Connection,
    day: date,
    now: datetime,
    lookup: Lookup,
    tries: dict[str, int],
    saved: Lookup | None = None,
) -> dict[str, Any]:
    """One check's float readings (see the module doc): {"floats": rows written}, and "float_error" when the lookup
    raised. `tries` counts the run's asks by symbol; `saved` reads the saved readings (default: spike_floats)."""
    unread = {r["symbol"]: r["prev_close"] for r in store.without_float(conn, day)[:FLOATS_A_CHECK]}
    if not unread:
        return {"floats": 0}
    out: dict[str, Any] = {"floats": 0}
    for symbol in unread:
        tries[symbol] = tries.get(symbol, 0) + 1
    fresh: Mapping[str, FloatReading] = {}
    try:
        fresh = lookup(list(unread))
    except Exception as exc:  # noqa: BLE001 - said in the result; the alerts are asked again at the next check
        out["float_error"] = f"{type(exc).__name__}: {exc}"

    def write(symbol: str, reading: FloatReading | None, source: str) -> None:
        shares = reading.float_shares if reading is not None else None
        store.set_float(conn, day, symbol, shares=shares, source=source, value=float_value(shares, unread[symbol]),
                        at=now)
        out["floats"] += 1

    last_try: list[str] = []
    for symbol in unread:
        reading = answered(fresh.get(symbol))
        if reading is not None:
            write(symbol, reading, "yahoo" if reading.float_shares is not None else "none")
        elif tries[symbol] >= FLOAT_TRIES:
            last_try.append(symbol)
    if last_try:
        today = now.astimezone(ET).date()
        readings = saved(last_try) if saved is not None else _saved(conn, last_try)
        for symbol in last_try:
            write(symbol, *resolve(symbol, {}, readings, None, today))
    return out


def _saved(conn: psycopg.Connection, symbols: Sequence[str]) -> dict[str, FloatReading]:
    return {symbol: reading_of(row) for symbol, row in repo.saved_floats(conn, symbols).items()}
