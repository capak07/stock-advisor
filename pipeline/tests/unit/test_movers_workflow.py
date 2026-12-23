"""The Pre-market movers workflow and its pg_cron starts: dispatch only, and the cron lines match the job's slots."""

from datetime import UTC, date, datetime
from pathlib import Path

import pytest

from advisor.movers.job import SLOTS, due_build
from advisor.spikes.evening import evening_j

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "movers.yml").read_text(encoding="utf-8")
SQL = (ROOT / "supabase" / "manual" / "movers_dispatch_cron.sql").read_text(encoding="utf-8")
EXTENDED = (ROOT / ".github" / "workflows" / "extended.yml").read_text(encoding="utf-8")

CALL = "'select public.dispatch_movers_workflow()'"
FIVES = (6, 11, 16, 21, 26, 36, 41, 46, 51, 56)
STARTS = sorted([(h, m) for h in (11, 12, 13) for m in (1, 31)] + [(14, 1)]
                + [(h, m) for h in (11, 12, 13) for m in FIVES])  # the three build lines, in UTC


def test_it_starts_only_by_dispatch():
    assert "workflow_dispatch:" in WORKFLOW
    assert "schedule:" not in WORKFLOW and "cron:" not in WORKFLOW and "workflow_run" not in WORKFLOW


def test_it_has_its_own_queue_the_database_secret_and_the_alpaca_keys_for_the_settle():
    assert "group: movers" in WORKFLOW and "cancel-in-progress: false" in WORKFLOW
    for name in ("DATABASE_URL", "ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY"):
        assert f"{name}: ${{{{ secrets.{name} }}}}" in WORKFLOW
    assert WORKFLOW.count("secrets.") == 3


def test_the_command_its_limits_and_no_cache():
    assert "run: uv run python -m advisor.movers.job" in WORKFLOW
    assert "timeout-minutes: 20" in WORKFLOW and "uv sync --locked --no-dev" in WORKFLOW
    assert "contents: read" in WORKFLOW
    assert "actions/cache" not in WORKFLOW and "enable-cache: false" in WORKFLOW


def test_the_extended_workflow_does_not_run_it():
    assert "advisor.movers" not in EXTENDED


def test_the_sql_dispatches_movers_yml_on_main_and_is_locked_down():
    assert "create or replace function public.dispatch_movers_workflow() returns bigint" in SQL
    assert "/actions/workflows/movers.yml/dispatches" in SQL
    assert """body := '{"ref": "main"}'::jsonb""" in SQL
    assert "security definer set search_path = ''" in SQL and "where name = 'github_dispatch_token'" in SQL
    assert "revoke all on function public.dispatch_movers_workflow() from public, anon, authenticated" in SQL


def test_the_sql_schedules_the_builds_and_the_settle_in_both_offsets():
    assert f"cron.schedule('movers-dispatch-build', '1,31 11-13 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('movers-dispatch-build-5min', '6,11,16,21,26,36,41,46,51,56 11-13 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('movers-dispatch-build-last', '1 14 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('movers-dispatch-settle', '35 20,21,22 * * 1-5', {CALL})" in SQL
    assert SQL.count("cron.schedule(") == 4


@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # EST, EDT
def test_the_scheduled_starts_build_the_twenty_five_lists_and_nothing_else(day):
    due = [due_build(datetime(day.year, day.month, day.day, h, m, tzinfo=UTC)) for h, m in STARTS]
    slots = [d.slot for d in due if d]
    assert sorted(set(slots)) == list(SLOTS)
    # in summer the five-minute line's 9:06 and 9:11 AM starts land in the 9:00 slot: stored by then, or a retry
    assert [s for s in slots if s != "09:00"] == [s for s in SLOTS if s != "09:00"]
    assert slots.count("09:00") == (1 if day.month == 12 else 3)


@pytest.mark.parametrize(("day", "hours"), [(date(2026, 12, 8), [21, 22]), (date(2026, 7, 7), [20, 21, 22])])
def test_the_settle_starts_are_4_35_pm_new_york_and_an_hour_later(day, hours):
    settles = [h for h in (20, 21, 22) if evening_j(datetime(day.year, day.month, day.day, h, 35, tzinfo=UTC)) == day]
    assert settles == hours


def test_the_sql_names_its_migration_and_says_how_to_check_and_remove_it():
    assert "0030" in SQL.split("create extension")[0]
    assert "net._http_response" in SQL and "cron.job_run_details" in SQL
    for name in ("movers-dispatch-build", "movers-dispatch-build-5min", "movers-dispatch-build-last",
                 "movers-dispatch-settle"):
        assert f"cron.unschedule('{name}')" in SQL
