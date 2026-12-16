"""The email alert settings reach the morning run, the Day trade job and the by-hand test."""

from pathlib import Path

import pytest

ROOT = Path(__file__).parents[3]
WORKFLOWS = ROOT / ".github" / "workflows"
SETTINGS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "ALERT_EMAIL_TO"]


@pytest.mark.parametrize("name", ["run.yml", "daytrade.yml", "alert-test.yml"])
def test_each_workflow_passes_the_mail_secrets_and_the_app_url(name):
    text = (WORKFLOWS / name).read_text(encoding="utf-8")
    for setting in SETTINGS:
        assert f"{setting}: ${{{{ secrets.{setting} }}}}" in text
    assert "APP_URL: ${{ vars.APP_URL }}" in text


def test_the_alert_test_is_by_hand_only_and_never_waits_behind_a_job():
    text = (WORKFLOWS / "alert-test.yml").read_text(encoding="utf-8")
    assert "workflow_dispatch:" in text
    assert "schedule:" not in text and "push:" not in text
    assert "group: alert-test" in text
    assert "uv run python -m advisor.alerts --test" in text
    assert "DATABASE_URL" not in text  # the test email needs no database
