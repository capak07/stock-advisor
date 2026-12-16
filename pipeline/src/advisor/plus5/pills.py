"""The +5% Chance page's Best and Strong pills, for the morning email (owner 2026-12-16).

A port of `rankedByPremarket`, `bestOf` and `isStrong` in web/lib/chance.ts: change both together. The tests in
tests/unit/test_plus5_pills.py pin the same cases as web/lib/chance.test.ts. Rows are `plus5_picks` rows.
"""

from collections.abc import Mapping, Sequence
from typing import Any

MIN_ANSWERED = 0.8  # a morning is ranked by the pre-market move when this share of its readings answered
BEST_MODEL_TOP = 5
BEST_MOVE = 0.2
STRONG_MODEL_TOP = 10
STRONG_MOVE = 0.2
SHOWN = 10  # the page shows the top 10 of the day's 30

Row = Mapping[str, Any]


def _move(row: Row) -> float | None:
    v = row.get("premarket_move")
    return None if v is None else float(v)


def ranked_by_premarket(rows: Sequence[Row]) -> bool:
    """At least 80% of the rows with a reading answered (priced or no trades)."""
    read = [r for r in rows if r.get("premarket_status") is not None]
    if not read:
        return False
    answered = sum(1 for r in read if r["premarket_status"] in ("priced", "no_trades"))
    return answered >= MIN_ANSWERED * len(read)


def best_of(rows: Sequence[Row]) -> Row | None:
    """The morning's #1 when the list is ranked by the pre-market move and the #1 is in the model's top 5 and was
    priced up 20% or more before the open."""
    if not ranked_by_premarket(rows):
        return None
    top = next((r for r in rows if r.get("rank") == 1), None)
    if top is None or top.get("model_rank") is None or top["model_rank"] > BEST_MODEL_TOP:
        return None
    move = _move(top)
    if top.get("premarket_status") != "priced" or move is None or not move >= BEST_MOVE:
        return None
    return top


def is_strong(row: Row) -> bool:
    """In the model's top 10 and priced up 20% or more before the open, at any rank."""
    model_rank = row.get("model_rank")
    if model_rank is None or model_rank > STRONG_MODEL_TOP:
        return False
    move = _move(row)
    return row.get("premarket_status") == "priced" and move is not None and move >= STRONG_MOVE


def pills(rows: Sequence[Row]) -> list[tuple[str, Row]]:
    """The shown stocks (ranks 1 to 10) that carry a pill, in rank order: the Best stock as Best only, the others
    that pass `is_strong` as Strong."""
    best = best_of(rows)
    shown = sorted((r for r in rows if r.get("rank") is not None and r["rank"] <= SHOWN), key=lambda r: r["rank"])
    out: list[tuple[str, Row]] = []
    for r in shown:
        if best is not None and r is best:
            out.append(("Best", r))
        elif is_strong(r):
            out.append(("Strong", r))
    return out
