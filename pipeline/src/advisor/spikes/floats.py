"""Spike watch float readings: each candidate's float (tradable shares) from Yahoo, with a saved-reading fallback.

The float is Yahoo's `floatShares` only; `sharesOutstanding` is kept but never stands in for it. A saved reading
counts when it was read in the last SAVED_DAYS days and the stock's latest split (any ratio) came before it was read.
Yahoo is no longer asked once it refuses REFUSALS stocks in a row (an exception, a malformed answer, or neither
`floatShares` nor `sharesOutstanding`: a rate-limited Yahoo answers `.info` with a nearly empty dict rather than
raising), or once the pass has spent its time budget (per pass; FLOAT_BUDGET seconds unless the caller gives another).
After a stop on refusals the real pass asks Yahoo's quoteSummary once more for the last refused stock and logs Yahoo's
own answer (the HTTP status and the start of the body), which yfinance hides. A `floatShares` of 0 or less is no float.
YahooSummary reads the same answer on a session of its own, its crumb fetched once (see the class).

Sources: `yahoo`, `saved`, `none` (answered without a float) and `unknown`. Coverage is (yahoo + saved) over the
stocks with heat; under PARTIAL_BELOW the day is `float_partial`. Display only: nothing here places an order.
"""

import json
import logging
import math
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from typing import Any

from advisor.collectors.yfinance_bars import to_yahoo
from advisor.models import ET

SAVED_DAYS = 30
REFUSALS = 10
FLOAT_BUDGET = 120.0  # default seconds for a whole float pass; the stocks not reached by then are not asked
PARTIAL_BELOW = 0.80
REASON_CHARS = 200  # a logged refusal note (symbol and reason) is cut to this many characters
PROBE_CHARS = 300  # Yahoo's own answer, logged after a stop on refusals, is cut to this many characters
QUOTE_SUMMARY_URL = "https://query2.finance.yahoo.com/v10/finance/quoteSummary"  # the read behind yfinance's `.info`
COOKIE_URL = "https://fc.yahoo.com"  # sets Yahoo's cookie (the page itself answers 404), as yfinance's does
CRUMB_URL = "https://query1.finance.yahoo.com/v1/test/getcrumb"
SUMMARY_MODULES = "defaultKeyStatistics,summaryDetail"  # floatShares, sharesOutstanding, shortPercentOfFloat; marketCap

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class FloatReading:
    float_shares: float | None
    shares_out: float | None
    market_cap: float | None
    short_pct: float | None
    read_on: date


FloatLookup = Callable[[Sequence[str]], dict[str, FloatReading]]
Get = Callable[[str, Mapping[str, str]], Any]  # (url, params) -> an answer carrying `status_code` and `text`


@dataclass(frozen=True)
class FloatPass:
    """One float pass: the answered symbols, how many symbols (from the front of the list) were asked, and why it
    stopped early (`refusals` or `budget`), or None when it ran to the end."""

    found: dict[str, FloatReading]
    asked: int
    stopped: str | None


def _number(value: Any) -> float | None:
    """A finite float, or None for a missing value or one that is not a number (Yahoo sometimes sends 'Infinity')."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _float_of(value: Any) -> float | None:
    """A float share count: a positive number, else None (a float of 0 or less is no float)."""
    number = _number(value)
    return number if number is not None and number > 0 else None


def _cleaned(reading: FloatReading) -> FloatReading:
    """The reading with a float of 0 or less as no float."""
    if reading.float_shares is None or reading.float_shares > 0:
        return reading
    return replace(reading, float_shares=None)


def answered(reading: FloatReading | None) -> FloatReading | None:
    """A fresh reading with a float of 0 or less as no float; None when it is a refusal (neither a float nor shares
    out), so it counts as not answered."""
    if reading is None:
        return None
    reading = _cleaned(reading)
    return reading if reading.float_shares is not None or reading.shares_out is not None else None


def _yahoo_info(symbol: str) -> Mapping[str, Any]:
    import yfinance as yf  # imported lazily: slow import, and tests inject a fake

    logging.getLogger("yfinance").setLevel(logging.CRITICAL)  # it logs an ERROR line per 404
    return yf.Ticker(to_yahoo(symbol)).info


def _yahoo_probe(symbol: str, get: Callable[[str, dict[str, str]], Any] | None = None) -> str:
    """Yahoo's own answer to one quoteSummary read for `symbol` (the read behind yfinance's `.info`, whose HTTP errors
    yfinance hides): the HTTP status and the body, its whitespace collapsed. `get` (url, params) answers with an
    object carrying `status_code` and `text`; by default yfinance's own session, with its cookie and crumb."""
    yahoo = to_yahoo(symbol)
    if get is None:
        # imported lazily (a slow import); yfinance's one shared session, as `.info` uses it
        from yfinance.data import YfData

        def get(url: str, params: dict[str, str]) -> Any:
            return YfData().get(url, params=params)

    params = {"modules": "defaultKeyStatistics", "formatted": "false", "symbol": yahoo}
    return _said(get(f"{QUOTE_SUMMARY_URL}/{yahoo}", params))


