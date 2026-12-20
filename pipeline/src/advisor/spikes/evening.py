"""The evening job: read the floats of the stocks with heat on J and save them for the next morning, then settle the
day's +5% Chance and Spike watch lists.

J is the latest US session closed at least SETTLED_AFTER ago, so its daily bar is final. The job reads the active
US stocks in `symbols` and their daily bars (the bars collector itself, outside any run, so no source-health rows;
bars dated after J are cut), picks the stocks with heat on J as the morning's first pass does, and asks Yahoo for
their floats with an EVENING_BUDGET-second budget, on a session of its own whose cookie and crumb are fetched before
the bar download (yfinance's shared one fetches a new crumb after each unknown symbol there, until Yahoo throttles
the crumb and every read fails); with no crumb of its own it reads through yfinance's `.info` and names why under
`crumb_error`. After an early stop it waits RETRY_WAIT seconds and asks once
more for the stocks with no answer, the ones never asked first (so a run of refusals cannot shut them out); never a
third time. The answers are saved to `spike_floats` by the morning's rule (a fresh answer without a float never
replaces a saved float), in one transaction after all reading, before any failing exit.

With fewer than MIN_PRICED of the universe priced for J (a throttled fetch) no floats are read. Either way it then
settles the +5% Chance picks and the Spike watch rows and days dated J or earlier by the morning run's own rules
(`settle_lists`, which asks again for the bars of the listed stocks the universe fetch missed), so a list's results
are in the evening of its day, not the next morning; whatever it leaves open the next morning's run settles as
before. A settle that raises is named under `settle_error`. It writes no new list and no `runs` rows.

Run as `python -m advisor.spikes.evening` with DATABASE_URL set. It prints one JSON summary line and exits 1 when
`symbols` has no active US stock (nothing is read or settled), when fewer than MIN_PRICED of the universe was priced
for J, when the settle raised, or when fewer than MIN_FLOATS_ANSWERED of the stocks with heat got an answer. Display
only: nothing here places an order or sends an alert.

Spec: docs/superpowers/specs/2026-12-07-spike-evening-floats-design.md (the floats); the evening settle was asked
for by the owner on 2026-12-20, after Friday's lists waited for Monday morning's run.
"""

import json
import logging
import os
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta

import psycopg

from advisor.collectors.base import PartialFetch
from advisor.collectors.yfinance_bars import YFinanceBars
from advisor.models import ET, DailyBar, Market
from advisor.plus5.live import _upto, settle_picks
from advisor.prices import group_bars
from advisor.run import runner_splits
from advisor.runners.live import Splits
from advisor.runners.rule import Series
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
from advisor.spikes.live import MIN_PRICED, float_saves, hot_stocks, settling
from advisor.store import repo
from advisor.store.db import connect
from advisor.training.prices import training_download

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


def _bars(fetch: BarFetch, symbols: Sequence[str], now_utc: datetime) -> tuple[list[DailyBar], str | None]:
    """The bars `fetch` answers for `symbols`: those of a PartialFetch too; none and the error, from any other raise."""
    try:
        return list(fetch(symbols, now_utc)), None
    except PartialFetch as exc:
        return list(exc.records), None
    except Exception as exc:  # noqa: BLE001 - named by the caller
        return [], f"{type(exc).__name__}: {exc}"[:REASON_CHARS]


