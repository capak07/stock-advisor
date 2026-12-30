"""After-hours flags: the maths on Alpaca's consolidated bars, the job's (`advisor.flags.alpaca` asks for them).

- The thin mark's dollars (`dollars_by`): close times volume summed over the window bars (from T's close to 8:00 PM,
  then from D's 4:00 AM) complete by the flag's met bar, as the study summed them.
- The cross-check price (`sip_price_at`): the close of the last window bar complete at the listing.
- The pullback (`pullback_by`) and the range (`range_by`) by the flag's met bar, over the same window bars, each high
  guarded as in the result (`_high`, with the close of the bar before it).
- The price at 8:00 PM (`price_at_eight`): the close of the last bar from T's close that starts before 8:00 PM, at
  8:00 PM on an early close too.
- The settled result (`result`), on one-minute bars: the highest high from the first whole minute at or after the
  listing (owner 2026-12-22: never a trade before the flag, as the study counted only bars after the flag's) through
  the last bar before D's 9:30 AM open, a high more than twice both its close and the previous bar's close counted as
  its close (the study's bad-print guard), and the close of the last bar before D's open, both from the flag price;
  and the highest high from 8:00 PM to D's open, guarded the same way, whenever the flag was listed.
- The day's result (`day_result`), on five-minute bars: the open, the high with its time (guarded the same way) and the
  close of D's regular session, 9:30 AM to its close.

A stock Alpaca has nothing for is US$0 traded (thin), no cross-check price, and a result that keeps the flag price.
The settle is due from 9:50 AM New York (Alpaca serves D's 9:25 bar from about 9:45). Display only: nothing here
places an order or says what a price will do.

Specs: docs/superpowers/specs/2026-12-17-afterhours-flags-design.md ("The thin mark", "Results and settle") and
docs/superpowers/specs/2026-12-29-flags-pre-open-design.md (the day's result).
"""

from collections.abc import Sequence
from datetime import date, datetime, time, timedelta

from advisor.extended.scan import BAR, POST_END, PRE_START
from advisor.flags.alpaca import SipBar
from advisor.flags.rule import Night
from advisor.models import ET

SETTLE_FROM = time(9, 50)  # New York: the settle of D's flags is due from here
OPEN_AT = time(9, 30)  # D's open: the result counts the bars that start before it
MINUTE = timedelta(minutes=1)  # the settle's bar size
BAD_PRINT_X = 2.0  # a high more than this times both its close and the close before counts as its close


def settle_through(now_utc: datetime) -> date:
    """The last result day whose flags are due to settle: New York's date from 9:50 AM, the day before until then."""
    now = now_utc.astimezone(ET)
    return now.date() if now.time() >= SETTLE_FROM else now.date() - timedelta(days=1)


def eight_pm(night: Night) -> datetime:
    """8:00 PM New York on T, the end of its after hours on an early close too."""
    return datetime.combine(night.night, POST_END, tzinfo=ET)


def _in_window(start: datetime, night: Night) -> bool:
    """A bar starting in T's after hours (its close to 8:00 PM) or from D's 4:00 AM."""
    return (night.close_at <= start < eight_pm(night)
            or start >= datetime.combine(night.result_day, PRE_START, tzinfo=ET))


def _complete(bars: Sequence[SipBar], night: Night, by: datetime) -> list[SipBar]:
    """The window bars that end at or before `by`, oldest first."""
    return sorted((b for b in bars if _in_window(b.start, night) and b.start + BAR <= by), key=lambda b: b.start)


def dollars_by(bars: Sequence[SipBar], night: Night, met_at: datetime) -> float:
    """Dollars traded by the flag: close times volume of the window bars complete at `met_at`; 0.0 without one."""
    return float(sum(b.close * b.volume for b in _complete(bars, night, met_at)))


def sip_price_at(bars: Sequence[SipBar], night: Night, listed_at: datetime) -> float | None:
    """The close of the last window bar complete at `listed_at`; None without one."""
    done = _complete(bars, night, listed_at)
    return done[-1].close if done else None


def price_at_eight(bars: Sequence[SipBar], night: Night) -> float | None:
    """The close of the last bar that starts from T's close and before 8:00 PM New York on T; None without one."""
    evening = [b for b in bars if night.close_at <= b.start < eight_pm(night)]
    return max(evening, key=lambda b: b.start).close if evening else None


def _high(bar: SipBar, prev_close: float | None) -> float:
    """The bar's high, or its close when the high is more than twice both its close and the close before."""
    over_own = bar.high > BAD_PRINT_X * bar.close
    over_prev = prev_close is None or bar.high > BAD_PRINT_X * prev_close
    return bar.close if over_own and over_prev else bar.high


