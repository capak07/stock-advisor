"""Every SQL statement the pipeline runs. Functions take an open autocommit connection."""

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from advisor.collectors.base import Collector, CollectorResult
from advisor.collectors.runner import SourceState
from advisor.daytrade.scan import Listing
from advisor.daytrade.track import Outcome as DayOutcome
from advisor.markets import MARKETS, TSX_SUFFIX, market_of
from advisor.model.crypto import EXCLUDED
from advisor.models import (
    ET,
    AcceptedConfig,
    AssetRef,
    AssetType,
    AvoidCheck,
    BenchmarkResult,
    DailyClose,
    HoldingActionRow,
    LinkedPick,
    Market,
    Outcome,
    PickRow,
    PredictionRow,
    RunKind,
    RunStatus,
    StoredModel,
    SymbolInfo,
)
from advisor.monitor.quarters import QuarterRow
from advisor.monitor.rows import EarningsRow, FilingRow, InsiderRow, PriceAlert
from advisor.news.stage import NewsRow, StoredNews
from advisor.portfolio.ledger import Trade
from advisor.portfolio.splits import (
    Split,
    SplitChange,
    SplitCount,
    StockSplits,
    count_trades,
    held_assets,
)
from advisor.recommend.verdicts import Verdict
from advisor.screen_rank import AVOID_CHECK_MAX_AGE


@dataclass(frozen=True)
class OpenPick:
    """A pick still open, as grading reads it (spec §6.5)."""

    id: int
    symbol: str
    market: str
    horizon_days: int
    exit_by: date
    entry_ref_price: float
    stop: float
    # the day entry_ref_price and bench_ref_price closed; both are None on a pick made before
    # migration 0009, which can't be graded
    feature_day: date | None
    bench_ref_price: float | None
    run_kind: str  # the kind of the run that made the pick


@dataclass(frozen=True)
class ActionToGrade:
    """A stock holding action with an exit-by date and no outcome yet, as grading reads it."""

    run_id: int
    account: str
    symbol: str
    asset_type: str
    feature_day: date
    exit_by: date
    ref_price: float
    bench_ref_price: float
    trailing_stop: float | None
    # from the exit plan; all None for an action stored without one
    sell_at: float | None = None
    breakeven: float | None = None
    recheck_by: date | None = None


PUBLISHABLE = frozenset({RunStatus.SUCCESS, RunStatus.DEGRADED})
NEWS_KEPT = timedelta(days=90)  # spec §10: news is pruned after 90 days
FILINGS_KEPT = timedelta(days=400)
DAYTRADE_KEPT = timedelta(days=400)
INSIDER_KEPT = timedelta(days=400)
EARNINGS_KEPT = timedelta(days=3 * 365)
QUARTERS_KEPT = 12  # newest quarters kept per symbol


def create_run(conn: psycopg.Connection, kind: RunKind, et_date: date) -> int:
    row = conn.execute(
        "insert into runs (kind, et_date) values (%s, %s) returning id", (kind.value, et_date)
    ).fetchone()
    return row["id"]


def finish_run(
    conn: psycopg.Connection,
    run_id: int,
    status: RunStatus,
    *,
    sources_ok: int,
    sources_total: int,
    summary: dict,
    model_version: str | None = None,
) -> None:
    publish = status in PUBLISHABLE
    with conn.transaction():
        if publish:
            conn.execute(
                "update runs set published = false"
                " where published and id <> %(id)s"
                " and (kind, et_date) = (select kind, et_date from runs where id = %(id)s)",
                {"id": run_id},
            )
        conn.execute(
            "update runs set status = %s, finished_at = now(), sources_ok = %s,"
            " sources_total = %s, summary = %s, published = %s, model_version = %s where id = %s",
            (status.value, sources_ok, sources_total, Jsonb(summary), publish, model_version, run_id),
        )


def has_published_run(conn: psycopg.Connection, kind: RunKind, et_date: date) -> bool:
    row = conn.execute(
        "select exists (select 1 from runs where published and kind = %s and et_date = %s)"
        " as found",
        (kind.value, et_date),
    ).fetchone()
    return row["found"]


def write_sources(conn: psycopg.Connection, collectors: Mapping[str, Collector]) -> None:
    """The registry's collectors, for the dashboard's Source health page (Plan 5c).

    A source that left the registry is removed, so the page lists what the pipeline runs.
    """
    rows = [
        (
            c.name, c.category.value, c.core, c.cadence.value,
            sorted(t.value for t in c.asset_types), sorted(m.value for m in c.markets),
        )
        for c in collectors.values()
    ]
    with conn.transaction():
        with conn.cursor() as cur:
            cur.executemany(
                "insert into sources (name, category, core, cadence, asset_types, markets, updated_at)"
                " values (%s, %s, %s, %s, %s, %s, now())"
                " on conflict (name) do update set category = excluded.category,"
                " core = excluded.core, cadence = excluded.cadence, asset_types = excluded.asset_types,"
                " markets = excluded.markets, updated_at = now()",
                rows,
            )
        conn.execute("delete from sources where not (name = any(%s))", ([r[0] for r in rows],))


def record_source_health(
    conn: psycopg.Connection,
    run_id: int | None,
    result: CollectorResult,
    consecutive_failures: int,
    attempted_at: datetime,
    *,
    context: str = "run",
) -> None:
    """One row per source per run (context 'run') or per daily check (context 'health', no run)."""
    conn.execute(
        "insert into source_health (run_id, source, status, latency_ms, records, error,"
        " consecutive_failures, attempted_at, context)"
        " values (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
        (
            run_id, result.name, result.status.value, result.latency_ms, len(result.records),
            result.error, consecutive_failures, attempted_at, context,
        ),
    )


def load_source_state(conn: psycopg.Connection, source: str) -> SourceState:
    row = conn.execute(
        "select"
        " (select consecutive_failures from source_health where source = %(s)s"
        "   order by attempted_at desc, id desc limit 1) as failures,"
        " (select max(attempted_at) from source_health where source = %(s)s"
        "   and status <> 'skipped') as last_attempt",
        {"s": source},
    ).fetchone()
    last_attempt = row["last_attempt"]
    return SourceState(
        consecutive_failures=row["failures"] or 0,
        last_attempt_et_date=last_attempt.astimezone(ET).date() if last_attempt else None,
    )


def load_source_states(conn: psycopg.Connection, sources: Iterable[str]) -> dict[str, SourceState]:
    return {source: load_source_state(conn, source) for source in sources}


ABANDONED_AFTER = timedelta(hours=2)  # far beyond the 40-minute job timeout


def sweep_abandoned_runs(
    conn: psycopg.Connection, now: datetime, older_than: timedelta = ABANDONED_AFTER
) -> int:
    """Mark runs still 'running' long after they started (job killed or timed out) as failed."""
    cursor = conn.execute(
        "update runs set status = 'failed', finished_at = %s, summary = summary || %s"
        " where status = 'running' and started_at < %s",
        (
            now,
            Jsonb({"error": "abandoned: no finish was recorded (job killed or timed out)"}),
            now - older_than,
        ),
    )
    return cursor.rowcount


def upsert_symbols(conn: psycopg.Connection, market: Market, symbols: Sequence[SymbolInfo]) -> None:
    """Upsert one market's stock universe; that market's stocks missing from it are deactivated."""
    if not symbols:  # would deactivate the whole market
        raise ValueError(f"refusing to upsert an empty {market} universe")
    strays = sorted(s.symbol for s in symbols if s.market is not market)
    if strays:
        raise ValueError(f"not {market} stocks: {', '.join(strays[:5])}")
    with conn.transaction():
        with conn.cursor() as cur:
            cur.executemany(
                "insert into symbols (symbol, asset_type, market, name, exchange, active, updated_at)"
                " values (%s, 'stock', %s, %s, %s, true, now())"
                " on conflict (symbol, asset_type) do update set market = excluded.market,"
                " name = excluded.name, exchange = excluded.exchange, active = true,"
                " updated_at = now()",
                [(s.symbol, market.value, s.name, s.exchange) for s in symbols],
            )
        conn.execute(
            "update symbols set active = false, updated_at = now()"
            " where asset_type = 'stock' and market = %s and active and not (symbol = any(%s))",
            (market.value, [s.symbol for s in symbols]),
        )


def upsert_coins(
    conn: psycopg.Connection, coins: Sequence[tuple[str, str, float | None]], now: datetime
) -> None:
    """Store the coin list the dashboard's search offers, stamped `now`; coins that left it are
    deactivated."""
    if not coins:  # would deactivate every coin
        raise ValueError("refusing to upsert an empty coin list")
    with conn.transaction():
        with conn.cursor() as cur:
            cur.executemany(
                "insert into symbols"
                " (symbol, asset_type, market, name, exchange, market_cap, active, updated_at)"
                " values (%s, 'crypto', null, %s, 'CoinGecko', %s, true, %s)"
                " on conflict (symbol, asset_type) do update set name = excluded.name,"
                " exchange = excluded.exchange, market_cap = excluded.market_cap, active = true,"
                " updated_at = excluded.updated_at",
                [(symbol, name, cap, now) for symbol, name, cap in coins],
            )
        conn.execute(
            "update symbols set active = false, updated_at = %s"
            " where asset_type = 'crypto' and active and not (symbol = any(%s))",
            (now, [coin[0] for coin in coins]),
        )


def top_coins(conn: psycopg.Connection, n: int) -> list[str]:
    """The `n` largest coins in the stored coin list by market cap, leaving out stablecoins and
    wrapped coins (a coin with no market cap comes last): what the Invest page can choose from."""
    rows = conn.execute(
        "select symbol from symbols where asset_type = 'crypto' and active and not (symbol = any(%s))"
        " order by market_cap desc nulls last, symbol limit %s",
        (sorted(EXCLUDED), n),
    ).fetchall()
    return [r["symbol"] for r in rows]


