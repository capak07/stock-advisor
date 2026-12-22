"""SEC company announcements before the list, for the Model top 10 page's one Runner (owner 2026-12-22).

A stock "had news" when it filed an 8-K or 6-K (or an amendment of either) with the SEC in the WINDOW (72 hours)
before the reading, by SEC's acceptance time. The reading covers the model's top TOP (3) of the +5% Chance list only:
the Runner pill goes on one of them, and the page picks the one without news (web/lib/chance.ts `runnerOf`).

Checked on past mornings (2021 to Oct 2026, high +20% above the open): of the model's top 3, a stock without such
news reached +20% on 33% against 26% with it (2024 to Oct 2026, p 0.008), 22% against 19% (2021 to 2023); the one
Runner picked this way reached +20% on 35% against all Runners' 33% (2024 to Oct 2026). Past days, not a forecast.

SEC gives `acceptanceDateTime` in UTC with a Z: it is read as given (ESYN's 8-K of Dec 14 2026, accepted 4:15:39 PM
New York, is 21:15:39Z). The requests carry SEC_USER_AGENT (a name and a contact email, SEC's fair-access rule);
without one nothing is asked. One ticker list and one submissions request a stock: four requests a morning, far under
SEC's 10 a second. `readings` never raises, so SEC being down never blocks the list. Display only: nothing here places
an order.
"""

import os
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from typing import Any

import httpx

from advisor.collectors.sec import SUBMISSIONS_URL, TICKERS_URL, parse_tickers, sec_ticker

FORMS = frozenset({"8-K", "8-K/A", "6-K", "6-K/A"})
WINDOW = timedelta(hours=72)
TOP = 3  # the model's top 3 are read
TIMEOUT = 15.0
NO_CONTACT = "no SEC_USER_AGENT"  # `readings`' answer without a contact


def had_news(payload: Mapping[str, Any], now_utc: datetime) -> bool:
    """Whether a submissions payload lists an 8-K or 6-K (or its amendment) accepted in (now - WINDOW, now]. A row
    without a readable time is skipped."""
    recent = payload.get("filings", {}).get("recent", {})
    for form, accepted in zip(recent.get("form", []), recent.get("acceptanceDateTime", []), strict=False):
        if form not in FORMS:
            continue
        try:
            at = datetime.fromisoformat(str(accepted).replace("Z", "+00:00"))
        except ValueError:
            continue
        if at.tzinfo is not None and now_utc - WINDOW < at <= now_utc:
            return True
    return False


def readings(
    symbols: Sequence[str], now_utc: datetime, client: httpx.Client | None = None,
) -> tuple[dict[str, bool], str | None]:
    """(symbol -> had news, error). A stock SEC does not know, or whose submissions request failed, is left out and
    named in the error. Without a contact ({}, "no SEC_USER_AGENT") and nothing is asked. Never raises: any
    exception gives ({}, one line naming it)."""
    user_agent = os.environ.get("SEC_USER_AGENT", "")
    if "@" not in user_agent:
        return {}, NO_CONTACT
    if not symbols:
        return {}, None
    try:
        if client is not None:
            return _readings(symbols, now_utc, client, user_agent)
        with httpx.Client(timeout=TIMEOUT) as own:
            return _readings(symbols, now_utc, own, user_agent)
    except Exception as exc:  # noqa: BLE001 - the list must never fail on this reading
        return {}, f"{type(exc).__name__}: {exc}"[:200]


def _readings(
    symbols: Sequence[str], now_utc: datetime, client: httpx.Client, user_agent: str,
) -> tuple[dict[str, bool], str | None]:
    headers = {"User-Agent": user_agent}
    answer = client.get(TICKERS_URL, headers=headers)
    if answer.status_code != 200:
        return {}, f"SEC answered {answer.status_code} for the ticker list"
    ciks = parse_tickers(answer.json())
    got: dict[str, bool] = {}
    notes: list[str] = []
    for symbol in symbols:
        cik = ciks.get(sec_ticker(symbol))
        if cik is None:
            notes.append(f"no SEC company for {symbol}")
            continue
        answer = client.get(SUBMISSIONS_URL.format(cik=cik), headers=headers)
        if answer.status_code != 200:
            notes.append(f"SEC answered {answer.status_code} for {symbol}")
            continue
        got[symbol] = had_news(answer.json(), now_utc)
    return got, "; ".join(notes)[:200] or None