def _guarded_highs(done: Sequence[SipBar], before: float | None = None) -> list[float]:
    """Each bar's guarded high (`_high`), with the close of the bar before it in `done` (`before`, by default none, for
    the first)."""
    return [_high(b, done[i - 1].close if i else before) for i, b in enumerate(done)]


def pullback_by(bars: Sequence[SipBar], night: Night, met_at: datetime) -> float | None:
    """The last close of the window bars complete at `met_at` over their highest guarded high; None without one."""
    done = _complete(bars, night, met_at)
    if not done:
        return None
    return done[-1].close / max(_guarded_highs(done))


def range_by(bars: Sequence[SipBar], night: Night, met_at: datetime) -> float | None:
    """The range of the window bars complete at `met_at`: their highest guarded high less their lowest low (a bar
    without a low counts its close), over their VWAP (volume times price over volume, the price vw when it is above 0,
    else the close). None with fewer than 2 such bars, or when none of them traded a share."""
    done = _complete(bars, night, met_at)
    if len(done) < 2:
        return None
    shares = sum(b.volume for b in done)
    if shares <= 0:
        return None
    vwap = sum(b.volume * (b.vw if b.vw is not None and b.vw > 0 else b.close) for b in done) / shares
    low = min(b.close if b.low is None else b.low for b in done)
    return (max(_guarded_highs(done)) - low) / vwap


def _first_minute(t: datetime) -> datetime:
    """The first whole minute at or after `t`: a one-minute bar starting there holds no trade from before `t`."""
    floor = t.replace(second=0, microsecond=0)
    return floor if floor == t else floor + MINUTE


def result(bars: Sequence[SipBar], night: Night, listed_at: datetime, listed_price: float) -> dict:
    """A flag's settled result (`store.SETTLE_FIELDS`) on one-minute `bars`, counted from `listed_price`. The high runs
    over the bars from the first whole minute at or after `listed_at` (a listing at 4:26:34 PM counts from the 4:27 PM
    bar) through the last bar before D's 9:30 AM open, `high_at` the end of its bar (the earliest on equal highs);
    without one it stays the flag price. `end_925` is the close of the last bar given before D's open, bars before the
    listing included; the flag price without one. `high_8pm` is the highest high of the bars from 8:00 PM New York on T
    through that same last bar, whatever the listing; None without one."""
    first = _first_minute(listed_at)
    stop = datetime.combine(night.result_day, OPEN_AT, tzinfo=ET)
    eight = eight_pm(night)
    high, high_at, end = listed_price, None, listed_price
    best: float | None = None
    late: float | None = None
    prev_close: float | None = None
    for b in sorted(bars, key=lambda b: b.start):
        if b.start >= stop:
            break
        h = _high(b, prev_close)
        if b.start >= first and (best is None or h > best):
            best, high_at = h, b.start + MINUTE
        if b.start >= eight and (late is None or h > late):
            late = h
        prev_close = b.close
        end = b.close
    if best is not None:
        high = best
    return {
        "status": "settled",
        "high": high,
        "high_at": high_at,
        "high_change": high / listed_price - 1,
        "end_925": end,
        "end_change": end / listed_price - 1,
        "high_8pm": late,
    }


def day_result(bars: Sequence[SipBar], day: date, close: time) -> dict | None:
    """The regular session of `day` on five-minute `bars`, over those that start from 9:30 AM New York and before
    `close` (1:00 PM on an early close): `day_open`, the first bar's open (its close when it carries none); `day_high`,
    the highest guarded high (`_guarded_highs` over these bars, the first bar's guarded by its own open), and
    `day_high_at`, the end of its bar (the earliest on equal highs); `day_close`, the last bar's close. The open was a
    trade too: when every guarded high is under it, it is the high, in the first bar. None without such a bar."""
    start = datetime.combine(day, OPEN_AT, tzinfo=ET)
    stop = datetime.combine(day, close, tzinfo=ET)
    done = sorted((b for b in bars if start <= b.start < stop), key=lambda b: b.start)
    if not done:
        return None
    first = done[0]
    highs = _guarded_highs(done, first.open)
    day_open = first.close if first.open is None else first.open
    highs[0] = max(highs[0], day_open)
    high = max(highs)
    return {
        "day_open": day_open,
        "day_high": high,
        "day_high_at": done[highs.index(high)].start + BAR,
        "day_close": done[-1].close,
    }
