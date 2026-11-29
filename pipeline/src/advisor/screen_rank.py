"""Model rank (spec 2026-11-15, 2026-11-29): where a stock sits in a run's screener scores.

The bottom of the screener's ranking trailed the average US stock reliably in testing; the top did
not beat it, so only the bottom is flagged. TSX's bottom did not trail reliably: US only.

The bottom 5% is the Avoid and Sell rule (a flagged stock stays flagged until it leaves the bottom
tenth, and nothing is flagged while the weekly check is off). The bottom tenth stays the Low model
rank badge.
"""

import math
from collections.abc import Mapping, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, replace
from datetime import timedelta

import pandas as pd

from advisor.markets import market_of
from advisor.models import AvoidCheck, Market

LOW_SHARE = 0.10
AVOID_SHARE = 0.05
AVOID_CHECK_MAX_AGE = timedelta(days=21)
MIN_SCORED = 100  # fewer scored stocks make a "bottom tenth" of a handful
MARKETS = frozenset({Market.US})


@dataclass(frozen=True)
class ScreenRank:
    symbol: str
    pct: float  # (0, 1]: the share of scored stocks at or below this score
    low: bool
    scored: int  # how many stocks the run scored in this stock's market
    avoid: bool = False


def screen_ranks(scores: Mapping[str, float]) -> list[ScreenRank]:
    """Each scored symbol's percentile and low flag; empty when too few were scored. Ties share a rank."""
    if len(scores) < MIN_SCORED:
        return []
    pct = pd.Series(scores, dtype=float).rank(method="average", pct=True)
    return [ScreenRank(str(s), float(p), bool(p <= LOW_SHARE), len(scores)) for s, p in sorted(pct.items())]


def flagged(pct: float, was_flagged: bool) -> bool:
    """In the bottom 5%, or still in the bottom tenth after being flagged by the previous run."""
    return pct <= AVOID_SHARE or (was_flagged and pct <= LOW_SHARE)


def with_avoid(ranks: Sequence[ScreenRank], previous: AbstractSet[str], enabled: bool) -> list[ScreenRank]:
    """The ranks with their avoid flag set; `previous` holds the symbols the last run flagged."""
    return [replace(r, avoid=enabled and flagged(r.pct, r.symbol in previous)) for r in ranks]


def avoid_switch(check: AvoidCheck | None, forest: bool) -> tuple[bool, str | None]:
    """Whether the avoid rule may act, and when not, why (a sentence for the run summary)."""
    if check is None:
        return False, f"no weekly check in the last {AVOID_CHECK_MAX_AGE.days} days"
    if not check.enabled:
        return False, f"the weekly check is off: {check.reason}"
    if not forest:
        return False, "the active model's screener is not the forest ranker"
    return True, None


def rank_percent(pct: float) -> int:
    """The percentile as a whole percent, rounded up (7.31% is "bottom 8%"), never below 1. Rounding to
    6 places first absorbs float noise such as 0.07 * 100 == 7.000000000000001."""
    return max(1, math.ceil(round(pct * 100, 6)))


def avoid_reason(rank: ScreenRank) -> str:
    return (
        f"model rank: bottom {rank_percent(rank.pct)}% of {rank.scored:,} "
        f"{market_of(rank.symbol).value} stocks"
    )
