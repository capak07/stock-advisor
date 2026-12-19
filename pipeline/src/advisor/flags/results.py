"""After-hours flags: the maths on Alpaca's consolidated bars, the job's (`advisor.flags.alpaca` asks for them).

- The thin mark's dollars (`dollars_by`): close times volume summed over the window bars (from T's close to 8:00 PM,
  then from D's 4:00 AM) complete by the flag's met bar, as the study summed them.
- The cross-check price (`sip_price_at`): the close of the last window bar complete at the listing.
- The pullback (`pullback_by`) and the range (`range_by`) by the flag's met bar, over the same window bars, each high
  guarded as in the result (`_high`, with the close of the bar before it).
- The settled result (`result`): the highest five-minute high from the bar in progress at the listing through D's
  9:25 AM bar, a high more than twice both its close and the previous bar's close counted as its close (the study's
  bad-print guard), and the close of the last bar at or before D's 9:25 AM bar, both from the flag price.

A stock Alpaca has nothing for is US$0 traded (thin), no cross-check price, and a result that keeps the flag price.
The settle is due from 9:50 AM New York (Alpaca serves D's 9:25 bar from about 9:45). Display only: nothing here
places an order or says what a price will do.

Spec: docs/superpowers/specs/2026-12-17-afterhours-flags-design.md ("The thin mark", "Results and settle").
"""

from collections.abc import Sequence
from datetime import date, datetime, time, timedelta

from advisor.extended.scan import BAR, POST_END, PRE_START
from advisor.flags.alpaca import SipBar
from advisor.flags.rule import Night
from advisor.models import ET

SETTLE_FROM = time(9, 50)  # New York: the settle of D's flags is due from here
END_BAR = time(9, 25)  # D's last bar counted (it ends at the open)
BAD_PRINT_X = 2.0  # a high more than this times both its close and the close before counts as its close


def settle_through(now_utc: datetime) -> date:
    """The last result day whose flags are due to settle: New York's date from 9:50 AM, the day before until then."""
    now = now_utc.astimezone(ET)
    return now.date() if now.time() >= SETTLE_FROM else now.date() - timedelta(days=1)


def _in_window(start: datetime, night: Night) -> bool:
    """A bar starting in T's after hours (its close to 8:00 PM) or from D's 4:00 AM."""
    return (night.close_at <= start < datetime.combine(night.night, POST_END, tzinfo=ET)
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


def _high(bar: SipBar, prev_close: float | None) -> float:
    """The bar's high, or its close when the high is more than twice both its close and the close before."""
    over_own = bar.high > BAD_PRINT_X * bar.close
    over_prev = prev_close is None or bar.high > BAD_PRINT_X * prev_close
    return bar.close if over_own and over_prev else bar.high


def _guarded_highs(done: Sequence[SipBar]) -> list[float]:
    """Each bar's guarded high (`_high`), with the close of the bar before it in `done` (none for the first)."""
    return [_high(b, done[i - 1].close if i else None) for i, b in enumerate(done)]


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


def _bar_at(t: datetime) -> datetime:
    """The start of the five-minute bar in progress at `t` (New York's offset is whole hours: the grid is the same)."""
    return t.replace(minute=t.minute - t.minute % 5, second=0, microsecond=0)


def result(bars: Sequence[SipBar], night: Night, listed_at: datetime, listed_price: float) -> dict:
    """A flag's settled result (`store.SETTLE_FIELDS`), counted from `listed_price`. The high runs over the bars from
    the one in progress at `listed_at` through D's 9:25 AM bar (the earliest bar's end on equal highs); without one it
    stays the flag price. `end_925` is the close of the last bar given at or before D's 9:25 AM bar, bars before the
    listing included; the flag price without one."""
    first = _bar_at(listed_at)
    last = datetime.combine(night.result_day, END_BAR, tzinfo=ET)
    high, high_at, end = listed_price, None, listed_price
    best: float | None = None
    prev_close: float | None = None
    for b in sorted(bars, key=lambda b: b.start):
        if b.start > last:
            break
        if b.start >= first:
            h = _high(b, prev_close)
            if best is None or h > best:
                best, high_at = h, b.start + BAR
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
    }
