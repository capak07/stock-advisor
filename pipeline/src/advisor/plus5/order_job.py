"""The 9:25 order of the +5% Chance list: the day's 30 stored stocks re-ranked once, minutes before the open.

`python -m advisor.plus5.order_job` starts from 9:10 AM New York time on a US session day (pg_cron dispatches the
workflow at 9:12 and, as a backup, 9:20) and waits for 9:25:05, when Yahoo's last five-minute bar is whole. It then
reads Alpaca's bars from noon of the session before to 9:10 (its free plan answers 15 minutes late) and Yahoo's closes
from 9:10 to 9:25, scores the stocks with the newest stored model (`advisor.plus5.order`) and stores each one's place,
score, price, move and time, with its two likely highs (`load_highs`) when that model has them. The morning run's own
order (`rank`) and likely high are never changed: the page falls back to them on a day without these.

A day is ordered once and only before 9:30. Nothing is written when Alpaca does not answer by 9:29, when it has the last
session's bars for under MIN_ANSWERED of the stocks, when no stock has a pre-market price, or when the morning run
stored no daily inputs; Yahoo missing leaves the prices at 9:10 and is named. Likely highs that fail are left empty and
named; the order never waits for them. Prints one JSON summary; exits 1 only when a due morning got no order because
something failed.
Display only: nothing here places an order.

Specs: docs/superpowers/specs/2026-12-29-plus5-925-order-design.md, 2026-12-31-chance-925-high-design.md
"""

import argparse
import json
import logging
import math
import os
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any

import numpy as np
import psycopg

from advisor.collectors.yfinance_bars import to_yahoo
from advisor.daytrade.bars import OPEN, SPARK_MAX, YahooClient, YahooError
from advisor.daytrade.rule import session_for
from advisor.flags.alpaca import SipBar, SipFetch, error_line, from_env
from advisor.models import ET, Market
from advisor.plus5.order import (
    BAR,
    BARS_FROM,
    DOLLAR_CUT,
    INPUTS,
    PRICE_CUT,
    load,
    load_highs,
    morning_inputs,
    ranked,
)
from advisor.plus5.order_inputs import DAILY
from advisor.premarket import QUERY, _answers
from advisor.schedule import previous_sessions
from advisor.store import repo
from advisor.store.db import connect

log = logging.getLogger(__name__)

WINDOW_FROM = dtime(9, 10)  # a start before this, or from the open on, has nothing to do
READY = dtime(9, 25, 5)
GIVE_UP = dtime(9, 29)  # no new try from here on
RETRY_S = 15.0
MIN_ANSWERED = 0.8  # of the list's stocks must have the last session's bars
MISSING = "tables or columns missing: apply migration 0046"

Clock = Callable[[], datetime]
Sleep = Callable[[float], None]
Closes = list[tuple[datetime, float]]
Tail = Callable[[Sequence[str], date, datetime], tuple[Mapping[str, Closes], str | None]]


def _at(day: date, at: dtime) -> datetime:
    return datetime.combine(day, at, tzinfo=ET)


def wait_for_start(clock: Clock, sleep: Sleep) -> str | None:
    """Sleep until 9:25:05 AM New York time; why there is nothing to wait for on another time or day."""
    now = clock().astimezone(ET)
    if session_for(now.date(), Market.US) is None:
        return "no US session today: nothing is due"
    if not WINDOW_FROM <= now.time() < OPEN:
        return f"{now:%H:%M} New York time: nothing is due outside 9:10 to 9:30"
    wait = (_at(now.date(), READY) - now).total_seconds()
    if wait > 0:
        sleep(wait)
    return None


