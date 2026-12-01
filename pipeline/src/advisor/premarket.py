"""Each stock's pre-market price for the morning lists (Runners, +5% Chance).

The pre-open run (about 8:15 ET) asks Yahoo's spark endpoint for the day's 5-minute closes with
the pre/post-market bars. A stock's pre-market price is the close of the last bar that starts
before 9:30 ET and is complete at the fetch time; its move is that price over the previous
regular close from the same answer, minus one (both on Yahoo's unadjusted scale).

Both lists are display-only, so the fetcher never raises into a stage: every symbol asked ends
`priced`, `no_trades` (Yahoo answered, with no pre-market bar) or `failed` (its batch errored or
Yahoo left it out), and the stage decides what a morning with many failures means.
"""

import json
import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from advisor.collectors.yfinance_bars import to_yahoo
from advisor.daytrade.bars import BAR_MIN, OPEN, SPARK_MAX, YahooClient, YahooError
from advisor.models import ET

log = logging.getLogger(__name__)

QUERY = "range=1d&interval=5m&includePrePost=true"
BAR = timedelta(minutes=BAR_MIN)


@dataclass(frozen=True)
class Quote:
    status: Literal["priced", "no_trades", "failed"]
    price: float | None = None
    prev_close: float | None = None
    at: datetime | None = None  # ET, the end of the priced bar: the price is the last trade by then

    @property
    def move(self) -> float | None:
        """The price over the previous close, minus one (0.123 is +12.3%); None unless priced."""
        if self.status != "priced" or self.price is None or not self.prev_close or self.prev_close <= 0:
            return None
        return self.price / self.prev_close - 1


FAILED = Quote("failed")

Premarket = Callable[[Sequence[str]], dict[str, Quote]]


def yahoo_premarket(client: YahooClient, now: Callable[[], datetime]) -> Premarket:
    """A fetcher keyed by the symbols as given (BRK.B, asked of Yahoo as BRK-B), every one present."""

    def fetch(symbols: Sequence[str]) -> dict[str, Quote]:
        try:
            cutoff = now().astimezone(ET)
            asked = list(dict.fromkeys(to_yahoo(s) for s in symbols))
            got: dict[str, Quote] = {}
            for k in range(0, len(asked), SPARK_MAX):
                if k:
                    client.wait()
                batch = asked[k : k + SPARK_MAX]
                try:
                    answer = _answers(client.spark_text(f"symbols={','.join(batch)}&{QUERY}"))
                except YahooError as e:
                    # this batch's symbols stay failed; the next batch may still answer
                    log.warning("pre-market batch failed (%s): %s", ",".join(batch), e)
                    continue
                got.update({sym: _quote_or_failed(sym, answer[sym], cutoff) for sym in batch if sym in answer})
            return {s: got.get(to_yahoo(s), FAILED) for s in symbols}
        except Exception:  # a bug or an answer shape not foreseen: never into the stage
            log.warning("pre-market fetch failed for all %d symbols", len(symbols), exc_info=True)
            return dict.fromkeys(symbols, FAILED)

    return fetch


def quotes_for(premarket: Premarket, symbols: Sequence[str]) -> tuple[list[Quote], str | None]:
    """One Quote per symbol, in order, from one call to `premarket`, and the call's error; never raises.

    A symbol the fetcher left out, or answered with anything but a Quote, is FAILED; a fetcher that raises
    fails every symbol and its error (type and message, cut to 200 characters) is returned.
    """
    try:
        got = premarket(list(symbols))
        return [q if isinstance(q := got.get(s), Quote) else FAILED for s in symbols], None
    except Exception as exc:  # noqa: BLE001 - display only: a failed fetch must not reach the stage
        return [FAILED] * len(symbols), f"{type(exc).__name__}: {exc}"[:200]


def _answers(text: str) -> dict[str, dict[str, Any]]:
    """{Yahoo symbol: its response} from one spark answer; a symbol Yahoo left out is absent."""
    try:
        result = json.loads(text)["spark"]["result"] or []
    except (ValueError, KeyError, TypeError):
        raise YahooError("Yahoo's spark answer is not the shape this tool knows") from None
    out: dict[str, dict[str, Any]] = {}
    for item in result:
        resp = item.get("response") or []
        if not resp:
            continue
        sym = item.get("symbol") or (resp[0].get("meta") or {}).get("symbol")
        if sym:
            out[sym] = resp[0]
    return out


def _quote_or_failed(sym: str, resp: dict[str, Any], cutoff: datetime) -> Quote:
    """`_quote`, or FAILED (logged) when this symbol's answer is a shape not foreseen: the others still count."""
    try:
        return _quote(resp, cutoff)
    except Exception:
        log.warning("pre-market answer for %s not understood", sym, exc_info=True)
        return FAILED


def _quote(resp: dict[str, Any], cutoff: datetime) -> Quote:
    meta = resp.get("meta") or {}
    prev = meta.get("previousClose") or meta.get("chartPreviousClose")
    prev_close = float(prev) if prev else None
    stamps = resp.get("timestamp") or []
    closes = ((resp.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    if len(closes) > len(stamps):
        return FAILED  # closes not lined up with their times: no price to trust
    last: tuple[datetime, float] | None = None
    for ts, close in zip(stamps, closes, strict=False):
        start = datetime.fromtimestamp(ts, ET)
        if close is None or start.date() != cutoff.date() or start.time() >= OPEN:
            continue  # no trade in the bar, another day's bar, or the regular session
        if start.second or start.minute % BAR_MIN or start + BAR > cutoff:
            continue  # the live tick off the 5-minute grid, or a bar still forming
        if last is None or start > last[0]:
            last = (start, float(close))
    if last is None:
        return Quote("no_trades", prev_close=prev_close)
    return Quote("priced", last[1], prev_close, last[0] + BAR)
