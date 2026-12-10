"""After-hours forecast: the study's 4:10 PM inputs, the two list orders and the evening's result. Display only.

Every definition is the study's (pipeline/.cache/diag/extended_410_confirm.py, model M410 without `earn`, built by
extended_news_study.build_d; the parity fixture tests/fixtures/extended/afterhours_parity.json holds its own
numbers), for one stock on one full session day T (a 4:00 PM close) and the session before it, T-1:

- 5-minute bars (`intraday`): Yahoo's spark answer, read by `forecast_rule.traded_bars` (a traded bar has a finite
  close above 0, keyed by its start in New York; a bar off the 5-minute grid, which is Yahoo's live tick, outside
  4:00 AM-8:00 PM or on another day is dropped; a start given twice keeps the later one; more closes than timestamps
  is no answer). On T no bar starting at or after 4:10 PM is read (CUT_MINUTE): an answer carrying the forming 4:10
  bar, later bars or the live tick gives the same inputs. T's regular bars run 9:30 AM to 4:00 PM, its inputs read
  them through the 3:25 PM bar; T-1's regular bars run to its own close (1:00 PM after an early close) and its
  after-hours bars from that close through the 7:55 PM bar.
- Daily rows (`DailyRow`): Yahoo's daily bars with auto_adjust=False and actions=True, placed on the NYSE sessions,
  read through T-1; a row on T gives only T's split event. T's close is the scan's (`t_close`). Dollar volume =
  Close x Volume. T's dollar volume = T's volume as traded (`t_volume`, the scan's `meta.regularMarketVolume`) x T's
  close x the ratios of the splits dated after T (1 in a build; a replay's split-adjusted close is so put back to
  the price it traded at); a volume that is missing, negative or not a finite number is no volume.
- P0, the price by 4:10: the last traded close of T's 4:00 and 4:05 PM bars (`p_ah`, the lists' Reading cut at
  4:10 PM), else T's close.
- Left out, in the study's order (`score`): "no_trade" without a regular trade by the 3:25 PM bar; "band" when P0
  (x the ratios of the splits dated after T, which a build never has) is outside $0.20-$20.00 or the dollar volume
  falls short (it passes when T-1's daily dollar volume is a finite number >= 0 and either it is >= $250,000 or T's
  dollar volume is >= $250,000; a stock with no usable T-1 row stays out even with a busy day); "split" for a split
  event of any ratio dated T-5 through T (and T+1 when the rows hold it, which a build's never do: only the study's
  replay reaches it); "check" when T-1's daily close is more than 15% from T-1's last regular 5-minute close, or T's
  close more than 15% from T's last regular 5-minute close (a missing 5-minute close is not checked).
- The sixteen inputs, changes as log price ratios, with cP = T-1's daily close and `last` = T's last regular close
  by the 3:25 PM bar: day_chg (last vs cP), chg_30m (last vs the last close from 4:00 AM through the 3:00 PM bar,
  else cP), range_pos (last within the lowest and highest regular close by 3:25; 0.5 when they are equal), gap_open
  (the first regular close vs cP), pre_move and pre_n (T's last pre-market close vs cP, 0 with none; log(1 + its
  traded bars)), prev_post_move and prev_post_n (the same of T-1's after hours), reg_n (log(1 + regular bars by
  3:25)), log_price (last, un-adjusted), log_dv (T-1's dollar volume), rel_dv (that vs the median of the 20
  sessions through T-1, at least 5 present; log_dv and rel_dv still read T-1's dollar volume, never T's, and are
  missing when it is 0), chg_5d (cP vs 5 sessions before), vol_20 (the sample s.d. of the daily log returns of the
  20 sessions through T-1, at least 5 present), rsplit_30 (1 when a split with ratio under 1 is dated in the 30
  sessions through T-1) and ah_move_410 (P0 vs T's close, 0 without a 4:00/4:05 PM trade). A missing or non-finite
  input is None (the model fills it with its training median).
- Orders: the movers list (`movers_order`) by the change from cP to the last close by 3:30, biggest first, unknown
  last, ties by symbol A-Z; the forecast (`chance_order`) by the model's raw chance, highest first, ties by the
  bigger move from T's close to P0, then symbol A-Z.
- The result (`evening_result`), from T's traded bars from the 4:10 PM bar through the 7:55 PM bar
  (`evening_bars`): spiked = some 3 consecutive of them include at least 2 closes at least 1.10 x P0; end = the last
  close; high = the highest close; changes over P0. No trade from 4:10 on: `no_trade` (not a spike). The settle reads
  only an answer that holds a close (or a null) for every timestamp and a bar dated T (`reaches`).

Nothing here orders anything or says what a price will do.
"""

