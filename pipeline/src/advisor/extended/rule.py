"""Pre & after hours: the fixed rules of the spec, display only.

A stock is in the band when J's close is Spike watch's $0.20-$20.00 and J's dollar volume is at least DOLLAR_MIN. It
is matched when, in the band, its extended-session price is at least MOVE_MIN over J's close, it traded in at least
ACTIVE_MIN five-minute bars, and at least CONFIRM of its last CONFIRM_OF traded bars closed at least MOVE_MIN over J's
close: one stray print can't list it (the bars right after the close are ordinary trades, so ACTIVE_MIN alone would
not stop one). A list keeps the TOP matched by move, ties by symbol A-Z; a move of MOVE_CHECK or more is kept only
when the split check answered for it (a reverse split on the listing morning may not be in Yahoo's events yet). A
list is settled on its result session from the listing price: the high and the close over it, and whether the high
reached UP30_X and UP50_X times it. Nothing here places an order or says what a price will do.

Split events are `(day, ratio)` as Yahoo gives them (0.04 is 1-for-25).
"""

from collections.abc import Mapping
from datetime import date

from advisor.extended.scan import RECENT, Reading
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN, TOLERANCE, SplitEvents  # Spike watch's band

DOLLAR_MIN = 250_000.0  # J's dollar volume, US$
MOVE_MIN = 0.10  # the price over J's close, minus one
ACTIVE_MIN = 3  # five-minute bars with a trade in the session by the cutoff
CONFIRM = 2  # of the last CONFIRM_OF traded bars, how many must close at least MOVE_MIN over J's close
CONFIRM_OF = RECENT  # 3
MOVE_CHECK = 3.0  # a move this big (+300%) is listed only when the split check answered for the stock
TOP = 30  # stocks stored a list
PARTIAL_BELOW = 0.80  # Yahoo answered for fewer than this share of the universe: the list is partial
FAILED_BELOW = 0.20  # ... fewer than this share: a failed scan, nothing is written
UP30_X = 1.30
UP50_X = 1.50
_RANK_DIGITS = 10  # moves equal to this many decimals tie (0.45 / 0.30 is 0.5000000000000002)


def move(r: Reading) -> float | None:
    """The price over J's close, minus one (0.32 is +32%); None without a price."""
    return None if r.price is None else r.price / r.base_close - 1


def base_change(r: Reading) -> float | None:
    """J's close over the close before it, minus one; None without the earlier close."""
    return None if r.prev_close is None else r.base_close / r.prev_close - 1


def dollar_volume(r: Reading) -> float | None:
    """J's volume times J's close, US$; None without a volume."""
    return None if r.volume is None else r.volume * r.base_close


def in_band(r: Reading) -> bool:
    dollars = dollar_volume(r)
    return PRICE_MIN <= r.base_close <= PRICE_MAX and dollars is not None and dollars >= DOLLAR_MIN


def confirmed(r: Reading) -> bool:
    """At least CONFIRM of the last CONFIRM_OF traded bars closed at least MOVE_MIN over J's close."""
    hot = sum(1 for close in r.recent[-CONFIRM_OF:] if close / r.base_close - 1 >= MOVE_MIN - TOLERANCE)
    return hot >= CONFIRM


def matched(r: Reading) -> bool:
    found = move(r)
    return (in_band(r) and found is not None and found >= MOVE_MIN - TOLERANCE and r.active >= ACTIVE_MIN
            and confirmed(r))


def ranked(readings: Mapping[str, Reading]) -> list[str]:
    """Every matched symbol, the biggest move first, ties by symbol A-Z (the caller cuts to TOP after any drop)."""
    found = [(round(move(r), _RANK_DIGITS), symbol) for symbol, r in readings.items() if matched(r)]
    return [symbol for _, symbol in sorted(found, key=lambda x: (-x[0], x[1]))]


def split_between(events: SplitEvents, after: date, through: date | None) -> bool:
    """A split event dated after `after` and on or before `through` (any later one when `through` is None)."""
    return any(day > after and (through is None or day <= through) for day, _ in events)


def result(price: float, *, open: float, high: float, low: float, close: float) -> dict:
    """A settled row's fields from its result session's bar, measured from the listing price; `no_price` when a
    number of the bar is missing, not finite or not above zero."""
    bar = (open, high, low, close)
    if not all(isinstance(v, int | float) and 0 < v < float("inf") for v in bar) or not price > 0:
        return {"status": "no_price"}
    return {
        "r_open": open, "r_high": high, "r_low": low, "r_close": close,
        "high_change": high / price - 1,
        "close_change": close / price - 1,
        "up30": high / price >= UP30_X - TOLERANCE,
        "up50": high / price >= UP50_X - TOLERANCE,
        "status": "settled",
    }
