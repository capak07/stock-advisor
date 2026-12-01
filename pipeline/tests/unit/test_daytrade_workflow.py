from pathlib import Path

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "daytrade.yml").read_text(encoding="utf-8")
SQL = (ROOT / "supabase" / "manual" / "daytrade_dispatch_cron.sql").read_text(encoding="utf-8")


def test_dispatch_offers_morning_and_afternoon():
    assert "workflow_dispatch:" in WORKFLOW
    assert "type: choice" in WORKFLOW
    assert "- morning" in WORKFLOW
    assert "- afternoon" in WORKFLOW


def test_concurrency_queues_without_cancelling():
    assert "group: daytrade" in WORKFLOW
    assert "cancel-in-progress: false" in WORKFLOW


def test_no_schedule_trigger():
    # GitHub's crons arrive hours late; pg_cron dispatches instead
    assert "\n  schedule:" not in WORKFLOW
    assert "cron:" not in WORKFLOW


def test_timeout_and_command_line():
    assert "timeout-minutes: 330" in WORKFLOW
    assert "JOB: ${{ inputs.job }}" in WORKFLOW
    assert 'uv run python -m advisor.daytrade --job "$JOB"' in WORKFLOW
    run_lines = [ln for ln in WORKFLOW.splitlines() if ln.strip().startswith("run:")]
    assert not any("${{ inputs.job }}" in ln for ln in run_lines)
    assert "DATABASE_URL: ${{ secrets.DATABASE_URL }}" in WORKFLOW
    assert "uv sync --locked --no-dev" in WORKFLOW


def test_sql_schedules_both_dst_times_for_both_jobs():
    assert "'daytrade-morning', '35 13,14 * * 1-5'" in SQL
    assert "public.dispatch_daytrade('morning')" in SQL
    assert "'daytrade-afternoon', '35 16,17 * * 1-5'" in SQL
    assert "public.dispatch_daytrade('afternoon')" in SQL


def test_sql_function_is_locked_down_and_validates_job():
    assert "dispatch_daytrade(job text)" in SQL
    assert "security definer set search_path = ''" in SQL
    assert "github_dispatch_token" in SQL
    assert "revoke all on function public.dispatch_daytrade(text) from public, anon, authenticated" in SQL
    assert "'morning', 'afternoon'" in SQL
    assert "raise exception" in SQL
    assert "jsonb_build_object('ref', 'main', 'inputs', jsonb_build_object('job', job))" in SQL


ALERT_TEST = (ROOT / ".github" / "workflows" / "alert-test.yml").read_text(encoding="utf-8")


def test_the_day_trade_job_gets_the_alert_topic_from_a_secret_and_the_app_url_from_a_variable():
    assert "NTFY_TOPIC: ${{ secrets.NTFY_TOPIC }}" in WORKFLOW
    assert "APP_URL: ${{ vars.APP_URL }}" in WORKFLOW


def test_the_alert_test_runs_by_hand_in_its_own_group_and_sends_one_test_push():
    assert "workflow_dispatch:" in ALERT_TEST
    assert "schedule:" not in ALERT_TEST
    assert "group: alert-test" in ALERT_TEST  # never queued behind a running day trade job
    assert "group: daytrade" not in ALERT_TEST
    assert "NTFY_TOPIC: ${{ secrets.NTFY_TOPIC }}" in ALERT_TEST
    assert "APP_URL: ${{ vars.APP_URL }}" in ALERT_TEST
    assert "uv run python -m advisor.daytrade.alert --test" in ALERT_TEST
    assert "DATABASE_URL" not in ALERT_TEST  # a test push needs no database
