"""After-hours flags: Alpaca's consolidated (SIP) five-minute bars, for the thin mark's dollars, the cross-check price
and the results.

The request is the Pre-market forecast's overnight one (`advisor.extended.overnight.boats_bars`) with `feed=sip`: raw
prices, 100 symbols a request, the pages followed, the keys in the request's headers only. Alpaca's free plan serves
consolidated bars 15 minutes delayed, so only what is at least `LAG` old is asked. A symbol with no bar (no
consolidated trade, or one Alpaca does not know) is left out of the answer. Without both keys (ALPACA_API_KEY_ID,
ALPACA_API_SECRET_KEY) nothing is asked. Display only: nothing here places an order.

Spec: docs/superpowers/specs/2026-12-17-afterhours-flags-design.md ("The thin mark", "Results and settle").
"""

import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from advisor.extended.overnight import (
    BARS_URL,
    BATCH,
    MAX_PAGES,
    PAGE_LIMIT,
    TIMEOUT_SECONDS,
    _alpaca,
    _error,
)

LAG = timedelta(minutes=16)  # Alpaca's free plan delays consolidated bars 15 minutes


@dataclass(frozen=True)
class SipBar:
    """One consolidated bar (five minutes; one minute for the settle; one day for the morning run's fill of a blank
    Yahoo bar): its start (UTC, as Alpaca gives it), high, close, volume in shares, low, volume-weighted price (`vw`) and
    open. Low, vw and open are None when Alpaca leaves them out (or a caller does not give them)."""

    start: datetime
    high: float
    close: float
    volume: float
    low: float | None = None
    vw: float | None = None
    open: float | None = None


def _optional(value: Any) -> float | None:
    return None if value is None else float(value)


# (symbols, start, end) -> each symbol's bars (five-minute, or one-minute for the settle), oldest first; a symbol with
# none left out.
SipFetch = Callable[[Sequence[str], datetime, datetime], Mapping[str, list[SipBar]]]


def _utc(t: datetime) -> str:
    return t.astimezone(UTC).isoformat().replace("+00:00", "Z")


def sip_bars(
    client: httpx.Client, key_id: str, secret: str, symbols: Sequence[str], start: datetime, end: datetime,
    timeframe: str = "5Min",
) -> dict[str, list[SipBar]]:
    """Consolidated five-minute bars from Alpaca (raw prices), per symbol as asked; raises on an error answer. A bar
    without a low (`l`) or a volume-weighted price (`vw`) has None there. `timeframe` asks another bar size
    (Breakouts settles on "1Min")."""
    by_alpaca = {_alpaca(s): s for s in symbols}
    out: dict[str, list[SipBar]] = {}
    for i in range(0, len(symbols), BATCH):
        params: dict[str, Any] = {
            "symbols": ",".join(_alpaca(s) for s in symbols[i:i + BATCH]),
            "timeframe": timeframe,
            "start": _utc(start),
            "end": _utc(end),
            "feed": "sip",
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
            for name, bars in (body.get("bars") or {}).items():
                if not bars:
                    continue
                out.setdefault(by_alpaca.get(name, name), []).extend(
                    SipBar(datetime.fromisoformat(b["t"].replace("Z", "+00:00")), float(b["h"]), float(b["c"]),
                           float(b["v"]), _optional(b.get("l")), _optional(b.get("vw")), _optional(b.get("o")))
                    for b in bars)
            token = body.get("next_page_token")
            if not token:
                break
            params["page_token"] = token
        else:
            raise RuntimeError(f"more than {MAX_PAGES} pages of bars")
    return out


def from_env(timeframe: str = "5Min") -> SipFetch | None:
    """Alpaca's consolidated bars of `timeframe` ("1Min" for the settle) with the keys in the environment; None without
    both."""
    key_id, secret = os.environ.get("ALPACA_API_KEY_ID", ""), os.environ.get("ALPACA_API_SECRET_KEY", "")
    if not key_id or not secret:
        return None

    def fetch(symbols: Sequence[str], start: datetime, end: datetime) -> dict[str, list[SipBar]]:
        with httpx.Client(timeout=TIMEOUT_SECONDS) as client:
            return sip_bars(client, key_id, secret, symbols, start, end, timeframe)

    return fetch


def error_line(exc: Exception) -> str:
    """One line naming a failed request; an HTTP error names only its status, never the request (it carries the
    keys)."""
    return _error(exc)
