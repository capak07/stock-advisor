"""Pre-market forecast: the study's L2 inputs, the two list orders and the morning's result. Display only.

Every definition is the study's (pipeline/.cache/diag/extended_predict_study.py, list L2; the parity fixture
tests/fixtures/extended/forecast_parity.json holds its own numbers), for one stock on one night T:

- 5-minute bars (`intraday`): Yahoo's spark answer (timestamps and closes). A bar is keyed by its start in New York;
  a traded bar has a finite close above 0; a bar off the 5-minute grid (Yahoo's live tick), outside 4:00 AM-8:00 PM
  or on another day is dropped; a start given twice keeps the later one. An answer with more closes than timestamps
  is no answer; one without timestamps has no bar (the study's 60-day answers held such stocks with no bar on T).
  Regular bars run 9:30 to before the close (1 PM on an early close), after-hours bars from the close through the
  7:55 bar.
- Daily rows (`DailyRow`): Yahoo's daily bars as yfinance gives them with auto_adjust=False and actions=True: Close
  (split-adjusted, not dividend-adjusted), Volume, Stock Splits (Yahoo's ratio: 0.04 is 1-for-25), placed on the NYSE
  sessions (a row on another day is ignored, a session without a row is missing). Dollar volume = Close x Volume.
- The band (`score`): T's close un-adjusted (x the ratios of the splits dated after T, which a build never has) is
  $0.20-$20 and T's dollar volume at least $250,000; then a split event (any ratio) dated T-5 through T drops the
  stock, and so does a daily close more than 15% from T's last regular 5-minute close (kept when T has no regular
  bar). A split on T+1 cannot be known at build time: the settle voids that row.
- The twelve inputs, changes as log price ratios: day_chg (T's close vs T-1's), ah_move (the last after-hours close
  vs T's close; 0 with no after-hours trade), ah_high (the highest after-hours close vs T's close; 0), ah_n
  (log(1 + after-hours traded bars)), ah_fade (the last after-hours close vs the highest; 0), last_hour (T's last
  regular close vs P(the bar 60 minutes before the close), P = the last traded close on T from 4:00 AM, else T-1's
  close; missing with no regular trade), log_price, log_dv (T's dollar volume), rel_dv (T's dollar volume vs the
  median of the 20 sessions through T, at least 5 present), chg_5d (T's close vs 5 sessions before), vol_20 (the
  sample s.d. of the daily log returns of the 20 sessions through T, at least 5 present), rsplit_30 (1 when a split
  with ratio under 1 is dated in the 30 sessions through T). A missing or non-finite input is None (the model fills
  it with its training median).
- Orders (`movers_order`, `chance_order`): the biggest after-hours movers are the stocks with an after-hours trade by
  their last after-hours close vs T's close, highest first, then the rest by T's day change (unknown last), ties by
  symbol A-Z; the forecast is by the model's raw chance, highest first, ties in the movers order.
- The result (`morning_result`), from T+1's traded pre-market bars (4:00 through the 9:25 bar): R = the first one's
  close; spiked = some 3 consecutive traded bars after it include at least 2 closes at least 1.10 x R; end = the last
  pre-market close; high = the highest pre-market close. No pre-market trade: `no_trade` (not a spike). The settle
  reads only an answer that reaches T+1 with a close (or a null) for every timestamp (`covers`): fewer closes than
  timestamps, or none, is no answer, so the row waits instead of becoming `no_trade`.

Nothing here orders anything or says what a price will do.
"""

import math
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

from advisor.extended.rule import DOLLAR_MIN
from advisor.models import ET
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN, TOLERANCE

