# Short surge pill Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The +5% Chance list's ranks 1 to 3 carry a "Short surge" pill when the stock's FINRA short-sale share of
volume on the session before the list day is 12.3 points or more above its own 20-session average, with its own
record line.

**Architecture:** A new pipeline module `advisor.plus5.short` fetches FINRA's daily consolidated short-volume files
(the session before the list day and the 20 before it) and computes `short_ratio` / `short_dev` for the day's 30 rows;
`plus5_stage` adds them before its one write, never failing the list. Migration 0037 adds the two columns. The web
reads them, decides the pill in `lib/chance.ts`, and shows the pill and a record line on the +5% Chance page.

**Tech Stack:** Python 3.12 in `pipeline/` (psycopg 3, httpx, pytest, ruff, run with `uv`); Postgres (Supabase);
Next.js 16 / React 19 in `web/` (Vitest, Playwright).

**Spec:** `docs/superpowers/specs/2026-12-19-short-surge-pill-design.md` (approved under the owner's standing
instruction of 2026-12-19). Read it in full; it is binding. Where this plan is silent, the spec decides.

**Base:** branch `short-surge` in the main checkout (from main b3cdb67 + the spec and this plan). `REPO` is the repo
root; the dispatch prompt gives its absolute path. Never write that path into a repo file.