import math
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any

from advisor.extended import afterhours_model
from advisor.extended.forecast_rule import (
    CHECK_GAP,
    CHG_SESSIONS,
    OPEN_MINUTE,
    PRE_MINUTE,
    REVERSE_SESSIONS,
    ROLL,
    ROLL_MIN,
    SPLIT_BEFORE,
    DailyRow,
    spiked,
    traded_bars,
)
from advisor.extended.rule import DOLLAR_MIN
from advisor.models import ET
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN, TOLERANCE

CUT_MINUTE = 16 * 60 + 10  # 4:10 PM: the build reads no bar starting at or after it; the result starts with it
R325_MINUTE = 15 * 60 + 25  # the last regular bar the inputs read
P300_MINUTE = 15 * 60  # chg_30m's earlier price: the last close from 4:00 AM through this bar
CLOSE_MINUTE = 16 * 60  # T's close: a night is only built on a full session day


@dataclass(frozen=True)
class Day410:
    """T's and T-1's traded 5-minute bars as the inputs use them."""

    reg_n: int  # T's regular bars with a trade, 9:30 AM through the 3:25 PM bar
    reg_first: float | None  # the first of them (its close)
    reg_last: float | None  # the last of them: the last close by 3:30
    reg_low: float | None  # the lowest and the highest close of them
    reg_high: float | None
    p_300: float | None  # T's last close from 4:00 AM through the 3:00 PM bar
    pre_n: int  # T's pre-market bars with a trade (4:00 through the 9:25 AM bar)
    pre_last: float | None
    close_last: float | None  # T's last regular close of the whole session: the 15% check only
    prev_reg_last: float | None  # T-1's last regular close (before T-1's own close)
    prev_post_n: int  # T-1's after-hours bars with a trade (its close through the 7:55 PM bar)
    prev_post_last: float | None


@dataclass(frozen=True)
class Scored410:
    """One stock's inputs for night T and what the card shows of them (fractions: 0.32 is +32%)."""

    features: dict[str, float | None]  # the 16 inputs by name; None is missing
    p0: float  # the price by 4:10, as traded
    has_ah: bool  # a trade in the 4:00 or 4:05 PM bar
    t_close: float
    day_change: float | None  # the last close by 3:30 over T-1's close, minus one
    ah_move: float | None  # P0 over T's close, minus one; None without an after-hours trade by 4:10
    dollar_volume: float  # T-1's close x T-1's volume (under DOLLAR_MIN, or 0, for a stock in on T's volume)
    dollar_multiple: float | None  # ... over its median of the 20 sessions through T-1
    day_dollar_volume: float | None = None  # T's volume x T's close, as traded; None without a volume


def _minute(begins: datetime) -> int:
    return begins.hour * 60 + begins.minute


def intraday(resp: Mapping[str, Any], t: date, prev: date, prev_close: time) -> Day410 | None:
    """T's bars through the 4:05 PM bar and T-1's, read for the inputs (`prev_close`: T-1's own close, 4:00 PM or
    1:00 PM); None for no answer."""
    bars = traded_bars(resp, t)
    if bars is None:
        return None
    reg: list[float] = []
    pre: list[float] = []
    p_300 = close_last = None
    for begins, price in bars:
        minute = _minute(begins)
        if minute >= CUT_MINUTE:
            continue
        if PRE_MINUTE <= minute < OPEN_MINUTE:
            pre.append(price)
        if OPEN_MINUTE <= minute <= R325_MINUTE:
            reg.append(price)
        if OPEN_MINUTE <= minute < CLOSE_MINUTE:
            close_last = price
        if minute <= P300_MINUTE:
            p_300 = price
    prev_close_minute = prev_close.hour * 60 + prev_close.minute
    prev_reg_last = None
    post: list[float] = []
    for begins, price in traded_bars(resp, prev) or []:
        minute = _minute(begins)
        if OPEN_MINUTE <= minute < prev_close_minute:
            prev_reg_last = price
        elif minute >= prev_close_minute:
            post.append(price)
    return Day410(
        reg_n=len(reg),
        reg_first=reg[0] if reg else None,
        reg_last=reg[-1] if reg else None,
        reg_low=min(reg) if reg else None,
        reg_high=max(reg) if reg else None,
        p_300=p_300,
        pre_n=len(pre),
        pre_last=pre[-1] if pre else None,
        close_last=close_last,
        prev_reg_last=prev_reg_last,
        prev_post_n=len(post),
        prev_post_last=post[-1] if post else None,
    )


