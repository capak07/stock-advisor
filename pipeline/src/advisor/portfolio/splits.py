"""Stock splits counted in the trades and the alert levels (design 2026-12-31); mirrors
web/lib/portfolio/splits.ts, and testdata/stock_splits.json holds the cases both must pass.

Trades and alert levels are stored as they were typed. Yahoo's closes are always on today's shares, so
these functions put a trade's quantity and price on them too. Quantity times price never changes, so
nothing after them (average cost, value, returns) needs to know about splits.

A ratio is new shares per old one: 0.05 is 1-for-20.
"""

import math
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import date, timedelta

from advisor.models import AssetRef, AssetType
from advisor.portfolio.ledger import QTY_EPSILON, Trade, in_order

PLAIN_RATIO_TO = 10  # 11-for-10 is a plain ratio; 1,281-for-1,000 is a spin-off Yahoo lists as a split
SAME_RATIO = 0.001  # within 0.1%: the same ratio
SAME_SPLIT = timedelta(days=10)  # the same ratio within this many days is one split whose day moved


@dataclass(frozen=True)
class Split:
    symbol: str
    day: date  # the first day on the new shares
    ratio: float
    counted: bool


@dataclass(frozen=True)
class SplitCount:
    """What the owner says one account holds right after a split."""

    symbol: str
    day: date
    account: str
    qty: float


@dataclass(frozen=True)
class StockSplits:
    splits: tuple[Split, ...] = ()
    counts: tuple[SplitCount, ...] = ()


@dataclass(frozen=True)
class SplitChange:
    split: Split
    was: date | None  # the stored day this replaces; None for a new split


def counts_by_itself(ratio: float) -> bool:
    """Whether a listed split changes the share count without the owner saying so.

    Below 1 always: fewer shares is never a spin-off. Above 1 only a plain ratio, with the smaller
    number 10 or less, since Yahoo also lists spin-offs and special dividends as odd ratios above 1.
    """
    if not math.isfinite(ratio) or ratio <= 0 or ratio == 1:
        return False
    if ratio < 1:
        return True
    for old in range(1, PLAIN_RATIO_TO + 1):
        new = round(ratio * old)
        if new > old and _same_ratio(ratio * old, new):
            return True
    return False


def _same_ratio(a: float, b: float) -> bool:
    return abs(a / b - 1) <= SAME_RATIO


def _positions(trades: Sequence[Trade]) -> dict[tuple[str, AssetType, str], list[int]]:
    """Each position's trades, as indexes into `trades`."""
    found: dict[tuple[str, AssetType, str], list[int]] = defaultdict(list)
    for i, trade in enumerate(trades):
        found[(trade.account, trade.asset_type, trade.symbol)].append(i)
    return found


def _held(trades: Iterable[Trade]) -> float:
    """What one position holds after these trades, counted as the ledger counts them."""
    qty = 0.0
    for trade in in_order(list(trades)):
        qty = qty + trade.qty if trade.side == "buy" else qty - trade.qty
        if qty <= QTY_EPSILON:
            qty = 0.0
    return qty


def count_trades(trades: Sequence[Trade], found: StockSplits) -> list[Trade]:
    """The trades in today's shares, in the order given. Coins, and trades on or after a split's day,
    are as they were typed."""
    by_symbol: dict[str, list[Split]] = defaultdict(list)
    for split in sorted(found.splits, key=lambda s: s.day):
        by_symbol[split.symbol].append(split)
    counts = {(c.account, c.symbol, c.day): c.qty for c in found.counts}
    counted = list(trades)
    for (account, asset_type, symbol), indexes in _positions(trades).items():
        if asset_type is not AssetType.STOCK:
            continue
        for split in by_symbol.get(symbol, ()):
            before = [i for i in indexes if trades[i].day < split.day]
            held = _held(counted[i] for i in before)
            count = counts.get((account, symbol, split.day))
            if count is not None and held > 0:
                factor = count / held
            else:
                factor = split.ratio if split.counted else 1.0
            for i in before:
                counted[i] = replace(counted[i], qty=counted[i].qty * factor, price=counted[i].price / factor)
    return counted


def held_assets(trades: Sequence[Trade]) -> set[AssetRef]:
    """The assets held in any account, from trades already counted in today's shares."""
    return {
        AssetRef(symbol, asset_type)
        for (_, asset_type, symbol), indexes in _positions(trades).items()
        if _held(trades[i] for i in indexes) > 0
    }


def oversold(trades: Sequence[Trade]) -> set[str]:
    """Stocks with a sell of more than was held: often a split nobody has recorded."""
    found = set()
    for (_, asset_type, symbol), indexes in _positions(trades).items():
        if asset_type is not AssetType.STOCK:
            continue
        qty = 0.0
        for trade in in_order([trades[i] for i in indexes]):
            if trade.side == "buy":
                qty += trade.qty
            elif trade.qty > qty + QTY_EPSILON:
                found.add(symbol)
                break
            else:
                qty -= trade.qty
    return found


def move_level(level: float, day: date, splits: Iterable[Split]) -> float:
    """An alert level set on `day`, in today's shares. Only counted splits move it."""
    for split in splits:
        if split.counted and split.day > day:
            level /= split.ratio
    return level


def _listed_once(found: Iterable[tuple[date, float]]) -> dict[date, float]:
    """Yahoo's events by day, without ratios that mean nothing. One split listed on two days close
    together keeps the later: counted a day early, it would change trades already in new shares."""
    kept: dict[date, float] = {}
    for day, ratio in sorted(found):
        if not math.isfinite(ratio) or ratio <= 0 or ratio == 1:
            continue
        for earlier in [d for d, r in kept.items() if day - d <= SAME_SPLIT and _same_ratio(r, ratio)]:
            del kept[earlier]
        kept[day] = ratio
    return kept


def changes(stored: Sequence[Split], found: Iterable[tuple[date, float]], symbol: str) -> list[SplitChange]:
    """What Yahoo's answer for one stock adds or corrects. A stored split missing from the answer
    stays: an empty answer is how Yahoo fails too."""
    known = {s.day: s for s in stored if s.symbol == symbol}
    listed = _listed_once(found)
    result = []
    for day, ratio in listed.items():
        split = Split(symbol, day, ratio, counts_by_itself(ratio))
        if day in known:
            if not _same_ratio(known[day].ratio, ratio):
                result.append(SplitChange(split, day))
            continue
        moved = [
            d
            for d, s in known.items()
            if d not in listed and abs(day - d) <= SAME_SPLIT and _same_ratio(s.ratio, ratio)
        ]
        result.append(SplitChange(split, max(moved) if moved else None))
    return result