def settle_lists(
    conn: psycopg.Connection,
    series: Mapping[str, Series],
    universe: Sequence[str],
    j_day: date,
    splits: Splits | None,
    fetch: BarFetch,
    now_utc: datetime,
) -> dict:
    """Settle the +5% Chance picks (plus5.live.settle_picks) and the Spike watch rows and days (spikes.live.settling)
    dated `j_day` or earlier from `series`, as the morning run does, and return each list's counts.

    The stocks of those open rows whose bars in `series` are missing or stop before J (a throttled universe fetch)
    are asked of `fetch` once more, together (how many under `refetched`; a raise is named under `refetch_error`), and
    graded from that answer; a stock still without its day's bar waits for a later run. The Spike days' whole-market
    counts are over `universe`, so after a thin universe fetch they wait (`settling`'s MIN_PRICED rule). All reading,
    the refetch and the one split fetch come first; the writes go in one transaction."""
    due = {row["symbol"] for row in repo.unsettled_plus5_picks(conn) if row["day"] <= j_day}
    due |= {row["symbol"] for row in repo.open_spike_rows(conn, j_day)}
    missing = sorted(s for s in due if s not in series or series[s].days[-1] < j_day)
    out: dict = {}
    if missing:
        records, error = _bars(fetch, missing, now_utc)
        if error is not None:
            out["refetch_error"] = error
        series = {**series, **_upto(group_bars(records), j_day)}
    picks, plus5 = settle_picks(conn, series, j_day)
    spikes = settling(conn, series, universe, j_day, splits)
    with conn.transaction():
        for row_id, fields in picks:
            repo.update_plus5_pick(conn, row_id, **fields)
        for row_id, fields in spikes.rows:
            repo.update_spike_row(conn, row_id, **fields)
        for day, count in spikes.days:
            repo.settle_spike_day(conn, day, **count)
    return {"plus5": plus5, "spikes": spikes.counts, "refetched": len(missing), **out}


def _floats(
    conn: psycopg.Connection,
    series: Mapping[str, Series],
    universe: Sequence[str],
    j_day: date,
    read: FloatPassLookup,
    sleep: Callable[[float], None],
) -> dict:
    """Read and save the floats of the stocks with heat on J; returns the summary's float fields (with `failed`
    when fewer than MIN_FLOATS_ANSWERED of them answered)."""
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
    got: dict = {"heat": len(hot), "asked": len(asked), "with_float": with_float,
                 "without_float": len(answers) - with_float, "refused": len(asked) - len(answers),
                 "not_asked": len(hot) - len(asked), "retried": retried, "saved": len(rows)}
    if len(answers) < MIN_FLOATS_ANSWERED * len(hot):
        got["failed"] = f"only {len(answers)} of {len(hot)} stocks with heat answered"
    return got


def evening_floats(
    conn: psycopg.Connection,
    now_utc: datetime,
    *,
    fetch_bars: BarFetch | None = None,
    lookup: FloatPassLookup | None = None,
    splits: Splits | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> dict:
    """Read and save the floats of the stocks with heat on J (from a full universe fetch only), then settle the day's
    lists; returns the summary (see the module docstring). `splits` checks the settle's stocks for splits (None: on
    `split_days` alone).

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
    records, bars_error = _bars(fetch, universe, now_utc)
    series = _upto(group_bars(records), j_day)
    priced = sum(1 for symbol in universe if symbol in series and series[symbol].days[-1] == j_day)
    summary["priced"] = priced
    if priced < MIN_PRICED * len(universe):  # no floats from a thin fetch; the lists still settle
        if bars_error is not None:
            summary["bars_error"] = bars_error
        failed = f"only {priced} of {len(universe)} stocks priced for {j_day.isoformat()}"
    else:
        floats = _floats(conn, series, universe, j_day, read, sleep)
        failed = floats.pop("failed", None)
        summary.update(floats)
    try:  # after the floats are saved: the morning's lists need those, and the split check has no time limit
        summary["settled"] = settle_lists(conn, series, universe, j_day, splits, fetch, now_utc)
    except Exception as exc:  # noqa: BLE001 - display only: the next morning's run settles them as before
        summary["settle_error"] = f"{type(exc).__name__}: {exc}"[:REASON_CHARS]
    if failed is not None:
        summary["failed"] = failed
    return summary


def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)  # it logs an ERROR line per 404
    now = datetime.now(UTC)
    splits = runner_splits(training_download, now.astimezone(ET).date())  # Yahoo's split events, as the morning's
    with connect(os.environ["DATABASE_URL"]) as conn:
        summary = evening_floats(conn, now, splits=splits)
    print(json.dumps(summary))
    return 1 if "failed" in summary or "settle_error" in summary else 0


if __name__ == "__main__":
    sys.exit(main())