def _log_ratio(a: float | None, b: float | None) -> float | None:
    """log(a / b); None when a part is missing or the ratio is not a positive finite number."""
    if a is None or b is None or math.isnan(a) or math.isnan(b) or b == 0:
        return None
    ratio = a / b
    if not ratio > 0 or math.isinf(ratio):
        return None
    return math.log(ratio)


def _off(daily: float, five_minute: float | None) -> bool:
    """A daily close more than CHECK_GAP from a 5-minute close (an unknown either way is not checked)."""
    if five_minute is None or math.isnan(daily) or five_minute == 0:
        return False
    return abs(daily / five_minute - 1) > CHECK_GAP


def score(t: date, t_close: float, p_ah: float | None, day: Day410, rows: Sequence[DailyRow],
          sessions: Sequence[date], t_volume: float | None = None) -> Scored410 | str:
    """One stock's inputs for night T, or why it is out: "no_trade", "band", "split" or "check" (the first that
    applies, in the study's order).

    `t_close` is T's close (the scan's); `p_ah` the last traded close of T's 4:00 and 4:05 PM bars, None without one.
    `t_volume` is T's share volume as traded (the scan's); None, a negative or a non-finite value is no volume. T's
    dollar volume is `t_volume` x `t_close` x the ratios of the splits dated after T, so a replayed day's
    split-adjusted close is un-adjusted to the price it traded at (a live build holds no later split: the factor is 1).
    A T-1 dollar volume that is negative or not a finite number is no volume: the stock is out of the band.
    `sessions` are the NYSE sessions, ascending, from at least 31 before T through T (and any later row's day).
    """
    if day.reg_n == 0:
        return "no_trade"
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

    p0 = p_ah if p_ah is not None else t_close
    after = math.prod(S[k] if S[k] > 0 else 1.0 for k in range(i + 1, n))
    dollars = dv(i - 1)
    known_volume = t_volume is not None and math.isfinite(t_volume) and t_volume >= 0
    day_dollars = t_volume * t_close * after if known_volume else None
    busy = dollars >= DOLLAR_MIN or (day_dollars is not None and day_dollars >= DOLLAR_MIN)
    if not (PRICE_MIN - TOLERANCE <= p0 * after <= PRICE_MAX + TOLERANCE and math.isfinite(dollars) and dollars >= 0
            and busy):
        return "band"
    if any(S[k] != 0 for k in range(max(i - SPLIT_BEFORE, 0), min(i + 2, n))):
        return "split"
    c_p = c(i - 1)
    if _off(c_p, day.prev_reg_last) or _off(t_close, day.close_last):
        return "check"

    window = range(max(i - ROLL, 0), i)  # the 20 sessions through T-1
    present = [x for x in (dv(k) for k in window) if not math.isnan(x)]
    med = statistics.median(present) if len(present) >= ROLL_MIN else math.nan
    returns = [x for x in (_log_ratio(c(k), c(k - 1)) if k >= 1 else None for k in window) if x is not None]
    vol = statistics.stdev(returns) if len(returns) >= ROLL_MIN else None
    reverse = any(0 < S[k] < 1 for k in range(max(i - REVERSE_SESSIONS, 0), i))

    last, lo, hi = day.reg_last, day.reg_low, day.reg_high
    if last is None or lo is None or hi is None:
        range_pos = None
    else:
        range_pos = (last - lo) / (hi - lo) if hi > lo else 0.5
    cp = None if math.isnan(c_p) else c_p
    p_300 = day.p_300 if day.p_300 is not None else cp
    known_med = not (math.isnan(med) or med == 0)
    values = {
        "day_chg": _log_ratio(last, cp),
        "chg_30m": _log_ratio(last, p_300),
        "range_pos": range_pos,
        "gap_open": _log_ratio(day.reg_first, cp),
        "pre_move": _log_ratio(day.pre_last, cp) if day.pre_n else 0.0,
        "pre_n": math.log1p(day.pre_n),
        "prev_post_move": _log_ratio(day.prev_post_last, cp) if day.prev_post_n else 0.0,
        "prev_post_n": math.log1p(day.prev_post_n),
        "reg_n": math.log1p(day.reg_n),
        "log_price": None if last is None else _log_ratio(last * after, 1.0),
        "log_dv": _log_ratio(dollars, 1.0),
        "rel_dv": _log_ratio(dollars, med) if known_med else None,
        "chg_5d": _log_ratio(cp, c(i - 1 - CHG_SESSIONS)),
        "vol_20": vol,
        "rsplit_30": 1.0 if reverse else 0.0,
        "ah_move_410": _log_ratio(p0, t_close) if p_ah is not None else 0.0,
    }
    day_change = None if last is None or cp is None else last / cp - 1
    return Scored410(
        features={name: values[name] for name in afterhours_model.FEATURES},
        p0=p0,
        has_ah=p_ah is not None,
        t_close=t_close,
        day_change=day_change if day_change is None or math.isfinite(day_change) else None,
        ah_move=p0 / t_close - 1 if p_ah is not None else None,
        dollar_volume=dollars,
        dollar_multiple=dollars / med if known_med else None,
        day_dollar_volume=day_dollars,
    )


