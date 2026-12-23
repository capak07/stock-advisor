"""Daily bars from Yahoo Finance via yfinance (source 3): the only stock price source (spec R7).

Covers both markets: US symbols map to Yahoo's share-class form (BRK.B -> BRK-B), and TSX
symbols are already stored in Yahoo's form (RCI-B.TO).

Yahoo's daily bar on the last session sometimes comes back with its volume but no open, high, low or close, even the
next morning (Dec 15 at the 2026-12-16 run, Dec 22 at the 2026-12-23 run: every stock, AAPL included), so the +5% Chance
and Spike watch lists skipped. Given a `fill` (`day_fill` on Alpaca's consolidated daily bars, when the run has the
Alpaca keys), such a bar on a session before today takes that session's open, high, low and close from it and keeps
Yahoo's volume (source "alpaca"); a US stock only (Alpaca has no TSX). A bar with no volume either is no bar (a stock
that did not trade that day), and today's bar is never filled (it is still trading). A failed fill leaves those bars
out, as before, and is named in `fill_error`; `filled` counts the bars filled.
"""

from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime, time, timedelta

import pandas as pd

from advisor.collectors.base import (
    BUDGET_EXHAUSTED,
    Cadence,
    Category,
    DeadlineExceeded,
    PartialFetch,
    Scope,
    time_left,
)
from advisor.flags.alpaca import SipBar, SipFetch, error_line
from advisor.markets import market_of
from advisor.models import ET, AssetType, DailyBar, Market

Downloader = Callable[[list[str], date, date], pd.DataFrame]
# (US symbols, a past session) -> each one's daily bar on that session from another feed; a symbol with none left out.
DayFill = Callable[[Sequence[str], date], Mapping[str, SipBar]]
ERROR_CHARS = 200
SYMBOLS_PER_DOWNLOAD = 100
LOOKBACK = timedelta(days=400)  # the model's 12-month momentum and 52-week range need ~260 sessions
# yf.download never raises: blocked or rate-limited requests come back as empty frames, so a
# download of at least this many symbols with no bars at all counts as failed.
MIN_SYMBOLS_FOR_EMPTY_CHECK = 5
# Once Yahoo is clearly throttling, the remaining downloads are not sent (one request per ticker).
MAX_CONSECUTIVE_EMPTY = 3


def to_yahoo(symbol: str) -> str:
    if market_of(symbol) is Market.TSX:
        return symbol
    return symbol.replace(".", "-")


def _yahoo_download(tickers: list[str], start: date, end: date) -> pd.DataFrame:
    import yfinance as yf  # imported lazily: slow import, and tests inject a fake

    return yf.download(
        tickers=tickers,
        start=start.isoformat(),
        end=end.isoformat(),
        group_by="ticker",
        auto_adjust=True,
        threads=True,
        progress=False,
    )


yahoo_download: Downloader = _yahoo_download  # the price-history backfill downloads the same way


def day_fill(fetch: SipFetch | None) -> DayFill | None:
    """A DayFill on `fetch` (advisor.flags.alpaca.from_env("1Day")): one call for the whole ET day asked, keeping each
    symbol's bar that starts on that day. None without a fetch (no Alpaca keys)."""
    if fetch is None:
        return None

    def fill(symbols: Sequence[str], day: date) -> dict[str, SipBar]:
        start = datetime.combine(day, time(0), tzinfo=ET)
        got = fetch(symbols, start, start + timedelta(days=1))
        return {s: b for s, bars in got.items() for b in bars if b.start.astimezone(ET).date() == day}

    return fill


def blank_rows(frame: pd.DataFrame | None, yahoo_to_symbol: dict[str, str]) -> list[tuple[str, date, float]]:
    """(symbol, day, volume) of each row with a volume but no close: Yahoo's blank bar (parse_frame leaves it out)."""
    if frame is None or frame.empty:
        return []
    if not isinstance(frame.columns, pd.MultiIndex):
        (only,) = yahoo_to_symbol
        frame = pd.concat({only: frame}, axis=1)
    out: list[tuple[str, date, float]] = []
    for ticker in frame.columns.get_level_values(0).unique():
        symbol = yahoo_to_symbol.get(ticker)
        if symbol is None:
            continue
        for stamp, row in frame[ticker].iterrows():
            volume = float(row["Volume"])
            if pd.isna(row["Close"]) and volume > 0:  # NaN > 0 is False: no volume, no bar
                out.append((symbol, stamp.date(), volume))
    return out