def coins_refreshed_on(conn: psycopg.Connection) -> date | None:
    """The ET day the coin list was last stored, or None before the first time."""
    row = conn.execute(
        "select max(updated_at) as at from symbols where asset_type = 'crypto' and active"
    ).fetchone()
    return row["at"].astimezone(ET).date() if row and row["at"] else None


def save_model(
    conn: psycopg.Connection,
    version: str,
    kind: str,
    trained_at: datetime,
    metrics: Mapping[str, Any],
    calibration_error: float | None,
    files: Mapping[str, bytes],
) -> None:
    """Store a trained model inactive, with its files, in one transaction."""
    with conn.transaction():
        conn.execute(
            "insert into models (version, kind, trained_at, metrics, calibration_error, active)"
            " values (%s, %s, %s, %s, %s, false)",
            (version, kind, trained_at, Jsonb(dict(metrics)), calibration_error),
        )
        with conn.cursor() as cur:
            cur.executemany(
                "insert into model_files (version, name, body) values (%s, %s, %s)",
                [(version, name, body) for name, body in files.items()],
            )


def active_model(conn: psycopg.Connection, kind: str) -> StoredModel | None:
    row = conn.execute(
        "select version, kind, trained_at, metrics, calibration_error, active"
        " from models where kind = %s and active",
        (kind,),
    ).fetchone()
    return StoredModel(**row) if row else None


def activate_model(conn: psycopg.Connection, kind: str, version: str) -> None:
    """Retire the kind's active model and activate `version`, atomically."""
    with conn.transaction():
        if not conn.execute(
            "select 1 from models where kind = %s and version = %s", (kind, version)
        ).fetchone():
            raise ValueError(f"no {kind} model {version}")
        conn.execute("update models set active = false where kind = %s and active", (kind,))
        conn.execute("update models set active = true where version = %s", (version,))


def load_model_files(conn: psycopg.Connection, version: str) -> dict[str, bytes]:
    rows = conn.execute("select name, body from model_files where version = %s", (version,)).fetchall()
    return {r["name"]: bytes(r["body"]) for r in rows}


def prune_models(conn: psycopg.Connection, kind: str, keep: int = 2) -> int:
    """Keep the active model plus the newest others up to `keep`; delete the rest (files cascade)."""
    with conn.transaction():
        active = conn.execute("select 1 from models where kind = %s and active", (kind,)).fetchone()
        others = max(keep - (1 if active else 0), 0)
        return conn.execute(
            "delete from models where kind = %s and not active and version not in ("
            " select version from models where kind = %s and not active"
            " order by trained_at desc, version desc limit %s)",
            (kind, kind, others),
        ).rowcount


def write_predictions(
    conn: psycopg.Connection, run_id: int, rows: Sequence[PredictionRow], asset_type: str = "stock"
) -> None:
    """Store a run's forecasts. Stocks stay `stock`; a coin run passes `crypto`."""
    with conn.cursor() as cur:
        cur.executemany(
            "insert into predictions (run_id, symbol, asset_type, horizon_days, q10, q50, q90, p_beat,"
            " benchmark, model_version) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            [
                (
                    run_id, r.symbol, asset_type, r.horizon_days, r.q10, r.q50, r.q90, r.p_beat,
                    r.benchmark, r.model_version,
                )
                for r in rows
            ],
        )


def write_picks(conn: psycopg.Connection, run_id: int, rows: Sequence[PickRow]) -> None:
    """Store a run's stock picks."""
    with conn.cursor() as cur:
        cur.executemany(
            "insert into picks (run_id, symbol, asset_type, market, style, horizon_days, exit_by,"
            " entry_ref_price, stop, risk_level, risk_score, max_position_pct, rank, top_factors, catalysts,"
            " feature_day, bench_ref_price, chosen_by, score_rank, score_of)"
            " values (%s, %s, 'stock', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            [
                (
                    run_id, r.symbol, r.market.value, r.style, r.horizon_days, r.exit_by, r.entry_ref_price,
                    r.stop, r.risk_level, r.risk_score, r.max_position_pct, r.rank,
                    Jsonb(r.top_factors), Jsonb(r.catalysts), r.feature_day, r.bench_ref_price,
                    r.chosen_by, r.score_rank, r.score_of,
                )
                for r in rows
            ],
        )


def open_picks(conn: psycopg.Connection) -> list[OpenPick]:
    """The picks still open, each with the kind of the run that made it."""
    rows = conn.execute(
        "select p.id, p.symbol, p.market, p.horizon_days, p.exit_by, p.entry_ref_price, p.stop, p.feature_day,"
        " p.bench_ref_price, r.kind from picks p join runs r on r.id = p.run_id"
        " where p.status = 'open' order by p.id"
    ).fetchall()
    return [
        OpenPick(
            r["id"], r["symbol"], r["market"], r["horizon_days"], r["exit_by"], float(r["entry_ref_price"]),
            float(r["stop"]), r["feature_day"],
            None if r["bench_ref_price"] is None else float(r["bench_ref_price"]), r["kind"],
        )
        for r in rows
    ]


def mark_exited_early(conn: psycopg.Connection, ids: Sequence[int]) -> None:
    """Close these open picks as exited early: the run that flagged them grades them at its close."""
    if ids:
        conn.execute("update picks set status = 'exited_early' where id = any(%s) and status = 'open'", (list(ids),))


def set_pick_status(conn: psycopg.Connection, ids: Sequence[int], status: str) -> None:
    """Close these picks with `status`; only a pick still open changes."""
    if ids:
        conn.execute("update picks set status = %s where id = any(%s) and status = 'open'", (status, list(ids)))


def write_pick_outcomes(conn: psycopg.Connection, rows: Sequence[tuple[int, Outcome]]) -> None:
    """Store graded picks' outcomes, by pick id."""
    with conn.cursor() as cur:
        cur.executemany(
            "insert into pick_outcomes (pick_id, exit_price, exit_reason, ret, ret_net_of_fx, bench_ret, excess,"
            " beat, hit_stop) values (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
            [
                (
                    pick_id, o.exit_price, o.exit_reason, o.ret, o.ret_net_of_fx, o.bench_ret, o.excess,
                    o.beat, o.hit_stop,
                )
                for pick_id, o in rows
            ],
        )


def actions_to_grade(conn: psycopg.Connection) -> list[ActionToGrade]:
    """Stock holding actions with an exit-by date and what grading needs, not yet graded."""
    rows = conn.execute(
        "select a.run_id, a.account, a.symbol, a.asset_type, a.feature_day, a.exit_by, a.ref_price,"
        " a.bench_ref_price, a.trailing_stop, (a.exit_plan->>'sell_at')::float8 as sell_at,"
        " (a.exit_plan->>'breakeven')::float8 as breakeven, (a.exit_plan->>'recheck_by')::date as recheck_by"
        " from holding_actions a"
        " where a.asset_type = 'stock' and a.exit_by is not null and a.feature_day is not null"
        " and a.ref_price is not null and a.bench_ref_price is not null"
        " and not exists (select 1 from holding_action_outcomes o where (o.run_id, o.account, o.symbol,"
        "   o.asset_type) = (a.run_id, a.account, a.symbol, a.asset_type))"
        " order by a.run_id, a.account, a.symbol"
    ).fetchall()
    return [
        ActionToGrade(
            r["run_id"], r["account"], r["symbol"], r["asset_type"], r["feature_day"], r["exit_by"],
            float(r["ref_price"]), float(r["bench_ref_price"]),
            None if r["trailing_stop"] is None else float(r["trailing_stop"]),
            r["sell_at"], r["breakeven"], r["recheck_by"],
        )
        for r in rows
    ]


def symbols_to_grade(conn: psycopg.Connection) -> list[str]:
    """The stocks grading still waits on, sorted: those with an open pick, or with an ungraded
    holding action that has an exit-by date. A stock the owner has sold stays here until graded."""
    rows = conn.execute(
        "select symbol from picks where asset_type = 'stock' and status = 'open'"
        " union select a.symbol from holding_actions a"
        " where a.asset_type = 'stock' and a.exit_by is not null"
        " and not exists (select 1 from holding_action_outcomes o where (o.run_id, o.account, o.symbol,"
        "   o.asset_type) = (a.run_id, a.account, a.symbol, a.asset_type))"
        " order by symbol"
    ).fetchall()
    return [r["symbol"] for r in rows]


def write_action_outcomes(conn: psycopg.Connection, rows: Sequence[tuple[ActionToGrade, Outcome]]) -> None:
    """Store graded holding actions' outcomes."""
    with conn.cursor() as cur:
        cur.executemany(
            "insert into holding_action_outcomes (run_id, account, symbol, asset_type, exit_price, ret,"
            " ret_net_of_fx, bench_ret, excess, beat, hit_stop, touched_sell_at, touched_breakeven, max_close)"
            " values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            [
                (
                    a.run_id, a.account, a.symbol, a.asset_type, o.exit_price, o.ret, o.ret_net_of_fx,
                    o.bench_ret, o.excess, o.beat, o.hit_stop, o.touched_sell_at, o.touched_breakeven, o.max_close,
                )
                for a, o in rows
            ],
        )


def load_picks(conn: psycopg.Connection, ids: Sequence[int]) -> dict[int, LinkedPick]:
    """The picks with these ids, by id: the ones holdings were bought on."""
    if not ids:
        return {}
    rows = conn.execute(
        "select id, horizon_days, exit_by, stop, status, top_factors from picks where id = any(%s)", (list(ids),)
    ).fetchall()
    return {
        r["id"]: LinkedPick(r["id"], r["horizon_days"], r["exit_by"], float(r["stop"]), r["status"], r["top_factors"])
        for r in rows
    }


