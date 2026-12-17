"""The After-hours flags workflow and its pg_cron starts: dispatch only, and the cron lines match the job's windows."""

from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest

from advisor.flags.job import due_build
from advisor.flags.results import settle_through
from advisor.models import ET

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "afterhours-flags.yml").read_text(encoding="utf-8")
SQL = (ROOT / "supabase" / "manual" / "afterhours_flags_dispatch_cron.sql").read_text(encoding="utf-8")
EXTENDED = (ROOT / ".github" / "workflows" / "extended.yml").read_text(encoding="utf-8")
MOVERS = (ROOT / ".github" / "workflows" / "movers.yml").read_text(encoding="utf-8")

MINUTES = "1,6,11,16,21,26,31,36,41,46,51,56"
CALL = "'select public.dispatch_afterhours_flags_workflow()'"
NAMES = ("afterhours-flags-dispatch-evening", "afterhours-flags-dispatch-evening-late",
         "afterhours-flags-dispatch-morning", "afterhours-flags-dispatch-settle")


def test_it_starts_only_by_dispatch_with_its_own_queue_and_three_secrets():
    assert "workflow_dispatch:" in WORKFLOW
    assert "schedule:" not in WORKFLOW and "cron:" not in WORKFLOW and "workflow_run" not in WORKFLOW
    assert "group: afterhours-flags" in WORKFLOW and "cancel-in-progress: false" in WORKFLOW
    for name in ("DATABASE_URL", "ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY"):
        assert f"{name}: ${{{{ secrets.{name} }}}}" in WORKFLOW
    assert WORKFLOW.count("secrets.") == 3
    assert "run: uv run python -m advisor.flags.job" in WORKFLOW and "timeout-minutes: 15" in WORKFLOW
    assert "uv sync --locked --no-dev" in WORKFLOW and "enable-cache: false" in WORKFLOW and "contents: read" in WORKFLOW
    assert "advisor.flags" not in EXTENDED and "advisor.flags" not in MOVERS


def test_the_sql_dispatches_afterhours_flags_yml_on_main_and_is_locked_down():
    assert "create or replace function public.dispatch_afterhours_flags_workflow() returns bigint" in SQL
    assert "/actions/workflows/afterhours-flags.yml/dispatches" in SQL
    assert """body := '{"ref": "main"}'::jsonb""" in SQL
    assert "security definer set search_path = ''" in SQL and "where name = 'github_dispatch_token'" in SQL
    assert "revoke all on function public.dispatch_afterhours_flags_workflow() from public, anon, authenticated" in SQL


def test_the_sql_schedules_the_five_minute_starts_and_the_settle_in_both_offsets():
    assert f"cron.schedule('afterhours-flags-dispatch-evening', '{MINUTES} 20-23 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('afterhours-flags-dispatch-evening-late', '{MINUTES} 0,1 * * 2-6', {CALL})" in SQL
    assert f"cron.schedule('afterhours-flags-dispatch-morning', '{MINUTES} 8-12 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('afterhours-flags-dispatch-settle', '51 13,14,15 * * 1-5', {CALL})" in SQL
    assert SQL.count("cron.schedule(") == 4


@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # EST, EDT
def test_the_starts_build_every_five_minutes_of_both_windows_and_nothing_else(day):
    after = day + timedelta(days=1)
    starts = [datetime(d.year, d.month, d.day, h, m, tzinfo=UTC)
              for d, hours in ((day, (8, 9, 10, 11, 12, 20, 21, 22, 23)), (after, (0, 1)))
              for h in hours for m in map(int, MINUTES.split(","))]
    built = [s.astimezone(ET).strftime("%H:%M") for s in starts if due_build(s)]
    every5 = lambda a, b: [f"{m // 60:02d}:{m % 60:02d}" for m in range(a, b + 1, 5)]  # noqa: E731
    assert built == every5(4 * 60 + 1, 7 * 60 + 6) + every5(16 * 60 + 6, 20 * 60 + 6)  # 38 + 49 = 87 builds
    assert len(built) == 87
    assert len(starts) == 132


@pytest.mark.parametrize(("day", "hours"), [(date(2026, 12, 8), [14, 15]), (date(2026, 7, 7), [13, 14, 15])])
def test_the_settle_starts_are_9_51_am_new_york_and_an_hour_later(day, hours):
    assert [h for h in (13, 14, 15)
            if settle_through(datetime(day.year, day.month, day.day, h, 51, tzinfo=UTC)) == day] == hours


def test_the_sql_names_its_migration_and_says_how_to_check_and_remove_it():
    assert "0035" in SQL.split("create extension")[0]
    assert "net._http_response" in SQL and "cron.job_run_details" in SQL
    for name in NAMES:
        assert f"cron.unschedule('{name}')" in SQL
