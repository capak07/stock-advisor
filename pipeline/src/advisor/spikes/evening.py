"""The Spike watch evening job: read the floats of the stocks with heat on J and save them for the next morning.

J is the latest US session closed at least SETTLED_AFTER ago, so its daily bar is final. The job reads the active
US stocks in `symbols` and their daily bars (the bars collector itself, outside any run, so no source-health rows;
bars dated after J are cut), picks the stocks with heat on J as the morning's first pass does, and asks Yahoo for
their floats with an EVENING_BUDGET-second budget, on a session of its own whose cookie and crumb are fetched before
the bar download (yfinance's shared one fetches a new crumb after each unknown symbol there, until Yahoo throttles
the crumb and every read fails); with no crumb of its own it reads through yfinance's `.info` and names why under
`crumb_error`. After an early stop it waits RETRY_WAIT seconds and asks once
more for the stocks with no answer, the ones never asked first (so a run of refusals cannot shut them out); never a
third time. The answers are saved to `spike_floats` by the morning's rule (a fresh answer without a float never
replaces a saved float), in one transaction after all reading, before any failing exit. It writes nothing else:
no `spike_watch`, `spike_days` or `runs` rows.

Run as `python -m advisor.spikes.evening` with DATABASE_URL set. It prints one JSON summary line and exits 1 when
`symbols` has no active US stock, when fewer than MIN_PRICED of the universe was priced for J (nothing is read for
either), or when fewer than MIN_FLOATS_ANSWERED of the stocks with heat got an answer. Display only: nothing here
places an order or sends an alert.

Spec: docs/superpowers/specs/2026-12-07-spike-evening-floats-design.md
"""

import json
import logging
import os
import sys
import time
from collections.abc import Callable, Sequence
from datetime import UTC, date, datetime, timedelta

import psycopg

from advisor.collectors.base import PartialFetch
from advisor.collectors.yfinance_bars import YFinanceBars
from advisor.models import ET, DailyBar, Market
from advisor.plus5.live import _upto
from advisor.prices import group_bars
from advisor.schedule import market_close_et, previous_sessions
from advisor.spikes.floats import (
    REASON_CHARS,
    FloatPass,
    FloatReading,
    YahooSummary,
    answered,
    reading_of,
    yahoo_float_pass,
)
from advisor.spikes.live import MIN_PRICED, float_saves, hot_stocks
from advisor.store import repo
from advisor.store.db import connect

EVENING_BUDGET = 600.0  # seconds for one float pass (the morning keeps 120)
RETRY_WAIT = 300.0  # seconds to wait after an early stop before asking the unanswered once more
SETTLED_AFTER = timedelta(minutes=30)  # how long after a session's close its daily bar counts as final
MIN_FLOATS_ANSWERED = 0.5  # the share of the stocks with heat answered below which the job fails

BarFetch = Callable[[Sequence[str], datetime], Sequence[DailyBar]]
FloatPassLookup = Callable[[Sequence[str]], FloatPass]


def evening_j(now_utc: datetime) -> date:
    """The latest US session on or before the New York date whose close plus SETTLED_AFTER is at or before
    `now_utc`. Only the latest session can still be too fresh: the one before it closed on an earlier date."""
    earlier, latest = previous_sessions(now_utc.astimezone(ET).date(), 2)
    close = market_close_et(latest)
    settled = close is not None and datetime.combine(latest, close, tzinfo=ET) + SETTLED_AFTER <= now_utc
    return latest if settled else earlier


def evening_floats(
    conn: psycopg.Connection,
    now_utc: datetime,
    *,
    fetch_bars: BarFetch | None = None,
    lookup: FloatPassLookup | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> dict:
    """Read and save the floats of the stocks with heat on J; returns the summary (see the module docstring).

    A bar fetch that raises PartialFetch is used for the bars it got; one that raises anything else is named under
    `bars_error` and counts as nothing priced.
    """
    j_day = evening_j(now_utc)
    universe = [listing.symbol for listing in repo.daytrade_listings(conn) if listing.market is Market.US]
    summary: dict = {"j_day": j_day.isoformat(), "universe": len(universe), "priced": 0}
    if not universe:
        summary["failed"] = "no active US stocks in symbols"
        return summary

    read = lookup
    if read is None:  # the crumb before the bar download, whose unknown symbols churn yfinance's shared one
        try:
            reader = YahooSummary.open()
            read = yahoo_float_pass(info=reader.info, probe=reader.probe, budget=EVENING_BUDGET)
        except Exception as exc:  # noqa: BLE001 - no crumb of its own: the pass reads through `.info`, as before
            summary["crumb_error"] = f"{type(exc).__name__}: {exc}"[:REASON_CHARS]
            read = yahoo_float_pass(budget=EVENING_BUDGET)

    fetch = fetch_bars if fetch_bars is not None else YFinanceBars().fetch
    bars_error: str | None = None
    try:
        records = list(fetch(universe, now_utc))
    except PartialFetch as exc:
        records = list(exc.records)
    except Exception as exc:  # noqa: BLE001 - a failed fetch is a job with nothing priced, named in the summary
        records, bars_error = [], f"{type(exc).__name__}: {exc}"[:REASON_CHARS]
    series = _upto(group_bars(records), j_day)
    priced = sum(1 for symbol in universe if symbol in series and series[symbol].days[-1] == j_day)
    summary["priced"] = priced
    if priced < MIN_PRICED * len(universe):
        if bars_error is not None:
            summary["bars_error"] = bars_error
        summary["failed"] = f"only {priced} of {len(universe)} stocks priced for {j_day.isoformat()}"
        return summary

    hot = list(hot_stocks(series, universe, j_day))
    found: dict[str, FloatReading] = {}
    asked: set[str] = set()
    retried = False
    if hot:
        first = read(hot)
        found.update(first.found)
        asked.update(hot[: first.asked])
        # the stocks never asked first, then pass 1's refusals: its refusals back to back could stop pass 2 at once
        missing = hot[first.asked :] + [s for s in hot[: first.asked] if answered(found.get(s)) is None]
        if first.stopped is not None and missing:  # once more, after a wait; never a third pass
            sleep(RETRY_WAIT)
            second = read(missing)
            found.update(second.found)
            asked.update(missing[: second.asked])
            retried = True

    answers = [r for r in (answered(found.get(symbol)) for symbol in hot) if r is not None]
    with_float = sum(1 for r in answers if r.float_shares is not None)
    saved = {symbol: reading_of(row) for symbol, row in repo.saved_floats(conn, list(found)).items()}
    rows = float_saves(found, saved)
    with conn.transaction():
        repo.save_floats(conn, rows)
    summary.update(heat=len(hot), asked=len(asked), with_float=with_float, without_float=len(answers) - with_float,
                   refused=len(asked) - len(answers), not_asked=len(hot) - len(asked), retried=retried,
                   saved=len(rows))
    if len(answers) < MIN_FLOATS_ANSWERED * len(hot):
        summary["failed"] = f"only {len(answers)} of {len(hot)} stocks with heat answered"
    return summary


def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)  # it logs an ERROR line per 404
    with connect(os.environ["DATABASE_URL"]) as conn:
        summary = evening_floats(conn, datetime.now(UTC))
    print(json.dumps(summary))
    return 1 if "failed" in summary else 0


if __name__ == "__main__":
    sys.exit(main())