def write_holding_actions(conn: psycopg.Connection, run_id: int, rows: Sequence[HoldingActionRow]) -> None:
    """Store a run's action for each holding, per account."""
    with conn.cursor() as cur:
        cur.executemany(
            "insert into holding_actions (run_id, account, symbol, asset_type, action, review, reasons, warnings,"
            " trailing_stop, q10, q50, q90, exit_by, horizon_days, feature_day, ref_price, bench_ref_price,"
            " risk_level, max_position_pct, exit_plan)"
            " values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            [
                (
                    run_id, r.account, r.symbol, r.asset_type.value, r.action, r.review, Jsonb(r.reasons),
                    Jsonb(r.warnings), r.trailing_stop, r.q10, r.q50, r.q90, r.exit_by, r.horizon_days,
                    r.feature_day, r.ref_price, r.bench_ref_price, r.risk_level, r.max_position_pct,
                    None if r.exit_plan is None else Jsonb(r.exit_plan),
                )
                for r in rows
            ],
        )


def write_watchlist_verdicts(conn: psycopg.Connection, run_id: int, verdicts: Sequence[Verdict]) -> None:
    """Store a run's verdict for each watched symbol."""
    with conn.cursor() as cur:
        cur.executemany(
            "insert into watchlist_verdicts (run_id, symbol, asset_type, verdict, reasons, details)"
            " values (%s, %s, %s, %s, %s, %s)",
            [(run_id, v.symbol, v.asset_type, v.verdict, Jsonb(v.reasons), Jsonb(v.details)) for v in verdicts],
        )


def news_sentiment(conn: psycopg.Connection, run_id: int, symbols: Sequence[str]) -> dict[str, float]:
    """Each stock's mean news sentiment this run, for the risk score's signal disagreement.

    A stock the news stage covered but couldn't score maps to NaN; one it never covered is left
    out, which is what makes its news feature group missing.
    """
    rows = conn.execute(
        "select symbol, features from features_live"
        " where run_id = %s and asset_type = 'stock' and symbol = any(%s)",
        (run_id, list(symbols)),
    ).fetchall()
    out: dict[str, float] = {}
    for r in rows:
        if any(key.startswith("news_") for key in r["features"]):
            mean = r["features"].get("news_sentiment_mean")
            out[r["symbol"]] = float(mean) if mean is not None else float("nan")
    return out


def fee_settings(conn: psycopg.Connection) -> tuple[float, float]:
    """(USD FX fee, crypto fee) in percent."""
    row = conn.execute("select usd_fx_fee_pct, crypto_fee_pct from settings where id = 1").fetchone()
    return float(row["usd_fx_fee_pct"]), float(row["crypto_fee_pct"])


def stock_sectors(conn: psycopg.Connection, market: Market) -> list[tuple[str, str, str | None]]:
    """(symbol, sector, industry) of the market's labelled stocks: which sector ETF each is compared with."""
    rows = conn.execute(
        "select symbol, sector, industry from symbols"
        " where asset_type = 'stock' and market = %s and sector is not null order by symbol",
        (market.value,),
    ).fetchall()
    return [(r["symbol"], r["sector"], r["industry"]) for r in rows]


def write_sectors(conn: psycopg.Connection, rows: Sequence[tuple[str, str, str | None]]) -> int:
    """Set (symbol, sector, industry) on known stocks; a row without a sector keeps what it had."""
    labelled = [(sector, industry, symbol) for symbol, sector, industry in rows if sector is not None]
    with conn.transaction():
        with conn.cursor() as cur:
            cur.executemany(
                "update symbols set sector = %s, industry = %s, updated_at = now()"
                " where symbol = %s and asset_type = 'stock'",
                labelled,
            )
            return cur.rowcount


def load_held_symbols(conn: psycopg.Connection) -> set[AssetRef]:
    """What the owner holds in any account, with splits counted: 110 bought and 5.5 sold is nothing left
    after a 1-for-20."""
    return held_assets(load_counted_trades(conn))


def load_watchlist(conn: psycopg.Connection) -> set[AssetRef]:
    rows = conn.execute("select symbol, asset_type from watchlist").fetchall()
    return {AssetRef(r["symbol"], AssetType(r["asset_type"])) for r in rows}


def write_features_live(
    conn: psycopg.Connection,
    run_id: int,
    rows: Sequence[tuple[AssetRef, dict]],
    as_of: datetime,
) -> None:
    if not rows:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "insert into features_live (run_id, symbol, asset_type, features, as_of)"
            " values (%s, %s, %s, %s, %s)",
            [(run_id, ref.symbol, ref.asset_type.value, Jsonb(feats), as_of) for ref, feats in rows],
        )


SCREEN_RANK_RUNS = 10  # runs whose low-rank rows are kept: the pages read the latest published one


def write_screen_ranks(
    conn: psycopg.Connection, run_id: int, market: Market, ranks: Sequence, keep_runs: int = SCREEN_RANK_RUNS
) -> None:
    """A run's screener percentiles for one market (`advisor.screen_rank.ScreenRank`), then drop the
    rows of every run older than the latest `keep_runs`."""
    with conn.cursor() as cur:
        if ranks:
            cur.executemany(
                "insert into screen_ranks (run_id, symbol, market, pct, low, scored, avoid)"
                " values (%s, %s, %s, %s, %s, %s, %s)",
                [(run_id, r.symbol, market.value, r.pct, r.low, r.scored, r.avoid) for r in ranks],
            )
        cur.execute(
            "delete from screen_ranks where run_id not in (select id from runs order by id desc limit %s)",
            (keep_runs,),
        )


def previous_avoid_flags(conn: psycopg.Connection, market: Market, run_id: int) -> set[str]:
    """The symbols flagged Avoid in the latest run before `run_id` that ranked `market`."""
    rows = conn.execute(
        "select symbol from screen_ranks where market = %(m)s and avoid and run_id ="
        " (select max(run_id) from screen_ranks where market = %(m)s and run_id < %(run)s)",
        {"m": market.value, "run": run_id},
    ).fetchall()
    return {r["symbol"] for r in rows}


def latest_avoid_check(conn: psycopg.Connection, market: Market | str, now: datetime) -> AvoidCheck | None:
    """The market's newest weekly check made within `AVOID_CHECK_MAX_AGE` of `now`, else None."""
    row = conn.execute(
        "select market, checked_at, enabled, reason, stats from avoid_checks"
        " where market = %s and checked_at >= %s order by checked_at desc, id desc limit 1",
        (Market(market).value, now - AVOID_CHECK_MAX_AGE),
    ).fetchone()
    return None if row is None else AvoidCheck(**row)


def write_avoid_check(
    conn: psycopg.Connection, market: Market | str, checked_at: datetime, enabled: bool, reason: str,
    stats: Mapping,
) -> int:
    row = conn.execute(
        "insert into avoid_checks (market, checked_at, enabled, reason, stats) values (%s, %s, %s, %s, %s)"
        " returning id",
        (Market(market).value, checked_at, enabled, reason, Jsonb(dict(stats))),
    ).fetchone()
    return row["id"]


def merge_features_live(
    conn: psycopg.Connection,
    run_id: int,
    rows: Sequence[tuple[AssetRef, dict]],
    as_of: datetime,
) -> None:
    """Add features to each asset's row for this run, creating the row if there is none yet."""
    if not rows:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "insert into features_live (run_id, symbol, asset_type, features, as_of)"
            " values (%s, %s, %s, %s, %s)"
            " on conflict (run_id, symbol, asset_type)"
            " do update set features = features_live.features || excluded.features",
            [(run_id, ref.symbol, ref.asset_type.value, Jsonb(feats), as_of) for ref, feats in rows],
        )


def write_news_items(conn: psycopg.Connection, rows: Sequence[NewsRow]) -> None:
    """Store news rows. A row an earlier run stored is kept; it only gains a missing sentiment."""
    if not rows:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "insert into news_items (symbol, asset_type, published_at, outlet, url, title,"
            " sentiment, cluster_id, story_key) values (%s, %s, %s, %s, %s, %s, %s, %s, %s)"
            " on conflict (symbol, asset_type, story_key)"
            " do update set sentiment = excluded.sentiment"
            " where news_items.sentiment is null and excluded.sentiment is not null",
            [
                (
                    row.ref.symbol, row.ref.asset_type.value, row.published_at, row.outlet,
                    row.url, row.title, row.sentiment, row.cluster_id, row.story_key,
                )
                for row in rows
            ],
        )


def prune_news_items(conn: psycopg.Connection, now: datetime, kept: timedelta = NEWS_KEPT) -> int:
    """Delete news published more than 90 days before `now`; returns how many rows went."""
    return conn.execute("delete from news_items where published_at < %s", (now - kept,)).rowcount


# --- Holding monitor: filings, quarters, earnings dates, insider trades and price alerts ---


def write_filings(conn: psycopg.Connection, rows: Sequence[FilingRow]) -> None:
    """Upsert filings; a rewrite keeps `added_at`, when the row was first stored."""
    if not rows:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "insert into filings (accession, symbol, form, filed_at, report_date, items, url)"
            " values (%s, %s, %s, %s, %s, %s, %s)"
            " on conflict (accession) do update set symbol = excluded.symbol, form = excluded.form,"
            " filed_at = excluded.filed_at, report_date = excluded.report_date,"
            " items = excluded.items, url = excluded.url",
            [(r.accession, r.symbol, r.form, r.filed_at, r.report_date, r.items, r.url) for r in rows],
        )


def write_financial_quarters(conn: psycopg.Connection, rows: Sequence[QuarterRow]) -> None:
    """Upsert quarters (a restatement replaces every column), then keep each written symbol's newest 12."""
    if not rows:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "insert into financial_quarters (symbol, period_end, period_start, fiscal_year,"
            " fiscal_period, revenue, gross_profit, operating_income, net_income, eps_diluted,"
            " form, filed, accession, derived)"
            " values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
            " on conflict (symbol, period_end) do update set period_start = excluded.period_start,"
            " fiscal_year = excluded.fiscal_year, fiscal_period = excluded.fiscal_period,"
            " revenue = excluded.revenue, gross_profit = excluded.gross_profit,"
            " operating_income = excluded.operating_income, net_income = excluded.net_income,"
            " eps_diluted = excluded.eps_diluted, form = excluded.form, filed = excluded.filed,"
            " accession = excluded.accession, derived = excluded.derived",
            [
                (
                    r.symbol, r.period_end, r.period_start, r.fiscal_year, r.fiscal_period,
                    r.revenue, r.gross_profit, r.operating_income, r.net_income, r.eps_diluted,
                    r.form, r.filed, r.accession, r.derived,
                )
                for r in rows
            ],
        )
        cur.execute(
            "delete from financial_quarters q where q.symbol = any(%s) and q.period_end <"
            " (select min(period_end) from (select period_end from financial_quarters"
            "   where symbol = q.symbol order by period_end desc limit %s) newest)",
            (sorted({r.symbol for r in rows}), QUARTERS_KEPT),
        )


