# Heavy volume, Wide range and Pulled back pills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The +5% Chance ranks 1 to 3 carry "Heavy volume" and "Wide range" pills, and After-hours flags carry
"Pulled back" and "Wide range" pills, when their rules hold; each pill has its own record line.

**Architecture:** A new pipeline module `advisor.plus5.volume` reads Alpaca SIP five-minute and daily bars for the
day's listed rows and computes `pm_dollars`, `vol_ratio` and `pm_range`; `plus5_stage` adds them next to the short
readings, never failing the list. The flags job's existing dollars step computes `pullback` and `ah_range` from the
SIP bars it already reads. Migration 0038 adds the five columns. The web decides the pills and shows pills and
record lines.

**Tech Stack:** Python 3.12 in `pipeline/` (psycopg 3, httpx, pytest, ruff, run with `uv`); Postgres (Supabase);
Next.js 16 / React 19 in `web/` (Vitest, Playwright).

**Spec:** `docs/superpowers/specs/2026-12-19-volume-and-pullback-pills-design.md` (approved under the owner's
standing instruction of 2026-12-19). Read it in full; it is binding. Where this plan is silent, the spec decides.

**Base:** branch `volume-pullback` in the main checkout, from main after the Short surge pill merged (so
`advisor/plus5/short.py`, `SHORT_BUDGET_S`, `isShortSurge`, `shortSurgeRecordOf` and migration 0037 exist). `REPO`
is the repo root; the dispatch prompt gives its absolute path. Never write that path into a repo file.

