"""The float (the shares free to trade) of each Breakouts alert, read once and stored on the alert's row (migration
0047), so the page's "Small float" mark and its record never change afterwards (design
2026-12-29-breakouts-small-float).

Each check reads the day's first alert alone, before the first-breakout email is built, then, after the email, the other
alerts without a reading, at most FLOATS_A_CHECK of them in the page's order; the rest wait for the next check. An alert
is asked at most once a check; one the lookup's time budget never reached was not asked, and waits too. One Yahoo does
not answer for is asked again, FLOAT_TRIES checks of a run at most; after the last one a saved Spike watch reading (spike_floats, only read here) stands in when it is at most 30 days old, else
the source is `unknown`.

Yahoo is read as Spike watch does (advisor.spikes.floats), on a session of this job's own that gives each request
REQUEST_TIMEOUT seconds: the email waits for three requests at most (the session's two and one read), about 15 seconds.
A session that raises or answers nothing is dropped and the next read opens a new one, so a stale crumb never lasts the
run. A single read that times out or is refused is only logged by the float pass, as a warning; `float_error` is for a
lookup that raises, for example when the session will not open, and that counts as a try for every alert it was given.
Display only: nothing here places an order.
"""

from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime
from typing import Any

import psycopg

from advisor.breakouts import store
from advisor.models import ET
from advisor.spikes.floats import (
    FloatPass,
    FloatReading,
    Get,
    YahooSummary,
    answered,
    reading_of,
    resolve,
    yahoo_float_pass,
)
from advisor.store import repo

FLOAT_TRIES = 3  # checks of one run that may ask Yahoo for an alert's float
FLOATS_A_CHECK = 8  # alerts read in one check after the email: the first check can store 10 to 30
REQUEST_TIMEOUT = 5.0  # seconds for one whole request to Yahoo
LOOKUP_BUDGET = 20.0  # seconds after which one lookup asks a slow Yahoo for no further float

Lookup = Callable[[Sequence[str]], FloatPass]  # what Yahoo answered and how many from the front it asked; may raise
Saved = Callable[[Sequence[str]], Mapping[str, FloatReading]]


def float_value(shares: float | None, prev_close: float | None) -> float | None:
    """What the float was worth at the last close, in US dollars; None without both or when either is not positive."""
    if shares is None or prev_close is None or shares <= 0 or prev_close <= 0:
        return None
    return float(shares) * float(prev_close)


def _session() -> Get:
    # imported lazily, as advisor.spikes.floats does; its session with this job's shorter timeout
    from curl_cffi import requests as curl

    session = curl.Session(impersonate="chrome")

    def get(url: str, params: Mapping[str, str]) -> Any:
        return session.get(url, params=dict(params), timeout=REQUEST_TIMEOUT, allow_redirects=True)

    return get


def _open() -> YahooSummary:
    return YahooSummary.open(_session())


def yahoo_lookup(opener: Callable[[], YahooSummary] = _open) -> Lookup:
    """Yahoo's floats on a session of its own, opened at the first read and kept while it answers. One that fails to
    open, raises, or answers none of the symbols asked is dropped: the next read opens a new one."""
    summary: YahooSummary | None = None

    def lookup(symbols: Sequence[str]) -> FloatPass:
        nonlocal summary
        current = summary if summary is not None else opener()
        summary = None  # kept again below, once it is known to answer
        result = yahoo_float_pass(info=current.info, budget=LOOKUP_BUDGET)(symbols)
        if result.found or not symbols:
            summary = current
        return result

    return lookup


def fill(
    conn: psycopg.Connection,
    day: date,
    now: datetime,
    lookup: Lookup,
    tries: dict[str, int],
    saved: Saved | None = None,
    *,
    only: str | None = None,
    skip: str | None = None,
) -> dict[str, Any]:
    """Read the floats of the day's unread alerts, at most FLOATS_A_CHECK in the page's order (see the module doc):
    {"floats": rows written}, and "float_error" when the lookup raised. `only` reads that alert alone and `skip` leaves
    one out: a check reads the first alert with `only`, then the others with `skip`. `tries` counts the run's asks by
    symbol (an alert the lookup did not reach is not counted); `saved` reads the saved readings (default: spike_floats)."""
    rows = [r for r in store.without_float(conn, day) if r["symbol"] != skip and only in (None, r["symbol"])]
    unread = {r["symbol"]: r["prev_close"] for r in rows[:FLOATS_A_CHECK]}
    if not unread:
        return {"floats": 0}
    out: dict[str, Any] = {"floats": 0}
    asked = list(unread)
    fresh: Mapping[str, FloatReading] = {}
    try:
        result = lookup(asked)
        asked, fresh = asked[:result.asked], result.found
    except Exception as exc:  # noqa: BLE001 - said in the result; the alerts are asked again at the next check
        out["float_error"] = f"{type(exc).__name__}: {exc}"
    for symbol in asked:
        tries[symbol] = tries.get(symbol, 0) + 1

    def write(symbol: str, reading: FloatReading | None, source: str) -> None:
        shares = reading.float_shares if reading is not None else None
        store.set_float(conn, day, symbol, shares=shares, source=source, value=float_value(shares, unread[symbol]),
                        at=now)
        out["floats"] += 1

    last_try: list[str] = []
    for symbol in asked:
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