def write_earnings_reports(conn: psycopg.Connection, rows: Sequence[EarningsRow]) -> None:
    """Upsert reports, then drop each written symbol's reports without an actual EPS that this fetch
    no longer lists: Yahoo's upcoming dates are estimates, and a moved one must not linger."""
    if not rows:
        return
    fresh: dict[str, list[date]] = {}
    for r in rows:
        fresh.setdefault(r.symbol, []).append(r.report_date)
    with conn.cursor() as cur:
        cur.executemany(
            "insert into earnings_reports (symbol, report_date, report_at, eps_estimate, eps_actual,"
            " surprise_pct) values (%s, %s, %s, %s, %s, %s)"
            " on conflict (symbol, report_date) do update set report_at = excluded.report_at,"
            " eps_estimate = excluded.eps_estimate, eps_actual = excluded.eps_actual,"
            " surprise_pct = excluded.surprise_pct",
            [
                (r.symbol, r.report_date, r.report_at, r.eps_estimate, r.eps_actual, r.surprise_pct)
                for r in rows
            ],
        )
        cur.executemany(
            "delete from earnings_reports where symbol = %s and eps_actual is null"
            " and report_date <> all(%s)",
            sorted(fresh.items()),
        )


def write_insider_trades(conn: psycopg.Connection, rows: Sequence[InsiderRow]) -> None:
    if not rows:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "insert into insider_trades (accession, line, symbol, filed_at, trade_date, owner, role,"
            " code, shares, price, value, planned) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
            " on conflict do nothing",
            [
                (
                    r.accession, r.line, r.symbol, r.filed_at, r.trade_date, r.owner, r.role,
                    r.code, r.shares, r.price, r.value, r.planned,
                )
                for r in rows
            ],
        )


def prune_holding_monitor(conn: psycopg.Connection, now: datetime) -> None:
    conn.execute("delete from filings where filed_at < %s", (now - FILINGS_KEPT,))
    conn.execute("delete from insider_trades where filed_at < %s", (now - INSIDER_KEPT,))
    conn.execute("delete from earnings_reports where report_date < %s", ((now - EARNINGS_KEPT).date(),))


def active_price_alerts(conn: psycopg.Connection) -> list[PriceAlert]:
    rows = conn.execute(
        "select id, symbol, asset_type, direction, level,"
        " (created_at at time zone 'America/New_York')::date as day from price_alerts"
        " where hit_at is null and dismissed_at is null order by id"
    ).fetchall()
    return [
        PriceAlert(r["id"], r["symbol"], r["asset_type"], r["direction"], float(r["level"]), r["day"])
        for r in rows
    ]


def alert_symbols(conn: psycopg.Connection) -> set[AssetRef]:
    return {AssetRef(a.symbol, AssetType(a.asset_type)) for a in active_price_alerts(conn)}


def latest_closes(conn: psycopg.Connection, refs: Iterable[AssetRef]) -> dict[tuple[str, str], float]:
    """Each asset's newest stored close, keyed (symbol, asset_type)."""
    wanted = set(refs)
    if not wanted:
        return {}
    rows = conn.execute(
        "select distinct on (symbol, asset_type) symbol, asset_type, close from daily_closes"
        " where symbol = any(%s) order by symbol, asset_type, day desc",
        (sorted({ref.symbol for ref in wanted}),),
    ).fetchall()
    return {
        (r["symbol"], r["asset_type"]): float(r["close"])
        for r in rows
        if AssetRef(r["symbol"], AssetType(r["asset_type"])) in wanted
    }


def mark_alerts_hit(conn: psycopg.Connection, hits: Sequence[tuple[int, float]], now: datetime) -> None:
    """Record each alert's hit; one that already hit keeps its first hit."""
    if not hits:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "update price_alerts set hit_at = %s, hit_price = %s where id = %s and hit_at is null",
            [(now, price, alert_id) for alert_id, price in hits],
        )


def news_daily_counts(
    conn: psycopg.Connection, refs: Iterable[AssetRef], since: datetime, until: datetime
) -> dict[AssetRef, list[int]]:
    """Each asset's stories per UTC day in [since, until), over the days that have any news.

    A day with news for other assets but none for this one counts as 0; a day with no news at all
    (before the pipeline started) is left out.
    """
    rows = conn.execute(
        "select symbol, asset_type, (published_at at time zone 'UTC')::date as day,"
        " count(distinct cluster_id) as stories from news_items"
        " where published_at >= %s and published_at < %s group by 1, 2, 3",
        (since, until),
    ).fetchall()
    days = sorted({row["day"] for row in rows})
    counts: dict[AssetRef, dict[date, int]] = defaultdict(dict)
    for row in rows:
        counts[AssetRef(row["symbol"], AssetType(row["asset_type"]))][row["day"]] = row["stories"]
    return {ref: [counts[ref].get(day, 0) for day in days] for ref in refs}


def recent_news(
    conn: psycopg.Connection, refs: Iterable[AssetRef], since: datetime
) -> dict[AssetRef, list[StoredNews]]:
    """The story rows earlier runs stored for these assets since `since`, oldest first."""
    wanted = set(refs)
    rows = conn.execute(
        "select symbol, asset_type, url, title, published_at, story_key from news_items"
        " where published_at >= %s order by published_at, story_key",
        (since,),
    ).fetchall()
    stored: dict[AssetRef, list[StoredNews]] = defaultdict(list)
    for row in rows:
        ref = AssetRef(row["symbol"], AssetType(row["asset_type"]))
        if ref in wanted:
            stored[ref].append(
                StoredNews(row["url"], row["title"], row["published_at"], row["story_key"])
            )
    return dict(stored)


# Price history for the dashboard (Plan 5a).


def write_daily_closes(conn: psycopg.Connection, closes: Sequence[DailyClose]) -> None:
    """Store closes. A close already stored for that day is replaced: Yahoo re-adjusts history."""
    if not closes:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "insert into daily_closes (symbol, asset_type, day, close, currency)"
            " values (%s, %s, %s, %s, %s)"
            " on conflict (symbol, asset_type, day) do update"
            " set close = excluded.close, currency = excluded.currency"
            " where daily_closes.close <> excluded.close"
            " or daily_closes.currency <> excluded.currency",
            [(c.ref.symbol, c.ref.asset_type.value, c.day, c.close, c.currency) for c in closes],
        )


def stored_closes(
    conn: psycopg.Connection, refs: Iterable[AssetRef], since: date
) -> dict[AssetRef, dict[date, float]]:
    """Each asset's stored closes on or after `since`."""
    wanted = set(refs)
    if not wanted:
        return {}
    rows = conn.execute(
        "select symbol, asset_type, day, close from daily_closes"
        " where day >= %s and symbol = any(%s)",
        (since, sorted({ref.symbol for ref in wanted})),
    ).fetchall()
    closes: dict[AssetRef, dict[date, float]] = defaultdict(dict)
    for row in rows:
        ref = AssetRef(row["symbol"], AssetType(row["asset_type"]))
        if ref in wanted:
            closes[ref][row["day"]] = float(row["close"])
    return dict(closes)


PLAN_PRICES = ("low", "mid", "high", "sell_at", "breakeven", "cost_price")  # an exit plan's price keys


def rescale_refs(conn: psycopg.Connection, ref: AssetRef, factor: float) -> None:
    """Multiply the prices recorded for a stock that grading hasn't used yet by `factor`, when its
    stored closes are rescaled: they were recorded in the same, older adjustment.

    That is open picks' entry and stop, and ungraded holding actions' reference price, trailing
    stop and exit plan prices (`PLAN_PRICES`: the grader compares `sell_at` and `breakeven` with the
    rescaled closes). A market's benchmark also moves its open picks' and ungraded actions'
    benchmark price.
    """
    ungraded = (
        " and not exists (select 1 from holding_action_outcomes o where (o.run_id, o.account, o.symbol,"
        "   o.asset_type) = (a.run_id, a.account, a.symbol, a.asset_type))"
    )
    conn.execute(
        "update picks set entry_ref_price = entry_ref_price * %(f)s, stop = stop * %(f)s"
        " where symbol = %(s)s and asset_type = %(t)s and status = 'open'",
        {"f": factor, "s": ref.symbol, "t": ref.asset_type.value},
    )
    # each price key of an object plan that holds a number is multiplied; nulls and other keys stay
    plan = "a.exit_plan"
    for key in PLAN_PRICES:
        value = f"a.exit_plan -> '{key}'"
        plan = (
            f"jsonb_set({plan}, '{{{key}}}', case when jsonb_typeof({value}) = 'number'"
            f" then to_jsonb(({value})::numeric * %(f)s::numeric) else coalesce({value}, 'null') end, false)"
        )
    conn.execute(
        "update holding_actions a set ref_price = ref_price * %(f)s, trailing_stop = trailing_stop * %(f)s,"
        f" exit_plan = case when jsonb_typeof(a.exit_plan) = 'object' then {plan} else a.exit_plan end"
        " where a.symbol = %(s)s and a.asset_type = %(t)s" + ungraded,
        {"f": factor, "s": ref.symbol, "t": ref.asset_type.value},
    )
    market = market_of(ref.symbol)
    if ref.asset_type is not AssetType.STOCK or ref.symbol != MARKETS[market].benchmark:
        return
    conn.execute(
        "update picks set bench_ref_price = bench_ref_price * %s where market = %s and status = 'open'",
        (factor, market.value),
    )
    tsx = market is Market.TSX
    conn.execute(
        "update holding_actions a set bench_ref_price = bench_ref_price * %s"
        " where a.asset_type = 'stock' and (a.symbol like %s) = %s" + ungraded,
        (factor, f"%{TSX_SUFFIX}", tsx),
    )


