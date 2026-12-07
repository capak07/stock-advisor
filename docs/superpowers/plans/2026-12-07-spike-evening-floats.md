# Spike watch evening float readings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A GitHub Actions job that runs after each US session, reads Yahoo's float for every stock the next
morning's Spike watch will check for List F, and saves the readings in `spike_floats`.

**Architecture:** A new module `advisor/spikes/evening.py` (run as `python -m advisor.spikes.evening`) reuses the
morning stage's own pieces: the first pass that picks the stocks with heat (made public as `hot_stocks`), the save
rule (made public as `float_saves`) and the Yahoo float lookup (given a time budget and a way to say it stopped
early). A new workflow `.github/workflows/spike-floats.yml` runs it on a weekday cron and by hand. The morning
stage's behaviour does not change.

**Tech Stack:** Python 3 in `pipeline/`, psycopg, yfinance (through the existing collector and lookup), pytest,
GitHub Actions with uv.

**Spec:** `docs/superpowers/specs/2026-12-07-spike-evening-floats-design.md`

**Base:** branch `spike-floats`. The refusal-logging change to `pipeline/src/advisor/spikes/floats.py` and
`pipeline/tests/unit/test_spikes_floats.py` is committed before Task 1; this plan builds on it.

## Global Constraints

- Workflow: `.github/workflows/spike-floats.yml`, cron `"30 22 * * 1-5"` (22:30 UTC: 5:30 PM EST, 6:30 PM EDT) plus
  `workflow_dispatch`; its own concurrency group `spike-floats` with `cancel-in-progress: false`; the only secret is
  `DATABASE_URL`; it never restores or saves an Actions cache.
- J: the latest US session whose close (4:00 PM ET, or 1:00 PM on an early close) was at least 30 minutes before the
  job started.
- Universe: the active US stocks in the `symbols` table. Bars: the daily-bar collector `YFinanceBars().fetch(symbols,
  now_utc)` (its own 400-day history window), never through the run's `SourceTracker`, so no source-health rows;
  bars dated after J are cut.
