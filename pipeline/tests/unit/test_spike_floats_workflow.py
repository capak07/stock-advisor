from pathlib import Path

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