def rescale_closes(conn: psycopg.Connection, ref: AssetRef, before: date, factor: float) -> int:
    """Multiply an asset's closes before `before` by `factor`; returns how many rows changed."""
    return conn.execute(
        "update daily_closes set close = close * %s"
        " where symbol = %s and asset_type = %s and day < %s",
        (factor, ref.symbol, ref.asset_type.value, before),
    ).rowcount


def earliest_closes(conn: psycopg.Connection, refs: Iterable[AssetRef]) -> dict[AssetRef, date]:
    """The first stored day of each asset that has any closes."""
    wanted = set(refs)
    if not wanted:
        return {}
    rows = conn.execute(
        "select symbol, asset_type, min(day) as day from daily_closes"
        " where symbol = any(%s) group by symbol, asset_type",
        (sorted({ref.symbol for ref in wanted}),),
    ).fetchall()
    found = {AssetRef(r["symbol"], AssetType(r["asset_type"])): r["day"] for r in rows}
    return {ref: day for ref, day in found.items() if ref in wanted}


def first_buys(conn: psycopg.Connection) -> dict[AssetRef, date]:
    """The first buy date of every asset ever bought, held or sold since."""
    rows = conn.execute(
        "select symbol, asset_type, min(bought_at) as day from lots group by symbol, asset_type"
    ).fetchall()
    return {AssetRef(r["symbol"], AssetType(r["asset_type"])): r["day"] for r in rows}


def previous_trailing_stops(conn: psycopg.Connection) -> dict[tuple[str, str, str], tuple[date, float]]:
    """Per holding (account, symbol, asset type), the feature day and trailing stop of its newest
    holding action that has both."""
    rows = conn.execute(
        "select distinct on (account, symbol, asset_type) account, symbol, asset_type, feature_day, trailing_stop"
        " from holding_actions where feature_day is not null and trailing_stop is not null"
        " order by account, symbol, asset_type, run_id desc"
    ).fetchall()
    return {
        (r["account"], r["symbol"], r["asset_type"]): (r["feature_day"], float(r["trailing_stop"])) for r in rows
    }


def write_fx_rates(conn: psycopg.Connection, rates: Sequence[tuple[date, float]]) -> None:
    """Store USD/CAD by day; a revised rate replaces the stored one."""
    if not rates:
        return
    with conn.cursor() as cur:
        cur.executemany(
            "insert into fx_rates (day, usd_cad) values (%s, %s)"
            " on conflict (day) do update set usd_cad = excluded.usd_cad"
            " where fx_rates.usd_cad <> excluded.usd_cad",
            list(rates),
        )


def earliest_fx_rate(conn: psycopg.Connection) -> date | None:
    return conn.execute("select min(day) as day from fx_rates").fetchone()["day"]


def latest_fx_rate(conn: psycopg.Connection) -> float | None:
    row = conn.execute("select usd_cad from fx_rates order by day desc limit 1").fetchone()
    return None if row is None else float(row["usd_cad"])


def load_fx_rates(conn: psycopg.Connection) -> dict[date, float]:
    rows = conn.execute("select day, usd_cad from fx_rates").fetchall()
    return {r["day"]: float(r["usd_cad"]) for r in rows}


def load_trades(conn: psycopg.Connection) -> list[Trade]:
    """Every buy (lots) and sell as it was typed. `load_counted_trades` is what the ledger needs."""
    rows = conn.execute(
        "select 'buy' as side, account, symbol, asset_type, qty, price, currency, fx_rate_cad,"
        "   bought_at as day, pick_id from lots"
        " union all"
        " select 'sell', account, symbol, asset_type, qty, price, currency, fx_rate_cad,"
        "   sold_at, null from sells"
    ).fetchall()
    return [
        Trade(
            side=r["side"], account=r["account"], symbol=r["symbol"],
            asset_type=AssetType(r["asset_type"]), qty=float(r["qty"]), price=float(r["price"]),
            currency=r["currency"],
            fx_rate_cad=None if r["fx_rate_cad"] is None else float(r["fx_rate_cad"]),
            day=r["day"], pick_id=r["pick_id"],
        )
        for r in rows
    ]


def load_splits(conn: psycopg.Connection) -> StockSplits:
    """Every stored stock split, by day, and the owner's own counts after them."""
    splits = conn.execute(
        "select symbol, day, ratio, counted from stock_splits order by symbol, day"
    ).fetchall()
    counts = conn.execute(
        "select symbol, day, account, qty from split_counts order by symbol, day, account"
    ).fetchall()
    return StockSplits(
        tuple(Split(r["symbol"], r["day"], r["ratio"], r["counted"]) for r in splits),
        tuple(SplitCount(r["symbol"], r["day"], r["account"], float(r["qty"])) for r in counts),
    )


def write_splits(conn: psycopg.Connection, changes: Sequence[SplitChange], now: datetime) -> None:
    """Store new splits and corrected ones. A correction updates the row it replaces, so the owner's
    count follows a day that moved, and the row keeps the time the split was first found."""
    for change in changes:
        split = change.split
        if change.was is None:
            conn.execute(
                "insert into stock_splits (symbol, day, ratio, counted, found_at) values (%s, %s, %s, %s, %s)",
                (split.symbol, split.day, split.ratio, split.counted, now),
            )
        else:
            conn.execute(
                "update stock_splits set day = %s, ratio = %s, counted = %s where symbol = %s and day = %s",
                (split.day, split.ratio, split.counted, split.symbol, change.was),
            )


def load_counted_trades(conn: psycopg.Connection) -> list[Trade]:
    """Every buy and sell in today's shares, as the stored closes are (portfolio/splits.py)."""
    return count_trades(load_trades(conn), load_splits(conn))


def prune_daily_closes(conn: psycopg.Connection, before: date, keep: Iterable[str]) -> int:
    """Delete closes from before `before`, except for assets ever bought and the `keep` symbols."""
    return conn.execute(
        "delete from daily_closes c where c.day < %s and c.symbol <> all(%s)"
        " and not exists (select 1 from lots l"
        "   where l.symbol = c.symbol and l.asset_type = c.asset_type)",
        (before, list(keep)),
    ).rowcount


BENCHMARK_ABANDONED_AFTER = timedelta(hours=7)  # past Actions' 6-hour job limit


def start_benchmark_run(conn: psycopg.Connection, now: datetime, git_sha: str | None) -> int:
    """Open a benchmark run, and mark any still-running one past the job limit as failed."""
    conn.execute(
        "update benchmark_runs set status = 'failed', finished_at = %s, report = report || %s"
        " where status = 'running' and started_at < %s",
        (
            now,
            Jsonb({"error": "abandoned: no finish was recorded (job killed or timed out)"}),
            now - BENCHMARK_ABANDONED_AFTER,
        ),
    )
    row = conn.execute(
        "insert into benchmark_runs (started_at, git_sha) values (%s, %s) returning id",
        (now, git_sha),
    ).fetchone()
    return row["id"]


def finish_benchmark_run(
    conn: psycopg.Connection, run_id: int, now: datetime, status: str, report: Mapping
) -> None:
    conn.execute(
        "update benchmark_runs set finished_at = %s, status = %s, report = %s where id = %s",
        (now, status, Jsonb(dict(report)), run_id),
    )


def write_benchmark_results(
    conn: psycopg.Connection, run_id: int, rows: Sequence[BenchmarkResult]
) -> None:
    with conn.cursor() as cur:
        cur.executemany(
            "insert into benchmark_results (run_id, market, variant, fold, metrics)"
            " values (%s, %s, %s, %s, %s)",
            [(run_id, r.market, r.variant, r.fold, Jsonb(dict(r.metrics))) for r in rows],
        )


MAX_VERDICT_AGE_DAYS = 100  # an exit plan check from a benchmark run older than this validates nothing


def latest_exit_check(conn: psycopg.Connection, now: datetime) -> dict[str, dict]:
    """Each market's `exit_plan` block from its own newest successful benchmark run that has one
    without an "error" key: a market held for missing data has no block that run. A run that started
    more than MAX_VERDICT_AGE_DAYS before `now` is not read, so a check that keeps failing stops
    validating plans. {} when none has."""
    rows = conn.execute(
        "select distinct on (m.key) m.key as market, m.value -> 'exit_plan' as block"
        " from benchmark_runs r,"
        " jsonb_each(case when jsonb_typeof(r.report -> 'markets') = 'object'"
        " then r.report -> 'markets' else '{}'::jsonb end) m"
        " where r.status = 'success'"
        " and jsonb_typeof(m.value -> 'exit_plan') = 'object'"
        " and not jsonb_exists(m.value -> 'exit_plan', 'error')"
        " and r.started_at >= %s"
        " order by m.key, r.started_at desc, r.id desc",
        (now - timedelta(days=MAX_VERDICT_AGE_DAYS),),
    ).fetchall()
    return {r["market"]: r["block"] for r in rows}


def active_config(conn: psycopg.Connection, market: str) -> AcceptedConfig | None:
    row = conn.execute(
        "select id, market, config, reason, accepted_at, benchmark_run_id"
        " from accepted_configs where market = %s and active",
        (market,),
    ).fetchone()
    return AcceptedConfig(**row) if row else None


def accept_config(
    conn: psycopg.Connection,
    market: str,
    config: Mapping,
    reason: str,
    run_id: int,
    now: datetime,
) -> int:
    """Retire the market's active row and insert the new one, atomically."""
    with conn.transaction():
        conn.execute(
            "update accepted_configs set active = false where market = %s and active", (market,)
        )
        row = conn.execute(
            "insert into accepted_configs"
            " (market, config, reason, accepted_at, benchmark_run_id, active)"
            " values (%s, %s, %s, %s, %s, true) returning id",
            (market, Jsonb(dict(config)), reason, now, run_id),
        ).fetchone()
        return row["id"]


