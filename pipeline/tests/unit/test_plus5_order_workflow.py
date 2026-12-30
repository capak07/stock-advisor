"""The 9:25 order's workflow and its pg_cron starts: dispatch only, at 9:12 and 9:20 AM New York time all year."""

from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest

from advisor.models import ET
from advisor.plus5.order_job import wait_for_start

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "plus5-order.yml").read_text(encoding="utf-8")
SQL = (ROOT / "supabase" / "manual" / "plus5_order_dispatch_cron.sql").read_text(encoding="utf-8")


def test_it_starts_only_by_dispatch():
    assert "workflow_dispatch:" in WORKFLOW
    assert "schedule:" not in WORKFLOW and "cron:" not in WORKFLOW and "workflow_run" not in WORKFLOW


def test_it_has_its_own_queue_and_only_the_secrets_it_reads():
    assert "group: plus5-order" in WORKFLOW and "cancel-in-progress: false" in WORKFLOW
    for name in ("DATABASE_URL", "ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY"):
        assert f"{name}: ${{{{ secrets.{name} }}}}" in WORKFLOW
    assert WORKFLOW.count("secrets.") == 3


def test_the_command_its_limits_and_no_cache():
    assert "run: uv run python -m advisor.plus5.order_job" in WORKFLOW
    assert "timeout-minutes: 20" in WORKFLOW and "uv sync --locked --no-dev" in WORKFLOW
    assert "contents: read" in WORKFLOW
    assert "actions/cache" not in WORKFLOW and "enable-cache: false" in WORKFLOW


def test_the_sql_dispatches_the_workflow_on_main_and_is_locked_down():
    assert "create or replace function public.dispatch_plus5_order_workflow() returns bigint" in SQL
    assert "/actions/workflows/plus5-order.yml/dispatches" in SQL
    assert """body := '{"ref": "main"}'::jsonb""" in SQL
    assert "security definer set search_path = ''" in SQL and "where name = 'github_dispatch_token'" in SQL
    assert "revoke all on function public.dispatch_plus5_order_workflow() from public, anon, authenticated" in SQL
    assert ("cron.schedule('plus5-order-dispatch', '12,20 13,14 * * 1-5', "
            "'select public.dispatch_plus5_order_workflow()')") in SQL
    assert SQL.count("cron.schedule(") == 1


@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # EST, EDT
def test_the_starts_of_one_hour_wait_for_nine_twenty_five_and_the_other_hour_does_nothing(day):
    minutes = [int(m) for m in SQL.split("cron.schedule('plus5-order-dispatch', '")[1].split(" ")[0].split(",")]
    assert minutes == [12, 20]
    started, waited = [], []
    for hour in (13, 14):
        for minute in minutes:
            start = datetime(day.year, day.month, day.day, hour, minute, tzinfo=UTC)
            slept = []
            why = wait_for_start(lambda at=start: at, slept.append)
            if why is None:
                started.append(start.astimezone(ET).strftime("%H:%M"))
                waited.append((start + timedelta(seconds=slept[0])).astimezone(ET).strftime("%H:%M:%S"))
            else:
                assert slept == [] and "nothing is due" in why
    assert started == ["09:12", "09:20"] and waited == ["09:25:05", "09:25:05"]


def test_the_backup_start_waits_in_the_queue_and_both_files_say_why():
    assert "cancel-in-progress: false" in WORKFLOW  # the 9:20 start runs after the 9:12 one, never beside it
    assert "9:12 and 9:20 AM ET" in WORKFLOW and "9:12 and 9:20 AM ET" in SQL
    assert "backup" in WORKFLOW and "backup" in SQL


def test_the_sql_names_its_migration_and_says_how_to_check_and_remove_it():
    assert "0046" in SQL.split("create extension")[0]
    assert "net._http_response" in SQL and "cron.job_run_details" in SQL
    assert "cron.unschedule('plus5-order-dispatch')" in SQL