BAR = timedelta(minutes=5)
PRE_MINUTE = 4 * 60  # 4:00 AM: the first pre-market bar
OPEN_MINUTE = 9 * 60 + 30  # 9:30 AM: the first regular bar (the pre-market's last is the 9:25 bar)
END_MINUTE = 20 * 60  # 8:00 PM: after-hours bars start before it (the 7:55 bar is the last)
LAST_HOUR = 60  # minutes before the close of the bar `last_hour` measures from
CHECK_GAP = 0.15  # a daily close this far from T's last regular 5-minute close drops the stock
SPLIT_BEFORE = 5  # a split event dated this many sessions before T, through T, drops the stock
ROLL = 20  # sessions in the dollar-volume median and the volatility
ROLL_MIN = 5  # ... at least this many present
REVERSE_SESSIONS = 30  # rsplit_30's sessions through T
CHG_SESSIONS = 5  # chg_5d: T's close vs this many sessions before
SPIKE = 0.10  # a spike bar closes at least this much over R
SPIKE_OF = 3  # ... with CONFIRM of SPIKE_OF consecutive traded bars
CONFIRM = 2

FEATURES = ("day_chg", "ah_move", "ah_high", "ah_n", "ah_fade", "last_hour", "log_price", "log_dv", "rel_dv",
            "chg_5d", "vol_20", "rsplit_30")


@dataclass(frozen=True)
class DailyRow:
    """One daily bar as yfinance gives it with auto_adjust=False, actions=True."""

    day: date
    close: float  # Close: split-adjusted, not dividend-adjusted
    volume: float  # shares (NaN when Yahoo gave none)
    split: float = 0.0  # Stock Splits: Yahoo's ratio, 0 when none


@dataclass(frozen=True)
class Intraday:
    """T's traded 5-minute bars, as the inputs use them."""

    reg_last: float | None  # the last regular close
    p_last_hour: float | None  # the last close from 4:00 AM through the bar 60 minutes before the close
    post_n: int  # after-hours bars with a trade, from the close through the 7:55 bar
    post_last: float | None
    post_max: float | None
    post_last_end: datetime | None  # ET: the end of the last after-hours bar with a trade


@dataclass(frozen=True)
class Scored:
    """One stock's inputs for night T and what the card shows of them (fractions: 0.32 is +32%)."""

    features: dict[str, float | None]  # the model's twelve inputs by name; None is missing
    t_close: float  # T's close as it traded
    day_change: float | None  # T's close over T-1's, minus one
    dollar_volume: float  # T's close x T's volume
    dollar_multiple: float | None  # T's dollar volume over the median of the 20 sessions through T
    ah_bars: int  # after-hours bars with a trade by 8 PM
    ah_move: float | None  # the last after-hours close over T's close, minus one (None: no after-hours trade)
    ah_high: float | None  # the highest after-hours close over T's close, minus one
    ah_price: float | None  # the last after-hours close
    ah_at: datetime | None  # the end of its bar


def _number(value: Any) -> float | None:
    """A finite number, else None (Yahoo's nulls, NaN, strings and booleans)."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    value = float(value)
    return value if math.isfinite(value) else None


def _series(resp: Mapping[str, Any]) -> tuple[list[Any], list[Any]] | None:
    """(timestamps, closes) of one answer; None when it is no answer (more closes than timestamps)."""
    stamps = resp.get("timestamp") or []
    closes = ((resp.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    if not isinstance(stamps, list) or not isinstance(closes, list) or len(closes) > len(stamps):
        return None
    return stamps, closes


def traded_bars(resp: Mapping[str, Any], day: date) -> list[tuple[datetime, float]] | None:
    """`day`'s traded bars from 4:00 AM through the 7:55 PM bar, (start ET, close), by start; None for no answer."""
    series = _series(resp)
    if series is None:
        return None
    found: dict[int, tuple[datetime, float]] = {}
    for ts, close in zip(*series, strict=False):  # a bar past the last close has none
        start, price = _number(ts), _number(close)
        if start is None or price is None or price <= 0:
            continue
        stamp = int(start)
        begins = datetime.fromtimestamp(stamp, ET)
        minute = begins.hour * 60 + begins.minute
        if begins.date() != day or begins.second or minute % 5 or not PRE_MINUTE <= minute < END_MINUTE:
            continue
        found[stamp] = (begins, price)  # a start given twice: the later one stands
    return [found[k] for k in sorted(found)]


