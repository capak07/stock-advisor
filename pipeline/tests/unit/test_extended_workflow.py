from pathlib import Path

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "extended.yml").read_text(encoding="utf-8")
SQL = (ROOT / "supabase" / "manual" / "extended_dispatch_cron.sql").read_text(encoding="utf-8")


def test_it_runs_after_every_run_workflow():
    assert "workflow_run:" in WORKFLOW
    assert "workflows: [run]" in WORKFLOW
    assert "types: [completed]" in WORKFLOW


def test_its_backstop_crons_are_8_25_am_7_35_pm_and_8_10_pm_new_york_on_weekdays_in_both_offsets():
    assert 'cron: "25 12 * * 1-5"' in WORKFLOW  # 8:25 AM EDT
    assert 'cron: "25 13 * * 1-5"' in WORKFLOW  # 8:25 AM EST
    assert 'cron: "35 23 * * 1-5"' in WORKFLOW  # 7:35 PM EDT
    assert 'cron: "35 0 * * 2-6"' in WORKFLOW  # 7:35 PM EST is 00:35 UTC the next day
    assert 'cron: "10 0 * * 2-6"' in WORKFLOW  # 8:10 PM EDT is 00:10 UTC the next day
    assert 'cron: "10 1 * * 2-6"' in WORKFLOW  # 8:10 PM EST is 01:10 UTC the next day
    assert WORKFLOW.count("cron:") == 6
    assert "workflow_dispatch:" in WORKFLOW


def test_it_has_its_own_queue_and_only_the_database_secret():
    assert "group: extended" in WORKFLOW
    assert "cancel-in-progress: false" in WORKFLOW
    # the two steps that need it, each its own: no other step sees it
    assert WORKFLOW.count("secrets.") == WORKFLOW.count("DATABASE_URL: ${{ secrets.DATABASE_URL }}") == 2


def test_it_never_touches_an_actions_cache():
    assert "actions/cache" not in WORKFLOW
    assert "enable-cache: false" in WORKFLOW


def test_the_command_and_its_limits():
    assert "timeout-minutes: 30" in WORKFLOW
    assert "uv sync --locked --no-dev" in WORKFLOW
    assert "uv run python -m advisor.extended.job" in WORKFLOW
    assert "contents: read" in WORKFLOW


def test_the_forecast_runs_after_the_lists_even_when_they_fail():
    lists = WORKFLOW.index("run: uv run python -m advisor.extended.job")
    forecast = WORKFLOW.index("run: uv run python -m advisor.extended.forecast")
    assert lists < forecast
    assert "if: ${{ !cancelled() }}" in WORKFLOW[lists:forecast]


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
    assert SQL.count("cron.schedule(") == 4


def test_the_sql_says_how_to_check_and_remove_it():
    assert "net._http_response" in SQL
    assert "cron.job_run_details" in SQL
    for name in ("extended-dispatch-morning", "extended-dispatch-evening-edt", "extended-dispatch-evening-est",
                 "extended-dispatch-forecast"):
        assert f"cron.unschedule('{name}')" in SQL