def yahoo_tail(
    client: YahooClient, symbols: Sequence[str], day: date, now: datetime,
) -> tuple[dict[str, Closes], str | None]:
    """Each stock's (start, close) pairs of Yahoo's whole five-minute bars from 9:10 to 9:25 on `day`, and the error
    that left some or all of them out; never raises. A stock without such a bar is left out."""
    asked = {to_yahoo(s): s for s in symbols}
    names, got, error = list(asked), {}, None
    for k in range(0, len(names), SPARK_MAX):
        if k:
            client.wait()
        try:
            answers = _answers(client.spark_text(f"symbols={','.join(names[k:k + SPARK_MAX])}&{QUERY}"))
            for name, answer in answers.items():
                if name in asked and (closes := _tail_closes(answer, day, now)):
                    got[asked[name]] = closes
        except YahooError as exc:
            error = str(exc)
        except Exception as exc:  # noqa: BLE001 - an answer not foreseen: Alpaca's prices stand
            error = f"{type(exc).__name__}: {exc}"[:200]
    return got, error or (None if got else "Yahoo sent no price after 9:10")


def _tail_closes(answer: Mapping[str, Any], day: date, now: datetime) -> Closes:
    stamps = answer.get("timestamp") or []
    closes = ((answer.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    if len(closes) != len(stamps):
        return []  # closes not lined up with their times: no price to trust
    first, last = _at(day, DOLLAR_CUT), min(_at(day, PRICE_CUT), now)
    points = [(datetime.fromtimestamp(stamp, ET), close) for stamp, close in zip(stamps, closes, strict=True)]
    return [(start, float(close)) for start, close in points
            if close and first <= start and start + BAR <= last and not (start - first) % BAR]


def _patient(clock: Clock, sleep: Sleep, until: datetime, attempt: Callable[[], Any]) -> Any:
    """`attempt()` until it gives something, RETRY_S apart; None when it has not by `until`."""
    while (got := attempt()) is None:
        if clock() + timedelta(seconds=RETRY_S) >= until:
            return None
        sleep(RETRY_S)
    return got


def _values(row: Mapping[str, Any], morning: Mapping[str, float]) -> list[float]:
    """INPUTS, in order: NaN where the stored daily input is missing."""
    known = {"chance": row["chance"], **{name: row["order_inputs"][name] for name in DAILY}, **morning}
    return [math.nan if known[name] is None else float(known[name]) for name in INPUTS]


def _day_dollars(row: Mapping[str, Any]) -> float:
    """What the stock traded in the session before, from its stored daily input."""
    logged = row["order_inputs"]["log_dollar_vol"]
    return math.nan if logged is None else math.exp(logged)


def _likely_highs(text: str | None, x: np.ndarray) -> tuple[np.ndarray | None, str | None]:
    """The two likely highs of each row of `x`, or None and the error; None alone for a model stored without them."""
    if text is None:
        return None, None
    try:
        highs = np.asarray(load_highs(text)(x), dtype=float)
        if highs.shape != (len(x), 2) or not np.isfinite(highs).all():
            raise ValueError(f"likely highs of shape {highs.shape}, or not finite")
        return highs, None
    except Exception as exc:  # noqa: BLE001 - the order is stored without them
        log.warning("no likely highs at 9:25", exc_info=True)
        return None, f"{type(exc).__name__}: {exc}"[:200]


def run_job(conn: psycopg.Connection, *, clock: Clock, sleep: Sleep, sip: SipFetch, tail: Tail) -> dict:
    """Order today's list and store it (see the module docstring); the summary: `ordered`, `answered`, `yahoo` (stocks
    with a price after 9:10), `splits`, `highs` (stocks given their likely highs), `yahoo_error` and `highs_error`, or
    why not under `skipped` (nothing to do) or `failed`."""
    day = clock().astimezone(ET).date()
    summary: dict = {"day": day.isoformat()}
    model = repo.latest_plus5_order_model(conn)
    if model is None:
        return summary | {"skipped": "no 9:25 order trained yet"}
    if model["settings"].get("inputs") != INPUTS:
        return summary | {"failed": "the stored 9:25 order reads other inputs than this code"}

    until = _at(day, GIVE_UP)
    rows = _patient(clock, sleep, until, lambda: repo.plus5_picks_on(conn, day) or None)
    if rows is None:
        return summary | {"failed": "no list stored yet"}
    if any(row["order_rank"] is not None for row in rows):
        return summary | {"skipped": "the list has its 9:25 order"}
    bare = sum(1 for row in rows if not row["order_inputs"] or any(name not in row["order_inputs"] for name in DAILY))
    if bare:
        return summary | {"failed": f"the morning run stored no daily inputs for {bare} of {len(rows)} stocks"}

    prev = session_for(previous_sessions(day - timedelta(days=1), 1)[0], Market.US)
    symbols = [row["symbol"] for row in rows]
    errors: list[str] = []

    def ask() -> Mapping[str, list[SipBar]] | None:
        try:
            return sip(symbols, _at(prev.day, BARS_FROM), _at(day, DOLLAR_CUT) - BAR)
        except Exception as exc:  # noqa: BLE001 - tried again until GIVE_UP; the request itself holds the keys
            errors.append(error_line(exc))
            return None

    bars = _patient(clock, sleep, until, ask)
    if bars is None:
        return summary | {"failed": f"Alpaca did not answer: {errors[-1]}"}
    closes, yahoo_error = tail(symbols, day, clock())

    read = [morning_inputs(prev, day, bars.get(row["symbol"], ()), closes.get(row["symbol"], ()), _day_dollars(row))
            for row in rows]
    answered = sum(m.answered for m in read)
    if answered < MIN_ANSWERED * len(rows):
        return summary | {"failed": f"Alpaca has {prev.day:%A}'s bars for only {answered} of {len(rows)} stocks"}
    if all(m.price is None for m in read):
        return summary | {"failed": "no stock has a pre-market price"}
    x = np.array([_values(row, m.values) for row, m in zip(rows, read, strict=True)])
    scores = load(model["model"])(x)
    order = ranked([row["model_rank"] for row in rows], scores, [m.split for m in read])
    highs, highs_error = _likely_highs(model.get("high_model"), x)

    def placed(place: int, k: int) -> dict:
        m, base = read[k], rows[k]["prev_close"]
        known = m.price is not None and base and not m.split
        mid, tenth = (None, None) if highs is None or m.split else map(float, highs[k])
        return {"id": rows[k]["id"], "order_rank": place, "order_score": float(scores[k]), "order_price": m.price,
                "order_move": m.price / float(base) - 1 if known else None, "order_at": m.at,
                "order_high_mid_pct": mid, "order_high_tenth_pct": tenth}

    if clock() >= _at(day, OPEN):
        return summary | {"failed": "the market had opened"}
    stored = repo.set_plus5_order(conn, day, [placed(place, k) for place, k in enumerate(order, start=1)])
    if not stored:  # another start stored it first: that order stands
        return summary | {"skipped": "the list has its 9:25 order"}
    splits = sum(m.split for m in read)
    summary.update(ordered=stored, answered=answered, yahoo=sum(1 for s in symbols if closes.get(s)), splits=splits,
                   highs=0 if highs is None else stored - splits)
    errors = {"yahoo_error": yahoo_error, "highs_error": highs_error}
    return summary | {name: error for name, error in errors.items() if error}


def _clock_from(start: str | None) -> Clock:
    """The real clock, or one that starts at `start` (ISO, New York time when it names no offset)."""
    if start is None:
        return lambda: datetime.now(UTC)
    at = datetime.fromisoformat(start)
    ahead = (at if at.tzinfo else at.replace(tzinfo=ET)) - datetime.now(UTC)
    return lambda: datetime.now(UTC) + ahead


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Order today's +5% list at 9:25 AM New York time.")
    parser.add_argument("--now", help="pretend the job starts at this ISO time")
    clock = _clock_from(parser.parse_args(argv).now)
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    why = wait_for_start(clock, time.sleep)
    sip = from_env()
    if why is not None:
        summary = {"skipped": why}
    elif sip is None:
        summary = {"failed": "no Alpaca keys"}
    else:
        client = YahooClient()
        try:
            with connect(os.environ["DATABASE_URL"]) as conn:
                summary = run_job(conn, clock=clock, sleep=time.sleep, sip=sip,
                                  tail=lambda symbols, day, now: yahoo_tail(client, symbols, day, now))
        except (psycopg.errors.UndefinedTable, psycopg.errors.UndefinedColumn):
            summary = {"skipped": MISSING}  # a migration not applied yet: not a failure
    print(json.dumps(summary))
    return 1 if "failed" in summary else 0


if __name__ == "__main__":
    sys.exit(main())
