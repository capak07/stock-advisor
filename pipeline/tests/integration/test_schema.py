import uuid
from contextlib import contextmanager
from datetime import UTC, date, datetime

import psycopg
import pytest

from advisor.store import repo
from advisor.store.db import MIGRATIONS_DIR

OWNER = uuid.UUID("00000000-0000-0000-0000-000000000001")
STRANGER = uuid.UUID("00000000-0000-0000-0000-000000000002")
AAPL_LOT = (
    "insert into lots (account, symbol, asset_type, qty, price, currency, fx_rate_cad, bought_at)"
    " values ('tfsa', 'AAPL', 'stock', 1, 100, 'USD', 1.37, '2026-10-01')"
)


@contextmanager
def acting_as(conn, role: str, user_id: uuid.UUID | None = None):
    conn.execute(f"set role {role}")
    conn.execute(
        "select set_config('request.jwt.claim.sub', %s, false)", (str(user_id or ""),)
    )
    try:
        yield
    finally:
        conn.execute("reset role")
        conn.execute("select set_config('request.jwt.claim.sub', '', false)")


@pytest.fixture
def owned_db(db):
    db.execute("insert into app_config (id, owner_id) values (1, %s)", (OWNER,))
    db.execute("insert into runs (kind, et_date) values ('pre_open', '2026-10-14')")
    return db


def test_owner_reads_runs(owned_db):
    with acting_as(owned_db, "authenticated", OWNER):
        assert len(owned_db.execute("select * from runs").fetchall()) == 1


def test_stranger_and_anon_see_nothing(owned_db):
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from runs").fetchall() == []
    with acting_as(owned_db, "anon"):
        assert owned_db.execute("select * from runs").fetchall() == []


def test_owner_can_write_lots_but_not_runs(owned_db):
    with acting_as(owned_db, "authenticated", OWNER):
        owned_db.execute(
            AAPL_LOT
        )
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute("insert into runs (kind, et_date) values ('pre_close', '2026-10-14')")


def test_stranger_cannot_write_lots(owned_db):
    with acting_as(owned_db, "authenticated", STRANGER):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(
                AAPL_LOT
            )


def test_only_one_published_run_per_kind_and_day(db):
    db.execute("insert into runs (kind, et_date, published) values ('pre_open', '2026-10-14', true)")
    with pytest.raises(psycopg.errors.UniqueViolation):
        db.execute(
            "insert into runs (kind, et_date, published) values ('pre_open', '2026-10-14', true)"
        )


@pytest.mark.parametrize(
    "symbol", ["aapl", "BRK-B", " TSLA", "$TSLA", "ry.to", "RY.TSX", "RCI.B.TO", "REI-UNIT.TO", "RY-.TO"]
)
def test_malformed_stock_symbols_are_rejected(db, symbol):
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("insert into watchlist (symbol, asset_type) values (%s, 'stock')", (symbol,))


@pytest.mark.parametrize("table", ["watchlist", "lots", "sells"])
def test_us_tsx_and_crypto_symbols_are_accepted_everywhere(db, table):
    for symbol, asset_type in [
        ("BRK.B", "stock"), ("RY.TO", "stock"), ("RCI-B.TO", "stock"), ("REI-UN.TO", "stock"),
        ("BTC", "crypto"),
    ]:
        if table == "watchlist":
            db.execute(
                "insert into watchlist (symbol, asset_type) values (%s, %s)", (symbol, asset_type)
            )
            continue
        day = "bought_at" if table == "lots" else "sold_at"
        db.execute(
            f"insert into {table} (account, symbol, asset_type, qty, price, currency, {day})"
            " values (%s, %s, %s, 1, 10, 'CAD', '2026-10-01')",
            ("crypto" if asset_type == "crypto" else "tfsa", symbol, asset_type),
        )
    assert db.execute(f"select count(*) as n from {table}").fetchone()["n"] == 5


def test_every_public_table_has_row_level_security(db):
    rows = db.execute(
        "select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace"
        " where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity"
    ).fetchall()
    assert rows == []


def test_owner_can_update_and_delete_lots(owned_db):
    owned_db.execute(
        AAPL_LOT
    )
    with acting_as(owned_db, "authenticated", OWNER):
        updated = owned_db.execute("update lots set qty = 2 where symbol = 'AAPL'")
        assert updated.rowcount == 1
        deleted = owned_db.execute("delete from lots where symbol = 'AAPL'")
        assert deleted.rowcount == 1
    assert owned_db.execute("select count(*) as n from lots").fetchone()["n"] == 0


