"""The Breakouts rule (owner 2026-12-22), as replayed over five years (2021 to Dec 2026):

- a stock on one of the morning's lists (+5% Chance, Spike watch, Pre-market movers, the night before's after-hours
  flags) breaks out at 20% or more above its open with US$300K traded;
- any other stock at 30% or more above its open and 25% or more above the last close, with US$1M traded, at US$0.30
  or more.

A check reads each stock's last price and the day's volume so far (Yahoo's chart meta) and the day's one-minute bars.
The alert is the first check that sees a stock over its bar: its price then is the alert price, and every result
counts from it. `crossed_at` says when a one-minute bar first closed over the move alone (it can be before the check,
or never, when the price is over only between two bars). Each stock alerts once a day. In the replay the day's first
alert reached +20% above its alert price on 41% of days (median high +15%), and held to the close lost money on
average: past days, not a forecast.

Everything here is pure: the job (advisor.breakouts.job) fetches and stores.
"""

import json
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from datetime import time as dtime
from typing import Any

from advisor.models import ET

LIST_UP = 0.20
LIST_DOLLARS = 300_000.0
OTHER_UP = 0.30
OTHER_DOLLARS = 1_000_000.0
OTHER_MIN_PRICE = 0.30
OTHER_OVER_CLOSE = 0.25  # the other stocks' move over the last close (Alpaca's movers are asked at this)
MINUTE = timedelta(minutes=1)
EPS = 1e-9  # a price exactly at a bar is over it (1.20 / 1.00 - 1 is 0.19999... in floats)
OPEN = dtime(9, 30)
CLOSE = dtime(16, 0)
SPIKE_LABEL = "Spike watch"
FLAG_LABEL = "Flag"
MODEL_TOP = 10  # the +5% Chance picks the Model top 10 page shows


@dataclass(frozen=True)
class MinuteBar:
    start: datetime  # aware, New York time
    high: float
    close: float


@dataclass(frozen=True)
class Quote:
    """One stock as a check read it."""

    symbol: str
    open: float  # the day's first one-minute open
    price: float  # the last price
    at: datetime  # when it traded
    volume: float  # the day's volume so far
    prev_close: float | None
    bars: tuple[MinuteBar, ...]  # the day's regular-session one-minute bars, oldest first


@dataclass(frozen=True)
class Hit:
    """A stock over its bar at a check."""

    symbol: str
    listed: bool
    open: float
    prev_close: float | None
    price: float
    move: float  # price over open, minus one
    dollars: float  # price times the day's volume
    crossed_at: datetime | None


def level(listed: bool) -> float:
    """The move over the open a stock needs: 20% on a list, 30% off them."""
    return LIST_UP if listed else OTHER_UP


def crossed(bars: Sequence[MinuteBar], open_: float, up: float, now: datetime) -> datetime | None:
    """The end of the first one-minute bar complete at `now` that closed `up` or more over `open_`, else None."""
    for b in bars:
        end = b.start + MINUTE
        if end > now:
            break
        if b.close / open_ - 1 >= up - EPS:
            return end
    return None


def hit(q: Quote, listed: bool, now: datetime) -> Hit | None:
    """The stock's breakout at this check, or None when it is under its bar."""
    if q.open <= 0 or q.price <= 0:
        return None
    move = q.price / q.open - 1
    dollars = q.price * q.volume
    if listed:
        ok = move >= LIST_UP - EPS and dollars >= LIST_DOLLARS * (1 - EPS)
    else:
        ok = (
            move >= OTHER_UP - EPS
            and dollars >= OTHER_DOLLARS * (1 - EPS)
            and q.price >= OTHER_MIN_PRICE - EPS
            and q.prev_close is not None
            and q.prev_close > 0
            and q.price / q.prev_close - 1 >= OTHER_OVER_CLOSE - EPS
        )
    if not ok:
        return None
    return Hit(q.symbol, listed, q.open, q.prev_close, q.price, move, dollars,
               crossed(q.bars, q.open, level(listed), now))


def first_minute(t: datetime) -> datetime:
    """The start of the minute after the one `t` falls in."""
    return t.replace(second=0, microsecond=0) + MINUTE


