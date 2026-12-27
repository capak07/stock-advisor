"""Each stock's pre-market price for the morning lists (Runners, +5% Chance, Spike watch).

The pre-open run (about 8:15 ET) asks Yahoo's spark endpoint for the day's 5-minute closes with
the pre/post-market bars. A stock's pre-market price is the close of the last bar that starts
before 9:30 ET and is complete at the fetch time; its move is that price over the previous session's
close, minus one. The caller gives that close from its own daily bars (`quotes_for`): before the open,
Yahoo's own previousClose in the same answer is the close two sessions back (owner report 2026-12-02:
AMBR read +83.6% against it, -17.5% against the day before's close), so it is never read.

Both lists are display-only, so the fetcher never raises into a stage: every symbol asked ends
`priced`, `no_trades` (Yahoo answered, with no pre-market bar) or `failed` (its batch errored or
Yahoo left it out), and the stage decides what a morning with many failures means.

On a morning when Yahoo sends no pre-market bars at all (2026-12-24, an early close: every stock of every list read
`no_trades`), `with_fallback` prices the stocks from Alpaca's consolidated five-minute bars, 16 minutes behind.
"""

import json
import logging
import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, time, timedelta
from typing import Any, Literal

from advisor.collectors.yfinance_bars import to_yahoo
from advisor.daytrade.bars import BAR_MIN, OPEN, SPARK_MAX, YahooClient, YahooError
from advisor.flags.alpaca import LAG, SipBar, SipFetch, error_line
from advisor.models import ET

log = logging.getLogger(__name__)

QUERY = "range=1d&interval=5m&includePrePost=true"
BAR = timedelta(minutes=BAR_MIN)
PRE_START = time(4, 0)  # the pre-market's first bar starts here, New York time
PROBE = ("AAPL", "AMZN", "MSFT", "NVDA", "TSLA")  # each trades in every pre-market from 4:00 AM
PROBE_MIN = 3  # of them Yahoo must answer for, none with a pre-market bar, before its pre-market counts as missing


@dataclass(frozen=True)
class Quote:
    status: Literal["priced", "no_trades", "failed"]
    price: float | None = None
    prev_close: float | None = None  # the previous session's close, from the caller's daily bars (`quotes_for`)
    at: datetime | None = None  # ET, the end of the priced bar: the price is the last trade by then

    @property
    def move(self) -> float | None:
        """The price over the previous close, minus one (0.123 is +12.3%); None unless priced."""
        close = self.prev_close
        if self.status != "priced" or self.price is None or close is None or not math.isfinite(close) or close <= 0:
            return None
        return self.price / close - 1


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


def with_fallback(primary: Premarket, bars: SipFetch | None, now: Callable[[], datetime]) -> Premarket:
    """`primary` (Yahoo's fetcher), with Alpaca's consolidated five-minute bars for a morning when Yahoo sends no
    pre-market bars.

    Yahoo counts as sending none when it answers for at least PROBE_MIN of the PROBE stocks and none of them has a
    pre-market bar. Only then, each stock `primary` answered `no_trades` is priced from the close of its last Alpaca
    bar that is today's, starts from 4:00 AM, ends by 9:30 and is complete `LAG` ago (the free plan's delay): the
    price is at least 16 minutes older than Yahoo's would be, and `at` says so. A stock without such a bar stays
    `no_trades`, and one Yahoo did not answer for stays `failed`.

    On every other morning `primary`'s answer is returned as it is, a quiet stock `no_trades`, as the lists were
    tested. So it is without keys (`bars` None), before Alpaca's first bar can be complete, and when Alpaca's request
    fails (logged by its status only). Never raises."""

    def fetch(symbols: Sequence[str]) -> dict[str, Quote]:
        got = primary(symbols)
        try:
            return _filled(got, primary, bars, now().astimezone(ET))
        except Exception:  # a bug or an answer shape not foreseen: Yahoo's quotes stand
            log.warning("pre-market fallback not understood: Yahoo's quotes kept", exc_info=True)
            return got

    return fetch


def _filled(got: dict[str, Quote], primary: Premarket, bars: SipFetch | None, cutoff: datetime) -> dict[str, Quote]:
    """`got` with its `no_trades` stocks priced from Alpaca's bars when Yahoo is sending no pre-market bars."""
    quiet = [s for s, q in got.items() if q.status == "no_trades"]
    if bars is None or not quiet:
        return got
    start = datetime.combine(cutoff.date(), PRE_START, tzinfo=ET)
    end = min(cutoff - LAG, datetime.combine(cutoff.date(), OPEN, tzinfo=ET))
    if end < start + BAR:
        return got  # Alpaca's first bar is not complete yet
    probe = [q for q in primary(PROBE).values() if q.status != "failed"]
    if len(probe) < PROBE_MIN or any(q.status == "priced" for q in probe):
        return got  # Yahoo is sending pre-market bars, or did not say: a quiet stock is quiet
    try:
        sip = bars(sorted(quiet), start, end)
    except Exception as exc:  # noqa: BLE001 - display only; the error is named by its status, never the request
        log.warning("Yahoo sent no pre-market bars and Alpaca's request failed (%s): %d stocks left without a price",
                    error_line(exc), len(quiet))
        return got
    priced = {s: q for s in quiet if (q := _sip_quote(sip.get(s, ()), start, end)) is not None}
    log.warning("Yahoo sent no pre-market bars (%d probe stocks answered, none with one): %d of %d stocks priced "
                "from Alpaca's bars complete at %s", len(probe), len(priced), len(quiet), end.strftime("%H:%M"))
    return {s: priced.get(s, q) for s, q in got.items()}


def _sip_quote(bars: Sequence[SipBar], start: datetime, end: datetime) -> Quote | None:
    """The quote of the last of Alpaca's `bars` that starts from `start`, is on the five-minute grid, is complete at
    `end` and has a price, as `_quote` reads Yahoo's; None without one."""
    last: tuple[datetime, float] | None = None
    for b in bars:
        begins = b.start.astimezone(ET)
        if begins < start or begins + BAR > end or b.close <= 0:
            continue
        if begins.second or begins.microsecond or begins.minute % BAR_MIN:
            continue
        if last is None or begins > last[0]:
            last = (begins, float(b.close))
    return None if last is None else Quote("priced", last[1], None, last[0] + BAR)


def quotes_for(
    premarket: Premarket, symbols: Sequence[str], closes: Mapping[str, float]
) -> tuple[list[Quote], str | None]:
    """One Quote per symbol, in order, from one call to `premarket`, and the call's error; never raises.

    Each answered Quote's previous close is the symbol's close in `closes` (the previous session's, from the
    caller's daily bars), so its move is measured from it; a symbol missing from `closes` keeps its price and
    has no move. A symbol the fetcher left out, or answered with anything but a Quote, is FAILED; a fetcher that
    raises fails every symbol and its error (type and message, cut to 200 characters) is returned.
    """
    try:
        got = premarket(list(symbols))
        return [
            replace(q, prev_close=closes.get(s)) if isinstance(q := got.get(s), Quote) and q.status != "failed"
            else FAILED
            for s in symbols
        ], None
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
        return Quote("no_trades")
    return Quote("priced", last[1], None, last[0] + BAR)