- Under 80% of the universe priced for J (the stage's `MIN_PRICED`), nothing is read and the job fails.
- Float reading: the stage's Yahoo lookup with a 600-second budget (the morning keeps 120) and the same 0.15-second
  pause. After an early stop (10 refusals in a row, or the budget) the job waits 5 minutes (300 s) and asks once more
  for the stocks with no answer. Never a third pass.
- Saving: the stage's rule (a fresh reading never replaces a saved float with a reading that has no float) through
  `repo.save_floats`, in one transaction, after all reading. `read_on` is the job's New York date.
- Exit: non-zero when fewer than 80% priced, or fewer than half of the stocks with heat got an answer after the
  retry. Answers are saved before a failing exit.
- The job never writes `spike_watch`, `spike_days` or `runs`, and no web page changes.
- The morning stage's results do not change: every existing test in `tests/integration/test_spikes_stage.py` and
  `tests/unit/test_spikes_floats.py` passes unedited.
- Tests use fakes for bars, the clock, sleeping and Yahoo; no test touches the network or production.
- Display only: nothing places an order or sends an alert.
- Never read `pipeline/.env.local` or `web/.local/`; never connect to the production database.
- Commands, from `pipeline/` in the `spike-floats` worktree, with `PY` set to the main checkout's
  `pipeline/.venv/Scripts/python.exe`:
  `PYTHONPATH=src PYTHONUTF8=1 TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:54329/advisor_test "$PY" -m pytest -q <tests>`
  and `"$PY" -m ruff check src tests`. One pytest process at a time (the test database is shared).
- Commits: write the message to a file and run `git commit -F <file>` as its own command; never `--no-verify`; end
  the message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- **An empty `symbols` table** (no active US stock): the job must fail with a reason and read nothing, not pass
  "0 of 0 priced". Test in Task 3.
- **A price fetch that fails outright** (`RuntimeError` or `DeadlineExceeded` from the collector): the job must fail
  as under-priced with the error in its summary, not crash with a traceback; a `PartialFetch` must still use its
  records. Tests in Task 3.
- **A hand-started run during the trading day** (before J's close + 30 minutes): J is the previous session and the
  day's partial bar is not read. Tests in Task 3 (`evening_j` and the bar cut).
- **An evening with no stock on heat**: nothing is asked or saved and the job succeeds. Test in Task 3.
- **TSX or inactive stocks in `symbols`**: never read, even with heat. Test in Task 3.

---

### Task 1: The float pass says whether it stopped early

**Files:**
- Modify: `pipeline/src/advisor/spikes/floats.py`
- Test: `pipeline/tests/unit/test_spikes_floats.py`

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `FloatPass` (frozen dataclass): `found: dict[str, FloatReading]`, `asked: int` (how many symbols, from the
    front of the list, were asked), `stopped: str | None` (`"refusals"`, `"budget"` or `None` when the pass ran to
    the end).
  - `yahoo_float_pass(info=None, today=None, pause=0.15, sleep=time.sleep, clock=time.monotonic,
    budget: float = FLOAT_BUDGET) -> Callable[[Sequence[str]], FloatPass]`: today's lookup loop, unchanged in what
    it reads, logs and keeps, with `budget` in place of `FLOAT_BUDGET` (also in the budget warning's text).
  - `yahoo_floats(...)` keeps its signature and return type (`FloatLookup`), returning `.found` of a
    `yahoo_float_pass` built with the same arguments.

- [ ] **Step 1: Write the failing tests** (add `FloatPass` and `yahoo_float_pass` to the file's import)

```python
def test_a_float_pass_that_runs_to_the_end_has_not_stopped():
    def info(symbol: str):
        return {} if symbol == "X" else {"floatShares": 1e6}

    got = yahoo_float_pass(info=info, today=_today, sleep=_no_sleep)(["A", "X", "B"])

    assert (list(got.found), got.asked, got.stopped) == (["A", "B"], 3, None)


def test_a_float_pass_says_it_stopped_on_refusals():
    got = yahoo_float_pass(info=lambda _: {}, today=_today, sleep=_no_sleep)([f"S{i}" for i in range(12)])

    assert (got.found, got.asked, got.stopped) == ({}, REFUSALS, "refusals")


def test_a_float_pass_with_a_600_second_budget_says_it_stopped_on_it(caplog):
    now = [0.0]

    def slow(symbol: str):  # each read takes 50 seconds on the fake clock
        now[0] += 50.0
        return {"floatShares": 1e6}

    with caplog.at_level("WARNING"):
        got = yahoo_float_pass(info=slow, today=_today, sleep=_no_sleep, clock=lambda: now[0], budget=600.0)(
            [f"S{i}" for i in range(14)])

    assert (len(got.found), got.asked, got.stopped) == (13, 13, "budget")  # 600 s after 12 reads; 650 is over
    assert _warnings(caplog) == ["spike floats: the 600 s time budget is spent; stopped after 13 of 14"]
```

- [ ] **Step 2: Run them to see them fail**

Run: `... -m pytest -q tests/unit/test_spikes_floats.py`
Expected: an ImportError for `FloatPass` / `yahoo_float_pass` (every test in the file errors at collection).

- [ ] **Step 3: Implement `FloatPass` and `yahoo_float_pass` in `floats.py`**

Move the lookup loop into `yahoo_float_pass`; each `return`/`break` builds a `FloatPass`. `yahoo_floats` becomes a
thin wrapper. Update the module docstring's FLOAT_BUDGET sentence and both functions' docstrings: the budget is
per pass and defaults to FLOAT_BUDGET.

- [ ] **Step 4: Run the file's tests**

Run: `... -m pytest -q tests/unit/test_spikes_floats.py` then `"$PY" -m ruff check src tests`
Expected: all pass (the three new tests and every existing one, unedited), ruff clean.

- [ ] **Step 5: Commit** `feat: spike floats: a float pass says whether it stopped early, with its own budget`

---

### Task 2: The stage's hot-stock pass and save rule are public

**Files:**
- Modify: `pipeline/src/advisor/spikes/live.py` (`_hot` at lines 62-77, the `saves` list at 173-175, `_to_save` at
  179-191)
- Test: `pipeline/tests/integration/test_spikes_stage.py`

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `hot_stocks(series: Mapping[str, Series], symbols: Iterable[str], j_day: date) -> dict[str, Series]`: today's
    `_hot` body, taking plain symbols (each counted once) instead of `SymbolInfo`s; by symbol A-Z. Replaces `_hot`.
  - `float_saves(fresh: Mapping[str, FloatReading], saved: Mapping[str, FloatReading]) -> list[dict]`: the rows for
    `repo.save_floats` (keys `symbol`, `float_shares`, `shares_out`, `market_cap`, `short_pct`, `read_on`), in
    `fresh`'s order, by `_to_save`'s rule. Replaces `_to_save` and the list comprehension in `_listing`.
  - `_listing` calls both; its results do not change.

- [ ] **Step 1: Write the failing tests** (add `from advisor.plus5.live import _upto` to the file's imports)

```python
def test_hot_stocks_takes_plain_symbols_once_and_skips_ones_without_bars():
    series = _upto({"HOT": hot("HOT"), "QUIET": quiet("QUIET")}, J)

    assert list(live.hot_stocks(series, ["QUIET", "HOT", "NOBARS", "HOT"], J)) == ["HOT"]


def test_float_saves_are_store_rows_and_keep_a_saved_float():
    fresh = {"A": FloatReading(5e5, 2e6, None, 0.1, TODAY), "B": FloatReading(None, 2e6, None, None, TODAY),
             "C": FloatReading(None, None, None, None, TODAY), "D": FloatReading(0.0, 3e6, None, None, TODAY)}
    saved = {"B": FloatReading(4e5, 2e6, None, None, TODAY - timedelta(days=3))}

    assert live.float_saves(fresh, saved) == [
        {"symbol": "A", "float_shares": 5e5, "shares_out": 2e6, "market_cap": None, "short_pct": 0.1, "read_on": TODAY},
        {"symbol": "D", "float_shares": None, "shares_out": 3e6, "market_cap": None, "short_pct": None,
         "read_on": TODAY},
    ]  # B: no float over a saved float; C: a refusal; D: a float of 0 is no float
```

- [ ] **Step 2: Run them to see them fail**

Run: `... -m pytest -q tests/integration/test_spikes_stage.py -k "hot_stocks or float_saves"`
Expected: FAIL with `AttributeError: module 'advisor.spikes.live' has no attribute 'hot_stocks'` (and
`float_saves`).

- [ ] **Step 3: Implement `hot_stocks` and `float_saves` in `live.py`, and use them in `_listing`**

- [ ] **Step 4: Run the stage's whole test file**

Run: `... -m pytest -q tests/integration/test_spikes_stage.py tests/unit/test_spikes_floats.py` then ruff.
Expected: all pass with no existing test edited; ruff clean.

- [ ] **Step 5: Commit** `refactor: spike watch: make the hot-stock pass and the float save rule public`

---

### Task 3: The evening job

**Files:**
- Create: `pipeline/src/advisor/spikes/evening.py`
- Test: `pipeline/tests/unit/test_spikes_evening.py` (J and `main`), `pipeline/tests/integration/test_spikes_evening.py`
  (the job on the test database)

**Interfaces:**
- Consumes: `FloatPass`, `yahoo_float_pass` (Task 1); `hot_stocks`, `float_saves`, `MIN_PRICED` from
  `advisor.spikes.live` (Task 2); `_upto` from `advisor.plus5.live`; `group_bars` from `advisor.prices`;
  `YFinanceBars` and `PartialFetch`; `repo.daytrade_listings`, `repo.saved_floats`, `repo.save_floats`; `reading_of`;
  `market_close_et`, `previous_sessions`; `advisor.store.db.connect`.
- Produces:
  - Constants: `EVENING_BUDGET = 600.0`, `RETRY_WAIT = 300.0`, `SETTLED_AFTER = timedelta(minutes=30)`,
    `MIN_FLOATS_ANSWERED = 0.5`.
  - `evening_j(now_utc: datetime) -> date`: the latest US session on or before the New York date whose close plus
    SETTLED_AFTER is at or before `now_utc`.
  - `evening_floats(conn, now_utc, *, fetch_bars=None, lookup=None, sleep=time.sleep) -> dict`: the whole job, its
    summary returned. `fetch_bars: Callable[[Sequence[str], datetime], Sequence[DailyBar]]` defaults to
    `YFinanceBars().fetch`; `lookup: Callable[[Sequence[str]], FloatPass]` defaults to
    `yahoo_float_pass(budget=EVENING_BUDGET)`.
  - `main() -> int`: sets logging to WARNING (`yfinance`'s logger to CRITICAL), connects with
    `os.environ["DATABASE_URL"]`, prints the summary as one JSON line, returns 1 when the summary has `failed`,
    else 0. `if __name__ == "__main__": sys.exit(main())`.
- Summary keys, in this order: `j_day` (ISO), `universe`, `priced`, then (when it read floats) `heat`, `asked`
  (distinct stocks asked in either pass), `with_float`, `without_float`, `refused` (asked but not answered),
  `not_asked`, `retried`, `saved`; `bars_error` when the fetch raised anything but `PartialFetch`; `failed` with
  the reason when the job fails:
  - `"no active US stocks in symbols"` (nothing fetched);
  - `"only {priced} of {universe} stocks priced for {j_day}"` (nothing read);
  - `"only {answered} of {heat} stocks with heat answered"` (after saving).

- [ ] **Step 1: Write the failing unit tests** in `tests/unit/test_spikes_evening.py`

```python
@pytest.mark.parametrize(("now", "j"), [
    (datetime(2026, 12, 7, 22, 30, tzinfo=UTC), date(2026, 12, 7)),   # Mon 5:30 PM EST
    (datetime(2026, 12, 7, 21, 30, tzinfo=UTC), date(2026, 12, 7)),   # 4:30 PM: 30 minutes after the close
    (datetime(2026, 12, 7, 21, 29, tzinfo=UTC), date(2026, 12, 4)),   # 4:29 PM: Friday's session
    (datetime(2026, 12, 8, 5, 30, tzinfo=UTC), date(2026, 12, 7)),    # Tue 0:30 AM: Monday's session
    (datetime(2026, 12, 5, 15, 0, tzinfo=UTC), date(2026, 12, 4)),    # Saturday: Friday's session again
    (datetime(2026, 11, 27, 18, 30, tzinfo=UTC), date(2026, 11, 27)),  # 1:30 PM after a 1:00 PM early close
    (datetime(2026, 11, 27, 18, 29, tzinfo=UTC), date(2026, 11, 25)),  # before it: Wednesday (Thanksgiving shut)
])
def test_j_is_the_latest_session_closed_at_least_thirty_minutes_ago(now, j):
    assert evening_j(now) == j


@pytest.mark.parametrize(("summary", "code"), [({"saved": 1}, 0), ({"saved": 0, "failed": "x"}, 1)])
def test_main_prints_one_json_line_and_fails_on_a_failed_summary(monkeypatch, capsys, summary, code):
    # monkeypatch evening.connect to return contextlib.nullcontext(object()), evening.evening_floats to return
    # `summary`, and DATABASE_URL to a dummy value
    assert evening.main() == code
    assert json.loads(capsys.readouterr().out) == summary
```

- [ ] **Step 2: Write the failing integration tests** in `tests/integration/test_spikes_evening.py`

Shared setup: `EVENING = datetime(2026, 12, 3, 22, 30, tzinfo=UTC)` (Thu 5:30 PM EST; J is Thu 2026-12-03); bars
from `hot`, `quiet`, `wed_hot`, `J`, `WED` in `test_spikes_stage` and `infos`, `with_bar` in `test_plus5_stage`;
the universe stored with `repo.upsert_symbols(db, Market.US, infos(bars))`; `fetch_bars` a fake returning the bars
of the symbols asked; `lookup` a fake that records each list it is asked and returns given `FloatPass`es in turn;
`sleep` records its waits. Readings are `FloatReading(float_shares, 5e6, None, None, J)`.

| Test | Given | Then |
|------|-------|------|
| `test_the_evening_reads_the_hot_stocks_floats_and_saves_them` | HOT1, HOT2 hot, QUIET; one pass: HOT1 float 5e5, HOT2 no float | asked `[["HOT1", "HOT2"]]`; summary `{"j_day": "2026-12-03", "universe": 3, "priced": 3, "heat": 2, "asked": 2, "with_float": 1, "without_float": 1, "refused": 0, "not_asked": 0, "retried": False, "saved": 2}`; `spike_floats` has HOT1 5e5 and HOT2 null, both `read_on` J; `spike_watch` and `spike_days` empty; no wait |
| `test_an_early_stop_waits_five_minutes_and_asks_the_unanswered_once_more` | A, B, C hot; pass 1 `FloatPass({"A": ...}, asked=2, stopped="refusals")`; pass 2 `FloatPass({"B": ...}, asked=1, stopped="budget")` | asked `[["A", "B", "C"], ["B", "C"]]` (exactly two passes); waits `[300.0]`; `asked` 2, `refused` 0, `not_asked` 1, `with_float` 2, `retried` True, `saved` 2; no `failed` (2 of 3 answered) |
| `test_fewer_than_half_answered_saves_what_it_got_and_fails` | A, B, C hot; pass 1 answers A then stops on refusals after 3; pass 2 answers nothing, asked 2 | `failed == "only 1 of 3 stocks with heat answered"`; A saved |
| `test_exactly_half_answered_does_not_fail` | A, B hot; one pass answers A, asked 2, not stopped | no `failed`; no retry |
| `test_under_eighty_percent_priced_reads_nothing_and_fails` | 5 symbols, 3 with bars | `failed == "only 3 of 5 stocks priced for 2026-12-03"`; lookup never asked; nothing saved; with 4 of 5 priced it reads |
| `test_a_fresh_answer_without_a_float_keeps_the_saved_float` | HOT hot, saved 4e5 read 2026-11-20; pass answers HOT without a float | stored row still 4e5, `read_on` 2026-11-20; `saved` 0 |
| `test_an_empty_universe_fails_and_reads_nothing` | no symbols stored | `{"j_day": "2026-12-03", "universe": 0, "priced": 0, "failed": "no active US stocks in symbols"}`; fetch never called |
| `test_a_failed_price_fetch_fails_as_nothing_priced` | fetch raises `RuntimeError("blocked")` | `priced` 0, `bars_error == "RuntimeError: blocked"`, `failed` names 0 of N; no exception |
| `test_a_partial_price_fetch_uses_its_bars` | fetch raises `PartialFetch(all bars, "1 of 2 downloads returned no bars")` | priced as if it had returned them; no `bars_error` |
| `test_only_active_us_stocks_are_read` | HOT and OLD hot in US (OLD deactivated by a second `upsert_symbols` without it), HOT.TO hot in TSX | asked `[["HOT"]]`; `universe` 1 |
| `test_a_bar_after_j_is_not_read` | run at `datetime(2026, 12, 3, 20, 0, tzinfo=UTC)` (Thu 3 PM: J is Wed); WEDHOT = `wed_hot` plus a quiet Thursday bar | `j_day` "2026-12-02"; WEDHOT asked (hot on Wednesday) |
| `test_no_heat_asks_nothing_and_succeeds` | only quiet stocks | `heat` 0, `asked` 0, `saved` 0; lookup never called; no `failed` |

- [ ] **Step 3: Run them to see them fail**

Run: `... -m pytest -q tests/unit/test_spikes_evening.py tests/integration/test_spikes_evening.py`
Expected: collection errors, `ModuleNotFoundError: No module named 'advisor.spikes.evening'`.

- [ ] **Step 4: Implement `advisor/spikes/evening.py`**

Order inside `evening_floats`: J; universe (US, active); fetch and cut (`_upto(group_bars(records), j_day)`); the
priced check; `hot_stocks` (no split check: it only removes stocks, and reading a few extra is harmless); pass 1;
the one retry when `stopped` and something is unanswered; merge the two passes'
`found`; read the saved readings (`reading_of` over `repo.saved_floats`), then `repo.save_floats(conn,
float_saves(found, saved))` inside `with conn.transaction():`; then the half-answered check. Module docstring: what
it reads and writes, that it is display only, and the spec's path.

- [ ] **Step 5: Run the tests**

Run: `... -m pytest -q tests/unit/test_spikes_evening.py tests/integration/test_spikes_evening.py
tests/integration/test_spikes_stage.py tests/unit/test_spikes_floats.py` then ruff.
Expected: all pass; ruff clean.

- [ ] **Step 6: Commit** `feat: spike watch: an evening job that reads and saves the next morning's floats`

---

### Task 4: The workflow

**Files:**
- Create: `.github/workflows/spike-floats.yml`
- Test: `pipeline/tests/unit/test_spike_floats_workflow.py`

**Interfaces:**
- Consumes: `python -m advisor.spikes.evening` (Task 3).
- Produces: the scheduled job.

The workflow follows `run.yml`'s shape: `permissions: contents: read`; one job on `ubuntu-latest`, `timeout-minutes:
45`, `working-directory: pipeline`; steps `actions/checkout@v4`, `astral-sh/setup-uv@d0cc045d04ccac9d8b7881df0226f9e82c39688e
# v6.8.0`, `uv sync --locked --no-dev`, then `uv run python -m advisor.spikes.evening` with `DATABASE_URL:
${{ secrets.DATABASE_URL }}`. A header comment says what it does and that GitHub's late starts are fine here.

- [ ] **Step 1: Write the failing test** (read the file as `test_daytrade_workflow.py` does)

```python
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


def test_the_command_and_its_limits():
    assert "timeout-minutes: 45" in WORKFLOW
    assert "uv sync --locked --no-dev" in WORKFLOW
    assert "uv run python -m advisor.spikes.evening" in WORKFLOW
    assert "contents: read" in WORKFLOW
```

- [ ] **Step 2: Run it to see it fail**

Run: `... -m pytest -q tests/unit/test_spike_floats_workflow.py`
Expected: FileNotFoundError for `spike-floats.yml`.

- [ ] **Step 3: Write `.github/workflows/spike-floats.yml`**

- [ ] **Step 4: Run the test, lint the YAML and run the full suite**

Run: `... -m pytest -q tests/unit/test_spike_floats_workflow.py`; `npx --yes yaml-lint
../.github/workflows/spike-floats.yml`; ruff; then the full suite `... -m pytest -q -p no:cacheprovider` (about 40
minutes; one process on the test database).
Expected: all pass (on this PC, `test_benchmark_report` needs `PYTHONUTF8=1`, which the command sets).

- [ ] **Step 5: Commit** `feat: spike watch: run the evening float job on GitHub after each session`