def covers(resp: Mapping[str, Any], day: date) -> bool:
    """The answer reaches `day`: it holds a bar (traded or not) dated `day` or later in New York, and a close (or a
    null) for every timestamp. An answer with fewer closes than timestamps, or none, does not: its bars on `day`
    cannot be read, so it is no answer (the row waits), never "no pre-market trade"; as one with more closes."""
    series = _series(resp)
    if series is None or len(series[1]) != len(series[0]):
        return False
    for ts in series[0]:
        start = _number(ts)
        if start is not None and datetime.fromtimestamp(int(start), ET).date() >= day:
            return True
    return False


def intraday(resp: Mapping[str, Any], t: date, close: time) -> Intraday | None:
    """T's bars read for the inputs (`close`: T's regular close, 4:00 PM or 1:00 PM); None for no answer."""
    bars = traded_bars(resp, t)
    if bars is None:
        return None
    close_minute = close.hour * 60 + close.minute
    reg_last = p_last_hour = None
    post: list[tuple[datetime, float]] = []
    for begins, price in bars:
        minute = begins.hour * 60 + begins.minute
        if OPEN_MINUTE <= minute < close_minute:
            reg_last = price
        if minute <= close_minute - LAST_HOUR:
            p_last_hour = price
        if minute >= close_minute:
            post.append((begins, price))
    return Intraday(
        reg_last=reg_last,
        p_last_hour=p_last_hour,
        post_n=len(post),
        post_last=post[-1][1] if post else None,
        post_max=max(p for _, p in post) if post else None,
        post_last_end=post[-1][0] + BAR if post else None,
    )


def _log_ratio(a: float | None, b: float | None) -> float | None:
    if a is None or b is None or math.isnan(a) or math.isnan(b) or b == 0:
        return None
    ratio = a / b
    if not ratio > 0 or math.isinf(ratio):
        return None
    return math.log(ratio)


def _finite(x: float) -> float | None:
    return x if math.isfinite(x) else None


def score(t: date, close: time, day: Intraday, rows: Sequence[DailyRow], sessions: Sequence[date]) -> Scored | str:
    """One stock's inputs for night T, or why it is out: "no_bar" (no daily bar on T), "band", "split" (an event
    dated T-5 through T) or "check" (T's daily close more than 15% from its last regular 5-minute close).

    `sessions` are the NYSE sessions, ascending, from at least 31 before T through T (and any later row's day).
    """
    where = {d: k for k, d in enumerate(sessions)}
    i = where[t]
    n = len(sessions)
    C = [math.nan] * n
    V = [math.nan] * n
    S = [0.0] * n
    for row in rows:
        k = where.get(row.day)
        if k is None:
            continue
        C[k] = row.close
        V[k] = row.volume
        S[k] = row.split if math.isfinite(row.split) else 0.0

    def c(k: int) -> float:
        return C[k] if 0 <= k < n else math.nan

    def dv(k: int) -> float:
        return C[k] * V[k] if 0 <= k < n else math.nan

    c_t, c_p = C[i], c(i - 1)
    if math.isnan(c_t):
        return "no_bar"
    after = math.prod(S[k] if S[k] > 0 else 1.0 for k in range(i + 1, n))
    price, dollars = c_t * after, dv(i)
    if not (PRICE_MIN - TOLERANCE <= price <= PRICE_MAX + TOLERANCE and dollars >= DOLLAR_MIN):
        return "band"
    if any(S[k] != 0 for k in range(max(i - SPLIT_BEFORE, 0), i + 1)):
        return "split"
    if day.reg_last is not None and abs(c_t / day.reg_last - 1) > CHECK_GAP:
        return "check"

    window = range(max(i - ROLL + 1, 0), i + 1)
    present = [x for x in (dv(k) for k in window) if not math.isnan(x)]
    med = statistics.median(present) if len(present) >= ROLL_MIN else math.nan
    returns = [x for x in (_log_ratio(c(k), c(k - 1)) if k >= 1 else None for k in window) if x is not None]
    vol = statistics.stdev(returns) if len(returns) >= ROLL_MIN else None
    reverse = any(0 < S[k] < 1 for k in range(max(i - REVERSE_SESSIONS + 1, 0), i + 1))

    pn = day.post_n
    pl, pm = day.post_last, day.post_max
    p_lh = day.p_last_hour if day.p_last_hour is not None else (None if math.isnan(c_p) else c_p)
    rel = None if math.isnan(med) or med == 0 else _log_ratio(dollars, med)
    features = {
        "day_chg": _log_ratio(c_t, c_p),
        "ah_move": _log_ratio(pl, c_t) if pn else 0.0,
        "ah_high": _log_ratio(pm, c_t) if pn else 0.0,
        "ah_n": math.log1p(pn),
        "ah_fade": _log_ratio(pl, pm) if pn else 0.0,
        "last_hour": _log_ratio(day.reg_last, p_lh),
        "log_price": math.log(price),
        "log_dv": math.log(dollars),
        "rel_dv": rel,
        "chg_5d": _log_ratio(c_t, c(i - CHG_SESSIONS)),
        "vol_20": vol,
        "rsplit_30": 1.0 if reverse else 0.0,
    }
    return Scored(
        features=features,
        t_close=price,
        day_change=None if math.isnan(c_p) else _finite(c_t / c_p - 1),
        dollar_volume=dollars,
        dollar_multiple=None if math.isnan(med) or med == 0 else dollars / med,
        ah_bars=pn,
        ah_move=pl / c_t - 1 if pn and pl is not None else None,
        ah_high=pm / c_t - 1 if pn and pm is not None else None,
        ah_price=pl if pn else None,
        ah_at=day.post_last_end if pn else None,
    )


