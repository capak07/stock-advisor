"""Pre-market movers: the made-up Yahoo spark answers and the table reads the movers tests share.

J is the base session (a Monday) and D the listing morning (the Tuesday after it). An answer is one symbol's spark
response in the shape Yahoo gives it (`meta`, `timestamp`, `indicators.quote[0].close`), with its base on J at
4:00 PM New York unless told otherwise.
"""

from collections.abc import Sequence
from datetime import date, datetime

from advisor.models import ET

J = date(2026, 12, 7)  # Monday: the base session
D = date(2026, 12, 8)  # Tuesday: the listing morning


def et(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    """`day` at hh:mm:ss, New York time."""
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def answer(base: float, bars: Sequence[tuple[int, int, float]], *, volume: float | None = 200_000.0,
           day: date = D, base_day: date = J) -> dict:
    """One symbol's spark response: `base` is the regular close at 4:00 PM New York on `base_day` (and the close
    before it), `volume` that day's shares (left out when None), and each `(hh, mm, close)` a 5-minute bar on `day`."""
    meta = {"regularMarketPrice": base, "previousClose": base, "shortName": "Synthetic",
            "regularMarketTime": int(et(base_day, 16, 0).timestamp())}
    if volume is not None:
        meta["regularMarketVolume"] = volume
    return {
        "meta": meta,
        "timestamp": [int(et(day, hh, mm).timestamp()) for hh, mm, _ in bars],
        "indicators": {"quote": [{"close": [close for *_, close in bars]}]},
    }


def every5(start: tuple[int, int], end: tuple[int, int], close: float) -> list[tuple[int, int, float]]:
    """A bar every five minutes from `start` to `end`, both included, each closing at `close`."""
    first, last = start[0] * 60 + start[1], end[0] * 60 + end[1]
    return [(m // 60, m % 60, close) for m in range(first, last + 1, 5)]


def movers(db) -> dict[str, dict]:
    """Every premarket_movers row, by symbol."""
    return {r["symbol"]: r for r in db.execute("select * from premarket_movers").fetchall()}


def builds(db) -> list[dict]:
    """Every premarket_mover_builds row, by day and slot."""
    return db.execute("select * from premarket_mover_builds order by day, slot").fetchall()
