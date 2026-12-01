from pathlib import Path

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "train.yml").read_text(encoding="utf-8")


def test_the_weekly5_step_follows_the_plus5_step_and_cannot_fail_the_job():
    plus5 = WORKFLOW.index('uv run python -m advisor.plus5.weekly --data "$RUNNER_TEMP/training"')
    step = WORKFLOW.index('uv run python -m advisor.weekly5.weekly --data "$RUNNER_TEMP/training"')
    assert plus5 < step < WORKFLOW.index("- name: Train, backtest and promote the stock models")
    head = WORKFLOW[WORKFLOW.rindex("- name:", 0, step):step]
    assert "- name: This week's top 5 model (never fails the training job)" in head
    assert "continue-on-error: true" in head and "timeout-minutes: 30" in head
    assert "DATABASE_URL: ${{ secrets.DATABASE_URL }}" in head


def test_the_header_names_the_weekly5_step_as_unable_to_fail_the_job():
    header = WORKFLOW[:WORKFLOW.index("\non:")]
    assert "# The \"This week's top 5\" step cannot fail it either" in header
