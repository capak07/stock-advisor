from dataclasses import replace
from datetime import UTC, datetime, timedelta

from advisor.model import weekly
from advisor.model.train import PARAMS, TrainConfig, from_files
from advisor.model.variants import BASELINE, ModelConfig
from advisor.models import Market
from advisor.policy import DEFAULT_POLICY
from advisor.store import repo
from model_data import write_market

NOW = datetime(2026, 10, 24, 10, 0, tzinfo=UTC)
FAST = TrainConfig(horizons=(5, 63), rounds=40, params={**PARAMS, "min_data_in_leaf": 50, "num_threads": 2})


def test_the_weekly_job_trains_promotes_and_stores_a_market(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    assert report["TSX"]["promoted"] is True and report["TSX"]["reason"] == "first model"
    active = repo.active_model(db, "stock_tsx")
    assert active.version == "stock_tsx-202610241000"
    assert active.metrics["mean_rank_ic"] > 0.05
    assert {"horizons", "backtest", "picks_enabled", "picks_reason", "rows", "features"} <= set(active.metrics)
    assert active.calibration_error <= 5
    assert report["TSX"]["usable_horizons"] == [5, 63]
    # where the backtest's forecasts drop out of the pick rules, so "0 picks" can be read
    assert {"forecasts", "p_at_least_floor", "above_cost", "both", "p_max"} <= set(report["TSX"]["funnel"])
    assert active.metrics["backtest"]["funnel"] == report["TSX"]["funnel"]
    assert active.metrics["usable_horizons"] == [5, 63]
    model = from_files(repo.load_model_files(db, active.version))
    assert model.horizons == (5, 63)


def test_a_worse_model_is_stored_but_the_active_one_stays(db, tmp_path):
    good, noise = tmp_path / "good", tmp_path / "noise"
    write_market(good, Market.TSX, stocks=40)
    write_market(noise, Market.TSX, stocks=40, signal=0.0, seed=8)
    weekly.run(good, [Market.TSX], db, NOW, FAST)
    report = weekly.run(noise, [Market.TSX], db, NOW + timedelta(days=7), FAST)
    assert report["TSX"]["promoted"] is False
    assert repo.active_model(db, "stock_tsx").version == "stock_tsx-202610241000"
    assert db.execute("select count(*) as n from models").fetchone()["n"] == 2


def test_a_market_that_fails_to_train_is_reported_and_the_rest_carry_on(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)  # no US files
    report = weekly.run(tmp_path, [Market.US, Market.TSX], db, NOW, FAST)
    assert report["US"]["error"].startswith("FileNotFoundError")
    assert report["TSX"]["promoted"] is True
    assert weekly.exit_code(report) == 1
    assert repo.active_model(db, "stock_us") is None


def _accept(db, market, config):
    run_id = repo.start_benchmark_run(db, NOW, None)
    return repo.accept_config(db, market, config, "test", run_id, NOW)


def test_weekly_training_uses_the_baseline_until_a_config_is_accepted(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    assert report["TSX"]["config"] == "baseline"
    assert report["TSX"]["config_reason"] == "no accepted configuration yet: baseline"
    assert repo.active_model(db, "stock_tsx").metrics["config"] == BASELINE.to_json()


def test_weekly_training_follows_the_accepted_config(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    config_id = _accept(db, "TSX", BASELINE.to_json())
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    assert report["TSX"]["config_reason"] == f"accepted configuration #{config_id} (baseline)"


def test_weekly_training_follows_an_accepted_ranker_config(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    _accept(db, "TSX", {"version": 2, "factors": False, "garch": False, "ranker": True, "policy": None})
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    assert report["TSX"]["config"] == "ranker"
    files = repo.load_model_files(db, report["TSX"]["version"])
    assert "h5_rank" in files and "h5_beat" not in files


def test_weekly_training_follows_an_accepted_extras_and_bagged_config(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    config = ModelConfig(ranker=True, extras=True, bagged=True)
    _accept(db, "TSX", config.to_json())
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    assert report["TSX"]["config"] == "ranker+extras+bagged"
    files = repo.load_model_files(db, report["TSX"]["version"])
    assert "h5_q50_s2" in files
    assert "amihud_20" in from_files(files).features


def test_weekly_training_stores_the_accepted_policy_and_judges_the_funnel_with_it(db, tmp_path, monkeypatch):
    write_market(tmp_path, Market.TSX, stocks=40)
    policy = replace(DEFAULT_POLICY, p_buy=0.54)
    _accept(db, "TSX", ModelConfig(policy=policy).to_json())
    seen = []
    real = weekly.pick_funnel

    def spy(predictions, market, fee, policy=DEFAULT_POLICY):
        seen.append(policy)
        return real(predictions, market, fee)

    monkeypatch.setattr(weekly, "pick_funnel", spy)
    weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    stored = repo.active_model(db, "stock_tsx").metrics["config"]["policy"]
    assert stored == policy.to_json()
    assert seen[0].p_buy == 0.54


def test_a_config_this_code_cannot_run_falls_back_to_the_baseline(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    config_id = _accept(db, "TSX", {"version": 9, "factors": False, "garch": False, "policy": None})
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    assert report["TSX"]["config"] == "baseline" and report["TSX"]["promoted"] is True
    assert report["TSX"]["config_reason"].startswith(f"accepted configuration #{config_id} can't be used (")
    assert "unknown config version" in report["TSX"]["config_reason"]


def test_an_accepted_garch_config_trains_a_garch_model(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    config_id = _accept(db, "TSX", {"version": 1, "factors": False, "garch": True, "policy": None})
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    assert report["TSX"]["config"] == "garch"
    assert report["TSX"]["config_reason"] == f"accepted configuration #{config_id} (garch)"


def test_the_weekly_job_trains_the_crypto_model(db, tmp_path):
    from model_data import write_crypto
    write_market(tmp_path, Market.TSX, stocks=40)
    write_crypto(tmp_path, coins=30, days=1300)
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    crypto = report["crypto"]
    assert crypto["version"] == "crypto-202610241000" and crypto["reason"]  # promotion: the stock rule
    assert crypto["picks_enabled"] is False and crypto["picks_reason"] == "coins are never picks (spec §5.4)"
    stored = db.execute("select metrics from models where kind = 'crypto'").fetchone()["metrics"]
    assert set(stored["horizons"]) <= {"7", "14", "30", "90", "180"} and stored["horizons"]
    model = from_files(repo.load_model_files(db, crypto["version"]))
    assert model.horizons == (7, 14, 30, 90, 180)
    assert weekly.exit_code(report) == 0


def test_the_weekly_job_skips_crypto_when_the_build_had_none(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    assert report["crypto"] == {"skipped": "no crypto history in this build"}
    assert weekly.exit_code(report) == 0 and repo.active_model(db, "crypto") is None


def test_the_weekly_job_checks_the_avoid_rule_and_stores_it(db, tmp_path, monkeypatch):
    monkeypatch.setattr("advisor.screen_rank.MARKETS", frozenset({Market.TSX}))
    write_market(tmp_path, Market.TSX, stocks=40)
    full = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    block = full["TSX"]["avoid_check"]
    assert weekly.exit_code(full) == 0  # on or off by the evidence, a check that ran and was stored is green
    assert {"enabled", "reason", "rel_21", "folds_21", "days", "seconds"} <= set(block)
    check = repo.latest_avoid_check(db, Market.TSX, NOW)
    assert (check.checked_at, check.enabled, check.reason) == (NOW, block["enabled"], block["reason"])
    assert {"horizon", "days", "flagged_share", "rel_21", "rel_63", "folds_21", "beat_21", "beat_all_21"} <= set(check.stats)


def test_the_avoid_check_is_stored_even_when_the_model_is_not_promoted(db, tmp_path, monkeypatch):
    monkeypatch.setattr("advisor.screen_rank.MARKETS", frozenset({Market.TSX}))
    good, noise = tmp_path / "good", tmp_path / "noise"
    write_market(good, Market.TSX, stocks=40)
    write_market(noise, Market.TSX, stocks=40, signal=0.0, seed=8)
    weekly.run(good, [Market.TSX], db, NOW, FAST)
    later = NOW + timedelta(days=7)
    report = weekly.run(noise, [Market.TSX], db, later, FAST)["TSX"]
    assert report["promoted"] is False
    assert repo.latest_avoid_check(db, Market.TSX, later).checked_at == later
    assert db.execute("select count(*) as n from avoid_checks").fetchone()["n"] == 2


def test_a_failed_avoid_check_is_stored_off_and_training_carries_on(db, tmp_path, monkeypatch):
    monkeypatch.setattr("advisor.screen_rank.MARKETS", frozenset({Market.TSX}))

    def broken(*args, **kwargs):
        raise RuntimeError("no screener")

    monkeypatch.setattr("advisor.model.avoid_check.run_check", broken)
    write_market(tmp_path, Market.TSX, stocks=40)
    full = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    report = full["TSX"]
    assert report["promoted"] is True
    assert (report["avoid_check"]["enabled"], report["avoid_check"]["reason"]) == (False, "the check failed: RuntimeError: no screener")
    assert repo.latest_avoid_check(db, Market.TSX, NOW).enabled is False
    assert weekly.exit_code(full) == 1  # the job goes red: the check is what turns the rule on


def test_a_market_without_the_flag_is_not_checked(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    assert "avoid_check" not in weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)["TSX"]
    assert db.execute("select count(*) as n from avoid_checks").fetchone()["n"] == 0


def test_a_failed_store_of_the_avoid_check_is_reported_and_the_training_result_stands(db, tmp_path, monkeypatch):
    monkeypatch.setattr("advisor.screen_rank.MARKETS", frozenset({Market.TSX}))

    def broken(*args, **kwargs):
        raise RuntimeError("database gone")

    monkeypatch.setattr("advisor.store.repo.write_avoid_check", broken)
    write_market(tmp_path, Market.TSX, stocks=40)
    full = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)
    report = full["TSX"]
    assert report["avoid_check"] == {"error": "RuntimeError: database gone"}
    assert report["promoted"] is True and repo.active_model(db, "stock_tsx").version == report["version"]
    assert weekly.exit_code(full) == 1
