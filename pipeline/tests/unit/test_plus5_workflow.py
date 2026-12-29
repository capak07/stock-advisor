from pathlib import Path

ROOT = Path(__file__).parents[3]
WORKFLOW = (ROOT / ".github" / "workflows" / "train.yml").read_text(encoding="utf-8")


def test_the_plus5_step_follows_the_runners_step_and_cannot_fail_the_job():
    runners = WORKFLOW.index('uv run python -m advisor.runners.weekly --data "$RUNNER_TEMP/training"')
    step = WORKFLOW.index('uv run python -m advisor.plus5.weekly --data "$RUNNER_TEMP/training"')
    assert runners < step < WORKFLOW.index("- name: Train, backtest and promote the stock models")
    head = WORKFLOW[WORKFLOW.rindex("- name:", 0, step):step]
    assert "- name: +5% Chance model (never fails the training job)" in head
    assert "continue-on-error: true" in head and "timeout-minutes: 30" in head
    assert "DATABASE_URL: ${{ secrets.DATABASE_URL }}" in head


def step_of(command: str) -> str:
    at = WORKFLOW.index(command)
    return WORKFLOW[WORKFLOW.rindex("- name:", 0, at):at]


def test_the_order_step_follows_the_plus5_step_once_a_month_or_by_hand_and_cannot_fail_the_job():
    command = 'uv run python -m advisor.plus5.order_train --data "$RUNNER_TEMP/training"'
    assert (WORKFLOW.index("advisor.plus5.weekly --data") < WORKFLOW.index(command)
            < WORKFLOW.index("- name: Train, backtest and promote the stock models"))
    head = step_of(command)
    assert "- name: The +5% Chance 9:25 order's model, on the first Saturday of a month (never fails" in head
    assert "continue-on-error: true" in head and "timeout-minutes: 45" in head
    for name in ("DATABASE_URL", "ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY"):
        assert f"{name}: ${{{{ secrets.{name} }}}}" in head
    assert '[ "$GITHUB_EVENT_NAME" != "workflow_dispatch" ] && [ "$(date -u +%d)" -gt 7 ]' in head
    assert "exit 0" in head


def test_a_run_by_hand_can_train_the_order_alone():
    assert "order_only:" in WORKFLOW and "default: false" in WORKFLOW
    for command in ("advisor.runners.weekly --data", "advisor.plus5.weekly --data", "advisor.weekly5.weekly --data",
                    "advisor.model.weekly --data"):
        assert "if: ${{ !inputs.order_only }}" in step_of(command), command
    assert "order_only" not in step_of("advisor.plus5.order_train --data")
    assert "order_only" not in step_of("advisor.training.build --out")
