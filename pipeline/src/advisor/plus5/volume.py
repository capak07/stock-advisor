"""Alpaca pre-market volume and range for the +5% Chance list's Heavy volume and Wide range pills (design 2026-12-19).

Pre-market bars: Alpaca's consolidated (SIP) five-minute bars of the list day, raw prices, starting at or after 4:00 AM
New York and ending by min(8:00 AM New York, now - LAG), with volume over 0, where now is the moment of reading; a
bar's price is its vw, or its close when vw is 0. 8:00, not the list's 8:20: the bars the later-mornings check and the
pills' copy use. From them:
- pm_dollars = the sum of volume x price (0 without a bar);
- vol_ratio = pm_dollars / the median of volume x price over the last 20 SIP daily bars dated on or before T (the last
  US session before the list day); None with fewer than 10 such bars or a median of 0;
- pm_range = (the highest guarded high - the lowest low) / the bars' VWAP; a high more than twice the bar's larger of
  open and close counts as that larger one; None with fewer than 2 bars.
The web page shows the pills (web/lib/chance.ts); this module only produces the three numbers.

The requests are the flags' (`advisor.flags.alpaca.sip_bars`): 100 symbols a request, the pages followed, the keys in
the request's headers only. Alpaca's free plan serves consolidated bars 15 minutes delayed, so the five-minute request
never asks past the end above. Without both keys (ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY) nothing is asked.
`readings` never raises, so Alpaca being down never blocks the list. Display only: nothing here places an order.

Spec: docs/superpowers/specs/2026-12-19-volume-and-pullback-pills-design.md ("The rules (exact values)", "Pipeline").
"""

import os
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

import httpx

from advisor.extended.overnight import (
    BARS_URL,
    BATCH,
    MAX_PAGES,
    PAGE_LIMIT,
    TIMEOUT_SECONDS,
    _alpaca,
)
from advisor.flags.alpaca import LAG, _utc, error_line
from advisor.models import ET

PM_START = time(4, 0)  # the pre-market's start, New York
LIST_END = time(8, 0)  # New York: no bar ending later counts ("by 8:00" in the copy)
LOOKBACK = 20  # daily bars in the median
MIN_LOOKBACK = 10
DAILY_SPAN = timedelta(days=45)  # calendar days of daily bars asked, enough for 20 sessions
FIVE_MINUTES = timedelta(minutes=5)
NO_KEYS = "no Alpaca keys"  # `readings`' answer without both keys

Fields = dict[str, tuple[float | None, float | None, float | None]]


@dataclass(frozen=True)
class Bar:
    """One Alpaca bar: its start (UTC, as Alpaca gives it), prices, volume in shares and volume-weighted price."""

    start: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float
    vw: float


def bar_price(b: Bar) -> float:
    """The bar's volume-weighted price, or its close when Alpaca gave none."""
    return b.vw if b.vw > 0 else b.close


def _guarded_high(b: Bar) -> float:
    top = max(b.open, b.close)
    return top if b.high > 2 * top else b.high


def _end(list_day: date, now: datetime) -> datetime:
    """The latest a counted bar may end: LIST_END on the list day, or what Alpaca serves by now if that is earlier."""
    return min(datetime.combine(list_day, LIST_END, tzinfo=ET), now - LAG)


def fetch_bars(
    client: httpx.Client, key_id: str, secret: str, symbols: Sequence[str], timeframe: str, start: datetime,
    end: datetime,
) -> dict[str, list[Bar]]:
    """Consolidated bars from Alpaca (raw prices), per symbol as asked; a symbol with none left out; raises on an error
    answer."""
    by_alpaca = {_alpaca(s): s for s in symbols}
    out: dict[str, list[Bar]] = {}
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
                    Bar(datetime.fromisoformat(b["t"].replace("Z", "+00:00")), float(b["o"]), float(b["h"]),
                        float(b["l"]), float(b["c"]), float(b["v"]), float(b.get("vw") or 0.0))
                    for b in bars)
            token = body.get("next_page_token")
            if not token:
                break
            params["page_token"] = token
        else:
            raise RuntimeError(f"more than {MAX_PAGES} pages of bars")
    return out


def _median_dollars(t: date, bars: Sequence[Bar]) -> float | None:
    """The median volume x price of the last LOOKBACK daily bars dated on or before T; None with fewer than
    MIN_LOOKBACK."""
    upto = sorted((b for b in bars if b.start.astimezone(ET).date() <= t), key=lambda b: b.start)[-LOOKBACK:]
    if len(upto) < MIN_LOOKBACK:
        return None
    return statistics.median(b.volume * bar_price(b) for b in upto)


def volume_fields(
    t: date, list_day: date, symbols: Sequence[str], five: Mapping[str, list[Bar]], daily: Mapping[str, list[Bar]],
    now: datetime,
) -> Fields:
    """symbol -> (pm_dollars, vol_ratio, pm_range) for every asked symbol; pm_dollars is 0.0 without a bar."""
    start, end = datetime.combine(list_day, PM_START, tzinfo=ET), _end(list_day, now)
    out: Fields = {}
    for symbol in symbols:
        bars = [b for b in five.get(symbol, []) if b.start >= start and b.start + FIVE_MINUTES <= end and b.volume > 0]
        dollars = sum(b.volume * bar_price(b) for b in bars)
        median = _median_dollars(t, daily.get(symbol, []))
        ratio = dollars / median if median is not None and median > 0 else None
        pm_range = None
        if len(bars) >= 2:
            vwap = dollars / sum(b.volume for b in bars)
            if vwap > 0:
                pm_range = (max(_guarded_high(b) for b in bars) - min(b.low for b in bars)) / vwap
        out[symbol] = (float(dollars), ratio, pm_range)
    return out


def _readings(
    t: date, list_day: date, symbols: Sequence[str], now: datetime, client: httpx.Client, key_id: str, secret: str,
) -> Fields:
    asked = sorted(set(symbols))
    start, end = datetime.combine(list_day, PM_START, tzinfo=ET), _end(list_day, now)
    five = fetch_bars(client, key_id, secret, asked, "5Min", start, end) if end > start else {}
    daily = fetch_bars(
        client, key_id, secret, asked, "1Day",
        datetime.combine(list_day - DAILY_SPAN, time(0, 0), tzinfo=ET), datetime.combine(t, time(23, 59), tzinfo=ET),
    )
    return volume_fields(t, list_day, asked, five, daily, now)


def readings(
    t: date, list_day: date, symbols: Sequence[str], now: datetime, client: httpx.Client | None = None,
) -> tuple[Fields, str | None]:
    """(symbol -> (pm_dollars, vol_ratio, pm_range), error). Without both keys ({}, "no Alpaca keys") and nothing is
    asked. Never raises: any exception gives ({}, one line naming it), never the request (it carries the keys)."""
    key_id, secret = os.environ.get("ALPACA_API_KEY_ID", ""), os.environ.get("ALPACA_API_SECRET_KEY", "")
    if not key_id or not secret:
        return {}, NO_KEYS
    try:
        if client is not None:
            return _readings(t, list_day, symbols, now, client, key_id, secret), None
        with httpx.Client(timeout=TIMEOUT_SECONDS) as own:
            return _readings(t, list_day, symbols, now, own, key_id, secret), None
    except Exception as exc:  # noqa: BLE001 - the list must never fail on this reading
        return {}, error_line(exc)