def parse_frame(frame: pd.DataFrame | None, yahoo_to_symbol: dict[str, str]) -> list[DailyBar]:
    if frame is None or frame.empty:
        return []
    if not isinstance(frame.columns, pd.MultiIndex):
        (only,) = yahoo_to_symbol  # yfinance returns flat columns for a single ticker
        frame = pd.concat({only: frame}, axis=1)
    bars: list[DailyBar] = []
    for ticker in frame.columns.get_level_values(0).unique():
        symbol = yahoo_to_symbol.get(ticker)
        if symbol is None:
            continue
        for stamp, row in frame[ticker].dropna(subset=["Close"]).iterrows():
            try:
                bars.append(DailyBar(
                    symbol=symbol,
                    day=stamp.date(),
                    open=float(row["Open"]),
                    high=float(row["High"]),
                    low=float(row["Low"]),
                    close=float(row["Close"]),
                    volume=float(row["Volume"]),
                    source="yfinance",
                ))
            except ValueError:  # NaN or non-positive fields fail validation
                continue
    return bars


class YFinanceBars:
    name = "yfinance_bars"
    category = Category.PRICES
    core = True
    best_effort = True
    cadence = Cadence.PER_RUN
    asset_types = frozenset({AssetType.STOCK})
    markets = frozenset({Market.US, Market.TSX})
    record_type = DailyBar
    freshness = None
    scope = Scope.SYMBOLS
    canary = ("AAPL", "MSFT", "RY.TO")
    canary_requires_records = True
    max_symbols = None

    def __init__(self, download: Downloader | None = None, fill: DayFill | None = None) -> None:
        self._download = download or _yahoo_download
        self.fill = fill
        self.filled = 0  # bars filled by every fetch so far (a run fetches twice)
        self.fill_error: str | None = None

    def _filled(self, blanks: Sequence[tuple[str, date, float]], as_of: datetime) -> list[DailyBar]:
        """The blank bars of past sessions given their prices from the fill, one call per session; none on a failure
        (named in fill_error)."""
        today = as_of.astimezone(ET).date()
        by_day: dict[date, dict[str, float]] = defaultdict(dict)
        for symbol, day, volume in blanks:
            if day < today and market_of(symbol) is Market.US:
                by_day[day][symbol] = volume
        out: list[DailyBar] = []
        for day, volumes in sorted(by_day.items()):
            try:
                got = self.fill(sorted(volumes), day) if self.fill is not None else {}
            except Exception as exc:  # noqa: BLE001 - the bars stay out, as before; the run names the error
                self.fill_error = error_line(exc)[:ERROR_CHARS]
                continue
            for symbol, volume in volumes.items():
                b = got.get(symbol)
                if b is None or b.open is None or b.low is None:
                    continue
                try:
                    out.append(DailyBar(symbol=symbol, day=day, open=b.open, high=b.high, low=b.low, close=b.close,
                                        volume=volume, source="alpaca"))
                except ValueError:  # a non-positive price fails validation
                    continue
        self.filled += len(out)
        return out

    def fetch(self, symbols: Sequence[str], as_of: datetime) -> list[DailyBar]:
        unique = sorted(set(symbols))
        start = (as_of - LOOKBACK).astimezone(ET).date()
        end = as_of.astimezone(ET).date() + timedelta(days=1)
        chunks = [
            unique[i : i + SYMBOLS_PER_DOWNLOAD] for i in range(0, len(unique), SYMBOLS_PER_DOWNLOAD)
        ]
        bars: list[DailyBar] = []
        blanks: list[tuple[str, date, float]] = []
        empty = streak = not_tried = 0
        stopped = ""
        for done, chunk in enumerate(chunks):
            left = time_left()
            if left is not None and left <= 0:  # yfinance sends one request per ticker
                stopped, not_tried = BUDGET_EXHAUSTED, len(chunks) - done
                break
            mapping = {to_yahoo(s): s for s in chunk}
            frame = self._download(list(mapping), start, end)
            got = parse_frame(frame, mapping)
            if self.fill is not None:
                blanks.extend(blank_rows(frame, mapping))
            if got:
                streak = 0
            elif len(chunk) >= MIN_SYMBOLS_FOR_EMPTY_CHECK:
                empty += 1
                streak += 1
            bars.extend(got)
            if streak >= MAX_CONSECUTIVE_EMPTY and done + 1 < len(chunks):
                stopped = f"stopped after {MAX_CONSECUTIVE_EMPTY} consecutive empty Yahoo downloads"
                not_tried = len(chunks) - done - 1
                break
        if blanks:
            bars.extend(self._filled(blanks, as_of))
        if stopped:
            message = f"{stopped}; {not_tried} of {len(chunks)} not tried"
            if bars:
                raise PartialFetch(bars, message)
            if stopped == BUDGET_EXHAUSTED:
                raise DeadlineExceeded(message)
            raise RuntimeError(message)
        if empty and not bars:
            raise RuntimeError(
                f"yfinance returned no bars for {len(unique)} symbols (blocked or rate-limited?)"
            )
        if empty:
            raise PartialFetch(bars, f"{empty} of {len(chunks)} Yahoo downloads returned no bars")
        return bars