def movers_order(scored: Mapping[str, Scored]) -> list[str]:
    """Every stock, the biggest after-hours movers first (the study's baseline order)."""

    def key(symbol: str) -> tuple:
        s = scored[symbol]
        if s.ah_move is not None:
            return (0, -s.ah_move, symbol)
        return (1, math.inf if s.day_change is None else -s.day_change, symbol)

    return sorted(scored, key=key)


def chance_order(raw: Mapping[str, float], movers: Sequence[str]) -> list[str]:
    """Every stock in `raw`, the highest raw chance first, ties in the movers order."""
    place = {symbol: k for k, symbol in enumerate(movers)}
    return sorted(raw, key=lambda symbol: (-raw[symbol], place[symbol]))


def premarket_bars(resp: Mapping[str, Any], day: date) -> list[tuple[datetime, float]] | None:
    """`day`'s traded pre-market bars, 4:00 through the 9:25 bar, (start ET, close); None for no answer."""
    bars = traded_bars(resp, day)
    if bars is None:
        return None
    return [(b, p) for b, p in bars if b.hour * 60 + b.minute < OPEN_MINUTE]


def spiked(closes: Sequence[float], r: float) -> bool:
    """Some SPIKE_OF consecutive closes include at least CONFIRM at least (1 + SPIKE) x r."""
    hot = [close / r - 1 >= SPIKE - TOLERANCE for close in closes]
    return any(sum(hot[k : k + SPIKE_OF]) >= CONFIRM for k in range(len(hot) - SPIKE_OF + 1))


def morning_result(bars: Sequence[tuple[datetime, float]]) -> dict:
    """A row's settled fields from T+1's traded pre-market bars (start ET, close), in order."""
    if not bars:
        return {"status": "no_trade", "spiked": False}
    first_start, r = bars[0]
    closes = [p for _, p in bars]
    return {
        "r_price": r,
        "r_at": first_start + BAR,
        "end_price": closes[-1],
        "end_change": closes[-1] / r - 1,
        "high_change": max(closes) / r - 1,
        "spiked": spiked(closes[1:], r),
        "status": "settled",
    }