**Order:** Task 1, then 2 (needs 1), 3 (needs 1's migration), 4 (needs 1's columns), 5 (needs 1's columns).

## Global Constraints

- **Display only.** Nothing places an order or sizes a position. A pill is a rule match, not a recommendation; no
  "buy", "sell", "should", "will" in copy. Tooltip copy is exactly HEAVY_VOLUME_LINE / WIDE_RANGE_LINE /
  PULLED_BACK_LINE / FLAG_WIDE_RANGE_LINE from the spec.
- **The repo is public:** no keys, tokens, machine paths, user names, account or broker names, trades, holdings or
  personal details in code, tests, fixtures, docs, commits or reports. Made-up test symbols start with `Z`.
- **Never** read, print or copy any `.env*` file; never open `web/.local/`; never connect to the production database;
  never push. No test touches the network (Alpaca faked with `httpx.MockTransport` or a fake fetch).
- **Files:** LF line endings. Never run prettier or any formatter.
- **Git:** commit on `volume-pullback` only. Write each message to a file outside the repo and run
  `git commit -F <file>` as its own Bash command. Never `--no-verify`. End every message with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **TDD per task:** failing test first, see it fail, implement, see it pass, commit.
- **Pipeline commands** (Git Bash, from `REPO/pipeline`, one pytest process at a time):
  `PYTHONUTF8=1 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_test uv run pytest -q <files>`
  (local Supabase stack's Postgres; start it with `npm run db:start` from PowerShell in `REPO\web` if down) and
  `uv run ruff check .` (must pass). `...` below stands for that prefix. Never the full suite inside a task.
- **Web commands** from PowerShell in `REPO\web`, never Git Bash: `npx vitest run <files>`,
  `npx playwright test <specs>`, `npm run lint`, `npm run typecheck`. Read `web/AGENTS.md` first.
- **The numbers:** `HEAVY_VOLUME_RATIO = 3.54`, `WIDE_RANGE_MIN = 0.268` (pills on ranks 1-3 of a morning ranked by
  the pre-market move only, the same gating as `isShortSurge`); `FLAG_PULLBACK_MAX = 0.914`,
  `FLAG_WIDE_RANGE_MIN = 0.313`; pre-market bars start >= 4:00 AM ET, end <= min(8:20 AM ET, now - 16 min),
  volume > 0; bar price = vw if vw > 0 else close; daily median over the last 20 SIP daily bars dated <= T, at least
  10; Alpaca `feed=sip`, `adjustment=raw`.
- **Migration** `supabase/migrations/0038_volume_pullback.sql`, exactly:
  `alter table plus5_picks add column if not exists pm_dollars numeric, add column if not exists vol_ratio numeric, add column if not exists pm_range numeric;`
  and `alter table afterhours_flags add column if not exists pullback numeric, add column if not exists ah_range numeric;`.
  Nothing else.
- **Never block a list:** the volume readings share the stage's 60-second budget pattern (`SHORT_BUDGET_S` in
  `plus5/live.py`); any failure leaves the columns null and names it in the summary.

## Review Focus

1. No Alpaca keys, Alpaca down or slow: the +5% list is still stored, the three columns null, `volume_error` (or
   `volume_skipped` without keys) in the summary.
2. A symbol Alpaca does not know, or with fewer than 10 daily bars up to T: `vol_ratio` null; fewer than 2
   pre-market bars: `pm_range` null; no pill from a null.
3. A late re-run (after 8:36 AM): only bars ending by 8:20 count; a run at 8:15 counts only bars ending by 7:59.
4. A flag with no SIP bar complete by `met_at`: `pullback` and `ah_range` null, no pill, not in either side of a record.
5. Old rows (before 0038) have nulls: no pill, no crash, not counted in a record.

---

### Task 1: `advisor.plus5.volume` and the columns

**Files:**
- Create: `pipeline/src/advisor/plus5/volume.py`, `supabase/migrations/0038_volume_pullback.sql`
- Modify: `pipeline/src/advisor/store/repo.py` (`_PLUS5_PICK_COLUMNS` gains `pm_dollars`, `vol_ratio`, `pm_range`)
- Test: `pipeline/tests/unit/test_plus5_volume.py`; extend the plus5 repo round-trip test in
  `pipeline/tests/integration/test_repo.py` (the one that writes `short_ratio`/`short_dev`) to the three new columns.

**Interfaces (produces):**
- `PM_START = time(4, 0)`, `LIST_END = time(8, 20)`, `LOOKBACK = 20`, `MIN_LOOKBACK = 10`,
  `DAILY_SPAN = timedelta(days=45)`; `LAG` imported from `advisor.flags.alpaca`.
- `@dataclass(frozen=True) class Bar: start: datetime; open: float; high: float; low: float; close: float; volume: float; vw: float`
- `bar_price(b: Bar) -> float` — vw if vw > 0 else close.
- `fetch_bars(client: httpx.Client, key_id: str, secret: str, symbols: Sequence[str], timeframe: str, start: datetime, end: datetime) -> dict[str, list[Bar]]`
  — the request shape of `advisor.flags.alpaca.sip_bars` (reuse `BARS_URL`, `BATCH`, `PAGE_LIMIT`, `MAX_PAGES`,
  `_alpaca` from `advisor.extended.overnight`); raises on an error answer.
- `volume_fields(t: date, list_day: date, symbols: Sequence[str], five: Mapping[str, list[Bar]], daily: Mapping[str, list[Bar]], now: datetime) -> dict[str, tuple[float | None, float | None, float | None]]`
  — symbol -> (pm_dollars, vol_ratio, pm_range) per the spec; every asked symbol present; `pm_dollars` 0.0 with no
  bars.
- `readings(t: date, list_day: date, symbols: Sequence[str], now: datetime, client: httpx.Client | None = None) -> tuple[dict[str, tuple[float | None, float | None, float | None]], str | None]`
  — keys from `ALPACA_API_KEY_ID` / `ALPACA_API_SECRET_KEY`; without both `({}, "no Alpaca keys")` and no request;
  one five-minute fetch (list_day 4:00 AM ET to the end) and one daily fetch (list_day - DAILY_SPAN to T 11:59 PM
  ET); never raises: any exception gives `({}, advisor.flags.alpaca.error_line(exc))` (never the request: it carries
  the keys).

- [ ] **Step 1: Write failing tests** in `test_plus5_volume.py`: `test_price_uses_vw_else_close`;
  `test_pm_counts_only_bars_ending_by_the_end` (now 8:15 ET: a bar starting 7:55 counts, 8:00 does not; now 9:30: a bar
  starting 8:15 counts, 8:20 does not; a zero-volume bar never counts); `test_ratio_is_pm_over_median_of_20` (25
  daily bars dated <= T at $1,000 each plus one dated list_day at $1M; pm $4,000 -> 4.0);
  `test_ratio_needs_ten_daily_bars` (9 -> None, pm still set); `test_zero_median_gives_none`;
  `test_range_over_vwap` (two bars: (o 1.0, h 1.2, l 0.9, c 1.1, v 100, vw 1.0) and (1.1, 1.3, 1.0, 1.2, 100, 1.2) ->
  (1.3 - 0.9) / 1.1 within 1e-9); `test_range_guards_a_bad_high` (h 5.0 on a bar with o 1.0, c 1.1 counts as 1.1);
  `test_range_needs_two_bars`; `test_unknown_symbol_gives_zero_and_nones`; `test_readings_without_keys`;
  `test_readings_never_raises` (MockTransport raising `httpx.ConnectError` -> `({}, reason)`, reason without the key);
  `test_fetch_follows_pages_and_batches`.
- [ ] **Step 2: Run them, see them fail.** Run: `... uv run pytest -q tests/unit/test_plus5_volume.py` — Expected:
  FAIL (module missing).
- [ ] **Step 3: Implement** `volume.py`, the migration, and the three repo columns.
- [ ] **Step 4: Run the tests, see them pass**, plus the repo test and `uv run ruff check .`.
- [ ] **Step 5: Commit** `feat(plus5): Alpaca pre-market volume and range readings for the list (0038)`.

### Task 2: `plus5_stage` stores them; the run gets the keys

**Files:**
- Modify: `pipeline/src/advisor/plus5/live.py` (`plus5_stage` gains `volume_client: httpx.Client | None = None` and a
  clock for the readings (the stage's existing clock if it has one, else `now: datetime | None = None` meaning the
  real time); every listed row gets `pm_dollars`, `vol_ratio`, `pm_range` from
  `fields.get(symbol, (None, None, None))`; an error goes in `counts["volume_error"]` (cut to 200 characters like
  `premarket_error`), the no-keys answer in `counts["volume_skipped"]`; bounded like the short readings, and the two
  readings may run in parallel so the total added wait stays at most 60 s), `.github/workflows/run.yml` (the "Run
  pipeline" step's env gains `ALPACA_API_KEY_ID: ${{ secrets.ALPACA_API_KEY_ID }}` and
  `ALPACA_API_SECRET_KEY: ${{ secrets.ALPACA_API_SECRET_KEY }}`).
- Test: `pipeline/tests/integration/test_plus5_stage.py`, `pipeline/tests/unit/test_run_workflow.py`.

**Interfaces:** consumes Task 1's `readings(t, list_day, symbols, now, client)`; `t` is the stage's `d`, `list_day`
the morning the list is for (find how the stage names it). The stage tests already keep FINRA offline with an autouse
fixture; keep Alpaca offline the same way for every existing stage test.

- [ ] **Step 1: Write failing tests:** `test_stage_stores_volume_readings` (MockTransport serving five-minute and
  daily bars; the stored rows carry the expected three values); `test_stage_lists_when_alpaca_fails` (transport error
  -> rows stored, the three null, `volume_error`); `test_stage_without_alpaca_keys` (`volume_skipped`);
  `test_stage_volume_timeout` (a blocked handler and a patched small budget -> rows stored, the three null); in
  `test_run_workflow.py`, both env lines present exactly once.
- [ ] **Step 2: Run, see them fail.** Run: `... uv run pytest -q tests/integration/test_plus5_stage.py tests/unit/test_run_workflow.py`
- [ ] **Step 3: Implement.** Readings before the write transaction, only when there is a listing; the production
  caller passes nothing extra.
- [ ] **Step 4: Run the stage tests, `tests/unit/test_plus5_volume.py`, `tests/unit/test_plus5_short.py`, the
  workflow test and any other test file importing `plus5_stage`, see them pass; ruff clean.**
- [ ] **Step 5: Commit** `feat(plus5): store each listed stock's pre-market volume and range`.

### Task 3: the flags' pullback and range

**Files:**
- Modify: `pipeline/src/advisor/flags/alpaca.py` (`SipBar` gains `low: float` and `vw: float`, with defaults so
  existing constructors still work — e.g. `low` defaulting to the close is not possible in a dataclass, so use
  `float | None = None` and treat None as the close; parsed from Alpaca's `l` and `vw`),
  `pipeline/src/advisor/flags/results.py` (`pullback_by`, `range_by`), `pipeline/src/advisor/flags/store.py`
  (`set_dollars(conn, id, dollars, sip_listed_price, pullback, ah_range)` writes both in the same once-only update),
  `pipeline/src/advisor/flags/job.py` (`fill_dollars` passes both).
- Test: the flags alpaca/results unit tests and the flags job/store integration tests (find them under
  `pipeline/tests/`).

**Interfaces (produces):**
- `pullback_by(bars: Sequence[SipBar], night: Night, met_at: datetime) -> float | None` — `done =
  _complete(bars, night, met_at)`; None when empty; else `done[-1].close / max(_high(b, prev))`, `prev` the close of
  the bar before `b` in `done` (None for the first).
- `range_by(bars: Sequence[SipBar], night: Night, met_at: datetime) -> float | None` — None with fewer than 2 bars in
  `done`; else `(max(_high(b, prev)) - min(low or close)) / vwap`, vwap = sum(volume x price) / sum(volume), price =
  vw if vw (not None and > 0) else close; None when the volume sum is 0.

- [ ] **Step 1: Write failing tests:** pullback of [(h 1.0, c 0.95), (1.20, 1.00), met (1.05, 1.02)] -> 1.02/1.20
  within 1e-9; range of two bars (h 1.2, l 0.9, c 1.1, v 100, vw 1.0) and (h 1.3, l 1.0, c 1.2, v 100, vw 1.2) ->
  0.4/1.1; a bar after `met_at` is ignored by both; a bad print (high 5.0 with its close 1.0 and the close before 1.0)
  counts as 1.0; no complete bar -> both None; one bar -> range None, pullback set; a bar in T's 8 PM-4 AM gap is
  ignored; `sip_bars` parses `l` and `vw`; `fill_dollars` stores both with the dollars and never overwrites a read row.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the flags unit and integration tests, see them pass; ruff clean.**
- [ ] **Step 5: Commit** `feat(flags): store each flag's pullback and after-hours range`.

### Task 4: Heavy volume and Wide range on the +5% Chance page

**Files:**
- Modify: `web/lib/data/chance.ts` (select `pm_dollars, vol_ratio, pm_range`; `ChancePick.pmDollars`, `volRatio`,
  `pmRange` via `num`), `web/lib/chance.ts`, `web/components/chance/ChanceList.tsx`, `web/app/(app)/chance/page.tsx`
  (and `web/components/chance/ChanceRecord.tsx` if the record lines live there), test fixtures that build
  `ChancePick` objects (the three fields as null).
- Test: `web/lib/chance.test.ts`, `web/lib/data/chance.test.ts` if it pins the select string, the ChanceList /
  ChanceRecord component tests if present, `web/e2e/chance.spec.ts`.

**Interfaces (produces):** `HEAVY_VOLUME_RATIO = 3.54`, `WIDE_RANGE_MIN = 0.268`,
`isHeavyVolume(p: ChancePick, morning: ChancePick[]): boolean`, `isWideRange(p: ChancePick, morning: ChancePick[]): boolean`
(both with the same gating as `isShortSurge`), `heavyVolumeRecordOf(picks)` and `wideRangeRecordOf(picks)` returning
the same tally shape as `shortSurgeRecordOf` (share one counting helper with it instead of copying it; Short surge's
behaviour and tests stay unchanged), `HEAVY_VOLUME_LINE`, `WIDE_RANGE_LINE` (the spec's exact copy).

- [ ] **Step 1: Write failing tests:** for each rule: rank 2 at the threshold on a pre-market-ranked morning -> true;
  just under -> false; rank 4 -> false; null -> false; a morning not ranked by the pre-market move -> false; each
  record counts a settled +6% pick in `reached5` only and a +12% one in both, skips open picks and duplicates; the
  pills show in the listed order view only, beside Short surge when several hold; the record lines show; e2e: a
  seeded rank-1 pick with ratio 5 and range 0.4 shows both pills, a rank-5 pick with the same values shows neither.
- [ ] **Step 2: Run, see them fail.** Run: `npx vitest run lib/chance.test.ts lib/data/chance.test.ts components/chance`
  and `npx playwright test e2e/chance.spec.ts`
- [ ] **Step 3: Implement** (pill colours cold and low-colour, distinguishable from Best, Strong, Short surge and
  each other).
- [ ] **Step 4: Run, see them pass; `npm run typecheck`, `npm run lint`.**
- [ ] **Step 5: Commit** `feat(chance): Heavy volume and Wide range pills and record lines`.

### Task 5: Pulled back and Wide range on the After-hours flags

**Files:**
- Modify: `web/lib/data/afterhours-flags.ts` (`pullback, ah_range` in `ROW_COLUMNS` and `RESULT_COLUMNS`;
  `FlagRow.pullback`, `ahRange` via `num`), `web/lib/afterhours-flags.ts`, `web/components/extended/FlagsList.tsx`,
  and the component that shows the flags' record (`FlagsCard.tsx` or where `FLAGS_RECORD_LINE` is used); fixtures
  that build `FlagRow` (both null).
- Test: `web/lib/afterhours-flags.test.ts`, `web/lib/data/afterhours-flags.test.ts`, `FlagsCard.test.tsx`,
  `web/e2e/afterhours-flags.spec.ts` (seed through `web/e2e/db.ts`'s existing flag helpers).

**Interfaces (produces):** `FLAG_PULLBACK_MAX = 0.914`, `FLAG_WIDE_RANGE_MIN = 0.313`,
`isPulledBack(r: Pick<FlagRow, 'pullback'>): boolean` (`pullback !== null && pullback <= 0.914`),
`isFlagWideRange(r: Pick<FlagRow, 'ahRange'>): boolean` (`ahRange !== null && ahRange >= 0.313`),
`flagPillRecordOf(rows: FlagResult[], has: (r) => boolean | null): { with: number; withUp20: number; others: number; othersUp20: number }`
(settled rows only; `has` returns null when the row has no reading, and those rows are skipped; up 20 =
`highChange >= FLAG_UP20`), `PULLED_BACK_LINE`, `FLAG_WIDE_RANGE_LINE` (the spec's exact copy). Each record line reads
like the existing flags record lines, e.g. "Pulled back: X of N reached +20%; others: Y of M".

- [ ] **Step 1: Write failing tests:** pullback 0.914 -> true, 0.9141 -> false, null -> false; range 0.313 -> true,
  0.3129 -> false, null -> false; the records skip open, void, no-price and null-reading rows; the pills show on a thin
  flag too; e2e: a seeded flag at pullback 0.85 and range 0.4 shows both pills, one at 0.95 and 0.2 shows neither, and
  both record lines show.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, see them pass; `npm run typecheck`, `npm run lint`; then the full web unit suite `npx vitest run`
  and the pipeline gate `... uv run pytest -q tests/unit/test_plus5_volume.py tests/integration/test_plus5_stage.py`
  once more.**
- [ ] **Step 5: Commit** `feat(flags): Pulled back and Wide range pills and record lines`.
