"""FINRA short-sale share of volume for the +5% Chance list's Short surge pill (design 2026-12-19).

svr(day, symbol) = ShortVolume / TotalVolume from FINRA's daily consolidated file (no value under 10,000 total
shares). For T, the last US session before the list day: short_ratio = svr(T) and short_dev = short_ratio minus the
mean svr over the 20 US sessions before T, needing at least 10 of them with a value. The web page shows the pill
(web/lib/chance.ts, SHORT_SURGE_DEV); this module only produces the two numbers.

A missing file (holiday, not out yet: FINRA answers 403 or 404) or a body that is not the pipe format counts as no
value for that day, not as a failure; only T's own file missing is named in the error, since then no stock has a
value. `readings` never raises, so FINRA being down never blocks the list.
"""

import math
import time
from collections.abc import Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import httpx

from advisor.schedule import previous_sessions

# Same file and format as advisor.collectors.finra_short_volume (FINRA_SHORT_VOLUME_URL, parse_short_volume);
# change both together.
URL = "https://cdn.finra.org/equity/regsho/daily/CNMSshvol{:%Y%m%d}.txt"
MIN_TOTAL = 10_000
LOOKBACK = 20
MIN_LOOKBACK = 10

USER_AGENT = "stock-advisor-pipeline"
TIMEOUT = 15.0  # seconds per file
RETRIES = 2  # on 429, 5xx and request errors
RETRY_WAIT = 1.0  # seconds, times the attempt number
WORKERS = 4  # files fetched at a time
_LEFT_OUT = (403, 404)  # FINRA's answer for a day with no file
_HEADER_START = ("Date", "Symbol")

_sleep = time.sleep  # the tests swap this out

DayData = dict[str, tuple[float, float]]


def parse_file(text: str, symbols: set[str]) -> DayData:
    """symbol -> (short volume, total volume) for the asked symbols; the header and lines that do not parse are
    skipped."""
    out: DayData = {}
    for line in text.splitlines():
        parts = line.strip().split("|")
        if len(parts) < 5 or parts[1] not in symbols:
            continue
        try:
            short, total = float(parts[2]), float(parts[4])
        except ValueError:
            continue
        if math.isfinite(short) and math.isfinite(total) and short >= 0 and total >= 0:
            out[parts[1]] = (short, total)
    return out


def _is_pipe_file(text: str) -> bool:
    first = text.lstrip("\ufeff \t\r\n").split("\n", 1)[0]
    return tuple(first.strip().split("|")[:2]) == _HEADER_START


def _fetch_day(day: date, symbols: set[str], client: httpx.Client) -> tuple[DayData | None, str | None]:
    """(parsed file or None, failure note or None). None with no note: the day is deliberately left out."""
    url = URL.format(day)
    reason = "no answer"
    for attempt in range(RETRIES + 1):
        if attempt:
            _sleep(RETRY_WAIT * attempt)
        try:
            resp = client.get(url, timeout=TIMEOUT, headers={"User-Agent": USER_AGENT})
        except httpx.RequestError as exc:  # a dead line, a bad body, a redirect loop: that day only
            reason = type(exc).__name__
            continue
        status = resp.status_code
        if status in _LEFT_OUT:
            return None, None
        if status == 429 or status >= 500:
            reason = f"HTTP {status}"
            continue
        if status != 200:
            return None, f"{day.isoformat()}: HTTP {status}"
        text = resp.text
        if not _is_pipe_file(text):
            return None, None
        return parse_file(text, symbols), None
    return None, f"{day.isoformat()}: {reason}"


def fetch_short_volume(
    days: Sequence[date], symbols: set[str], client: httpx.Client
) -> tuple[dict[date, DayData], list[str]]:
    """Per day the parsed file (a day with a 403/404 or a body that is not the pipe format is left out), and one
    short note per day that failed for any other reason after retries."""
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        results = list(pool.map(lambda d: _fetch_day(d, symbols, client), days))
    data: dict[date, DayData] = {}
    notes: list[str] = []
    for day, (parsed, note) in zip(days, results, strict=True):
        if parsed is not None:
            data[day] = parsed
        if note is not None:
            notes.append(note)
    return data, notes


def _svr(data: Mapping[date, Mapping[str, tuple[float, float]]], day: date, symbol: str) -> float | None:
    row = data.get(day, {}).get(symbol)
    if row is None:
        return None
    short, total = row
    if total < MIN_TOTAL:
        return None
    return short / total


def short_fields(
    t: date,
    symbols: set[str],
    data: Mapping[date, Mapping[str, tuple[float, float]]],
    lookback_days: Sequence[date],
) -> dict[str, tuple[float | None, float | None]]:
    """symbol -> (short_ratio, short_dev) for every asked symbol; either may be None."""
    out: dict[str, tuple[float | None, float | None]] = {}
    for symbol in symbols:
        ratio = _svr(data, t, symbol)
        values = [v for d in lookback_days if d != t and (v := _svr(data, d, symbol)) is not None]
        dev = ratio - sum(values) / len(values) if ratio is not None and len(values) >= MIN_LOOKBACK else None
        out[symbol] = (ratio, dev)
    return out


def _readings(
    t: date, symbols: set[str], client: httpx.Client
) -> tuple[dict[str, tuple[float | None, float | None]], str | None]:
    lookback = [d for d in previous_sessions(t - timedelta(days=1), LOOKBACK) if d < t]
    data, notes = fetch_short_volume([t, *lookback], symbols, client)
    if t not in data and not any(note.startswith(f"{t.isoformat()}:") for note in notes):
        notes.insert(0, f"{t.isoformat()}: no file")  # T left out: every row has no value, so say why
    error = "; ".join(notes) if notes else None
    if not data and notes:  # nothing came back: nothing to compute
        return {}, error
    return short_fields(t, symbols, data, lookback), error


def readings(
    t: date, symbols: set[str], client: httpx.Client | None = None
) -> tuple[dict[str, tuple[float | None, float | None]], str | None]:
    """(symbol -> (short_ratio, short_dev), error). The error is None when every day fetched or a look-back day was
    deliberately left out, else the joined failure notes; T's own file left out is a note too ("<T>: no file").
    Never raises: any exception gives ({}, its reason)."""
    try:
        if client is not None:
            return _readings(t, symbols, client)
        with httpx.Client(timeout=TIMEOUT, headers={"User-Agent": USER_AGENT}, follow_redirects=True) as own:
            return _readings(t, symbols, own)
    except Exception as exc:  # noqa: BLE001 - the list must never fail on this reading
        return {}, f"{type(exc).__name__}: {exc}"