def _said(response: Any) -> str:
    """An HTTP answer on one line: its status and its body, the whitespace collapsed."""
    return f"HTTP {response.status_code} {' '.join(str(response.text).split())}".strip()


def _own_session() -> Get:
    # imported lazily (tests inject a fake); the kind of session yfinance makes
    from curl_cffi import requests as curl

    session = curl.Session(impersonate="chrome")

    def get(url: str, params: Mapping[str, str]) -> Any:
        return session.get(url, params=dict(params), timeout=30, allow_redirects=True)

    return get


class YahooSummary:
    """Yahoo's quoteSummary reads (the read behind yfinance's `.info`) on a session of their own, with one cookie and
    crumb fetched by `open`. yfinance's one shared session drops its crumb after any HTTP error, so each unknown
    symbol in a bar download makes it fetch new ones until Yahoo throttles the crumb (HTTP 429) and every `.info`
    comes back nearly empty; a crumb fetched here before the bar download is never dropped."""

    def __init__(self, get: Get, crumb: str) -> None:
        self._get = get
        self._crumb = crumb

    @classmethod
    def open(cls, get: Get | None = None) -> "YahooSummary":
        """A reader holding its cookie and crumb; RuntimeError naming Yahoo's answer when no crumb comes."""
        get = get if get is not None else _own_session()
        get(COOKIE_URL, {})
        response = get(CRUMB_URL, {})
        crumb = str(response.text).strip()
        if response.status_code != 200 or not crumb or "<" in crumb or any(c.isspace() for c in crumb):
            raise RuntimeError(f"no crumb: {_said(response)}"[:PROBE_CHARS])
        return cls(get, crumb)

    def _read(self, symbol: str) -> Any:
        yahoo = to_yahoo(symbol)
        params = {"modules": SUMMARY_MODULES, "formatted": "false", "symbol": yahoo, "crumb": self._crumb}
        return self._get(f"{QUOTE_SUMMARY_URL}/{yahoo}", params)

    def info(self, symbol: str) -> dict[str, Any]:
        """The modules' fields for `symbol` in one mapping, as `.info` has them ({"raw": n} as n, {} as None); {} when
        Yahoo has no result. An HTTP error raises RuntimeError naming Yahoo's answer, cut to PROBE_CHARS."""
        response = self._read(symbol)
        if response.status_code != 200:
            raise RuntimeError(_said(response)[:PROBE_CHARS])
        results = (json.loads(response.text).get("quoteSummary") or {}).get("result") or []
        info: dict[str, Any] = {}
        for module in results[0].values() if results else []:
            if isinstance(module, Mapping):
                info.update({k: v.get("raw") if isinstance(v, Mapping) else v for k, v in module.items()})
        return info

    def probe(self, symbol: str) -> str:
        """Yahoo's own answer to one read for `symbol`: the HTTP status and the body."""
        return _said(self._read(symbol))


def _yahoo_said(probe: Callable[[str], str], symbol: str) -> str:
    """The note logged after a stop on refusals: Yahoo's own answer for `symbol`, or why it could not be read; each cut
    to PROBE_CHARS."""
    try:
        return f"; Yahoo's answer for {symbol}: {probe(symbol)[:PROBE_CHARS]}"
    except Exception as exc:  # noqa: BLE001 - a diagnostic: it must never stop the pass
        return f"; Yahoo's answer for {symbol} could not be read: {f'{type(exc).__name__}: {exc}'[:PROBE_CHARS]}"


def _today_et() -> date:
    return datetime.now(ET).date()


def _without_a_float(answer: Any) -> str:
    """Why an answer that did not raise counts as a refusal, naming its keys (the note is cut to REASON_CHARS)."""
    if not isinstance(answer, Mapping):
        return f"an answer that is not a mapping ({type(answer).__name__})"
    keys = sorted(str(k) for k in answer)
    named = f": {', '.join(keys)}" if keys else ""
    plural = "" if len(keys) == 1 else "s"
    return f"an answer with no usable floatShares or sharesOutstanding ({len(keys)} key{plural}{named})"


def _note(symbol: str, reason: str) -> str:
    return f"{symbol}: {reason}"[:REASON_CHARS]


