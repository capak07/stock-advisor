"""After-hours flags: the made-up Yahoo spark answers and the table reads the flags tests share.

T is the night's session (a Monday) and D the next session (the Tuesday after it). An answer is one symbol's spark
response in the shape Yahoo gives it (`meta`, `timestamp`, `indicators.quote[0].close`), with its base on T at
4:00 PM New York unless told otherwise.
"""

from collections.abc import Sequence
from datetime import date, datetime, time

from advisor.flags.rule import Night
from advisor.models import ET

T = date(2026, 12, 7)  # Monday: the night's session, whose close is the base
D = date(2026, 12, 8)  # Tuesday: the next session
NIGHT = Night(T, D, time(16, 0))


def et(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    """`day` at hh:mm:ss, New York time."""
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def answer(base: float, bars: Sequence[tuple[date, int, int, float]], *, base_day: date = T,
           name: str | None = "Synthetic") -> dict:
    """One symbol's spark response: `base` is the regular close at 4:00 PM New York on `base_day` (and the close
    before it), `name` its short name (left out when None), and each `(day, hh, mm, close)` a 5-minute bar."""
    meta = {"regularMarketPrice": base, "previousClose": base, "regularMarketVolume": 200_000.0,
            "regularMarketTime": int(et(base_day, 16, 0).timestamp())}
    if name is not None:
        meta["shortName"] = name
    return {
        "meta": meta,
        "timestamp": [int(et(day, hh, mm).timestamp()) for day, hh, mm, _ in bars],
        "indicators": {"quote": [{"close": [close for *_, close in bars]}]},
    }


def with_last_trade(resp: dict, day: date, hh: int, mm: int, ss: int, price: float) -> dict:
    """`resp` with a last entry stamped at the trade's own time, off the 5-minute grid: how Yahoo carries a stock's
    latest trade until a newer one arrives."""
    return {**resp, "timestamp": [*resp["timestamp"], int(et(day, hh, mm, ss).timestamp())],
            "indicators": {"quote": [{"close": [*resp["indicators"]["quote"][0]["close"], price]}]}}


def every5(day: date, start: tuple[int, int], end: tuple[int, int], close: float) -> list[tuple]:
    """A bar on `day` every five minutes from `start` to `end`, both included, each closing at `close`."""
    first, last = start[0] * 60 + start[1], end[0] * 60 + end[1]
    return [(day, m // 60, m % 60, close) for m in range(first, last + 1, 5)]


def flags(db) -> dict[str, dict]:
    """Every afterhours_flags row, by symbol."""
    return {r["symbol"]: r for r in db.execute("select * from afterhours_flags").fetchall()}


def nights(db) -> list[dict]:
    """Every afterhours_flag_nights row, by night."""
    return db.execute("select * from afterhours_flag_nights order by night").fetchall()
