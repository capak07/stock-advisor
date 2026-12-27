from pathlib import Path

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "extended.yml").read_text(encoding="utf-8")
SQL = (ROOT / "supabase" / "manual" / "extended_dispatch_cron.sql").read_text(encoding="utf-8")


def test_it_runs_after_every_run_workflow():
    assert "workflow_run:" in WORKFLOW
    assert "workflows: [run]" in WORKFLOW
    assert "types: [completed]" in WORKFLOW


def test_its_backstop_crons_are_8_25_am_4_10_pm_4_25_pm_7_35_pm_and_8_10_pm_new_york_on_weekdays_in_both_offsets():
    assert 'cron: "25 12 * * 1-5"' in WORKFLOW  # 8:25 AM EDT
    assert 'cron: "25 13 * * 1-5"' in WORKFLOW  # 8:25 AM EST
    assert 'cron: "35 23 * * 1-5"' in WORKFLOW  # 7:35 PM EDT
    assert 'cron: "35 0 * * 2-6"' in WORKFLOW  # 7:35 PM EST is 00:35 UTC the next day
    assert 'cron: "10 0 * * 2-6"' in WORKFLOW  # 8:10 PM EDT is 00:10 UTC the next day
    assert 'cron: "10 1 * * 2-6"' in WORKFLOW  # 8:10 PM EST is 01:10 UTC the next day
    assert 'cron: "10 20 * * 1-5"' in WORKFLOW  # 4:10 PM EDT
    assert 'cron: "10 21 * * 1-5"' in WORKFLOW  # 4:10 PM EST
    assert 'cron: "25 20 * * 1-5"' in WORKFLOW  # 4:25 PM EDT, the after-hours forecast's retry
    assert 'cron: "25 21 * * 1-5"' in WORKFLOW  # 4:25 PM EST, the after-hours forecast's retry
    assert WORKFLOW.count("cron:") == 10
    assert "workflow_dispatch:" in WORKFLOW


def test_it_has_its_own_queue_and_each_forecast_step_has_the_database_secret_and_alpacas_keys():
    assert "group: extended" in WORKFLOW
    assert "cancel-in-progress: false" in WORKFLOW
    # the two steps that need them, each its own: no other step sees them. Alpaca's keys are for the after-hours
    # forecast's fill of a blank T-1 bar and the pre-market forecast's overnight high
    start = WORKFLOW.index("name: Settle and build the after-hours forecast")
    middle = WORKFLOW.index("name: Settle and build the pre-market forecast")
    for step in (WORKFLOW[start:middle], WORKFLOW[middle:]):
        assert step.count("DATABASE_URL: ${{ secrets.DATABASE_URL }}") == 1
        assert step.count("ALPACA_API_KEY_ID: ${{ secrets.ALPACA_API_KEY_ID }}") == 1
        assert step.count("ALPACA_API_SECRET_KEY: ${{ secrets.ALPACA_API_SECRET_KEY }}") == 1
    assert WORKFLOW.count("secrets.") == 6


def test_it_never_touches_an_actions_cache():
    assert "actions/cache" not in WORKFLOW
    assert "enable-cache: false" in WORKFLOW


def test_the_command_and_its_limits():
    assert "timeout-minutes: 30" in WORKFLOW
    assert "uv sync --locked --no-dev" in WORKFLOW
    assert "contents: read" in WORKFLOW


def test_it_no_longer_builds_the_movers_lists():
    # the owner removed the pre-market and after-hours movers lists on 2026-12-09; the job stays runnable by hand
    assert "-m advisor.extended.job" not in WORKFLOW
    assert WORKFLOW.count("run: uv run python -m advisor.extended.") == 2


def test_the_after_hours_forecast_runs_first_and_the_pre_market_forecast_runs_even_when_it_fails():
    afterhours = WORKFLOW.index("run: uv run python -m advisor.extended.afterhours")
    forecast = WORKFLOW.index("run: uv run python -m advisor.extended.forecast")
    assert afterhours < forecast
    assert "if: ${{ !cancelled() }}" in WORKFLOW[afterhours:forecast]


def test_the_sql_dispatches_extended_yml_on_main_with_no_inputs():
    assert "create or replace function public.dispatch_extended_workflow() returns bigint" in SQL
    assert "/actions/workflows/extended.yml/dispatches" in SQL
    assert """body := '{"ref": "main"}'::jsonb""" in SQL
    assert "inputs" not in SQL.split("body :=")[1].split(";")[0]


def test_the_sql_uses_the_runs_vault_token_and_is_locked_down():
    assert "security definer set search_path = ''" in SQL
    assert "where name = 'github_dispatch_token'" in SQL
    assert "revoke all on function public.dispatch_extended_workflow() from public, anon, authenticated" in SQL


def test_the_sql_schedules_8_25_am_7_35_pm_and_8_10_pm_new_york_in_both_offsets():
    call = "'select public.dispatch_extended_workflow()'"
    assert f"cron.schedule('extended-dispatch-morning', '25 12,13 * * 1-5', {call})" in SQL
    assert f"cron.schedule('extended-dispatch-evening-edt', '35 23 * * 1-5', {call})" in SQL
    assert f"cron.schedule('extended-dispatch-evening-est', '35 0 * * 2-6', {call})" in SQL
    # 8:10 PM ET and an hour later in both offsets: 8:10, 9:10 and 10:10 PM EDT; 7:10 (nothing due), 8:10 and 9:10 PM EST
    assert f"cron.schedule('extended-dispatch-forecast', '10 0,1,2 * * 2-6', {call})" in SQL
    assert SQL.count("cron.schedule(") == 6


def test_the_sql_schedules_the_after_hours_forecast_at_4_10_pm_new_york_and_a_4_25_pm_retry_in_both_offsets():
    call = "'select public.dispatch_extended_workflow()'"
    # 20:10 UTC = 4:10 PM EDT, 21:10 UTC = 4:10 PM EST; the run an hour off finds nothing due
    assert f"cron.schedule('extended-dispatch-afterhours', '10 20,21 * * 1-5', {call})" in SQL
    assert f"cron.schedule('extended-dispatch-afterhours-retry', '25 20,21 * * 1-5', {call})" in SQL
    assert "0028" in SQL.split("create extension")[0]  # the header names the migration to apply first


def test_the_sql_says_how_to_check_and_remove_it():
    assert "net._http_response" in SQL
    assert "cron.job_run_details" in SQL
    for name in ("extended-dispatch-morning", "extended-dispatch-evening-edt", "extended-dispatch-evening-est",
                 "extended-dispatch-forecast", "extended-dispatch-afterhours", "extended-dispatch-afterhours-retry"):
        assert f"cron.unschedule('{name}')" in SQL