def test_anon_cannot_write_lots(owned_db):
    with acting_as(owned_db, "anon"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(
                AAPL_LOT
            )


def test_owner_cannot_write_picks(owned_db):
    run_id = owned_db.execute("select id from runs").fetchone()["id"]
    with acting_as(owned_db, "authenticated", OWNER):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(
                "insert into picks (run_id, symbol, style, horizon_days, exit_by,"
                " entry_ref_price, stop, risk_level, risk_score, max_position_pct, rank)"
                " values (%s, 'AAPL', 'swing', 10, '2026-10-28', 10, 9, 'low', 0.1, 5, 1)",
                (run_id,),
            )


def test_pipeline_role_writes_pipeline_tables_but_only_reads_holdings(db):
    db.execute(
        AAPL_LOT
    )
    with acting_as(db, "pipeline_rw"):
        db.execute("insert into runs (kind, et_date) values ('pre_open', '2026-10-14')")
        assert len(db.execute("select * from lots").fetchall()) == 1
        for statement in (
            "insert into lots (account, symbol, asset_type, qty, price, currency, fx_rate_cad,"
            " bought_at) values ('tfsa', 'MSFT', 'stock', 1, 100, 'USD', 1.37, '2026-10-01')",
            "insert into watchlist (symbol, asset_type) values ('NVDA', 'stock')",
            "update app_config set owner_id = owner_id",
            "create table sneaky (i int)",
            "select * from schema_migrations",
            "update lots set qty = qty",
            "delete from lots",
            "update sells set qty = qty",
            "delete from sells",
            "delete from watchlist",
        ):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                db.execute(statement)


def test_every_table_except_migrations_has_a_pipeline_policy(db):
    missing = db.execute(
        "select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace"
        " where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'schema_migrations'"
        " and not exists (select 1 from pg_policies p where p.schemaname = 'public'"
        "   and p.tablename = c.relname and 'pipeline_rw' = any(p.roles))"
    ).fetchall()
    assert missing == []


def test_health_rows_have_no_run_and_run_rows_need_one(db):
    db.execute(
        "insert into source_health (run_id, source, status, latency_ms, records,"
        " consecutive_failures, context) values (null, 'nasdaq_symbols', 'partial', 5, 1, 0, 'health')"
    )
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(
            "insert into source_health (run_id, source, status, latency_ms, records,"
            " consecutive_failures, context) values (null, 'nasdaq_symbols', 'ok', 5, 1, 0, 'run')"
        )


def test_stocks_need_a_market_and_crypto_has_none(db):
    db.execute(
        "insert into symbols (symbol, asset_type, market, name, exchange) values"
        " ('RY.TO', 'stock', 'TSX', 'Royal Bank of Canada', 'TSX'), ('BTC', 'crypto', null, 'Bitcoin', '-')"
    )
    for values in [("AAPL", "stock", None), ("ETH", "crypto", "US"), ("VOD", "stock", "LSE")]:
        with pytest.raises(psycopg.errors.CheckViolation):
            db.execute(
                "insert into symbols (symbol, asset_type, market, name, exchange)"
                " values (%s, %s, %s, 'n', 'x')",
                values,
            )


def test_crypto_lives_only_in_the_crypto_account(db):
    lot = (
        "insert into lots (account, symbol, asset_type, qty, price, currency, bought_at)"
        " values (%s, %s, %s, 1, 10, 'CAD', '2026-10-01')"
    )
    db.execute(lot, ("crypto", "BTC", "crypto"))
    for values in [("tfsa", "ETH", "crypto"), ("crypto", "RY.TO", "stock"), ("cash", "RY.TO", "stock")]:
        with pytest.raises(psycopg.errors.CheckViolation):
            db.execute(lot, values)


def test_usd_trades_need_an_exchange_rate(db):
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(
            "insert into sells (account, symbol, asset_type, qty, price, currency, sold_at)"
            " values ('tfsa', 'AAPL', 'stock', 1, 100, 'USD', '2026-10-01')"
        )
    db.execute(
        "insert into sells (account, symbol, asset_type, qty, price, currency, sold_at)"
        " values ('tfsa', 'RY.TO', 'stock', 1, 100, 'CAD', '2026-10-01')"
    )


def test_holding_actions_are_per_account_without_data_conflict(db):
    run_id = db.execute(
        "insert into runs (kind, et_date) values ('pre_open', '2026-10-14') returning id"
    ).fetchone()["id"]
    action = (
        "insert into holding_actions (run_id, account, symbol, asset_type, action)"
        " values (%s, %s, 'AAPL', 'stock', %s)"
    )
    db.execute(action, (run_id, "tfsa", "hold"))
    db.execute(action, (run_id, "rrsp", "trim"))  # the same stock in a second account
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(action, (run_id, "fhsa", "data_conflict"))
    row = db.execute("select warnings from holding_actions where account = 'tfsa'").fetchone()
    assert row["warnings"] == []


def test_picks_and_models_are_per_market(db):
    run_id = db.execute(
        "insert into runs (kind, et_date) values ('pre_open', '2026-10-14') returning id"
    ).fetchone()["id"]
    pick = (
        "insert into picks (run_id, symbol, market, style, horizon_days, exit_by, entry_ref_price,"
        " stop, risk_level, risk_score, max_position_pct, rank)"
        " values (%s, 'RY.TO', %s, 'swing', 10, '2026-10-28', 10, 9, 'low', 0.1, 5, 1)"
    )
    db.execute(pick, (run_id, "TSX"))
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(pick, (run_id, None))
    db.execute("insert into models (version, kind, trained_at) values ('v1', 'stock_tsx', now())")
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("insert into models (version, kind, trained_at) values ('v2', 'stock', now())")


def test_settings_has_one_seeded_row_that_only_the_owner_can_update(owned_db):
    row = owned_db.execute("select * from settings").fetchone()
    assert (
        row["usd_fx_fee_pct"], row["crypto_fee_pct"],
        row["tfsa_round_trips_warn"], row["tfsa_short_hold_share_warn"],
    ) == (1.5, 2.0, 24, 0.5)
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("update settings set usd_fx_fee_pct = 1.0").rowcount == 1
        assert owned_db.execute("delete from settings").rowcount == 0  # no delete policy
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute("insert into settings (id) values (1)")
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from settings").fetchall() == []
        assert owned_db.execute("update settings set usd_fx_fee_pct = 9").rowcount == 0
    assert owned_db.execute("select usd_fx_fee_pct from settings").fetchone()["usd_fx_fee_pct"] == 1
    with pytest.raises(psycopg.errors.CheckViolation):
        owned_db.execute("update settings set tfsa_short_hold_share_warn = 1.5")


def test_anon_sees_and_changes_no_settings(owned_db):
    with acting_as(owned_db, "anon"):
        assert owned_db.execute("select * from settings").fetchall() == []
        assert owned_db.execute("update settings set usd_fx_fee_pct = 9").rowcount == 0
    assert owned_db.execute("select usd_fx_fee_pct from settings").fetchone()["usd_fx_fee_pct"] == 1.5


def test_pipeline_reads_settings_but_cannot_change_them(db):
    with acting_as(db, "pipeline_rw"):
        assert db.execute("select usd_fx_fee_pct from settings").fetchone()["usd_fx_fee_pct"] == 1.5
        for statement in (
            "update settings set usd_fx_fee_pct = 0",
            "delete from settings",
            "insert into settings (id) values (2)",
        ):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                db.execute(statement)


def test_the_owner_reads_price_history_and_only_the_pipeline_writes_it(owned_db):
    owned_db.execute("insert into daily_closes values ('AAPL', 'stock', '2026-10-13', 228, 'USD')")
    owned_db.execute("insert into fx_rates values ('2026-10-13', 1.3712)")
    with acting_as(owned_db, "authenticated", OWNER):
        assert len(owned_db.execute("select * from daily_closes").fetchall()) == 1
        assert len(owned_db.execute("select * from fx_rates").fetchall()) == 1
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute("insert into daily_closes values ('MSFT', 'stock', '2026-10-13', 410, 'USD')")
        assert owned_db.execute("update fx_rates set usd_cad = 1").rowcount == 0
        assert owned_db.execute("delete from daily_closes").rowcount == 0
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from daily_closes").fetchall() == []
        assert owned_db.execute("select * from fx_rates").fetchall() == []
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute("insert into daily_closes values ('MSFT', 'stock', '2026-10-13', 410, 'USD')")
        assert owned_db.execute("update fx_rates set usd_cad = 1.3715").rowcount == 1


@pytest.mark.parametrize(
    ("symbol", "asset_type", "currency"),
    [("aapl", "stock", "USD"), ("RY.TSX", "stock", "CAD"), ("btc", "crypto", "USD"), ("AAPL", "stock", "EUR")],
)
def test_malformed_closes_are_rejected(db, symbol, asset_type, currency):
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(
            "insert into daily_closes values (%s, %s, '2026-10-13', 10, %s)", (symbol, asset_type, currency)
        )


def test_the_owner_reads_sources_and_only_the_pipeline_writes_them(owned_db):
    owned_db.execute(
        "insert into sources (name, category, core, cadence, asset_types, markets)"
        " values ('fred', 'macro', true, 'daily', '{stock}', '{US,TSX}')"
    )
    with acting_as(owned_db, "authenticated", OWNER):
        assert [r["name"] for r in owned_db.execute("select name from sources").fetchall()] == ["fred"]
        assert owned_db.execute("update sources set core = false").rowcount == 0
        assert owned_db.execute("delete from sources").rowcount == 0
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from sources").fetchall() == []
    with acting_as(owned_db, "pipeline_rw"):
        assert owned_db.execute("update sources set core = false").rowcount == 1


@pytest.mark.parametrize(
    ("category", "cadence", "asset_types", "markets"),
    [("weather", "daily", "{stock}", "{US}"), ("macro", "hourly", "{stock}", "{US}"),
     ("macro", "daily", "{}", "{US}"), ("macro", "daily", "{bond}", "{US}"),
     ("macro", "daily", "{stock}", "{NYSE}")],
)
def test_malformed_sources_are_rejected(db, category, cadence, asset_types, markets):
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(
            "insert into sources (name, category, core, cadence, asset_types, markets)"
            " values ('x', %s, true, %s, %s, %s)",
            (category, cadence, asset_types, markets),
        )


def test_the_owner_learns_each_sources_last_good_answer(owned_db):
    for source, status, at in [
        ("fred", "partial", "2026-10-15T19:00Z"), ("fred", "failed", "2026-10-16T19:00Z"),
        ("fred", "ok", "2026-10-14T19:00Z"), ("sec_8k", "stale", "2026-10-16T19:00Z"),
    ]:
        owned_db.execute(
            "insert into source_health (source, status, latency_ms, records, consecutive_failures,"
            " attempted_at, context) values (%s, %s, 1, 1, 0, %s, 'health')",
            (source, status, at),
        )
    last_ok = "select source, attempted_at from source_last_ok"
    with acting_as(owned_db, "authenticated", OWNER):
        assert [tuple(r.values()) for r in owned_db.execute(last_ok).fetchall()] == [
            ("fred", datetime(2026, 10, 15, 19, tzinfo=UTC)),
        ]  # a stale answer served old values, so it isn't a good one
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute(last_ok).fetchall() == []


def test_only_the_owner_learns_the_database_size(owned_db):
    size = "select public.database_size() as size"
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute(size).fetchone()["size"] > 0
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute(size).fetchone()["size"] is None
    with acting_as(owned_db, "anon"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(size)


def test_the_owner_reads_model_files_and_only_the_pipeline_writes_them(owned_db):
    owned_db.execute("insert into models (version, kind, trained_at) values ('v1', 'stock_tsx', now())")
    owned_db.execute("insert into model_files (version, name, body) values ('v1', 'meta', '\\x7b7d')")
    with acting_as(owned_db, "authenticated", OWNER):
        assert [r["name"] for r in owned_db.execute("select name from model_files").fetchall()] == ["meta"]
        assert owned_db.execute("delete from model_files").rowcount == 0
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from model_files").fetchall() == []
    with acting_as(owned_db, "pipeline_rw"):
        assert owned_db.execute("update model_files set body = '\\x00'").rowcount == 1
    with pytest.raises(psycopg.errors.CheckViolation):
        owned_db.execute("insert into model_files (version, name, body) values ('v1', 'Bad Name', '\\x00')")


def test_the_owner_reads_avoid_checks_and_only_the_pipeline_writes_them(owned_db):
    owned_db.execute("insert into avoid_checks (market, checked_at, enabled, reason) values ('US', now(), true, 'ok')")
    with acting_as(owned_db, "authenticated", OWNER):
        assert [r["reason"] for r in owned_db.execute("select reason from avoid_checks").fetchall()] == ["ok"]
        assert owned_db.execute("delete from avoid_checks").rowcount == 0
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from avoid_checks").fetchall() == []
    with acting_as(owned_db, "pipeline_rw"):
        assert owned_db.execute("update avoid_checks set enabled = false").rowcount == 1


def test_an_avoid_flag_outside_the_bottom_tenth_is_rejected(owned_db):
    run_id = owned_db.execute("select id from runs").fetchone()["id"]
    with pytest.raises(psycopg.errors.CheckViolation):
        owned_db.execute(
            "insert into screen_ranks (run_id, symbol, market, pct, low, avoid, scored)"
            " values (%s, 'AAA', 'US', 0.5, false, true, 2)", (run_id,),
        )


def _run(db) -> int:
    return db.execute(
        "insert into runs (kind, et_date) values ('pre_open', '2026-10-14') returning id"
    ).fetchone()["id"]


def test_holding_actions_carry_what_grading_needs(db):
    run_id = _run(db)
    action = (
        "insert into holding_actions (run_id, account, symbol, asset_type, action, horizon_days,"
        " feature_day, ref_price, bench_ref_price, risk_level, max_position_pct)"
        " values (%s, 'tfsa', 'AAPL', 'stock', 'hold', 10, '2026-10-13', 100, 500, %s, 5)"
    )
    db.execute(action, (run_id, "medium"))
    row = db.execute(
        "select horizon_days, feature_day, ref_price, bench_ref_price, risk_level, max_position_pct"
        " from holding_actions"
    ).fetchone()
    assert row["horizon_days"] == 10
    assert str(row["feature_day"]) == "2026-10-13"
    assert (row["ref_price"], row["bench_ref_price"]) == (100, 500)
    assert (row["risk_level"], row["max_position_pct"]) == ("medium", 5)
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(action.replace("'tfsa'", "'rrsp'"), (run_id, "extreme"))


def test_a_holding_action_outcome_belongs_to_its_action(db):
    run_id = _run(db)
    outcome = (
        "insert into holding_action_outcomes (run_id, account, symbol, asset_type, exit_price,"
        " ret, ret_net_of_fx, bench_ret, excess, beat, hit_stop)"
        " values (%s, 'tfsa', 'AAPL', 'stock', %s, 0.05, 0.04, 0.01, 0.04, true, false)"
    )
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        db.execute(outcome, (run_id, 110))
    db.execute(
        "insert into holding_actions (run_id, account, symbol, asset_type, action)"
        " values (%s, 'tfsa', 'AAPL', 'stock', 'hold')",
        (run_id,),
    )
    db.execute(outcome, (run_id, 110))
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(outcome.replace("'AAPL'", "'MSFT'"), (run_id, 0))
    db.execute("delete from runs where id = %s", (run_id,))
    assert db.execute("select count(*) as n from holding_action_outcomes").fetchone()["n"] == 0


def test_picks_record_their_feature_day_and_benchmark_price(db):
    run_id = _run(db)
    db.execute(
        "insert into picks (run_id, symbol, market, style, horizon_days, exit_by, entry_ref_price,"
        " stop, risk_level, risk_score, max_position_pct, rank, feature_day, bench_ref_price)"
        " values (%s, 'AAPL', 'US', 'swing', 10, '2026-10-28', 10, 9, 'low', 0.1, 5, 1,"
        " '2026-10-13', 500)",
        (run_id,),
    )
    row = db.execute("select feature_day, bench_ref_price from picks").fetchone()
    assert str(row["feature_day"]) == "2026-10-13"
    assert row["bench_ref_price"] == 500


RUN = "insert into benchmark_runs (started_at) values ('2026-11-01T09:00Z') returning id"


def test_the_owner_reads_benchmarks_and_only_the_pipeline_writes_them(owned_db):
    run_id = owned_db.execute(RUN).fetchone()["id"]
    owned_db.execute("insert into benchmark_results (run_id, market, variant, fold, metrics) values (%s, 'TSX', 'baseline', 'pooled', '{}')", (run_id,))
    owned_db.execute("insert into accepted_configs (market, config, reason, accepted_at, benchmark_run_id, active) values ('TSX', '{}', 'r', now(), %s, true)", (run_id,))
    for table in ("benchmark_runs", "benchmark_results", "accepted_configs"):
        with acting_as(owned_db, "authenticated", OWNER):
            assert len(owned_db.execute(f"select * from {table}").fetchall()) == 1
            assert owned_db.execute(f"delete from {table}").rowcount == 0
        with acting_as(owned_db, "authenticated", STRANGER):
            assert owned_db.execute(f"select * from {table}").fetchall() == []
    with acting_as(owned_db, "pipeline_rw"):
        assert owned_db.execute("update benchmark_runs set status = 'success'").rowcount == 1


def test_one_accepted_config_is_active_per_market(db):
    run_id = db.execute(RUN).fetchone()["id"]
    insert = "insert into accepted_configs (market, config, reason, accepted_at, benchmark_run_id, active) values (%s, '{}', 'r', now(), %s, true)"
    db.execute(insert, ("US", run_id))
    db.execute(insert, ("crypto", run_id))
    with pytest.raises(psycopg.errors.UniqueViolation):
        db.execute(insert, ("US", run_id))


@pytest.mark.parametrize("column, value", [("market", "us"), ("variant", "Baseline"), ("fold", "pool"), ("fold", "10")])
def test_malformed_benchmark_results_are_rejected(db, column, value):
    run_id = db.execute(RUN).fetchone()["id"]
    row = {"market": "TSX", "variant": "baseline", "fold": "0"} | {column: value}
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("insert into benchmark_results (run_id, market, variant, fold, metrics) values (%s, %s, %s, %s, '{}')",
                   (run_id, row["market"], row["variant"], row["fold"]))



def test_a_rank_pick_is_stored_with_its_place(db):
    run_id = _run(db)
    cols = ("insert into picks (run_id, symbol, market, style, horizon_days, exit_by, entry_ref_price,"
            " stop, risk_level, risk_score, max_position_pct, rank, feature_day, bench_ref_price{extra})"
            " values (%s, 'RY.TO', 'TSX', 'swing', 21, '2026-12-07', 10, 9, 'low', 0.1, 5, 1,"
            " '2026-11-06', 500{values})")
    db.execute(cols.format(extra=", chosen_by, score_rank, score_of", values=", 'rank', 2, 380"), (run_id,))
    db.execute(cols.format(extra="", values=""), (run_id,))  # an older writer: chosen by P
    rows = db.execute("select chosen_by, score_rank, score_of from picks order by id").fetchall()
    assert [tuple(r.values()) for r in rows] == [("rank", 2, 380), ("p", None, None)]
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(cols.format(extra=", chosen_by", values=", 'luck'"), (run_id,))


@pytest.mark.parametrize("extra, values", [
    (", chosen_by", ", 'rank'"),  # a rank pick without its place
    (", chosen_by, score_rank, score_of", ", 'rank', 5, 3"),  # a place past the count
    (", score_rank, score_of", ", 1, 3"),  # a P pick with a place
])
def test_a_half_filled_rank_row_is_refused(db, extra, values):
    run_id = _run(db)
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(
            "insert into picks (run_id, symbol, market, style, horizon_days, exit_by, entry_ref_price,"
            f" stop, risk_level, risk_score, max_position_pct, rank, feature_day, bench_ref_price{extra})"
            " values (%s, 'RY.TO', 'TSX', 'swing', 21, '2026-12-07', 10, 9, 'low', 0.1, 5, 1,"
            f" '2026-11-06', 500{values})",
            (run_id,),
        )


MONITOR_TABLES = ("filings", "financial_quarters", "earnings_reports", "insider_trades", "price_alerts")
ALERT = (
    "insert into price_alerts (symbol, asset_type, direction, level)"
    " values ('AAPL', 'stock', 'above', 250)"
)


def test_holding_monitor_tables_exist(db):
    rows = db.execute(
        "select tablename from pg_tables where schemaname = 'public' and tablename = any(%s)",
        (list(MONITOR_TABLES),),
    ).fetchall()
    assert sorted(r["tablename"] for r in rows) == sorted(MONITOR_TABLES)


def test_owner_cannot_write_pipeline_monitor_tables(owned_db):
    with acting_as(owned_db, "authenticated", OWNER):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(
                "insert into filings (accession, symbol, form, filed_at, url)"
                " values ('0000000000-26-000001', 'AAPL', '8-K', now(), 'https://sec.gov/x')"
            )


def test_owner_manages_price_alerts(owned_db):
    with acting_as(owned_db, "authenticated", OWNER):
        owned_db.execute(ALERT)
        updated = owned_db.execute("update price_alerts set dismissed_at = now()")
        assert updated.rowcount == 1
        assert owned_db.execute("delete from price_alerts").rowcount == 1
    with acting_as(owned_db, "authenticated", STRANGER):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(ALERT)


def test_pipeline_may_only_set_alert_hits(owned_db):
    owned_db.execute(ALERT)
    with acting_as(owned_db, "pipeline_rw"):
        hit = owned_db.execute("update price_alerts set hit_at = now(), hit_price = 1")
        assert hit.rowcount == 1
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute("update price_alerts set level = 2")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(ALERT)


def test_pipeline_cannot_delete_price_alerts(owned_db):
    owned_db.execute(ALERT)
    with acting_as(owned_db, "pipeline_rw"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute("delete from price_alerts")
    assert owned_db.execute("select count(*) as n from price_alerts").fetchone()["n"] == 1


SPLIT = "insert into stock_splits (symbol, day, ratio, counted) values ('XYZ', '2026-01-12', 0.05, true)"
SPLIT_COUNT = "insert into split_counts (symbol, day, account, qty) values ('XYZ', '2026-01-12', 'tfsa', 6)"


def test_only_the_pipeline_writes_splits_and_only_the_owner_counts(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(SPLIT)
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(SPLIT_COUNT)
    with acting_as(owned_db, "authenticated", OWNER):
        owned_db.execute(SPLIT_COUNT)
        assert owned_db.execute("update split_counts set qty = 7").rowcount == 1
        assert len(owned_db.execute("select * from stock_splits").fetchall()) == 1
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(SPLIT.replace("2026-01-12", "2026-02-12"))
    with acting_as(owned_db, "pipeline_rw"):
        assert float(owned_db.execute("select qty from split_counts").fetchone()["qty"]) == 7
        for write in ("update split_counts set qty = 1", "delete from split_counts"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                owned_db.execute(write)
    for role, user in (("authenticated", STRANGER), ("anon", None)):
        with acting_as(owned_db, role, user):
            assert owned_db.execute("select * from stock_splits").fetchall() == []
            assert owned_db.execute("select * from split_counts").fetchall() == []
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                owned_db.execute(SPLIT_COUNT.replace("'tfsa'", "'rrsp'"))
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("delete from split_counts").rowcount == 1


def test_moving_a_splits_day_moves_the_owners_count(owned_db):
    owned_db.execute(SPLIT)
    owned_db.execute(SPLIT_COUNT)
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute("update stock_splits set day = '2026-01-14' where symbol = 'XYZ'")
    row = owned_db.execute("select day, qty from split_counts").fetchone()
    assert (row["day"], float(row["qty"])) == (date(2026, 1, 14), 6.0)


@pytest.mark.parametrize("ratio", ["1", "0", "-2", "'NaN'", "'Infinity'"])
def test_a_split_needs_a_ratio_that_changes_something(db, ratio):
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(SPLIT.replace("0.05", ratio))


@pytest.mark.parametrize("bad", [("6)", "0)"), ("'tfsa'", "'crypto'")])
def test_a_corrected_count_is_above_zero_and_in_a_stock_account(db, bad):
    db.execute(SPLIT)
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(SPLIT_COUNT.replace(*bad))



DAYTRADE_DAY = "insert into daytrade_days (day, status) values ('2026-11-10', 'scanning')"
DAYTRADE_SIGNAL = (
    "insert into daytrade_signals (day, symbol, market, trigger_at, entry, or_high, or_low, stop,"
    " target, volume_x, cost_pct, cost_r, replay, history, eligible, flat_by)"
    " values ('2026-11-10', 'AAPL', 'US', now(), 100, 101, 99, 99.5, 101, 2, 0.1, 0.2,"
    " '{}', '{}', true, '2026-11-10 15:55-05')"
)


def test_daytrade_signals_need_a_flat_by_and_best_rank_is_a_top_3_place(db):
    db.execute(DAYTRADE_DAY)
    with pytest.raises(psycopg.errors.NotNullViolation):
        db.execute(DAYTRADE_SIGNAL.replace(", flat_by)", ")").replace(", '2026-11-10 15:55-05')", ")"))
    db.execute(DAYTRADE_SIGNAL)
    assert db.execute("update daytrade_signals set best_rank = 3").rowcount == 1
    for bad in (0, 4):
        with pytest.raises(psycopg.errors.CheckViolation):
            db.execute("update daytrade_signals set best_rank = %s", (bad,))


def test_daytrade_tables_exist(db):
    rows = db.execute(
        "select tablename from pg_tables where schemaname = 'public' and tablename = any(%s)",
        (["daytrade_days", "daytrade_signals"],),
    ).fetchall()
    assert sorted(r["tablename"] for r in rows) == ["daytrade_days", "daytrade_signals"]


def test_owner_reads_but_cannot_write_daytrade_tables(owned_db):
    owned_db.execute(DAYTRADE_DAY)
    owned_db.execute(DAYTRADE_SIGNAL)
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("select * from daytrade_days").fetchall()
        assert owned_db.execute("select * from daytrade_signals").fetchall()
        for statement in (DAYTRADE_DAY, DAYTRADE_SIGNAL):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                owned_db.execute(statement)
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from daytrade_signals").fetchall() == []


def test_pipeline_writes_daytrade_tables(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(DAYTRADE_DAY)
        owned_db.execute(DAYTRADE_SIGNAL)
        assert owned_db.execute("update daytrade_signals set rank = 1").rowcount == 1
        assert owned_db.execute("update daytrade_days set status = 'done'").rowcount == 1
        assert owned_db.execute("delete from daytrade_signals").rowcount == 1
        assert owned_db.execute("delete from daytrade_days").rowcount == 1


def test_daytrade_settings_default_and_only_the_owner_changes_them(owned_db):
    row = owned_db.execute(
        "select daytrade_max_loss_cad as loss, daytrade_spread_pct as spread from settings"
    ).fetchone()
    assert (float(row["loss"]), float(row["spread"])) == (50, 0.10)
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute(
            "update settings set daytrade_max_loss_cad = 75, daytrade_spread_pct = 0.2"
        ).rowcount == 1
        with pytest.raises(psycopg.errors.CheckViolation):
            owned_db.execute("update settings set daytrade_max_loss_cad = 0")
    with acting_as(owned_db, "pipeline_rw"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute("update settings set daytrade_max_loss_cad = 10")


def test_marginal_tax_rate_starts_unset_and_only_the_owner_sets_it(owned_db):
    assert owned_db.execute("select marginal_tax_pct from settings").fetchone()["marginal_tax_pct"] is None
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("update settings set marginal_tax_pct = 43.41").rowcount == 1
        with pytest.raises(psycopg.errors.CheckViolation):
            owned_db.execute("update settings set marginal_tax_pct = 101")
    with acting_as(owned_db, "pipeline_rw"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute("update settings set marginal_tax_pct = 10")


def test_daytrade_skill_rank_is_1_to_3_and_unique_per_day(db):
    db.execute(DAYTRADE_DAY)
    db.execute(DAYTRADE_SIGNAL)
    assert db.execute("update daytrade_signals set skill_rank = 3").rowcount == 1
    for bad in (0, 4):
        with pytest.raises(psycopg.errors.CheckViolation):
            db.execute("update daytrade_signals set skill_rank = %s", (bad,))
    idx = db.execute(
        "select indexdef from pg_indexes where indexname = 'daytrade_signals_skill_rank'"
    ).fetchone()
    assert idx and "UNIQUE" in idx["indexdef"] and "skill_rank IS NOT NULL" in idx["indexdef"]
    db.execute(DAYTRADE_SIGNAL.replace("'AAPL'", "'MSFT'"))
    with pytest.raises(psycopg.errors.UniqueViolation):
        db.execute("update daytrade_signals set skill_rank = 3 where symbol = 'MSFT'")


RUNNER_SIGNAL = (
    "insert into runner_signals (signal_day, symbol, rule_version, change_pct, volume_x, dollar_volume,"
    " close_pos, signal_close, signal_low, spread_pct, stop, target, hold_by, cost_r)"
    " values ('2026-11-13', 'AKAN', 0, 25, 12, 3000000, 0.9, 2.5, 2.0, 0.5, 2.2, 3.1, '2026-11-27', 0.05)"
)


def test_runners_tables_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(RUNNER_SIGNAL)  # status defaults to 'waiting'
        assert owned_db.execute("update runner_signals set status = 'open'").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("select count(*) as n from runner_signals").fetchone()["n"] == 1
        # no owner delete or update policy: row level security hides every row from both
        assert owned_db.execute("delete from runner_signals").rowcount == 0
        assert owned_db.execute("update runner_signals set status = 'stop'").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(RUNNER_SIGNAL.replace("'AKAN'", "'MULN'"))
    assert owned_db.execute("select count(*) as n from runner_signals").fetchone()["n"] == 1


PLUS5_MODEL = (
    "insert into plus5_models (data_to, settings, model, high_model, backtest)"
    " values ('2026-11-27', '{}', 'weights', 'high weights', '{}')"
)
PLUS5_PICK = (
    "insert into plus5_picks (day, rank, symbol, chance, high_mid_pct, prev_close, spread_pct)"
    " values ('2026-12-01', 1, 'AAA', 0.7, 8.5, 1.2, 2.0)"
)


def test_plus5_models_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(PLUS5_MODEL)
        assert owned_db.execute("update plus5_models set model = 'newer'").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("select count(*) as n from plus5_models").fetchone()["n"] == 1
        assert owned_db.execute("delete from plus5_models").rowcount == 0
        assert owned_db.execute("update plus5_models set model = 'mine'").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(PLUS5_MODEL)
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from plus5_models").fetchall() == []
    assert owned_db.execute("select model from plus5_models").fetchone()["model"] == "newer"


def test_plus5_order_models_are_owner_read_pipeline_write(owned_db):
    insert = "insert into plus5_order_models (data_to, settings, model, backtest) values ('2026-12-28', '{}', '[]', '{}')"
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(insert)
        assert owned_db.execute("update plus5_order_models set model = 'newer'").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("select count(*) as n from plus5_order_models").fetchone()["n"] == 1
        assert owned_db.execute("delete from plus5_order_models").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(insert)
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from plus5_order_models").fetchall() == []


def test_plus5_picks_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(PLUS5_PICK)  # status defaults to 'open'
        assert owned_db.execute("update plus5_picks set status = 'hit'").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("select count(*) as n from plus5_picks").fetchone()["n"] == 1
        assert owned_db.execute("delete from plus5_picks").rowcount == 0
        assert owned_db.execute("update plus5_picks set status = 'miss'").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(PLUS5_PICK.replace("'AAA'", "'BBB'"))
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from plus5_picks").fetchall() == []
    assert owned_db.execute("select status from plus5_picks").fetchone()["status"] == "hit"


def test_plus5_picks_keep_one_row_per_day_and_symbol_and_per_day_and_rank(db):
    row = {"day": date(2026, 12, 1), "rank": 1, "symbol": "AAA", "chance": 0.7, "high_mid_pct": 8.5,
           "prev_close": 1.2, "spread_pct": 2.0}
    assert repo.insert_plus5_picks(db, [row]) == 1
    assert repo.insert_plus5_picks(db, [row | {"rank": 2}]) == 0  # same day and symbol
    assert repo.insert_plus5_picks(db, [row | {"symbol": "BBB"}]) == 0  # same day and rank
    with pytest.raises(psycopg.errors.CheckViolation):
        repo.insert_plus5_picks(db, [row | {"day": date(2026, 12, 2), "rank": 31}])
    with pytest.raises(psycopg.errors.CheckViolation):
        repo.insert_plus5_picks(db, [row | {"day": date(2026, 12, 2), "high_mid_pct": -0.1}])


def test_plus5_picks_hold_thirty_ranks_and_keep_one_model_rank_per_day(db):
    row = {"day": date(2026, 12, 1), "rank": 1, "symbol": "AAA", "chance": 0.7, "high_mid_pct": 8.5,
           "prev_close": 1.2, "spread_pct": 2.0}
    assert repo.insert_plus5_picks(db, [row | {"rank": 30, "symbol": "ZZZ"}]) == 1
    for bad in (0, 31):
        with pytest.raises(psycopg.errors.CheckViolation):
            repo.insert_plus5_picks(db, [row | {"day": date(2026, 12, 2), "rank": bad}])
    for bad in (0, 31):
        with pytest.raises(psycopg.errors.CheckViolation):
            repo.insert_plus5_picks(db, [row | {"day": date(2026, 12, 2), "model_rank": bad}])
    # the same model_rank twice on one day is refused (raw SQL: the repo insert skips conflicts silently)
    insert = ("insert into plus5_picks (day, rank, symbol, chance, high_mid_pct, prev_close, spread_pct, model_rank)"
              " values ('2026-12-03', %s, %s, 0.7, 8.5, 1.2, 2.0, %s)")
    db.execute(insert, (1, "AAA", 4))
    with pytest.raises(psycopg.errors.UniqueViolation):
        db.execute(insert, (2, "BBB", 4))


def test_plus5_picks_allow_many_rows_without_a_model_rank_on_one_day(db):
    row = {"day": date(2026, 12, 1), "rank": 1, "symbol": "AAA", "chance": 0.7, "high_mid_pct": 8.5,
           "prev_close": 1.2, "spread_pct": 2.0}
    assert repo.insert_plus5_picks(db, [row, row | {"rank": 2, "symbol": "BBB"}]) == 2


def test_premarket_status_is_priced_no_trades_or_failed_on_both_tables(db):
    pick = {"day": date(2026, 12, 1), "rank": 1, "symbol": "AAA", "chance": 0.7, "high_mid_pct": 8.5,
            "prev_close": 1.2, "spread_pct": 2.0}
    assert repo.insert_plus5_picks(db, [pick]) == 1
    db.execute(
        "insert into runner_signals (signal_day, symbol, rule_version, change_pct, volume_x, dollar_volume,"
        " close_pos, signal_close, signal_low, spread_pct, stop, target, hold_by, cost_r)"
        " values ('2026-12-01', 'AAA', 0, 25, 12, 3000000, 0.9, 2.5, 2.0, 0.5, 2.2, 3.1, '2026-12-15', 0.05)"
    )
    for table in ("plus5_picks", "runner_signals"):
        for status in ("priced", "no_trades", "failed"):
            assert db.execute(f"update {table} set premarket_status = %s", (status,)).rowcount == 1
        with pytest.raises(psycopg.errors.CheckViolation):
            db.execute(f"update {table} set premarket_status = 'late'")


WEEKLY5_MODEL = (
    "insert into weekly5_models (data_to, settings, up_model, drop_model, backtest)"
    " values ('2026-11-27', '{}', 'up weights', 'drop weights', '{}')"
)
WEEKLY5_PICK = (
    "insert into weekly5_picks (week_of, rank, symbol, p_up, p_drop, prev_close, spread_pct)"
    " values ('2026-12-07', 1, 'AAA', 0.3, 0.1, 50.0, 0.2)"
)


def test_weekly5_models_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(WEEKLY5_MODEL)
        assert owned_db.execute("update weekly5_models set up_model = 'newer'").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("select count(*) as n from weekly5_models").fetchone()["n"] == 1
        assert owned_db.execute("delete from weekly5_models").rowcount == 0
        assert owned_db.execute("update weekly5_models set up_model = 'mine'").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(WEEKLY5_MODEL)
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from weekly5_models").fetchall() == []
    assert owned_db.execute("select up_model from weekly5_models").fetchone()["up_model"] == "newer"


def test_weekly5_picks_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(WEEKLY5_PICK)  # status defaults to 'open'
        assert owned_db.execute("update weekly5_picks set status = 'target'").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        assert owned_db.execute("select count(*) as n from weekly5_picks").fetchone()["n"] == 1
        assert owned_db.execute("delete from weekly5_picks").rowcount == 0
        assert owned_db.execute("update weekly5_picks set status = 'stop'").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(WEEKLY5_PICK.replace("'AAA'", "'BBB'"))
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from weekly5_picks").fetchall() == []
    assert owned_db.execute("select status from weekly5_picks").fetchone()["status"] == "target"


def test_weekly5_picks_keep_one_row_per_week_and_symbol_and_per_week_and_rank(db):
    row = {"week_of": date(2026, 12, 7), "rank": 1, "symbol": "AAA", "p_up": 0.3, "p_drop": 0.1,
           "prev_close": 50.0, "spread_pct": 0.2}
    assert repo.insert_weekly5_picks(db, [row]) == 1
    assert repo.insert_weekly5_picks(db, [row | {"rank": 2}]) == 0  # same week and symbol
    assert repo.insert_weekly5_picks(db, [row | {"symbol": "BBB"}]) == 0  # same week and rank
    assert repo.insert_weekly5_picks(db, [row | {"week_of": date(2026, 12, 14)}]) == 1  # another week


def test_weekly5_picks_check_rank_chances_and_status(db):
    base = {"week_of": date(2026, 12, 7), "rank": 1, "symbol": "AAA", "p_up": 0.3, "p_drop": 0.1,
            "prev_close": 50.0, "spread_pct": 0.2}
    for bad in ({"rank": 6}, {"rank": 0}, {"p_up": 1.2}, {"p_drop": -0.1}):
        with pytest.raises(psycopg.errors.CheckViolation):
            repo.insert_weekly5_picks(db, [base | bad])
    repo.insert_weekly5_picks(db, [base])
    pick = repo.unsettled_weekly5_picks(db)[0]
    with pytest.raises(psycopg.errors.CheckViolation):
        repo.update_weekly5_pick(db, pick["id"], status="hit")


SPIKE_INSERTS = {
    "spike_watch": (
        "insert into spike_watch (day, j_day, symbol, on_a, on_f, j_close, j_change, dollar_volume, up20, prior100,"
        " run5, volx10, float_source) values ('2026-12-04', '2026-12-03', 'AAA', true, false, 2.5, 0.32, 1500000,"
        " true, false, false, true, 'unknown')"
    ),
    "spike_days": (
        "insert into spike_days (day, j_day, priced, heat, on_a, on_f, listed)"
        " values ('2026-12-04', '2026-12-03', 3500, 12, 1, 0, 1)"
    ),
    "spike_floats": "insert into spike_floats (symbol, float_shares, read_on) values ('AAA', 495741, '2026-12-03')",
}
# A column each table lets the pipeline change, with the pipeline's value and the owner's attempted one.
SPIKE_UPDATES = {
    "spike_watch": ("status", "'settled'", "'void'"),
    "spike_days": ("up50_count", "3", "4"),
    "spike_floats": ("short_pct", "0.12", "0.5"),
}


def test_spike_tables_are_owner_read_pipeline_write(owned_db):
    for table, insert in SPIKE_INSERTS.items():
        column, pipeline_value, owner_value = SPIKE_UPDATES[table]
        with acting_as(owned_db, "pipeline_rw"):
            owned_db.execute(insert)
            assert owned_db.execute(f"update {table} set {column} = {pipeline_value}").rowcount == 1
        with acting_as(owned_db, "authenticated", OWNER):
            assert owned_db.execute(f"select count(*) as n from {table}").fetchone()["n"] == 1
            assert owned_db.execute(f"delete from {table}").rowcount == 0
            assert owned_db.execute(f"update {table} set {column} = {owner_value}").rowcount == 0
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                owned_db.execute(insert.replace("'AAA'", "'BBB'").replace("'2026-12-04'", "'2026-12-05'"))
        with acting_as(owned_db, "authenticated", STRANGER):
            assert owned_db.execute(f"select * from {table}").fetchall() == []
        stored = owned_db.execute(f"select {column} as v from {table}").fetchone()["v"]
        assert str(stored) == pipeline_value.strip("'")


EXTENDED_DAY = (
    "insert into extended_days (session_day, session, base_day, result_day, cutoff, universe, answered, in_band,"
    " matched) values ('2026-12-07', 'post', '2026-12-07', '2026-12-08', '2026-12-08 00:30+00', 5600, 5400, 1500, 23)"
)
EXTENDED_ROW = (
    "insert into extended_watch (session_day, session, rank, symbol, base_close, price, move, price_at, active)"
    " values ('2026-12-07', 'post', %s, %s, 2.23, 2.97, 0.3318, '2026-12-08 00:30+00', 18)"
)


def test_extended_tables_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(EXTENDED_DAY)
        owned_db.execute(EXTENDED_ROW, (1, "AAA"))  # status defaults to 'open'
        assert owned_db.execute("update extended_watch set status = 'settled'").rowcount == 1
        assert owned_db.execute("update extended_days set settled_at = now()").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        for table in ("extended_days", "extended_watch"):
            assert owned_db.execute(f"select count(*) as n from {table}").fetchone()["n"] == 1
        assert owned_db.execute("update extended_watch set status = 'void'").rowcount == 0
        assert owned_db.execute("delete from extended_watch").rowcount == 0
        assert owned_db.execute("delete from extended_days").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(EXTENDED_DAY.replace("'post'", "'pre'"))
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from extended_days").fetchall() == []
        assert owned_db.execute("select * from extended_watch").fetchall() == []
    assert owned_db.execute("select status from extended_watch").fetchone()["status"] == "settled"


def test_extended_lists_keep_one_row_per_symbol_and_rank_and_go_with_their_day(db):
    db.execute(EXTENDED_DAY)
    db.execute(EXTENDED_ROW, (1, "AAA"))
    for rank, symbol, error in [
        (2, "AAA", psycopg.errors.UniqueViolation),  # the same symbol twice in one list
        (1, "BBB", psycopg.errors.UniqueViolation),  # the same rank twice
        (31, "BBB", psycopg.errors.CheckViolation),
        (0, "BBB", psycopg.errors.CheckViolation),
    ]:
        with pytest.raises(error):
            db.execute(EXTENDED_ROW, (rank, symbol))
    with pytest.raises(psycopg.errors.ForeignKeyViolation):  # no list for the pre-market that day
        db.execute(EXTENDED_ROW.replace("'post'", "'pre'"), (1, "AAA"))
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("update extended_watch set status = 'late'")
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(EXTENDED_DAY.replace("'post'", "'midday'"))
    db.execute(EXTENDED_DAY.replace("'post'", "'pre'"))
    db.execute(EXTENDED_ROW.replace("'post'", "'pre'"), (1, "AAA"))  # another list may hold it
    db.execute("delete from extended_days where session = 'post'")
    assert [r["session"] for r in db.execute("select session from extended_watch").fetchall()] == ["pre"]


MOVER_BUILD = (
    "insert into premarket_mover_builds (day, slot, base_day, cutoff, universe, answered, matched, listed, first_time)"
    " values ('2026-12-08', '07:00', '2026-12-07', '2026-12-08 12:01+00', 5600, 5400, 6, 6, 6)"
)
MOVER_ROW = (
    "insert into premarket_movers (day, symbol, base_close, first_slot, first_rank, first_price, first_price_at,"
    " first_move, last_slot, last_rank, last_price, last_price_at, last_move, last_active, slots)"
    " values ('2026-12-08', %(symbol)s, 0.3124, %(slot)s, %(rank)s, 0.7751, '2026-12-08 12:30+00', 1.48,"
    " %(slot)s, %(rank)s, 0.7751, '2026-12-08 12:30+00', 1.48, 6, array[%(slot)s::text])"
)


def test_premarket_mover_tables_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(MOVER_BUILD)
        owned_db.execute(MOVER_ROW, {"symbol": "AAA", "slot": "07:00", "rank": 1})  # status defaults to 'open'
        assert owned_db.execute("update premarket_movers set status = 'settled'").rowcount == 1
        assert owned_db.execute("update premarket_mover_builds set settled_at = now()").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        for table in ("premarket_mover_builds", "premarket_movers"):
            assert owned_db.execute(f"select count(*) as n from {table}").fetchone()["n"] == 1
        assert owned_db.execute("update premarket_movers set status = 'void'").rowcount == 0
        assert owned_db.execute("delete from premarket_movers").rowcount == 0
        assert owned_db.execute("delete from premarket_mover_builds").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(MOVER_BUILD.replace("'07:00'", "'07:30'"))
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from premarket_mover_builds").fetchall() == []
        assert owned_db.execute("select * from premarket_movers").fetchall() == []
    assert owned_db.execute("select status from premarket_movers").fetchone()["status"] == "settled"


def test_a_mover_is_one_row_per_stock_per_day_and_goes_with_its_first_build(db):
    db.execute(MOVER_BUILD)
    db.execute(MOVER_ROW, {"symbol": "AAA", "slot": "07:00", "rank": 1})  # status defaults to 'open'
    for symbol, slot, rank, error in [
        ("AAA", "07:00", 2, psycopg.errors.UniqueViolation),  # one row per stock per day
        ("BBB", "07:00", 31, psycopg.errors.CheckViolation),
        ("BBB", "07:00", 0, psycopg.errors.CheckViolation),
        ("BBB", "07:30", 1, psycopg.errors.ForeignKeyViolation),  # no 7:30 build that day
    ]:
        with pytest.raises(error):
            db.execute(MOVER_ROW, {"symbol": symbol, "slot": slot, "rank": rank})
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("update premarket_movers set status = 'late'")
    for off_grid in ("'06:55'", "'07:12'", "'09:05'"):  # every five minutes from 7:00 to 9:00 only
        with pytest.raises(psycopg.errors.CheckViolation):
            db.execute(MOVER_BUILD.replace("'07:00'", off_grid))
    db.execute(MOVER_BUILD.replace("'07:00'", "'07:15'"))  # a five-minute slot before 8:30 (0036)
    with pytest.raises(psycopg.errors.UniqueViolation):
        db.execute(MOVER_BUILD)  # one build per day and slot
    db.execute("delete from premarket_mover_builds")
    assert db.execute("select count(*) as n from premarket_movers").fetchone()["n"] == 0


FLAG_NIGHT = (
    "insert into afterhours_flag_nights (night, result_day, close_at, first_cutoff, last_cutoff, universe, answered,"
    " in_band, flagged) values ('2026-12-07', '2026-12-08', '2026-12-07 21:00+00', '2026-12-07 21:36+00',"
    " '2026-12-07 21:36+00', 5600, 5400, 1500, 2)"
)
FLAG_ROW = (
    "insert into afterhours_flags (night, symbol, base, met_at, met_price, met_bars, listed_at, listed_price,"
    " listed_move) values ('2026-12-07', %(symbol)s, 1.2, %(met_at)s, 1.35, %(met_bars)s, %(listed_at)s, 1.4, 0.1667)"
)


def flag_row(symbol: str, **over) -> dict:
    """FLAG_ROW's parameters: met by the 4:35 PM bar (its 7th), listed at 4:36 PM unless given."""
    return {"symbol": symbol, "met_at": "2026-12-07 21:35+00", "met_bars": 7, "listed_at": "2026-12-07 21:36+00",
            **over}


def test_afterhours_flag_tables_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(FLAG_NIGHT)
        owned_db.execute(FLAG_ROW, flag_row("ZAA"))  # status defaults to 'open'
        assert owned_db.execute("update afterhours_flags set status = 'settled', settled_at = now()").rowcount == 1
        assert owned_db.execute("update afterhours_flag_nights set settled_at = now()").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        for table in ("afterhours_flag_nights", "afterhours_flags"):
            assert owned_db.execute(f"select count(*) as n from {table}").fetchone()["n"] == 1
        assert owned_db.execute("update afterhours_flags set status = 'void'").rowcount == 0
        assert owned_db.execute("update afterhours_flag_nights set flagged = 0").rowcount == 0
        assert owned_db.execute("delete from afterhours_flags").rowcount == 0
        assert owned_db.execute("delete from afterhours_flag_nights").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(FLAG_NIGHT.replace("'2026-12-07', '2026-12-08'", "'2026-12-08', '2026-12-09'"))
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from afterhours_flag_nights").fetchall() == []
        assert owned_db.execute("select * from afterhours_flags").fetchall() == []
    assert owned_db.execute("select status from afterhours_flags").fetchone()["status"] == "settled"
    assert owned_db.execute("select flagged from afterhours_flag_nights").fetchone()["flagged"] == 2


def test_a_flag_is_one_row_per_stock_per_night_and_goes_with_its_night(db):
    db.execute(FLAG_NIGHT)
    db.execute(FLAG_ROW, flag_row("ZAA"))  # status defaults to 'open'
    for params, error in [
        (flag_row("ZAA"), psycopg.errors.UniqueViolation),  # one row per stock per night
        (flag_row("ZBB", met_bars=4), psycopg.errors.CheckViolation),  # the 5th window bar at the earliest
        (flag_row("ZBB", listed_at="2026-12-07 21:31+00"), psycopg.errors.CheckViolation),  # listed before it met
    ]:
        with pytest.raises(error):
            db.execute(FLAG_ROW, params)
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("update afterhours_flags set status = 'late'")
    with pytest.raises(psycopg.errors.CheckViolation):  # the result day is a later session
        db.execute(FLAG_NIGHT.replace("'2026-12-07', '2026-12-08'", "'2026-12-09', '2026-12-09'"))
    with pytest.raises(psycopg.errors.CheckViolation):  # dollars come with the time Alpaca answered
        db.execute("update afterhours_flags set dollars_by_flag = 85000")
    # the owner applies the file by hand: it runs again without an error or a lost row
    db.execute((MIGRATIONS_DIR / "0035_afterhours_flags.sql").read_text(encoding="utf-8"))
    assert db.execute("select count(*) as n from afterhours_flag_nights").fetchone()["n"] == 1
    assert db.execute("select symbol, status from afterhours_flags").fetchall() == [{"symbol": "ZAA", "status": "open"}]
    db.execute("delete from afterhours_flag_nights")
    assert db.execute("select count(*) as n from afterhours_flags").fetchone()["n"] == 0


FORECAST_DAY = (
    "insert into extended_forecast_days (day, result_day, cutoff, universe, answered, in_band, scored, model_version)"
    " values ('2026-12-07', '2026-12-08', '2026-12-08 01:00+00', 5600, 5400, 1500, 1480, 'l2-2026-12-08')"
)
FORECAST_ROW = (
    "insert into extended_forecast (day, symbol, chance_rank, move_rank, chance, raw_chance, t_close, dollar_volume,"
    " ah_bars) values ('2026-12-07', %s, %s, %s, 0.31, 0.42, 2.23, 5400000, 18)"
)


def test_forecast_tables_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(FORECAST_DAY)
        owned_db.execute(FORECAST_ROW, ("AAA", 1, None))  # status defaults to 'open'
        assert owned_db.execute("update extended_forecast set status = 'settled'").rowcount == 1
        assert owned_db.execute("update extended_forecast_days set settled_at = now()").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        for table in ("extended_forecast_days", "extended_forecast"):
            assert owned_db.execute(f"select count(*) as n from {table}").fetchone()["n"] == 1
        assert owned_db.execute("update extended_forecast set status = 'void'").rowcount == 0
        assert owned_db.execute("delete from extended_forecast").rowcount == 0
        assert owned_db.execute("delete from extended_forecast_days").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(FORECAST_DAY.replace("'2026-12-07'", "'2026-12-04'"))
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from extended_forecast_days").fetchall() == []
        assert owned_db.execute("select * from extended_forecast").fetchall() == []
    assert owned_db.execute("select status from extended_forecast").fetchone()["status"] == "settled"


def test_a_forecast_keeps_one_row_per_symbol_and_rank_and_goes_with_its_night(db):
    db.execute(FORECAST_DAY)
    db.execute(FORECAST_ROW, ("AAA", 1, 1))
    db.execute(FORECAST_ROW, ("BBB", 2, None))  # in the forecast only
    db.execute(FORECAST_ROW, ("CCC", None, 2))  # a mover only
    for symbol, chance_rank, move_rank, error in [
        ("AAA", 3, None, psycopg.errors.UniqueViolation),  # the same symbol twice in one night
        ("DDD", 1, None, psycopg.errors.UniqueViolation),  # the same chance rank twice
        ("DDD", None, 1, psycopg.errors.UniqueViolation),  # the same mover rank twice
        ("DDD", 31, None, psycopg.errors.CheckViolation),
        ("DDD", 0, None, psycopg.errors.CheckViolation),
        ("DDD", None, 11, psycopg.errors.CheckViolation),
        ("DDD", None, None, psycopg.errors.CheckViolation),  # in neither list
    ]:
        with pytest.raises(error):
            db.execute(FORECAST_ROW, (symbol, chance_rank, move_rank))
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(FORECAST_ROW.replace("0.31", "1.2"), ("DDD", 3, None))  # a chance is 0-1
    with pytest.raises(psycopg.errors.ForeignKeyViolation):  # no forecast stored for that night
        db.execute(FORECAST_ROW.replace("'2026-12-07'", "'2026-12-04'"), ("AAA", 1, 1))
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("update extended_forecast set status = 'late'")
    with pytest.raises(psycopg.errors.UniqueViolation):  # one forecast a night
        db.execute(FORECAST_DAY)
    with pytest.raises(psycopg.errors.CheckViolation):  # the result session comes after T
        db.execute(FORECAST_DAY.replace("'2026-12-07'", "'2026-12-09'"))
    for status in ("settled", "no_trade", "void", "no_price", "open"):
        db.execute("update extended_forecast set status = %s where symbol = 'AAA'", (status,))
    db.execute("delete from extended_forecast_days")
    assert db.execute("select count(*) as n from extended_forecast").fetchone()["n"] == 0


AFTERHOURS_DAY = (
    "insert into afterhours_forecast_days (day, cutoff, universe, answered, in_band, scored, model_version)"
    " values ('2026-12-07', '2026-12-07 21:10+00', 5600, 5400, 1500, 1480, 'm410-2026-12-09')"
)
AFTERHOURS_ROW = (
    "insert into afterhours_forecast (day, symbol, chance_rank, move_rank, chance, raw_chance, p0, p0_at, t_close,"
    " dollar_volume) values ('2026-12-07', %s, %s, %s, 0.31, 0.42, 2.31, '2026-12-07 21:10+00', 2.23, 5400000)"
)


def test_afterhours_tables_are_owner_read_pipeline_write(owned_db):
    with acting_as(owned_db, "pipeline_rw"):
        owned_db.execute(AFTERHOURS_DAY)
        owned_db.execute(AFTERHOURS_ROW, ("AAA", 1, None))  # status defaults to 'open'
        assert owned_db.execute("update afterhours_forecast set status = 'settled'").rowcount == 1
        assert owned_db.execute("update afterhours_forecast_days set settled_at = now()").rowcount == 1
    with acting_as(owned_db, "authenticated", OWNER):
        for table in ("afterhours_forecast_days", "afterhours_forecast"):
            assert owned_db.execute(f"select count(*) as n from {table}").fetchone()["n"] == 1
        assert owned_db.execute("update afterhours_forecast set status = 'void'").rowcount == 0
        assert owned_db.execute("delete from afterhours_forecast").rowcount == 0
        assert owned_db.execute("delete from afterhours_forecast_days").rowcount == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            owned_db.execute(AFTERHOURS_DAY.replace("'2026-12-07'", "'2026-12-04'"))
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from afterhours_forecast_days").fetchall() == []
        assert owned_db.execute("select * from afterhours_forecast").fetchall() == []
    assert owned_db.execute("select status from afterhours_forecast").fetchone()["status"] == "settled"


def test_an_afterhours_night_keeps_one_row_per_symbol_and_rank_and_goes_with_its_night(db):
    db.execute(AFTERHOURS_DAY)
    db.execute(AFTERHOURS_ROW, ("AAA", 1, 1))
    db.execute(AFTERHOURS_ROW, ("BBB", 2, None))  # in the model's list only
    db.execute(AFTERHOURS_ROW, ("CCC", None, 2))  # a mover only
    for symbol, chance_rank, move_rank, error in [
        ("AAA", 3, None, psycopg.errors.UniqueViolation),  # the same symbol twice in one night
        ("DDD", 1, None, psycopg.errors.UniqueViolation),  # the same chance rank twice
        ("DDD", None, 1, psycopg.errors.UniqueViolation),  # the same mover rank twice
        ("DDD", 31, None, psycopg.errors.CheckViolation),
        ("DDD", 0, None, psycopg.errors.CheckViolation),
        ("DDD", None, 11, psycopg.errors.CheckViolation),
        ("DDD", None, None, psycopg.errors.CheckViolation),  # in neither list
    ]:
        with pytest.raises(error):
            db.execute(AFTERHOURS_ROW, (symbol, chance_rank, move_rank))
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(AFTERHOURS_ROW.replace("0.31", "1.2"), ("DDD", 3, None))  # a chance is 0-1
    with pytest.raises(psycopg.errors.CheckViolation):  # a price by 4:10 is above 0
        db.execute(AFTERHOURS_ROW.replace("2.31", "0"), ("DDD", 3, None))
    with pytest.raises(psycopg.errors.ForeignKeyViolation):  # no forecast stored for that night
        db.execute(AFTERHOURS_ROW.replace("'2026-12-07'", "'2026-12-04'"), ("AAA", 1, 1))
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("update afterhours_forecast set status = 'late'")
    with pytest.raises(psycopg.errors.UniqueViolation):  # one forecast a night
        db.execute(AFTERHOURS_DAY)
    for status in ("settled", "no_trade", "void", "no_price", "open"):
        db.execute("update afterhours_forecast set status = %s where symbol = 'AAA'", (status,))
    db.execute("delete from afterhours_forecast_days")
    assert db.execute("select count(*) as n from afterhours_forecast").fetchone()["n"] == 0


def test_an_afterhours_row_keeps_a_likely_high_or_none(db):
    db.execute(AFTERHOURS_DAY)
    db.execute(AFTERHOURS_ROW, ("AAA", 1, None))
    read = "select likely_high from afterhours_forecast"
    assert db.execute(read).fetchone()["likely_high"] is None
    for value in (0.049, -0.012, 0.0):
        db.execute("update afterhours_forecast set likely_high = %s", (value,))
        assert float(db.execute(read).fetchone()["likely_high"]) == pytest.approx(value)
    column = db.execute("select data_type, is_nullable from information_schema.columns"
                        " where table_name = 'afterhours_forecast' and column_name = 'likely_high'").fetchone()
    assert (column["data_type"], column["is_nullable"]) == ("numeric", "YES")
    # production had the column before the branch: the file runs again without an error or a change
    db.execute((MIGRATIONS_DIR / "0029_afterhours_likely_high.sql").read_text("utf-8"))
    assert float(db.execute(read).fetchone()["likely_high"]) == pytest.approx(0.0)


def test_runners_max_loss_defaults_to_50(owned_db):
    assert float(owned_db.execute("select runners_max_loss_cad as v from settings").fetchone()["v"]) == 50


def test_features_live_rows_are_kept_with_their_run(db):
    """News and option features are stored for a later test: nothing the run prunes may delete them.

    Ruling R5 (F9): every prune the run uses is called with arguments that would delete the oldest
    rows, and the row dated 2020-01-01, before every retention window, must still be there.
    """
    from datetime import date, timedelta

    from advisor.models import AssetRef, AssetType
    from advisor.store import repo

    old = datetime(2020, 1, 1, 12, tzinfo=UTC)
    run_id = db.execute(
        "insert into runs (kind, et_date, status, started_at)"
        " values ('pre_open', '2020-01-01', 'running', %s) returning id",
        (old,),
    ).fetchone()["id"]
    repo.merge_features_live(
        db, run_id, [(AssetRef("AAPL", AssetType.STOCK), {"news_stories_48h": 3.0, "opt_atm_iv_near": 0.24})], old
    )
    now = datetime(2026, 11, 19, 12, tzinfo=UTC)
    repo.prune_models(db, "stock_us", keep=0)
    repo.prune_news_items(db, now, kept=timedelta(0))
    repo.prune_holding_monitor(db, now)
    repo.prune_daily_closes(db, date(2026, 11, 19), [])
    repo.prune_daytrade(db, now)
    repo.sweep_abandoned_runs(db, now, older_than=timedelta(0))
    row = db.execute(
        "select features from features_live where run_id = %s and symbol = 'AAPL'", (run_id,)
    ).fetchone()
    assert row is not None
    assert row["features"] == {"news_stories_48h": 3.0, "opt_atm_iv_near": 0.24}


def test_the_exit_plan_and_its_outcome_columns_exist_and_are_nullable(db):
    rows = db.execute(
        "select table_name, column_name, is_nullable, data_type from information_schema.columns"
        " where table_schema = 'public' and column_name in"
        " ('exit_plan', 'touched_sell_at', 'touched_breakeven', 'max_close')"
    ).fetchall()
    found = {(r["table_name"], r["column_name"]): (r["is_nullable"], r["data_type"]) for r in rows}
    assert found == {
        ("holding_actions", "exit_plan"): ("YES", "jsonb"),
        ("holding_action_outcomes", "touched_sell_at"): ("YES", "boolean"),
        ("holding_action_outcomes", "touched_breakeven"): ("YES", "boolean"),
        ("holding_action_outcomes", "max_close"): ("YES", "numeric"),
    }


def test_a_max_close_must_be_positive(db):
    run_id = _run(db)
    db.execute(
        "insert into holding_actions (run_id, account, symbol, asset_type, action)"
        " values (%s, 'tfsa', 'AAPL', 'stock', 'hold')",
        (run_id,),
    )
    outcome = (
        "insert into holding_action_outcomes (run_id, account, symbol, asset_type, exit_price,"
        " ret, ret_net_of_fx, bench_ret, excess, beat, hit_stop, max_close)"
        " values (%s, 'tfsa', 'AAPL', 'stock', 110, 0.05, 0.04, 0.01, 0.04, true, false, %s)"
    )
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(outcome, (run_id, 0))
    db.execute(outcome, (run_id, 111))
