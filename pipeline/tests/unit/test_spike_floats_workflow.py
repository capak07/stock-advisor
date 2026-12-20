from datetime import UTC, date, datetime
from pathlib import Path

from advisor.spikes.evening import evening_j

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "spike-floats.yml").read_text(encoding="utf-8")


def test_it_runs_each_weekday_evening_and_by_hand():
    assert 'cron: "30 22 * * 1-5"' in WORKFLOW
    assert "workflow_dispatch:" in WORKFLOW


def test_it_has_its_own_queue_and_only_the_database_secret():
    assert "group: spike-floats" in WORKFLOW
    assert "cancel-in-progress: false" in WORKFLOW
    assert WORKFLOW.count("secrets.") == 1
    assert "DATABASE_URL: ${{ secrets.DATABASE_URL }}" in WORKFLOW


def test_it_never_touches_an_actions_cache():
    assert "actions/cache" not in WORKFLOW
    assert "enable-cache: false" in WORKFLOW  # setup-uv saves and restores its own cache by default


def test_the_command_and_its_limits():
    assert "timeout-minutes: 45" in WORKFLOW
    assert "uv sync --locked --no-dev" in WORKFLOW
    assert "uv run python -m advisor.spikes.evening" in WORKFLOW
    assert "contents: read" in WORKFLOW


SQL = (ROOT / "supabase" / "manual" / "spike_floats_dispatch_cron.sql").read_text(encoding="utf-8")


def test_the_sql_dispatches_this_workflow_on_main_with_the_vault_token():
    assert "create or replace function public.dispatch_spike_floats_workflow() returns bigint" in SQL
    assert "/actions/workflows/spike-floats.yml/dispatches" in SQL
    assert """body := '{"ref": "main"}'::jsonb""" in SQL
    assert "security definer set search_path = ''" in SQL and "where name = 'github_dispatch_token'" in SQL
    assert "revoke all on function public.dispatch_spike_floats_workflow() from public, anon, authenticated" in SQL


def test_the_sql_starts_it_once_each_weekday_evening_after_the_close_in_both_offsets():
    assert ("cron.schedule('spike-floats-dispatch', '31 22 * * 1-5', "
            "'select public.dispatch_spike_floats_workflow()')") in SQL
    assert SQL.count("cron.schedule(") == 1
    assert "cron.unschedule('spike-floats-dispatch')" in SQL
    for day in (date(2026, 12, 8), date(2026, 7, 7)):  # EST (5:31 PM) and EDT (6:31 PM): J is that day
        assert evening_j(datetime(day.year, day.month, day.day, 22, 31, tzinfo=UTC)) == day
