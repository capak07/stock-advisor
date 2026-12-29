"""After-hours forecast: the nights it keeps (table afterhours_training_nights, migration 0045).

The model the 4:10 PM list runs was fitted once, on 58 nights, and until 2026-12-28 every night it scored was thrown
away but for the 30 stocks it lists. From then the build keeps every scored stock with its 16 inputs, and once the
evening is over the job labels each of them, so the model can be tested again, and refitted, on more nights (owner
2026-12-28). Nothing here changes the list or the page: only a later study reads these rows.

A night is two gzip'd JSON objects, lists aligned with `symbols` (A-Z):

- inputs (`inputs`, at the build): `features` (the 16 input names, afterhours_model.FEATURES), `symbols`, `x` (one
  list per feature, in `features` order; null is a missing input, which the model fills with its training median),
  `p0` (the price by 4:10), `t_close` (T's close), `move` (the change by 3:30 PM over T-1's close, the movers' order
  key), `has_ah` (a trade in the 4:00 or 4:05 PM bar), `dollar_volume` (T-1's) and `day_dollar_volume` (T's: a stock
  is in on either, and a study may want only those in on T-1's).
- outcomes (`outcomes`, once the evening is over), from the stock's traded 5-minute closes from the 4:10 PM bar
  through the 7:55 PM bar, as the settle reads them: `spiked` (afterhours_rule's spike: some 3 consecutive of them
  include at least 2 at least 10% over P0, so fewer than 3 traded bars is never one), `cleared` (the same over the
  higher of P0 and T's close), `high` and `end` (the highest and the last of them over P0, minus one; null with
  none) and `bars` (how many). A stock is null in all five when its answer cannot label it (`outcome`).

Numbers are kept to DIGITS significant digits (a relative error under 1e-8: a night is about 130 kB instead of 210).
Display only: nothing here orders anything or says what a price will do.
"""

import gzip
import json
import logging
import math
from collections.abc import Mapping
from datetime import date
from typing import Any

from advisor.extended.afterhours_model import FEATURES
from advisor.extended.afterhours_rule import CLOSE_MINUTE, CUT_MINUTE, Scored410, reaches
from advisor.extended.forecast_rule import CHECK_GAP, OPEN_MINUTE, spiked, traded_bars

log = logging.getLogger(__name__)

DIGITS = 9  # significant digits a kept number carries
LABEL_MIN = 0.9  # a night is labelled once Yahoo's answers can label at least this share of its stocks
OUTCOME_KEYS = ("spiked", "cleared", "high", "end", "bars")


def number(value: float | None) -> float | None:
    """`value` to DIGITS significant digits; None for a missing or non-finite one."""
    if value is None or not math.isfinite(value):
        return None
    return float(f"{value:.{DIGITS}g}")


def pack(night: Mapping[str, Any]) -> bytes:
    """`night` as gzip'd compact JSON: the same bytes for the same night (no timestamp in the header)."""
    return gzip.compress(json.dumps(night, separators=(",", ":"), allow_nan=False).encode(), 9, mtime=0)


def unpack(data: bytes | memoryview) -> dict:
    return json.loads(gzip.decompress(bytes(data)))


def inputs(scored: Mapping[str, Scored410]) -> dict:
    """The kept inputs of a night's scored stocks (the module docstring)."""
    symbols = sorted(scored)
    rows = [scored[symbol] for symbol in symbols]
    return {
        "features": list(FEATURES),
        "symbols": symbols,
        "x": [[number(s.features[name]) for s in rows] for name in FEATURES],
        "p0": [number(s.p0) for s in rows],
        "t_close": [number(s.t_close) for s in rows],
        "move": [number(s.day_change) for s in rows],
        "has_ah": [s.has_ah for s in rows],
        "dollar_volume": [number(s.dollar_volume) for s in rows],
        "day_dollar_volume": [number(s.day_dollar_volume) for s in rows],
    }


def outcome(resp: Mapping[str, Any] | None, t: date, p0: float, t_close: float) -> dict | None:
    """One kept stock's evening on T from Yahoo's 5-minute answer, by OUTCOME_KEYS; None when the answer cannot
    label it: none, one that does not reach T (afterhours_rule.reaches), one without a regular bar on T, or one whose
    last regular close on T is more than CHECK_GAP from the kept close. Every kept stock traded in T's regular
    session and passed that same check at the build, so on T's own evening it always holds; later, a split since T
    has rescaled Yahoo's bars on T and they no longer compare with the kept P0."""
    if resp is None or not reaches(resp, t):
        return None
    bars = traded_bars(resp, t) or []
    regular = [price for begins, price in bars if OPEN_MINUTE <= begins.hour * 60 + begins.minute < CLOSE_MINUTE]
    if not regular or abs(regular[-1] / t_close - 1) > CHECK_GAP:
        return None
    closes = [price for begins, price in bars if begins.hour * 60 + begins.minute >= CUT_MINUTE]
    if not closes:
        return {"spiked": False, "cleared": False, "high": None, "end": None, "bars": 0}
    return {
        "spiked": spiked(closes, p0),
        "cleared": spiked(closes, max(p0, t_close)),
        "high": max(closes) / p0 - 1,
        "end": closes[-1] / p0 - 1,
        "bars": len(closes),
    }


def outcomes(night: Mapping[str, Any], answers: Mapping[str, Any], t: date) -> tuple[dict, int]:
    """The kept outcomes of `night` (its unpacked inputs) from `answers` (Yahoo's answer by symbol), and how many of
    its stocks they labelled. A stock whose answer is of a shape not foreseen is not labelled, as with no answer: one
    log line counts them."""
    found: list[dict | None] = []
    odd: list[str] = []
    for symbol, p0, t_close in zip(night["symbols"], night["p0"], night["t_close"], strict=True):
        try:
            found.append(outcome(answers.get(symbol), t, p0, t_close))
        except Exception:  # noqa: BLE001 - one stock's odd answer must not stop the night's labels
            found.append(None)
            odd.append(symbol)
    if odd:
        log.warning("after-hours forecast labels for %s: %d answers were not understood (the first: %s)", t,
                    len(odd), odd[0])
    kept = {key: [None if got is None else got[key] for got in found] for key in OUTCOME_KEYS}
    kept["high"] = [number(value) for value in kept["high"]]
    kept["end"] = [number(value) for value in kept["end"]]
    return kept, sum(1 for got in found if got is not None)
