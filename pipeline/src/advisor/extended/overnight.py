"""The Pre-market forecast's overnight high: the highest five-minute close in the overnight session, 8:00 PM New York
on T to 4:00 AM on T+1 (owner 2026-12-10).

Yahoo has no trades in those hours, so a stock's high from 8 PM missed them (TOPP on Dec 9: $0.9541 at 8:30 PM and
$0.899 at 3:30 AM on Blue Ocean, none of it on the page). Blue Ocean ATS (BOATS) runs the overnight session; Alpaca's
free market-data plan serves its bars 15 minutes delayed (`feed=boats`), which is plenty for a result read after the
pre-market. Checked on 2026-12-10: Alpaca's BOATS 3:30 AM bar for TOPP closed at $0.899, as a broker showed it.

Once a row is settled or had no pre-market trade, `fill` reads its night's bars and stores the highest close and the end
of its bar (none when the stock had no overnight trade), and when it checked. Rows already stored are filled the same
way on the next run. A failed request leaves its rows unchecked for the next run. Without Alpaca's keys
(ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY) nothing is asked and the summary says so. Display only: the spike, the
chance and the model are unchanged; nothing here places an order.

Spec: docs/superpowers/specs/2026-12-10-forecast-overnight-high-design.md
"""

import logging
import os
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from itertools import groupby
from typing import Any

import httpx
import psycopg

from advisor.extended import forecast_store as store
from advisor.models import ET

log = logging.getLogger(__name__)

BARS_URL = "https://data.alpaca.markets/v2/stocks/bars"
SESSION_FROM = dtime(20, 0)  # 8:00 PM New York on T
SESSION_TO = dtime(4, 0)  # 4:00 AM New York on T+1 (the pre-market's start)
BAR = timedelta(minutes=5)
BATCH = 100  # symbols per request
PAGE_LIMIT = 10_000  # bars per page, Alpaca's most
MAX_PAGES = 50
TIMEOUT_SECONDS = 30.0
ERROR_CHARS = 200
MISSING = "columns missing: apply migration 0031"

# (symbols, start, end) -> each symbol's five-minute bars as (start, close), oldest first; a symbol with none left out.
OvernightFetch = Callable[[Sequence[str], datetime, datetime], Mapping[str, list[tuple[datetime, float]]]]


def window(day: date, result_day: date) -> tuple[datetime, datetime]:
    """The overnight session between night T's 8 PM and its result day's 4 AM, New York (a weekend in between holds
    only Sunday night's session)."""
    return datetime.combine(day, SESSION_FROM, tzinfo=ET), datetime.combine(result_day, SESSION_TO, tzinfo=ET)


def highest(bars: Sequence[tuple[datetime, float]], start: datetime, end: datetime) -> tuple[float, datetime] | None:
    """The highest close of the bars starting in [start, end) and the end of its bar (the earliest on a tie); None
    without a bar there."""
    inside = [(t, c) for t, c in bars if start <= t < end and c > 0]
    if not inside:
        return None
    best = max(c for _, c in inside)
    first = min(t for t, c in inside if c == best)
    return best, first + BAR


def _alpaca(symbol: str) -> str:
    """Alpaca's spelling of a class share (BRK.B for Yahoo's BRK-B)."""
    return symbol.replace("-", ".")


def boats_bars(
    client: httpx.Client, key_id: str, secret: str, symbols: Sequence[str], start: datetime, end: datetime,
) -> dict[str, list[tuple[datetime, float]]]:
    """Blue Ocean's five-minute bars from Alpaca (raw prices), per symbol as asked; raises on an error answer."""
    by_alpaca = {_alpaca(s): s for s in symbols}
    out: dict[str, list[tuple[datetime, float]]] = {}
    for i in range(0, len(symbols), BATCH):
        params: dict[str, Any] = {
            "symbols": ",".join(_alpaca(s) for s in symbols[i:i + BATCH]),
            "timeframe": "5Min",
            "start": start.astimezone(UTC).isoformat().replace("+00:00", "Z"),
            "end": end.astimezone(UTC).isoformat().replace("+00:00", "Z"),
            "feed": "boats",
            "adjustment": "raw",
            "sort": "asc",
            "limit": PAGE_LIMIT,
        }
        for _ in range(MAX_PAGES):
            response = client.get(
                BARS_URL, params=params, headers={"APCA-API-KEY-ID": key_id, "APCA-API-SECRET-KEY": secret},
            )
            response.raise_for_status()
            body = response.json()
            for alpaca, bars in (body.get("bars") or {}).items():
                symbol = by_alpaca.get(alpaca, alpaca)
                out.setdefault(symbol, []).extend(
                    (datetime.fromisoformat(b["t"].replace("Z", "+00:00")), float(b["c"])) for b in bars)
            token = body.get("next_page_token")
            if not token:
                break
            params["page_token"] = token
        else:
            raise RuntimeError(f"more than {MAX_PAGES} pages of bars")
    return out


def from_env() -> OvernightFetch | None:
    """Alpaca's BOATS bars with the keys in the environment; None without them."""
    key_id, secret = os.environ.get("ALPACA_API_KEY_ID", ""), os.environ.get("ALPACA_API_SECRET_KEY", "")
    if not key_id or not secret:
        return None

    def fetch(symbols: Sequence[str], start: datetime, end: datetime) -> dict[str, list[tuple[datetime, float]]]:
        with httpx.Client(timeout=TIMEOUT_SECONDS) as client:
            return boats_bars(client, key_id, secret, symbols, start, end)

    return fetch


def _error(exc: Exception) -> str:
    """One line naming the error; an HTTP error names only its status, never the request (it carries the keys)."""
    if isinstance(exc, httpx.HTTPStatusError):
        return f"HTTP {exc.response.status_code}"
    return f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]


def fill(conn: psycopg.Connection, fetch: OvernightFetch | None) -> dict:
    """Store the overnight high of every row due (settled or no pre-market trade, not checked yet), one request per
    night (in batches); returns what it did for the job's summary: nothing when no row is due; `overnight_checked`
    and `overnight_high` (rows checked, and of those with an overnight trade); `overnight_error` naming a night's
    failed request (its rows wait); `overnight_skipped` without keys."""
    due = store.overnight_due(conn)
    if not due:
        return {}
    if fetch is None:
        return {"overnight_skipped": "no Alpaca keys"}
    counts: dict = {"overnight_checked": 0, "overnight_high": 0}
    updates: list[tuple[int, tuple[float, datetime] | None]] = []
    for (day, result_day), group in groupby(due, key=lambda r: (r["day"], r["result_day"])):
        rows = list(group)
        start, end = window(day, result_day)
        try:
            bars = fetch(sorted({r["symbol"] for r in rows}), start, end)
        except Exception as exc:  # noqa: BLE001 - display only: the night's rows wait for the next run
            counts["overnight_error"] = _error(exc)
            log.warning("overnight bars for the night of %s failed (%s); its rows wait", day, counts["overnight_error"])
            continue
        for row in rows:
            updates.append((row["id"], highest(bars.get(row["symbol"], []), start, end)))
    with conn.transaction():
        for row_id, high in updates:
            store.set_overnight(conn, row_id, high)
            counts["overnight_checked"] += 1
            counts["overnight_high"] += high is not None
    return counts