**Order:** Task 1, then 2 (needs 1), then 3 (needs 1's column names), then 4 (needs 3).

## Global Constraints

- **Display only.** Nothing places an order or sizes a position. The pill is a rule match, not a recommendation; no
  "buy", "sell", "should", "will" in copy. The tooltip copy is exactly SHORT_SURGE_LINE from the spec.
- **The repo is public:** no keys, tokens, machine paths, user names, account or broker names, trades, holdings or
  personal details in code, tests, fixtures, docs, commits or reports. Made-up test symbols start with `Z`.
- **Never** read, print or copy any `.env*` file; never open `web/.local/`; never connect to the production database;
  never push. No test touches the network (FINRA faked with `httpx.MockTransport`).
- **Files:** LF line endings. Never run prettier or any formatter.
- **Git:** commit on `short-surge` only. Write each message to a file outside the repo and run `git commit -F <file>`
  as its own Bash command. Never `--no-verify`. End every message with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **TDD per task:** failing test first, see it fail, implement, see it pass, commit.
- **Pipeline commands** (Git Bash, from `REPO/pipeline`, one pytest process at a time):
  `PYTHONUTF8=1 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_test uv run pytest -q <files>`
  (local Supabase stack's Postgres; start it with `npm run db:start` from PowerShell in `REPO\web` if down) and
  `uv run ruff check .` (must pass). `...` below stands for that prefix. Never the full suite inside a task.
- **Web commands** from PowerShell in `REPO\web`, never Git Bash: `npx vitest run <files>`,
  `npx playwright test <specs>`, `npm run lint`, `npm run typecheck`. Read `web/AGENTS.md` first.
- **The numbers:** FINRA URL `https://cdn.finra.org/equity/regsho/daily/CNMSshvolYYYYMMDD.txt`; svr = ShortVolume /
  TotalVolume, no value under 10,000 total shares; look-back 20 US sessions before T, at least 10 with a value;
  `SHORT_SURGE_DEV = 0.123` (pill when short_dev >= 0.123); `SHORT_SURGE_TOP = 3`; pill only on a morning ranked by the
  pre-market move.
- **Migration** `supabase/migrations/0037_plus5_short.sql`: `alter table plus5_picks add column if not exists
  short_ratio numeric, add column if not exists short_dev numeric;`. Nothing else.

## Review Focus

1. FINRA down, slow or returning HTML/garbage: the list is still stored, both columns null, `short_error` in the summary.
2. T's file not out yet (or a holiday in the look-back): that day counts as no value, not an error for the others.
3. A symbol absent from a file, or TotalVolume under 10,000: no value; fewer than 10 look-back values: short_dev null.
4. A morning in model order (pre-market readings failed): no Short surge pill even with short_dev >= 0.123.
5. Old rows (before 0037) have null short_dev: no pill, no crash, not counted in the record.

---

### Task 1: `advisor.plus5.short` and the columns

**Files:**
- Create: `pipeline/src/advisor/plus5/short.py`, `supabase/migrations/0037_plus5_short.sql`
- Modify: `pipeline/src/advisor/store/repo.py` (`_PLUS5_PICK_COLUMNS` gains `short_ratio`, `short_dev`)
- Test: `pipeline/tests/unit/test_plus5_short.py`; extend the schema test that lists `plus5_picks` columns if one does
  (find it under `pipeline/tests/integration/`).

**Interfaces (produces):**
- `URL = "https://cdn.finra.org/equity/regsho/daily/CNMSshvol{:%Y%m%d}.txt"`, `MIN_TOTAL = 10_000`, `LOOKBACK = 20`,
  `MIN_LOOKBACK = 10`.
- `parse_file(text: str, symbols: set[str]) -> dict[str, tuple[float, float]]` — symbol -> (short, total); skips the
  header, bad lines and other symbols.
- `fetch_short_volume(days: Sequence[date], symbols: set[str], client: httpx.Client) -> tuple[dict[date, dict[str, tuple[float, float]]], list[str]]`
  — per day the parsed file (a 403/404 or a body that is not the pipe format: the day is left out); the list holds one
  short note per day that failed for any other reason after retries.
- `short_fields(t: date, symbols: set[str], data: Mapping[date, Mapping[str, tuple[float, float]]], lookback_days: Sequence[date]) -> dict[str, tuple[float | None, float | None]]`
  — symbol -> (short_ratio, short_dev) per the spec.
- `readings(t: date, symbols: set[str], client: httpx.Client | None = None) -> tuple[dict[str, tuple[float | None, float | None]], str | None]`
  — the 20 look-back sessions from `advisor.schedule.previous_sessions`, one fetch, `short_fields`; never raises: any
  exception gives `({}, "<reason>")`.

- [ ] **Step 1: Write failing tests** in `test_plus5_short.py`: `test_parse_file_keeps_only_asked_symbols`
  (header + `ZAAA|300|0|1000|B,Q,N` + a bad line -> `{"ZAAA": (300.0, 1000.0)}`); `test_ratio_needs_10000_shares`
  (total 9,999 -> (None, None)); `test_dev_is_ratio_minus_lookback_mean` (T svr 0.5, 20 look-back days at 0.3 -> dev
  0.2 within 1e-9); `test_dev_needs_ten_lookback_values` (9 values -> ratio set, dev None); `test_missing_t_file_gives_none`;
  `test_fetch_leaves_out_404_and_html_days` and `test_readings_never_raises` (MockTransport raising
  `httpx.ConnectError` -> `({}, reason)`).
- [ ] **Step 2: Run them, see them fail.** Run: `... uv run pytest -q tests/unit/test_plus5_short.py` — Expected: FAIL
  (module missing).
- [ ] **Step 3: Implement** `short.py` (httpx, timeout about 15 s per file, 2 retries on 429/5xx/transport errors, up
  to 4 files at a time, a plain non-personal User-Agent such as `stock-advisor-pipeline`), the migration, and the two
  repo columns.
- [ ] **Step 4: Run the tests, see them pass**, plus `uv run ruff check .` and the schema test if extended.
- [ ] **Step 5: Commit** `feat(plus5): FINRA short-volume readings for the list (0037)`.

### Task 2: `plus5_stage` stores the readings

**Files:**
- Modify: `pipeline/src/advisor/plus5/live.py` (`plus5_stage` gains `short_client: httpx.Client | None = None`, passed
  through to `readings`; after `_ordered`, every listed row gets `short_ratio` and `short_dev`; a returned error goes
  in `counts["short_error"]` and the rows get None for both).
- Test: `pipeline/tests/integration/test_plus5_stage.py`.

**Interfaces:** consumes Task 1's `readings(t, symbols, client)`; `t` is the stage's `d`.

- [ ] **Step 1: Write failing tests:** `test_stage_stores_short_readings` (a MockTransport client serving files for
  `d` and its 20 sessions; the stored rows carry the expected `short_ratio`/`short_dev`);
  `test_stage_lists_when_finra_fails` (transport error -> rows stored, both columns null, `short_error` in the summary).
- [ ] **Step 2: Run, see them fail.** Run: `... uv run pytest -q tests/integration/test_plus5_stage.py`
- [ ] **Step 3: Implement.** The readings are fetched before the write transaction, only when there is a listing.
  The production caller (find where `plus5_stage` is called in the run) passes nothing extra: `readings` opens its own
  client when `client` is None.
- [ ] **Step 4: Run the stage tests and `tests/unit/test_plus5_short.py`, see them pass; ruff clean.**
- [ ] **Step 5: Commit** `feat(plus5): store each listed stock's short-volume reading`.

### Task 3: the web reads it and decides the pill

**Files:**
- Modify: `web/lib/data/chance.ts` (select `short_ratio, short_dev`; `ChancePick.shortRatio`, `shortDev` via `num`),
  `web/lib/chance.ts`, and any test fixtures that build `ChancePick` objects (add the two fields as null).
- Test: `web/lib/chance.test.ts`, `web/lib/data/chance.test.ts` if it pins the select string.

**Interfaces (produces):** `SHORT_SURGE_DEV = 0.123`, `SHORT_SURGE_TOP = 3`,
`isShortSurge(p: ChancePick, morning: ChancePick[]): boolean`,
`type ShortSurgeTally = { settled: number; reached5: number; reached10: number }`,
`shortSurgeRecordOf(picks: ChancePick[]): ShortSurgeTally` (each morning's picks grouped by day, each pick once by id,
settled ones only, high from `dayHighPct` >= 5 / >= 10), `SHORT_SURGE_LINE` (the spec's exact copy).

- [ ] **Step 1: Write failing tests:** rank 3 with dev 0.123 on a pre-market-ranked morning -> true; rank 4 -> false;
  dev 0.1229 -> false; dev null -> false; a morning not ranked by the pre-market move -> false; the record counts a
  settled pick that reached +6% in `reached5` only and a +12% one in both, skips open picks and duplicates.
- [ ] **Step 2: Run, see them fail.** Run: `npx vitest run lib/chance.test.ts lib/data/chance.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, see them pass; `npm run typecheck`, `npm run lint`.**
- [ ] **Step 5: Commit** `feat(chance): Short surge rule and record`.

### Task 4: the pill and the record line on the page

**Files:**
- Modify: `web/components/chance/ChanceList.tsx` (pill on ranks 1 to 3 in the listed order when `isShortSurge`, beside
  any Best/Strong pill; tooltip `SHORT_SURGE_LINE`), `web/app/(app)/chance/page.tsx` (record line from
  `shortSurgeRecordOf(settled)` next to the Best and Strong record lines, in their style: "Short surge: N settled,
  X reached +5%, Y reached +10%" or the existing lines' wording pattern), styles in the page's existing CSS module or
  stylesheet (cold, low-colour; distinguishable from Strong).
- Test: the component test next to `ChanceList.tsx` if there is one, and `web/e2e/chance.spec.ts` (seed or stub data
  with a rank-2 pick at dev 0.2 on a pre-market-ranked morning: the pill shows; a rank-5 pick at dev 0.2: no pill; the
  record line shows).

- [ ] **Step 1: Write failing tests** (component/e2e as above).
- [ ] **Step 2: Run, see them fail.** Run: `npx vitest run components/chance` and `npx playwright test e2e/chance.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, see them pass; `npm run typecheck`, `npm run lint`; then the full web unit suite `npx vitest run`
  and the pipeline gate `... uv run pytest -q tests/unit/test_plus5_short.py tests/integration/test_plus5_stage.py`
  once more.**
- [ ] **Step 5: Commit** `feat(chance): Short surge pill and record line`.
