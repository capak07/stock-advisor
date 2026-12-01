# Pre-market price in the morning lists Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** +5% Chance lists the model's top 30 re-ranked by the pre-market move (top 10 shown, all 30 recorded); Runners shows each signal's pre-market move and marks "Fading before the open".

**Architecture:** A pre-market fetcher (`advisor/premarket.py`, Yahoo spark with pre/post) built once in `run.py` and passed to `runners_stage` and `plus5_stage`, like `splits`. Migration 0023 adds the columns. The web pages read them.

**Tech Stack:** Python 3.12, psycopg, PostgreSQL/Supabase; Next.js, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-premarket-design.md`

## Global Constraints

- Both stages stay display-only: nothing in this change may fail or degrade the run (errors go to `plus5_error` / `runners_error` / summary keys, as today).
- The fetcher never raises into a stage. Each symbol ends as `priced` (price, time, move), `no_trades` (Yahoo answered, no pre-market bar), or `failed` (batch error or symbol missing from the answer).
- Pre-market price: the close of the last 5-minute bar that starts before 9:30 ET and is complete (start + 5 min <= now). Move = price / previous close - 1, the previous close from the same Yahoo answer's meta (`previousClose`, else `chartPreviousClose`). Stored as a fraction (0.123 is +12.3%).
- Yahoo only through `YahooClient` (its hosts, retries and pause); spark `range=1d&interval=5m&includePrePost=true`, `SPARK_MAX` symbols a request.
- +5% pool: `CHECKED = 40` (split check), `POOL = 30` (the first 30 by chance after dropping split stocks), `model_rank` 1-30 within the pool. Order: move highest first, `no_trades` and `failed` count as 0, ties by `model_rank`. Fallback when fewer than 80% of the pool are `priced` or `no_trades`, or when no fetcher is given: `rank = model_rank`; with a fetcher, the summary names `premarket_error`.
- Runners: fading = `priced` and move < 0. Fields written once: when the signal is stored on a US session morning, else on its entry morning (amended after the final review); never overwritten.
- Web copy (exact):
  - CHANCE_LINE: `The model's top 30 by chance, ranked by how far each traded above or below yesterday's close before the open (about 8:25 ET). Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered.`
  - STUDY_LINE: `Ranked by the pre-market move, in a 58-morning test (Sep 9 – Nov 30, 2026) the top 5 reached +5% on 75% of picks (the model's order: 69%); average after costs −1.28% a pick (−2.65%).`
  - testLine starts `The model's order, in testing since {year} on stocks still listed today: the top 3 reached +5% on`.
  - FALLBACK_LINE: `Ranked by the model: pre-market prices did not load this morning.`
  - Pick and signal lines: `Pre-market +12.3% at 8:25 AM` (sign, one decimal, the app's ET clock), `No pre-market trades`, `Pre-market price unavailable`, `Model #4 of 30`.
  - Runners chip and record rows: `Fading before the open`, `Not fading`.
- Commits on branch `premarket-rank`; never `--no-verify`; `git commit` as its own command; the owner pushes or says when.
- Run web Vitest from PowerShell (`npx vitest run`), never from Bash.

## Review Focus

1. One spark batch of the two fails at 8:25: 20 symbols are `failed`. Expected: if the answered share is still >= 80%, the list ranks them as 0 and marks them failed; if not, it falls back to the model's order. Never a mix that reads as "no trades".
2. A split stock in the top 30 by chance: it is dropped and the pool backfills to 30, all checked (CHECKED 40).
3. A second pre-open run the same morning: the stored list (30 rows) never changes; settling still runs.
4. A Runners signal whose fetch failed shows "Pre-market price unavailable", is not fading, and stays out of both record rows.
5. Old +5% rows (before 0023: no `model_rank`, no status) still show and count "as listed"; they never enter the comparison.

---

### Task 1: the pre-market fetcher

**Files:** Create `pipeline/src/advisor/premarket.py`, `pipeline/tests/unit/test_premarket.py`; modify `pipeline/src/advisor/daytrade/bars.py` (a public `YahooClient` method returning one spark batch's raw text for a query string).

**Interfaces (produces):**
- `Quote` (frozen dataclass): `status: Literal["priced", "no_trades", "failed"]`, `price: float | None`, `prev_close: float | None`, `at: datetime | None`; property `move -> float | None` (None unless priced with prev_close > 0).
- `Premarket = Callable[[Sequence[str]], dict[str, Quote]]` — keys are the app's symbols as given (BRK.B, not BRK-B); every given symbol has a key.
- `yahoo_premarket(client: YahooClient, now: Callable[[], datetime]) -> Premarket`.

- [ ] Tests (fake client, JSON fixtures): last complete pre-market bar priced (an incomplete bar at the fetch time skipped; regular-session bars ignored); answer without pre-market bars -> `no_trades`; symbol missing from the answer -> `failed`; a batch raising `YahooError` -> its symbols `failed`, the other batch fine; 45 symbols -> 3 requests; move from `previousClose`, falling back to `chartPreviousClose`; `BRK.B` asked as `BRK-B` and keyed `BRK.B`; an unexpected exception inside -> all `failed`, nothing raised.
- [ ] Implement; `ruff check`; commit `feat(premarket): a Yahoo pre-market fetcher for the morning stages`.

### Task 2: migration 0023 and the repo columns

**Files:** Create `supabase/migrations/0023_premarket.sql`; modify `pipeline/src/advisor/store/repo.py` (`_PLUS5_PICK_COLUMNS`, `_RUNNER_SIGNAL_COLUMNS`); tests in `pipeline/tests/integration/test_schema.py`, `test_repo.py`.

- Migration: `plus5_picks.rank` check 1-30 (replace `plus5_picks_rank_check`); add `model_rank int check (model_rank between 1 and 30)`, `premarket_status text check (premarket_status in ('priced','no_trades','failed'))`, `premarket_price numeric`, `premarket_move numeric`, `premarket_at timestamptz`; unique index on `(day, model_rank) where model_rank is not null`. `runner_signals`: the same four `premarket_*` columns with the same status check. Comment why (owner 2026-12-01, the 58-morning study). RLS/grants already cover new columns.
- [ ] Tests: rank 30 accepted and 31 rejected; a bad status rejected; two rows with the same day and model_rank rejected; old-style rows (no new columns) still insert; `insert_plus5_picks` and `insert_runner_signal` round-trip the new columns.
- [ ] Implement; run `test_schema.py`, `test_repo.py`; commit `feat(db): 0023 pre-market columns for +5% picks and runner signals`.

### Task 3: +5% Chance ranks its pool by the pre-market move

**Files:** modify `pipeline/src/advisor/plus5/live.py`; tests in `pipeline/tests/integration/test_plus5_stage.py`.

**Interfaces:** `plus5_stage(conn, bars, universe, now_utc, *, scorer=None, high_scorer=None, splits=None, premarket: Premarket | None = None)`; constants `CHECKED = 40`, `POOL = 30`, `MIN_ANSWERED = 0.80`. Summary adds `premarket: {"priced": n, "no_trades": n, "failed": n}` and, on a fallback with a fetcher, `premarket_error`.

- [ ] Tests: 30 rows stored, `rank` by move (no_trades/failed as 0, ties by model_rank), `model_rank` by chance, fields stored; a split stock among the top 40 dropped and the pool backfilled; 21 of 30 answered -> fallback (`rank = model_rank`, statuses stored, `premarket_error`); no fetcher -> model order, fields null, no error; a fetcher that raises -> fallback, run summary not failed; second run the same morning stores nothing new; settling of a 30-row day.
- [ ] Implement; run the plus5 tests; commit `feat(plus5): rank the top 30 by the pre-market move, keep all 30`.

### Task 4: Runners stores each new signal's pre-market move

**Files:** modify `pipeline/src/advisor/runners/live.py`; tests in `pipeline/tests/integration/test_runners_stage.py`.

**Interfaces:** `runners_stage(conn, bars, universe, now_utc, *, sec=None, splits=None, clock=time.monotonic, premarket: Premarket | None = None)`.

- [ ] Tests: new signals get status/price/move/at (priced below the close, priced above, no_trades, failed); no fetcher -> null fields; a raising fetcher -> all failed, signals still stored; existing unsettled signals untouched.
- [ ] Implement; run the runners tests; commit `feat(runners): store each new signal's pre-market move`.

### Task 5: run.py builds the fetcher and passes it to both stages

**Files:** modify `pipeline/src/advisor/run.py` (`Deps.premarket: Premarket | None = None`; the real run builds `yahoo_premarket(YahooClient(), <utc now>)`); tests in `pipeline/tests/integration/test_run.py`.

- [ ] Tests: a fake fetcher in `Deps` reaches both stages (fields stored on a new signal and on the +5% rows); without one, both stages run as before.
- [ ] Implement; run `test_run.py` and the unit suite; commit `feat(run): one pre-market fetcher for Runners and +5% Chance`.

### Task 6: web, +5% Chance

**Files:** modify `web/lib/chance.ts`, `web/lib/data/chance.ts` (select the new columns; `LIST_ROWS = LIST_DAYS * 30`), `web/components/chance/ChanceList.tsx`, `ChanceRecord.tsx`, `web/app/(app)/chance/page.tsx`; tests `web/lib/chance.test.ts`, the component tests, `web/e2e/chance.spec.ts`, `web/e2e/db.ts` (seed the new columns).

**Interfaces:** `ChancePick` gains `modelRank`, `premarketStatus`, `premarketPrice`, `premarketMove`, `premarketAt`. Helpers: `premarketLine(p)`, `modelRankLine(p)` ("Model #4 of 30"; null when no model rank), `rankedByPremarket(picks of one day) -> boolean` (>= 80% priced or no_trades), `comparisonOf(picks, top: 3 | 5) -> { mornings: number; listed: ChanceTally; model: ChanceTally }` over mornings ranked by pre-market (listed: `rank <= top`, model: `modelRank <= top`, settled hit/miss only).

- [ ] Vitest: each line's exact copy; fallback detection; old rows (null model rank) never in the comparison; the comparison counts the same mornings for both orders.
- [ ] e2e: a seeded 30-row morning shows 10 rows in rank order with both lines; a fallback morning shows FALLBACK_LINE; the record shows the comparison.
- [ ] Implement; Vitest (PowerShell), tsc, lint, the chance e2e on a production build; commit `feat(web): +5% Chance ranked by the pre-market move, with the comparison record`.

### Task 7: web, Runners

**Files:** modify `web/lib/runners.ts`, `web/lib/data/runners.ts`, `web/components/runners/RunnerCard.tsx`, `OpenRunnerCard.tsx`, `FinishedRunners.tsx`, `RunnersRecord.tsx`, `web/app/(app)/runners/page.tsx`; tests: the component tests, `web/lib/runners.test.ts`, `web/e2e/runners.spec.ts`, `web/e2e/db.ts`.

**Interfaces:** `Runner` gains `premarketStatus`, `premarketPrice`, `premarketMove`, `premarketAt`; `isFading(r)`; `premarketLine(r)` (same copy as +5%).

- [ ] Vitest: line and chip on waiting and open cards; a mark in the finished list; today's waiting signals sorted fading last (stable otherwise); record rows "Fading before the open" / "Not fading" from priced signals of the live version in the same windows; failed and no_trades in neither.
- [ ] e2e: seeded signals show the chip and order; the record rows.
- [ ] Implement; Vitest, tsc, lint, the runners e2e; commit `feat(web): Runners shows the pre-market move and marks fading signals`.