def daytrade_listings(conn: psycopg.Connection) -> list[Listing]:
    """Active US and TSX stocks. `symbols` already holds only common stock: ETFs, funds, warrants,
    units and notes are dropped at collection (collectors/nasdaq_symbols._keep, tmx_symbols.NON_EQUITY).
    TSX symbols stay as stored (X.TO, X-A.TO)."""
    rows = conn.execute(
        "select symbol, market, name from symbols"
        " where active and asset_type = 'stock' and market in ('US', 'TSX') order by symbol"
    ).fetchall()
    return [Listing(r["symbol"], Market(r["market"]), r["name"]) for r in rows]


def daytrade_settings(conn: psycopg.Connection) -> tuple[float, float, float]:
    """(USD FX fee %, day trade spread %, day trade max loss in CAD)."""
    r = conn.execute(
        "select usd_fx_fee_pct, daytrade_spread_pct, daytrade_max_loss_cad from settings where id = 1"
    ).fetchone()
    return float(r["usd_fx_fee_pct"]), float(r["daytrade_spread_pct"]), float(r["daytrade_max_loss_cad"])


def start_daytrade_day(conn: psycopg.Connection, day: date, status: str) -> None:
    conn.execute(
        "insert into daytrade_days (day, status) values (%s, %s)"
        " on conflict (day) do update set status = excluded.status, updated_at = now()",
        (day, status),
    )


def daytrade_day(conn: psycopg.Connection, day: date) -> dict | None:
    return conn.execute("select * from daytrade_days where day = %s", (day,)).fetchone()


def daytrade_unfinished_days(conn: psycopg.Connection, before: date) -> list[dict]:
    """Days before `before` that no afternoon job finished (not done, not closed), or that still
    have an open signal (its finalize failed), oldest first."""
    return conn.execute(
        "select * from daytrade_days d where d.day < %s and (d.status not in ('done', 'closed')"
        " or exists (select 1 from daytrade_signals s where s.day = d.day and s.status = 'open'))"
        " order by d.day",
        (before,),
    ).fetchall()


DAYTRADE_DAY_FIELDS = frozenset(
    {"status", "cycles", "last_update", "scanned", "usable", "candidates", "error"}
)


def update_daytrade_day(conn: psycopg.Connection, day: date, **fields: Any) -> None:
    unknown = sorted(set(fields) - DAYTRADE_DAY_FIELDS)
    if unknown:
        raise ValueError(f"unknown daytrade_days columns: {', '.join(unknown)}")
    sets = "".join(f"{k} = %s, " for k in fields)
    conn.execute(f"update daytrade_days set {sets}updated_at = now() where day = %s", (*fields.values(), day))


# Not in the on-conflict update: rank and the outcome have their own functions.
_SIGNAL_COLUMNS = (
    "trigger_at", "entry", "or_high", "or_low", "stop", "target", "volume_x", "cost_pct", "cost_r",
    "replay", "history", "net_replay_r", "net_history_r", "eligible", "headlines", "name", "flat_by",
)
_SIGNAL_JSON = {"replay", "history", "headlines"}


def upsert_daytrade_signal(conn: psycopg.Connection, row: Mapping[str, Any]) -> int:
    cols = ("day", "symbol", "market", *_SIGNAL_COLUMNS)
    values = [Jsonb(row[c]) if c in _SIGNAL_JSON else row[c] for c in cols]
    updates = ", ".join(f"{c} = excluded.{c}" for c in _SIGNAL_COLUMNS)
    r = conn.execute(
        f"insert into daytrade_signals ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
        f" on conflict (day, symbol, market) do update set {updates} returning id",
        values,
    ).fetchone()
    return r["id"]


def daytrade_signals_for(conn: psycopg.Connection, day: date) -> list[dict]:
    return conn.execute(
        "select * from daytrade_signals where day = %s order by rank nulls last, trigger_at, id", (day,)
    ).fetchall()


def update_daytrade_outcome(conn: psycopg.Connection, id: int, outcome: DayOutcome, net_r: float | None) -> None:
    conn.execute(
        "update daytrade_signals set status = %s, last_price = %s, last_at = %s, exit_at = %s,"
        " exit_price = %s, gross_r = %s, net_r = %s where id = %s",
        (outcome.status, outcome.last_price, outcome.last_at, outcome.exit_at, outcome.exit_price,
         outcome.gross_r, net_r, id),
    )


def set_daytrade_ranks(conn: psycopg.Connection, day: date, ranks: Mapping[int, int]) -> None:
    """The day's current top 3. best_rank keeps the best place each signal ever had (least() skips null)."""
    with conn.transaction():
        conn.execute("update daytrade_signals set rank = null where day = %s", (day,))
        for sid, rank in ranks.items():
            conn.execute(
                "update daytrade_signals set rank = %s, best_rank = least(best_rank, %s) where id = %s and day = %s",
                (rank, rank, sid, day),
            )


def assign_skill_ranks(conn: psycopg.Connection, day: date, ids: Sequence[int]) -> int:
    """Freeze the skill's top 3: give the day's free ranks (lowest first) to ids, in order. Ids that
    already have a rank are skipped and no stored rank ever changes. Returns how many were set."""
    with conn.transaction():
        rows = conn.execute(
            "select id, skill_rank from daytrade_signals where day = %s and id = any(%s)", (day, list(ids))
        ).fetchall()
        ranked = {r["id"] for r in rows if r["skill_rank"] is not None}
        used = {
            r["skill_rank"]
            for r in conn.execute(
                "select skill_rank from daytrade_signals where day = %s and skill_rank is not null", (day,)
            ).fetchall()
        }
        free = [k for k in (1, 2, 3) if k not in used]
        known = {r["id"] for r in rows}
        todo = [i for i in dict.fromkeys(ids) if i in known and i not in ranked]
        for sid, rank in zip(todo, free, strict=False):
            conn.execute(
                "update daytrade_signals set skill_rank = %s where id = %s and day = %s and skill_rank is null",
                (rank, sid, day),
            )
        return min(len(todo), len(free))


def prune_daytrade(conn: psycopg.Connection, now: datetime) -> None:
    """Deleting a day cascades to its signals."""
    conn.execute("delete from daytrade_days where day < %s", ((now - DAYTRADE_KEPT).date(),))


def live_runner_rule(conn: psycopg.Connection) -> tuple[int, dict] | None:
    """The live runner rule's version and settings; None before a backtest froze one."""
    r = conn.execute("select version, settings from runner_rules where live").fetchone()
    return (r["version"], r["settings"]) if r else None


def runner_rule_settings(conn: psycopg.Connection) -> dict[int, dict]:
    rows = conn.execute("select version, settings from runner_rules order by version").fetchall()
    return {r["version"]: r["settings"] for r in rows}


def freeze_runner_rule(conn: psycopg.Connection, settings: Mapping[str, Any], backtest_id: int | None) -> int:
    """Store the next rule version as the only live one, atomically. Returns the version."""
    with conn.transaction():
        conn.execute("update runner_rules set live = false where live")
        r = conn.execute(
            "insert into runner_rules (version, settings, backtest_id, live)"
            " select coalesce(max(version), 0) + 1, %s, %s, true from runner_rules returning version",
            (Jsonb(dict(settings)), backtest_id),
        ).fetchone()
        return r["version"]


def set_runner_rule_backtest(conn: psycopg.Connection, version: int, backtest_id: int) -> None:
    """Name the backtest that chose rule `version`."""
    conn.execute("update runner_rules set backtest_id = %s where version = %s", (backtest_id, version))


# Every column the pipeline may set when it stores a signal; the SQL names come only from here.
_RUNNER_SIGNAL_COLUMNS = (
    "signal_day", "symbol", "name", "rule_version", "change_pct", "volume_x", "dollar_volume", "close_pos",
    "signal_close", "signal_low", "spread_pct", "warnings", "warnings_checked", "status", "skip_reason",
    "entry_day", "entry", "stop", "target", "hold_by", "cost_r", "last_day", "last_close", "exit_day",
    "exit_price", "gross_r", "net_r", "premarket_status", "premarket_price", "premarket_move", "premarket_at",
)
# The columns update_runner_signal may change; its SQL names come only from here.
RUNNER_SIGNAL_FIELDS = (
    "status", "skip_reason", "entry_day", "entry", "stop", "target", "hold_by", "cost_r", "last_day", "last_close",
    "exit_day", "exit_price", "gross_r", "net_r",
)


def insert_runner_signal(conn: psycopg.Connection, row: Mapping[str, Any]) -> bool:
    """Store a signal once: a second one for the same day and symbol is ignored. True when inserted."""
    unknown = sorted(set(row) - set(_RUNNER_SIGNAL_COLUMNS))
    if unknown:
        raise ValueError(f"unknown runner_signals columns: {', '.join(unknown)}")
    cols = [c for c in _RUNNER_SIGNAL_COLUMNS if c in row]
    values = [Jsonb(row[c]) if c == "warnings" else row[c] for c in cols]
    cur = conn.execute(
        f"insert into runner_signals ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
        " on conflict (signal_day, symbol) do nothing",
        values,
    )
    return cur.rowcount == 1


def stored_runner_symbols(conn: psycopg.Connection, signal_day: date) -> set[str]:
    """The symbols already stored as signals for `signal_day`."""
    rows = conn.execute("select symbol from runner_signals where signal_day = %s", (signal_day,)).fetchall()
    return {row["symbol"] for row in rows}


def runner_signals_without_premarket(conn: psycopg.Connection, signal_day: date) -> list[dict]:
    """The id and symbol of each `signal_day` signal still waiting for its entry with no pre-market reading yet."""
    return conn.execute(
        "select id, symbol from runner_signals"
        " where signal_day = %s and status = 'waiting' and premarket_status is null order by id",
        (signal_day,),
    ).fetchall()