def yahoo_float_pass(
    info: Callable[[str], Mapping[str, Any]] | None = None,
    today: Callable[[], date] | None = None,
    pause: float = 0.15,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
    budget: float = FLOAT_BUDGET,
    probe: Callable[[str], str] | None = None,
) -> Callable[[Sequence[str]], FloatPass]:
    """A pass that reads each symbol's float from Yahoo and says how far it got. It pauses `pause` seconds between
    reads and stops asking after REFUSALS refusals in a row (`stopped` is `refusals`) or once `budget` seconds are
    spent (`stopped` is `budget`; the budget is per pass and defaults to FLOAT_BUDGET), logging one warning; the
    stocks not asked are left out of `found`, which holds answered symbols only. A stop on refusals names why the
    first and the last of the run of refusals were refused; a pass that refused some stocks without stopping logs how
    many and why the first was refused. After a stop on refusals `probe` is asked for Yahoo's own answer for the last
    refused stock, added to the warning (by default `_yahoo_probe` when reading the real Yahoo, none with `info`)."""
    read = info if info is not None else _yahoo_info
    look = probe if probe is not None else (_yahoo_probe if info is None else None)
    day = today if today is not None else _today_et

    def run(symbols: Sequence[str]) -> FloatPass:
        started = clock()
        read_on = day()
        found: dict[str, FloatReading] = {}
        refused = 0
        refusals: list[str] = []  # one note per refusal: the symbol and why
        asked = 0
        stopped: str | None = None
        for i, symbol in enumerate(symbols):
            if clock() - started > budget:
                log.warning(
                    "spike floats: the %.0f s time budget is spent; stopped after %d of %d",
                    budget,
                    i,
                    len(symbols),
                )
                stopped = "budget"
                break
            if i:
                sleep(pause)
            asked += 1
            answer: Any = None
            reason: str | None = None
            try:
                answer = read(symbol) or {}
                if not isinstance(answer, Mapping):
                    raise TypeError  # a malformed answer: named below
                float_shares = _float_of(answer.get("floatShares"))
                shares_out = _number(answer.get("sharesOutstanding"))
                market_cap = _number(answer.get("marketCap"))
                short_pct = _number(answer.get("shortPercentOfFloat"))
            except Exception as exc:  # noqa: BLE001 - any failure of one read (or a malformed answer) is a refusal
                float_shares = shares_out = market_cap = short_pct = None
                if answer is None:  # the read itself failed
                    reason = f"{type(exc).__name__}: {exc}"
            if float_shares is None and shares_out is None:
                refused += 1
                refusals.append(_note(symbol, reason if reason is not None else _without_a_float(answer)))
                if refused >= REFUSALS:
                    log.warning(
                        "spike floats: Yahoo refused %d stocks in a row; stopped after %d of %d; first %s; last %s%s",
                        refused,
                        i + 1,
                        len(symbols),
                        refusals[-refused],
                        refusals[-1],
                        _yahoo_said(look, symbol) if look is not None else "",
                    )
                    return FloatPass(found=found, asked=asked, stopped="refusals")
                continue
            refused = 0
            found[symbol] = FloatReading(
                float_shares=float_shares,
                shares_out=shares_out,
                market_cap=market_cap,
                short_pct=short_pct,
                read_on=read_on,
            )
        if refusals:
            log.warning("spike floats: Yahoo refused %d of %d stocks; first %s", len(refusals), asked, refusals[0])
        return FloatPass(found=found, asked=asked, stopped=stopped)

    return run


def yahoo_floats(
    info: Callable[[str], Mapping[str, Any]] | None = None,
    today: Callable[[], date] | None = None,
    pause: float = 0.15,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> FloatLookup:
    """A lookup that reads each symbol's float from Yahoo, answered symbols only: the `found` of a `yahoo_float_pass`
    with the same arguments and its default budget (FLOAT_BUDGET seconds per pass). The stocks not asked are left
    out of the answer."""
    run = yahoo_float_pass(info=info, today=today, pause=pause, sleep=sleep, clock=clock)

    def lookup(symbols: Sequence[str]) -> dict[str, FloatReading]:
        return run(symbols).found

    return lookup


def resolve(
    symbol: str,
    fresh: Mapping[str, FloatReading],
    saved: Mapping[str, FloatReading],
    last_split: date | None,
    today: date,
) -> tuple[FloatReading | None, str]:
    """The reading to use for `symbol` and its source: Yahoo's fresh one, else a usable saved one, else none. A float
    of 0 or less is no float, and a fresh reading with neither a float nor shares out is a refusal."""
    reading = answered(fresh.get(symbol))
    if reading is not None:
        return reading, "yahoo" if reading.float_shares is not None else "none"
    reading = saved.get(symbol)
    reading = _cleaned(reading) if reading is not None else None
    if (
        reading is not None
        and reading.read_on >= today - timedelta(days=SAVED_DAYS)
        and (last_split is None or last_split < reading.read_on)
    ):
        return reading, "saved" if reading.float_shares is not None else "none"
    return None, "unknown"


def coverage(sources: Sequence[str]) -> float:
    """The share of stocks whose float is known (from Yahoo or a saved reading); 1.0 when there are none."""
    if not sources:
        return 1.0
    return sum(1 for s in sources if s in ("yahoo", "saved")) / len(sources)


def reading_of(row: Mapping[str, Any]) -> FloatReading:
    """A FloatReading from a `spike_floats` row (numeric columns may arrive as Decimal)."""
    return FloatReading(
        float_shares=_float_of(row.get("float_shares")),
        shares_out=_number(row.get("shares_out")),
        market_cap=_number(row.get("market_cap")),
        short_pct=_number(row.get("short_pct")),
        read_on=row["read_on"],
    )