def movers_order(scored: Mapping[str, Scored410]) -> list[str]:
    """Every stock, the biggest change from T-1's close to the last close by 3:30 first (the plain 3:30 list)."""

    def key(symbol: str) -> tuple:
        change = scored[symbol].day_change
        return (change is None, 0.0 if change is None else -change, symbol)

    return sorted(scored, key=key)


def chance_order(raw: Mapping[str, float], scored: Mapping[str, Scored410]) -> list[str]:
    """Every stock in `raw`, the highest raw chance first, ties by the bigger move from T's close to P0, then A-Z."""

    def key(symbol: str) -> tuple:
        s = scored[symbol]
        return (-raw[symbol], -(s.p0 / s.t_close - 1), symbol)

    return sorted(raw, key=key)


def evening_bars(resp: Mapping[str, Any], t: date) -> list[tuple[datetime, float]] | None:
    """T's traded bars from the 4:10 PM bar through the 7:55 PM bar, (start ET, close); None for no answer."""
    bars = traded_bars(resp, t)
    if bars is None:
        return None
    return [(b, p) for b, p in bars if _minute(b) >= CUT_MINUTE]


def reaches(resp: Mapping[str, Any], t: date) -> bool:
    """The answer can settle T: a close (or a null) for every timestamp, and some bar dated T in New York. Fewer
    closes than timestamps, or none, is no answer (the row waits), never "no trade from 4:10"."""
    stamps = resp.get("timestamp")
    closes = ((resp.get("indicators") or {}).get("quote") or [{}])[0].get("close")
    if not isinstance(stamps, list) or not isinstance(closes, list) or len(closes) != len(stamps):
        return False
    for ts in stamps:
        if isinstance(ts, bool) or not isinstance(ts, int | float) or not math.isfinite(ts):
            continue
        if datetime.fromtimestamp(int(ts), ET).date() == t:
            return True
    return False


def evening_result(bars: Sequence[tuple[datetime, float]], p0: float) -> dict:
    """A row's settled fields from T's traded bars from 4:10 PM through the 7:55 PM bar (start ET, close), in order;
    every one counts (P0 is not one of them)."""
    if not bars:
        return {"status": "no_trade", "spiked": False}
    closes = [p for _, p in bars]
    return {
        "end_price": closes[-1],
        "end_change": closes[-1] / p0 - 1,
        "high_change": max(closes) / p0 - 1,
        "spiked": spiked(closes, p0),
        "status": "settled",
    }