def set_runner_premarket(
    conn: psycopg.Connection, id: int, *, status: str, price: float | None, move: float | None, at: datetime | None
) -> bool:
    """Store a signal's first pre-market reading; one that already has a reading keeps it. True when stored.

    The only way the pipeline changes these four columns after the insert: update_runner_signal cannot.
    """
    cur = conn.execute(
        "update runner_signals set premarket_status = %s, premarket_price = %s, premarket_move = %s,"
        " premarket_at = %s where id = %s and premarket_status is null",
        (status, price, move, at, id),
    )
    return cur.rowcount == 1


def unsettled_runner_signals(conn: psycopg.Connection) -> list[dict]:
    """Signals still waiting for their entry or still open, oldest first."""
    return conn.execute(
        "select * from runner_signals where status in ('waiting', 'open') order by signal_day, id"
    ).fetchall()


def update_runner_signal(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    unknown = sorted(set(fields) - set(RUNNER_SIGNAL_FIELDS))
    if unknown:
        raise ValueError(f"unknown runner_signals columns: {', '.join(unknown)}")
    cols = [c for c in RUNNER_SIGNAL_FIELDS if c in fields]
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(f"update runner_signals set {sets} where id = %s", (*(fields[c] for c in cols), id))


_RUNNER_BACKTEST_COLUMNS = (
    "data_from", "data_to", "cutoff", "variants_tried", "rule_version", "frozen", "pick", "split_suspect",
)


def insert_runner_backtest(conn: psycopg.Connection, row: Mapping[str, Any]) -> int:
    values = [
        Jsonb(row[c]) if c in ("frozen", "pick") and row[c] is not None else row[c]
        for c in _RUNNER_BACKTEST_COLUMNS
    ]
    r = conn.execute(
        f"insert into runner_backtests ({', '.join(_RUNNER_BACKTEST_COLUMNS)})"
        f" values ({', '.join(['%s'] * len(_RUNNER_BACKTEST_COLUMNS))}) returning id",
        values,
    ).fetchone()
    return r["id"]


def prune_runner_signals(conn: psycopg.Connection, before: date) -> int:
    """Delete signals from days before `before`. Returns how many went."""
    return conn.execute("delete from runner_signals where signal_day < %s", (before,)).rowcount


def insert_plus5_model(conn: psycopg.Connection, row: Mapping[str, Any]) -> int:
    """Store a trained +5% model with its settings and backtest. Returns its id."""
    r = conn.execute(
        "insert into plus5_models (data_to, settings, model, high_model, backtest)"
        " values (%s, %s, %s, %s, %s) returning id",
        (row["data_to"], Jsonb(row["settings"]), row["model"], row["high_model"], Jsonb(row["backtest"])),
    ).fetchone()
    return r["id"]


def latest_plus5_model(conn: psycopg.Connection) -> dict | None:
    """The newest +5% model; None before one is trained."""
    return conn.execute("select * from plus5_models order by trained_at desc, id desc limit 1").fetchone()


def prune_plus5_models(conn: psycopg.Connection, keep: int) -> int:
    """Keep the newest `keep` +5% models (by trained_at, then id); delete the rest. Returns how many went."""
    return conn.execute(
        "delete from plus5_models where id not in ("
        " select id from plus5_models order by trained_at desc, id desc limit %s)",
        (keep,),
    ).rowcount


def plus5_listed(conn: psycopg.Connection, day: date) -> bool:
    """True once `day` has stored picks."""
    return conn.execute("select exists (select 1 from plus5_picks where day = %s) as ok", (day,)).fetchone()["ok"]


def plus5_picks_on(conn: psycopg.Connection, day: date) -> list[dict]:
    """`day`'s stored picks (all 30), by rank."""
    return conn.execute("select * from plus5_picks where day = %s order by rank", (day,)).fetchall()


def insert_plus5_order_model(conn: psycopg.Connection, row: Mapping[str, Any]) -> int:
    """Store a trained 9:25 order model with its settings and backtest; `high_model`, its likely-high models, may be
    left out (stored as null). Returns its id."""
    r = conn.execute(
        "insert into plus5_order_models (data_to, settings, model, high_model, backtest)"
        " values (%s, %s, %s, %s, %s) returning id",
        (row["data_to"], Jsonb(row["settings"]), row["model"], row.get("high_model"), Jsonb(row["backtest"])),
    ).fetchone()
    return r["id"]


def latest_plus5_order_model(conn: psycopg.Connection) -> dict | None:
    """The newest 9:25 order model; None before one is trained."""
    return conn.execute("select * from plus5_order_models order by trained_at desc, id desc limit 1").fetchone()


def prune_plus5_order_models(conn: psycopg.Connection, keep: int) -> int:
    """Keep the newest `keep` 9:25 order models (by trained_at, then id); delete the rest. Returns how many went."""
    return conn.execute(
        "delete from plus5_order_models where id not in ("
        " select id from plus5_order_models order by trained_at desc, id desc limit %s)",
        (keep,),
    ).rowcount


def set_plus5_order(
    conn: psycopg.Connection, day: date, rows: Sequence[Mapping[str, Any]], replayed: bool = False,
) -> int:
    """Store `day`'s 9:25 order: each pick (by id) with its place, score, reading and likely highs, all of them or none.

    `replayed` marks an order worked out after that morning. A day keeps the first order it gets. Returns how many picks
    were given a place: 0 when the day had an order. The likely highs' columns are named only when a pick has some, so
    a database without them (migration 0049) still stores the order.
    """
    columns = ["order_rank", "order_score", "order_price", "order_move", "order_at"]
    if any(r["order_high_mid_pct"] is not None for r in rows):
        columns += ["order_high_mid_pct", "order_high_tenth_pct"]
    with conn.transaction():
        had = conn.execute(
            "select exists (select 1 from plus5_picks where day = %s and order_rank is not null) as had", (day,),
        ).fetchone()["had"]
        if had or not rows:
            return 0
        with conn.cursor() as cur:
            cur.executemany(
                f"update plus5_picks set {', '.join(f'{c} = %s' for c in columns)}, order_replayed = %s"
                " where id = %s and day = %s",
                [(*(r[c] for c in columns), replayed, r["id"], day) for r in rows],
            )
            return cur.rowcount


def clear_plus5_order_inputs(conn: psycopg.Connection, before: date) -> int:
    """Empty the stored 9:25 order inputs of picks from days before `before`. Returns how many rows had some."""
    return conn.execute(
        "update plus5_picks set order_inputs = null where day < %s and order_inputs is not null", (before,),
    ).rowcount


def email_alerts_sent(conn: psycopg.Connection, day: date, kind: str) -> set[str]:
    """The keys an email alert (`kind`) already sent on `day`."""
    rows = conn.execute("select symbol from email_alerts where day = %s and kind = %s", (day, kind)).fetchall()
    return {r["symbol"] for r in rows}


def record_email_alerts(conn: psycopg.Connection, day: date, kind: str, keys: Sequence[str]) -> None:
    """Record that `kind`'s email went out on `day` for `keys` (a key already recorded stays as it was)."""
    with conn.transaction():
        for key in keys:
            conn.execute(
                "insert into email_alerts (day, kind, symbol) values (%s, %s, %s) on conflict do nothing",
                (day, kind, key),
            )


# Every column the pipeline may set when it stores a pick; the SQL names come only from here.
_PLUS5_PICK_COLUMNS = (
    "day", "rank", "symbol", "name", "chance", "high_mid_pct", "prev_close", "prev_change", "spread_pct",
    "model_rank", "premarket_status", "premarket_price", "premarket_move", "premarket_at", "short_ratio", "short_dev",
    "pm_dollars", "vol_ratio", "pm_range", "sec_news", "order_inputs",
)
# The columns update_plus5_pick may change; its SQL names come only from here.
PLUS5_PICK_FIELDS = ("open", "high", "close", "status", "result_pct")


def insert_plus5_picks(conn: psycopg.Connection, rows: Sequence[Mapping[str, Any]]) -> int:
    """Store a day's picks; a pick whose day and symbol or day and rank is taken is ignored.

    `name` and `prev_change` may be left out (stored as null); `high_mid_pct` is required; `order_inputs` is a dict.
    Returns how many rows went in.
    """
    inserted = 0
    for row in rows:
        unknown = sorted(set(row) - set(_PLUS5_PICK_COLUMNS))
        if unknown:
            raise ValueError(f"unknown plus5_picks columns: {', '.join(unknown)}")
        cols = [c for c in _PLUS5_PICK_COLUMNS if c in row]
        inserted += conn.execute(
            f"insert into plus5_picks ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
            " on conflict do nothing",
            [Jsonb(row[c]) if c == "order_inputs" and row[c] is not None else row[c] for c in cols],
        ).rowcount
    return inserted


def unsettled_plus5_picks(conn: psycopg.Connection) -> list[dict]:
    """Picks not yet graded, oldest day first, best rank first."""
    return conn.execute("select * from plus5_picks where status = 'open' order by day, rank").fetchall()


def update_plus5_pick(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    unknown = sorted(set(fields) - set(PLUS5_PICK_FIELDS))
    if unknown:
        raise ValueError(f"unknown plus5_picks columns: {', '.join(unknown)}")
    cols = [c for c in PLUS5_PICK_FIELDS if c in fields]
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(f"update plus5_picks set {sets} where id = %s", (*(fields[c] for c in cols), id))


def prune_plus5_picks(conn: psycopg.Connection, before: date) -> int:
    """Delete picks from days before `before`. Returns how many went."""
    return conn.execute("delete from plus5_picks where day < %s", (before,)).rowcount


def insert_weekly5_model(conn: psycopg.Connection, row: Mapping[str, Any]) -> int:
    """Store a trained weekly top 5 model pair with its settings and backtest. Returns its id."""
    r = conn.execute(
        "insert into weekly5_models (data_to, settings, up_model, drop_model, backtest)"
        " values (%s, %s, %s, %s, %s) returning id",
        (row["data_to"], Jsonb(row["settings"]), row["up_model"], row["drop_model"], Jsonb(row["backtest"])),
    ).fetchone()
    return r["id"]


def latest_weekly5_model(conn: psycopg.Connection) -> dict | None:
    """The newest weekly top 5 model; None before one is trained."""
    return conn.execute("select * from weekly5_models order by trained_at desc, id desc limit 1").fetchone()


def prune_weekly5_models(conn: psycopg.Connection, keep: int) -> int:
    """Keep the newest `keep` weekly top 5 models (by trained_at, then id); delete the rest. Returns how many went."""
    return conn.execute(
        "delete from weekly5_models where id not in ("
        " select id from weekly5_models order by trained_at desc, id desc limit %s)",
        (keep,),
    ).rowcount


def weekly5_listed(conn: psycopg.Connection, week_of: date) -> bool:
    """True once the week starting `week_of` has stored picks."""
    return conn.execute(
        "select exists (select 1 from weekly5_picks where week_of = %s) as ok", (week_of,)
    ).fetchone()["ok"]


# Every column the pipeline may set when it stores a weekly pick; the SQL names come only from here.
_WEEKLY5_PICK_COLUMNS = ("week_of", "rank", "symbol", "name", "p_up", "p_drop", "prev_close", "spread_pct")
# The columns update_weekly5_pick may change; its SQL names come only from here.
WEEKLY5_PICK_FIELDS = (
    "entry", "target", "stop", "last_day", "last_close", "exit_day", "exit_price", "status", "skip_reason",
    "result_pct",
)


def insert_weekly5_picks(conn: psycopg.Connection, rows: Sequence[Mapping[str, Any]]) -> int:
    """Store a week's picks; a pick whose week and symbol or week and rank is taken is ignored.

    `name` may be left out (stored as null). Returns how many rows went in.
    """
    inserted = 0
    for row in rows:
        unknown = sorted(set(row) - set(_WEEKLY5_PICK_COLUMNS))
        if unknown:
            raise ValueError(f"unknown weekly5_picks columns: {', '.join(unknown)}")
        cols = [c for c in _WEEKLY5_PICK_COLUMNS if c in row]
        inserted += conn.execute(
            f"insert into weekly5_picks ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
            " on conflict do nothing",
            [row[c] for c in cols],
        ).rowcount
    return inserted


def unsettled_weekly5_picks(conn: psycopg.Connection) -> list[dict]:
    """Weekly picks still open, oldest week first, best rank first."""
    return conn.execute("select * from weekly5_picks where status = 'open' order by week_of, rank").fetchall()


def update_weekly5_pick(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    unknown = sorted(set(fields) - set(WEEKLY5_PICK_FIELDS))
    if unknown:
        raise ValueError(f"unknown weekly5_picks columns: {', '.join(unknown)}")
    cols = [c for c in WEEKLY5_PICK_FIELDS if c in fields]
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(f"update weekly5_picks set {sets} where id = %s", (*(fields[c] for c in cols), id))


def prune_weekly5_picks(conn: psycopg.Connection, before: date) -> int:
    """Delete picks from weeks before `before`. Returns how many went."""
    return conn.execute("delete from weekly5_picks where week_of < %s", (before,)).rowcount


def spikes_listed(conn: psycopg.Connection, day: date) -> bool:
    """True once Spike watch has stored its `day` (a spike_days row, even for a morning that listed nothing)."""
    return conn.execute("select exists (select 1 from spike_days where day = %s) as ok", (day,)).fetchone()["ok"]


# Every column the pipeline may set when it stores a morning's spike_days row; the SQL names come only from here.
_SPIKE_DAY_COLUMNS = (
    "day", "j_day", "priced", "heat", "on_a", "on_f", "listed", "dropped_split", "float_yahoo", "float_saved",
    "float_none", "float_unknown", "float_partial",
)
# Every column the pipeline may set when it stores a spike_watch row; the SQL names come only from here.
_SPIKE_ROW_COLUMNS = (
    "day", "j_day", "symbol", "name", "on_a", "on_f", "j_close", "j_change", "run5_change", "volume_x",
    "dollar_volume", "up20", "prior100", "run5", "volx10", "split_day", "split_ratio", "sessions_since_split",
    "float_shares", "float_source", "float_value", "short_pct", "premarket_status", "premarket_price",
    "premarket_move", "premarket_at",
)
# The columns update_spike_row may change (the settle); its SQL names come only from here.
SPIKE_ROW_FIELDS = (
    "d_open", "d_high", "d_low", "d_close", "d_dollar", "high_change", "close_change", "doubled", "up50", "status",
)
# The columns of a saved float reading; save_floats' SQL names come only from here.
_SPIKE_FLOAT_COLUMNS = ("symbol", "float_shares", "shares_out", "market_cap", "short_pct", "read_on")


def insert_spike_day(conn: psycopg.Connection, row: Mapping[str, Any]) -> bool:
    """Store a morning's spike_days row once: a second one for the same day is ignored. True when inserted.

    The counts from `dropped_split` on may be left out (stored as 0, `float_partial` as false).
    """
    unknown = sorted(set(row) - set(_SPIKE_DAY_COLUMNS))
    if unknown:
        raise ValueError(f"unknown spike_days columns: {', '.join(unknown)}")
    cols = [c for c in _SPIKE_DAY_COLUMNS if c in row]
    cur = conn.execute(
        f"insert into spike_days ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
        " on conflict (day) do nothing",
        [row[c] for c in cols],
    )
    return cur.rowcount == 1


def insert_spike_rows(conn: psycopg.Connection, rows: Sequence[Mapping[str, Any]]) -> int:
    """Store a morning's listed stocks; a row whose day and symbol is taken is ignored. Returns how many went in.

    Every key must be a spike_watch column the pipeline sets (`_SPIKE_ROW_COLUMNS`); a nullable one left out is null.
    """
    inserted = 0
    for row in rows:
        unknown = sorted(set(row) - set(_SPIKE_ROW_COLUMNS))
        if unknown:
            raise ValueError(f"unknown spike_watch columns: {', '.join(unknown)}")
        cols = [c for c in _SPIKE_ROW_COLUMNS if c in row]
        inserted += conn.execute(
            f"insert into spike_watch ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})"
            " on conflict (day, symbol) do nothing",
            [row[c] for c in cols],
        ).rowcount
    return inserted


def open_spike_rows(conn: psycopg.Connection, through: date) -> list[dict]:
    """Spike watch rows not yet settled from days on or before `through`, oldest day first, then by symbol."""
    return conn.execute(
        "select * from spike_watch where status = 'open' and day <= %s order by day, symbol", (through,)
    ).fetchall()


def update_spike_row(conn: psycopg.Connection, id: int, **fields: Any) -> None:
    unknown = sorted(set(fields) - set(SPIKE_ROW_FIELDS))
    if unknown:
        raise ValueError(f"unknown spike_watch columns: {', '.join(unknown)}")
    cols = [c for c in SPIKE_ROW_FIELDS if c in fields]
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    conn.execute(f"update spike_watch set {sets} where id = %s", (*(fields[c] for c in cols), id))


def unsettled_spike_days(conn: psycopg.Connection, through: date) -> list[dict]:
    """Spike days on or before `through` whose whole-market count is not stored yet, oldest first."""
    return conn.execute(
        "select * from spike_days where settled_at is null and day <= %s order by day", (through,)
    ).fetchall()


def spike_marks(conn: psycopg.Connection, day: date) -> dict[str, tuple[bool, bool]]:
    """Each stock listed on `day`, by symbol: whether it was on list A and on list F."""
    rows = conn.execute("select symbol, on_a, on_f from spike_watch where day = %s", (day,)).fetchall()
    return {row["symbol"]: (row["on_a"], row["on_f"]) for row in rows}


def settle_spike_day(
    conn: psycopg.Connection, day: date, *, priced_d: int, up50_count: int, doubled: list[dict]
) -> None:
    """Store a spike day's whole-market count and its doublers ([{symbol, high, close, on}]) and mark it settled."""
    conn.execute(
        "update spike_days set priced_d = %s, up50_count = %s, doubled = %s, settled_at = now() where day = %s",
        (priced_d, up50_count, Jsonb(doubled), day),
    )


def saved_floats(conn: psycopg.Connection, symbols: Sequence[str]) -> dict[str, dict]:
    """The saved float reading of each of `symbols` that has one, by symbol."""
    if not symbols:
        return {}
    rows = conn.execute("select * from spike_floats where symbol = any(%s)", (list(symbols),)).fetchall()
    return {row["symbol"]: row for row in rows}


def save_floats(conn: psycopg.Connection, rows: Sequence[Mapping[str, Any]]) -> None:
    """Save fresh float readings, one per symbol. A reading replaces the symbol's saved one whole: a field it leaves
    out is stored as null. `symbol` and `read_on` are required."""
    for row in rows:
        unknown = sorted(set(row) - set(_SPIKE_FLOAT_COLUMNS))
        if unknown:
            raise ValueError(f"unknown spike_floats columns: {', '.join(unknown)}")
        updates = ", ".join(f"{c} = excluded.{c}" for c in _SPIKE_FLOAT_COLUMNS if c != "symbol")
        conn.execute(
            f"insert into spike_floats ({', '.join(_SPIKE_FLOAT_COLUMNS)})"
            f" values ({', '.join(['%s'] * len(_SPIKE_FLOAT_COLUMNS))})"
            f" on conflict (symbol) do update set {updates}",
            [row.get(c) for c in _SPIKE_FLOAT_COLUMNS],
        )


def prune_spikes(conn: psycopg.Connection, before: date) -> int:
    """Delete Spike watch rows and days from days before `before`. Returns how many went (rows and days together).

    Saved float readings are kept: they are replaced by symbol, not by day.
    """
    rows = conn.execute("delete from spike_watch where day < %s", (before,)).rowcount
    return rows + conn.execute("delete from spike_days where day < %s", (before,)).rowcount