def high_after(
    bars: Iterable[MinuteBar], seen_at: datetime, alert_price: float, stored: tuple[float, datetime] | None = None,
    last: tuple[float, datetime] | None = None,
) -> tuple[float, datetime]:
    """The highest price after the alert and when: the one-minute highs from the minute after the alert's (each timed
    at its bar's end), the last price a check saw (`last`, timed when it traded) and what is stored, never under the
    alert price itself."""
    best = stored if stored is not None and stored[0] >= alert_price else (alert_price, seen_at)
    start = first_minute(seen_at)
    for b in bars:
        if b.start >= start and b.high > best[0]:
            best = (b.high, b.start + MINUTE)
    if last is not None and last[1] > seen_at and last[0] > best[0]:
        best = last
    return best


def _num(x: Any) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if v == v and v > 0 else None  # NaN and non-positive are no price


def parse_chart(text: str, symbol: str, day: date, close: dtime = CLOSE) -> Quote | None:
    """A Yahoo chart answer (range=1d, interval=1m) as a Quote of `day`'s regular session; None when it has no trade
    on `day` yet or does not parse."""
    try:
        res = json.loads(text)["chart"]["result"][0]
        meta = res["meta"]
    except (ValueError, KeyError, TypeError, IndexError):
        return None
    price = _num(meta.get("regularMarketPrice"))
    stamp = meta.get("regularMarketTime")
    if price is None or not isinstance(stamp, int | float):
        return None
    at = datetime.fromtimestamp(stamp, ET)
    if at.date() != day:
        return None
    quote = ((res.get("indicators") or {}).get("quote") or [{}])[0] or {}
    stamps = res.get("timestamp") or []
    cols = {k: list(quote.get(k) or []) for k in ("open", "high", "close")}
    bars: list[MinuteBar] = []
    first_open: float | None = None
    for i, ts in enumerate(stamps):
        start = datetime.fromtimestamp(ts, ET)
        if start.date() != day or not (OPEN <= start.time() < close) or start.second:
            continue
        o, h, c = (_num(cols[k][i]) if i < len(cols[k]) else None for k in ("open", "high", "close"))
        if h is None or c is None:
            continue
        if first_open is None:
            first_open = o if o is not None else c
        bars.append(MinuteBar(start, h, c))
    if first_open is None:
        return None
    volume = _num(meta.get("regularMarketVolume")) or 0.0
    prev = _num(meta.get("chartPreviousClose")) or _num(meta.get("previousClose"))
    return Quote(symbol, first_open, price, at, volume, prev, tuple(bars))


def labels(
    plus5: Iterable[Mapping[str, Any]], spikes: Iterable[str], movers: Iterable[Mapping[str, Any]], flags: Iterable[str],
) -> dict[str, str]:
    """Where each stock of the morning's lists is listed, as the page shows it: "+5% #3 / Model #2 / Spike watch /
    Movers #7 / Flag". `plus5` rows carry rank, symbol, model_rank; `movers` rows symbol, last_rank."""
    out: dict[str, list[str]] = {}

    def add(symbol: str, label: str) -> None:
        names = out.setdefault(symbol, [])
        if label not in names:
            names.append(label)

    for r in sorted(plus5, key=lambda r: r["rank"]):
        add(r["symbol"], f"+5% #{r['rank']}")
        if r.get("model_rank") is not None and r["model_rank"] <= MODEL_TOP:
            add(r["symbol"], f"Model #{r['model_rank']}")
    for s in spikes:
        add(s, SPIKE_LABEL)
    for r in sorted(movers, key=lambda r: (r.get("last_rank") is None, r.get("last_rank") or 0, r["symbol"])):
        add(r["symbol"], f"Movers #{r['last_rank']}" if r.get("last_rank") else "Movers")
    for s in flags:
        add(s, FLAG_LABEL)
    return {s: " / ".join(names) for s, names in out.items()}


def mover_symbols(gainers: Iterable[Mapping[str, Any]]) -> list[str]:
    """Alpaca's movers worth a check: common-stock tickers (no class dot, no warrant, unit or right suffix) up 25% or
    more over the last close at US$0.30 or more."""
    out: list[str] = []
    for g in gainers:
        s = str(g.get("symbol") or "")
        if not s or "." in s or "/" in s or (len(s) == 5 and s[-1] in "WUR"):
            continue
        pct = g.get("percent_change")
        price = g.get("price")
        if isinstance(pct, int | float) and isinstance(price, int | float) and pct >= OTHER_OVER_CLOSE * 100 \
                and price >= OTHER_MIN_PRICE:
            out.append(s)
    return out
