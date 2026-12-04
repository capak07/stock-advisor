# Spike Watch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every US session morning, list the cheap US stocks whose tradable shares just shrank (a recent reverse split
or a float under 1 million shares) and that showed heat on the previous session, settle each list the next morning, and
show the list, its honest record and the earlier lists on a new "Spike watch" page.

**Architecture:** A new pipeline package `advisor.spikes`: `rule.py` (the fixed rules on a `Series`), `floats.py`
(Yahoo float readings with a saved fallback) and `live.py` (the pre-open stage: list, settle, whole-market count), run
after the weekly top 5 stage in `run.py`. Own tables (migration 0025). The web adds `lib/spikes.ts` (types, copy, pure
functions), `lib/spikes-now.ts` (live prices on demand), `lib/data/spikes.ts` (the loader), the page
`app/(app)/spikes/` and `components/spikes/`.

**Tech Stack:** Python 3.12, numpy, yfinance (already a dependency), psycopg 3; Postgres/Supabase migrations; Next.js
(see `web/AGENTS.md`), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-04-spike-watch-design.md` (approved by the owner 2026-12-04). Research and
the PC trial (git-ignored, local only): `pipeline/.cache/diag/precursor_study.py`, `float_cross.py`,
`squeeze_watch.py` and its `squeeze_watch/` folder.

## Global Constraints

- Display only: nothing places an order, sizes a position or sends an alert or notification. No change to Day trade,
  Runners, +5% Chance, the weekly top 5, Picks or Invest. US stocks only.
- The stage never fails or degrades the pre-open run: try/except in `run.py`, the error named in the summary cut to 200
  characters (as `weekly5_error`).
- J = the last US session before the run's New York date (`previous_sessions(today - timedelta(days=1), 1)[0]`); the
  list's `day` is the run's date. Listing reads only bars dated J or earlier.
- Universe: `universes[Market.US]`, a bar on J, `Series.raw_close[j]` from `PRICE_MIN = 0.20` to `PRICE_MAX = 20.0`
  inclusive, J's bar index `j >= MIN_INDEX = 25` (25 earlier bars, as the research), and `split_days(s)[j]` false.
- Heat on J, any of:
  - `up20`: close / previous close − 1 ≥ `UP_DAY = 0.20`;
  - `prior100`: some bar in the `PRIOR_SESSIONS = 20` bars through J (j−19..j) with high ≥ `PRIOR_X = 2.0` × the
    previous close, not marked by `split_days`, and not a split event's bar or the 2 bars after it;
  - `run5`: close / close `RUN_SESSIONS = 5` bars earlier − 1 ≥ `RUN_UP = 1.0`;
  - `volx10`: volume ≥ `VOL_X = 10.0` × the mean volume of the up to `VOL_SESSIONS = 50` bars before J, needing at
    least `VOL_MIN_SESSIONS = 20` of them.
- List A: heat and a reverse split (ratio < 1, as Yahoo's events give it: 0.04 is 1-for-25) whose day maps to a bar
  0 to `RS_SESSIONS = 30` bars before J (its day on or before J). List F: heat and a float under
  `FLOAT_MAX = 1_000_000` shares from a `yahoo` or `saved` reading. A stock with a split event dated after J is
  dropped (counted as `dropped_split`).
- Float: Yahoo's `floatShares` only (`sharesOutstanding` stored, never a stand-in). Saved readings count when
  `read_on >= today - SAVED_DAYS` (`SAVED_DAYS = 30`) and the stock's latest split event (any ratio) is before
  `read_on`. Stop asking Yahoo after `REFUSALS = 10` refusals in a row (a refusal: an exception, or no `floatShares`
  and no `sharesOutstanding`). Sources: `yahoo`, `saved`, `none` (answered without a float), `unknown`. Coverage =
  (yahoo + saved) / stocks with heat; under `PARTIAL_BELOW = 0.80` the day is `float_partial`.
- Settling (D = the row's day, J = its `j_day`, ratios from this run's bars for both, so a later split adjusts both
  alike): `doubled` = D's high ≥ `DOUBLE_X = 2.0` × J's close and D's close × volume ≥ `MIN_D_DOLLAR = 250_000.0`;
  `up50` = the same with `UP50_X = 1.5`; `high_change`, `close_change` against J's close. A split event dated J−1's
  bar, J or D, or `split_days` marking D, makes the row `void`. No bar on D: `no_price` once the stock has a later
  bar or the 5th session after D (`GIVE_UP = 5`) is on or before the run's J; else it stays `open`.
- 80% priced guard on the whole US universe (`MIN_PRICED = 0.80`, as +5% Chance). A list once stored is never
  replaced or topped up. Rows and days older than 730 days are pruned (`KEPT = timedelta(days=730)`).
- No secrets in code or chat; DATABASE_URL only from the environment. No trade, holding or account data in tests,
  fixtures, commits or outside requests.
- Work on branch `spike-watch`. Never push or merge. `git commit` as its own command, never `--no-verify`. Commit
  messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Python: `pipeline/.venv/Scripts/python.exe` (not `uv run`). Database tests need
  `TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:54329/advisor_test` (Docker container `advisor-pg`);
  run one pytest process at a time (they share that database). `ruff check src tests` clean.
- Web: read `web/AGENTS.md` and the relevant guide in `web/node_modules/next/dist/docs/` before writing Next code.
  Run Vitest from PowerShell (`cd web; npx vitest run <file>`), never from Bash.
- Exact page copy:
  - Title `Spike watch`; menu label `Spike watch`; label above the title `Under $20 · listed before the open`.
  - `SPIKES_LINE`: `Cheap US stocks whose tradable shares just shrank (a recent reverse split, or a float under 1 million shares) and that showed heat yesterday. About 1 in 30 doubles the next day, and the typical one falls. A watch list, not picks: nothing is ordered.`
  - `RESEARCH_LINE`: `In the research, about 2 to 3 in 100 of these doubled the next day, and the typical one fell about 3%.`
  - `ORDER_NOTE`: `Order: stocks on both lists first, then the smallest float. Not a ranking: no order within the list has been tested.`
  - `PARTIAL_LINE`: `Too few floats this morning: List F is partial and left out of its record.`
  - `EMPTY_DAY_LINE`: `No stock matched either list this morning.`
  - `EMPTY_LINE`: `The first list appears before the next US open.`
  - Coverage: `Float known for {known} of {heat} stocks with heat (Yahoo {yahoo}, saved {saved}).`
  - Misses: `Across all cheap stocks, {n} doubled on {m} mornings; {k} were on a list the night before.`
  - Notices: `This morning's spike check failed: {error}` / `This morning's list was skipped: {skipped}` /
    `This morning's list isn't stored yet. The newest list is from {day}.` (`{day}` as `chanceNotice` formats it).
  - `NOTES`: `Float is Yahoo's figure and can lag a split. When Yahoo refuses, a saved reading up to 30 days old stands in; each row says where its float came from.` / `New listings join after 25 sessions of history.` / `Prices are daily bars adjusted for splits; results are settled the next morning.` / `The research had no delisted stocks, which flatters it.` / `The Day trade scan skips stocks under $1 and thinly traded ones, so it rarely covers these; this page does not use it.`
  - List marks: `Both lists`, `List A`, `List F`.

## Review Focus

1. **Every float refused on the first cloud morning** (no saved readings yet): List A still lists, List F is empty,
   the day is `float_partial`, and the page says `PARTIAL_LINE`, not "nothing matched". Tests in Task 4
   (`test_every_float_refused_marks_the_day_partial_and_list_a_still_lists`) and Task 6 (`coverageLine`).
2. **A reverse split taking effect today** (dated after J): the stock is dropped, never listed with a J close the data
   source may already have adjusted. Test in Task 4 (`test_a_split_dated_after_j_drops_the_stock`).
3. **A listed stock halted all day on D:** it stays `open`, then `no_price` after 5 sessions, and never counts as a
   miss. Tests in Task 5 (`test_a_halted_stock_waits_then_is_no_price`) and Task 6 (`tallyOf` ignores no_price and
   void).
4. **The split check failing at listing time:** nothing listed, `skipped: "split check failed: …"`, and a later run
   that morning lists. Test in Task 4 (`test_a_failed_split_check_lists_nothing_and_a_later_run_lists`).
5. **A morning where nothing matches:** a day row with `listed = 0` is stored (so the morning counts in the record),
   and the page says `EMPTY_DAY_LINE`. Tests in Task 4 (`test_a_morning_with_no_match_stores_an_empty_day`) and
   Task 7 (e2e).

---

### Task 1: Migration 0025 and the repo functions

**Files:**
- Create: `supabase/migrations/0025_spike_watch.sql`
- Modify: `pipeline/src/advisor/store/repo.py` (after the weekly5 functions, ~line 1593)
- Test: `pipeline/tests/integration/test_schema.py`, `pipeline/tests/integration/test_repo.py`

**Interfaces:**
- Produces, in `repo`:
  - `spikes_listed(conn, day: date) -> bool` (a `spike_days` row exists for `day`)
  - `insert_spike_day(conn, row: Mapping[str, Any]) -> bool` (insert, nothing on conflict; True if stored)
  - `insert_spike_rows(conn, rows: Sequence[Mapping[str, Any]]) -> int` (nothing on conflict; count stored)
  - `open_spike_rows(conn, through: date) -> list[dict]` (status `open`, `day <= through`, by day then symbol)
  - `update_spike_row(conn, id: int, **fields: Any) -> None`
  - `unsettled_spike_days(conn, through: date) -> list[dict]` (`settled_at is null`, `day <= through`, by day)
  - `spike_marks(conn, day: date) -> dict[str, tuple[bool, bool]]` (each listed symbol's `(on_a, on_f)`)
  - `settle_spike_day(conn, day: date, *, priced_d: int, up50_count: int, doubled: list[dict]) -> None` (sets
    `settled_at = now()`)
  - `saved_floats(conn, symbols: Sequence[str]) -> dict[str, dict]` (by symbol)
  - `save_floats(conn, rows: Sequence[Mapping[str, Any]]) -> None` (upsert on symbol)
  - `prune_spikes(conn, before: date) -> int` (deletes rows and days with `day < before`)
- Column lists as module constants (`_SPIKE_ROW_COLUMNS`, `SPIKE_ROW_FIELDS`, `_SPIKE_DAY_COLUMNS`) so SQL names come
  only from them, as the plus5 functions do; unknown keys raise `ValueError`.

**Schema** (`0025_spike_watch.sql`; header comment: display-only watch list, owner 2026-12-04, nothing ordered):
- `spike_watch`: `id` bigint identity pk; `day` date not null; `j_day` date not null; `symbol` text not null; `name`
  text; `on_a`, `on_f` boolean not null, `check (on_a or on_f)`; `j_close` numeric not null; `j_change` numeric not
  null; `run5_change`, `volume_x` numeric; `dollar_volume` numeric not null; `up20`, `prior100`, `run5`, `volx10`
  boolean not null; `split_day` date; `split_ratio` numeric; `sessions_since_split` int; `float_shares` numeric;
  `float_source` text not null check in (`yahoo`, `saved`, `none`, `unknown`); `float_value` numeric; `short_pct`
  numeric; `premarket_status` text check in (`priced`, `no_trades`, `failed`); `premarket_price`, `premarket_move`
  numeric; `premarket_at` timestamptz; `d_open`, `d_high`, `d_low`, `d_close`, `d_dollar`, `high_change`,
  `close_change` numeric; `doubled`, `up50` boolean; `status` text not null default `open` check in (`open`,
  `settled`, `void`, `no_price`); `created_at` timestamptz not null default now(); unique (`day`, `symbol`).
- `spike_days`: `day` date pk; `j_day` date not null; `priced`, `heat`, `on_a`, `on_f`, `listed` int not null;
  `dropped_split`, `float_yahoo`, `float_saved`, `float_none`, `float_unknown` int not null default 0;
  `float_partial` boolean not null default false; `settled_at` timestamptz; `priced_d`, `up50_count` int; `doubled`
  jsonb; `created_at` timestamptz not null default now().
- `spike_floats`: `symbol` text pk; `float_shares`, `shares_out`, `market_cap`, `short_pct` numeric; `read_on` date
  not null.
- RLS, policies and grants exactly as `0020_plus5.sql` (`owner_read` to authenticated via `public.is_owner()`,
  `pipeline_write` for `pipeline_rw`, grants to `pipeline_rw`).

- [ ] **Step 1: Write the failing tests**
  - `test_schema.py`: `test_spike_tables_are_owner_read_pipeline_write` (the plus5 picks test's shape, one insert per
    table; the owner reads, a stranger reads nothing, the owner cannot write, `pipeline_rw` can).
  - `test_repo.py`: `test_spike_day_and_rows_round_trip` (insert a day, a second insert of the same day returns False;
    rows stored, a duplicate (day, symbol) skipped, `spikes_listed` true); `test_a_row_on_neither_list_is_refused`
    (`check (on_a or on_f)` raises); `test_open_rows_and_unsettled_days_through_a_day`;
    `test_update_and_settle_refuse_unknown_columns`; `test_save_floats_upserts_by_symbol`;
    `test_prune_spikes_drops_old_days_and_rows`.
- [ ] **Step 2: Run to see them fail:** `TEST_DATABASE_URL=... .venv/Scripts/python.exe -m pytest tests/integration/test_schema.py tests/integration/test_repo.py -q -k spike` (from `pipeline/`). Expected: FAIL.
- [ ] **Step 3: Write the migration and the repo functions.**
- [ ] **Step 4: Run them again.** Expected: PASS; `ruff check src tests` clean.
- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/0025_spike_watch.sql pipeline/src/advisor/store/repo.py pipeline/tests/integration/test_schema.py pipeline/tests/integration/test_repo.py
git commit -m "feat: spike watch tables and repo functions"
```

---

### Task 2: The rules

**Files:**
- Create: `pipeline/src/advisor/spikes/__init__.py` (empty), `pipeline/src/advisor/spikes/rule.py`
- Test: `pipeline/tests/unit/test_spikes_rule.py`

**Interfaces:**
- Consumes: `advisor.runners.rule.{Series, series_of, split_days}`.
- Produces, in `advisor.spikes.rule`: the constants `PRICE_MIN, PRICE_MAX, MIN_INDEX, UP_DAY, PRIOR_SESSIONS, PRIOR_X,
  RUN_SESSIONS, RUN_UP, VOL_SESSIONS, VOL_MIN_SESSIONS, VOL_X, RS_SESSIONS, FLOAT_MAX, DOUBLE_X, UP50_X, MIN_D_DOLLAR`
  with the values of Global Constraints, and
  - `SplitEvents = Sequence[tuple[date, float]]`
  - `@dataclass(frozen=True) class Heat`: `up20: bool, prior100: bool, run5: bool, volx10: bool, j_change: float,
    run5_change: float, volume_x: float | None, dollar_volume: float`, property `any -> bool`.
  - `eligible(s: Series, j: int, suspect: np.ndarray) -> bool`
  - `heat_at(s: Series, j: int, suspect: np.ndarray, events: SplitEvents = ()) -> Heat`
  - `reverse_split_since(s: Series, j: int, events: SplitEvents) -> tuple[int, date, float] | None` (the latest
    reverse split dated on or before J: sessions from the first bar on or after its day to J, its day, its ratio)
  - `split_after(events: SplitEvents, j_day: date) -> bool`
  - `@dataclass(frozen=True) class NextDay`: `d_open, d_high, d_low, d_close, d_dollar, high_change, close_change:
    float; doubled: bool; up50: bool`
  - `next_day(s: Series, j: int, d: int) -> NextDay`
  - `voided(s: Series, j: int, d: int, suspect: np.ndarray, events: SplitEvents) -> bool` (an event's day maps to
    bar j−1, j or d, or `suspect[d]`)

- [ ] **Step 1: Write the failing tests** (build `Series` with `series_of` from `DailyBar` lists; a quiet base of
  60 bars at $2.00 on 1,000,000 shares, then the case's last bars):
  - `test_up20_counts_twenty_percent_and_not_less`: J at +20.0% → up20; +19.9% → not (FNUC's +18.4% Nov 30 shape).
  - `test_run5_needs_double_the_close_five_bars_back`: 2.00 → 4.00 five bars later → run5; 3.98 → not.
  - `test_volx10_needs_ten_times_the_average_and_twenty_bars`: volume 10,000,000 on J → volx10; with only 19 earlier
    bars → `volume_x is None` and not volx10.
  - `test_prior100_counts_a_double_in_the_last_twenty_bars`: a day 19 bars before J with high 4.10 over a 2.00
    close → prior100; the same 20 bars before → not.
  - `test_prior100_ignores_a_split_day_and_the_two_after`: the double on a bar whose day is a split event → not; on
    the 3rd bar after it → prior100; on a bar `split_days` marks (open ≥ 2× the last close on low volume) → not.
  - `test_eligible_band_history_and_suspect`: raw close 0.20 and 20.00 in, 0.19 and 20.01 out; j = 24 out, j = 25
    in; `suspect[j]` out.
  - `test_reverse_split_since_counts_sessions_on_the_stocks_bars`: a 0.04 split dated a Saturday maps to the next
    bar; 30 sessions before J → `(30, day, 0.04)`; a 2.0 forward split is ignored; a split after J is ignored here.
  - `test_split_after_j`: an event dated J+1 → True; dated J → False.
  - `test_next_day_doubled_needs_the_dollar_floor`: high 4.00 over a 2.00 J close, close 3.00 on 100,000 shares
    ($300,000) → doubled and up50, `high_change == 1.0`, `close_change == 0.5`; on 50,000 shares → neither.
  - `test_voided_by_an_event_on_j_minus_1_j_or_d`.
- [ ] **Step 2: Run to see them fail:** `.venv/Scripts/python.exe -m pytest tests/unit/test_spikes_rule.py -q`.
  Expected: FAIL (module missing).
- [ ] **Step 3: Implement `rule.py`.** Map an event day to a bar with `bisect_left(s.days, day)`; prices and ratios
  from `s.close`, `s.high`, `s.open`, `s.volume`; the price band on `s.raw_close`. Module docstring: the fixed rules
  of the spec, display only.
- [ ] **Step 4: Run them again.** Expected: PASS; ruff clean.
- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/spikes/__init__.py pipeline/src/advisor/spikes/rule.py pipeline/tests/unit/test_spikes_rule.py
git commit -m "feat: spike watch rules: heat, list A split, next-day result"
```

---

### Task 3: Float readings

**Files:**
- Create: `pipeline/src/advisor/spikes/floats.py`
- Test: `pipeline/tests/unit/test_spikes_floats.py`

**Interfaces:**
- Consumes: `advisor.collectors.yfinance_bars.to_yahoo`.
- Produces, in `advisor.spikes.floats`: `SAVED_DAYS = 30`, `REFUSALS = 10`, `PARTIAL_BELOW = 0.80`, and
  - `@dataclass(frozen=True) class FloatReading`: `float_shares: float | None, shares_out: float | None,
    market_cap: float | None, short_pct: float | None, read_on: date`
  - `FloatLookup = Callable[[Sequence[str]], dict[str, FloatReading]]` (answered symbols only)
  - `yahoo_floats(info: Callable[[str], Mapping[str, Any]] | None = None, today: Callable[[], date] | None = None,
    pause: float = 0.15, sleep: Callable[[float], None] = time.sleep) -> FloatLookup` (default `info` reads
    `yfinance.Ticker(to_yahoo(symbol)).info`; logs one warning when it stops for refusals)
  - `resolve(symbol: str, fresh: Mapping[str, FloatReading], saved: Mapping[str, FloatReading],
    last_split: date | None, today: date) -> tuple[FloatReading | None, str]` (source `yahoo` / `saved` / `none` /
    `unknown`; a fresh or usable saved reading without `float_shares` is `none`)
  - `coverage(sources: Sequence[str]) -> float` (1.0 for an empty sequence)
  - `reading_of(row: Mapping[str, Any]) -> FloatReading` (from a `spike_floats` row)

- [ ] **Step 1: Write the failing tests:**
  - `test_yahoo_floats_keeps_answers_and_skips_refusals`: a fake `info` answering `{"floatShares": 495741,
    "sharesOutstanding": 2408778}` for FNUC, `{}` for X, raising for Y → only FNUC, `read_on == today()`.
  - `test_yahoo_floats_stops_after_ten_refusals_in_a_row`: 12 symbols all refused → `info` called 10 times; a success
    at the 9th resets the count.
  - `test_resolve_prefers_yahoo_then_a_saved_reading`: fresh → `yahoo`; no fresh, saved 30 days old with no split →
    `saved`; 31 days old → `unknown`; saved on the split's day or before it → `unknown`; fresh without
    `float_shares` → `none`.
  - `test_coverage_counts_yahoo_and_saved`: `["yahoo", "saved", "none", "unknown"]` → 0.5.
- [ ] **Step 2: Run to see them fail:** `.venv/Scripts/python.exe -m pytest tests/unit/test_spikes_floats.py -q`.
- [ ] **Step 3: Implement `floats.py`.**
- [ ] **Step 4: Run them again.** Expected: PASS; ruff clean.
- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/spikes/floats.py pipeline/tests/unit/test_spikes_floats.py
git commit -m "feat: spike watch float readings with a saved fallback"
```

---

### Task 4: The pre-open stage: listing, and its wiring

**Files:**
- Create: `pipeline/src/advisor/spikes/live.py`
- Modify: `pipeline/src/advisor/run.py` (`RunDeps` ~line 109; after the weekly5 block ~line 694; summary keys ~line 920;
  `main` ~line 1018)
- Test: `pipeline/tests/integration/test_spikes_stage.py`, `pipeline/tests/integration/test_run.py`

**Interfaces:**
- Consumes: Task 1 repo functions; Task 2 `eligible, heat_at, reverse_split_since, split_after, RS_SESSIONS,
  FLOAT_MAX`; Task 3 `FloatLookup, resolve, coverage, reading_of, PARTIAL_BELOW`; `advisor.runners.live.Splits`;
  `advisor.premarket.{Premarket, quotes_for}`; `advisor.schedule.{market_close_et, previous_sessions,
  sessions_between}`.
- Produces: `spikes_stage(conn, bars: Mapping[str, Sequence[DailyBar]], universe: Sequence[SymbolInfo],
  now_utc: datetime, *, splits: Splits | None = None, premarket: Premarket | None = None,
  floats: FloatLookup | None = None) -> dict`, with `MIN_PRICED = 0.80`, `KEPT = timedelta(days=730)`,
  `GIVE_UP = 5`. In `run.py`: `RunDeps.floats: FloatLookup | None = None` (comment: Yahoo float readings for Spike
  watch; tests leave it off) and `main` passes `floats=yahoo_floats()`.

**Behaviour (listing)** — today = the run's New York date, J as in Global Constraints. Lists when today is a US
session (`market_close_et(today) is not None`) and `not repo.spikes_listed(conn, today)`:
- Fewer than 80% of the universe's distinct symbols with a bar on J → `skipped: "only N of M stocks priced for <J>"`.
- Pass 1: each universe stock whose series (bars ≤ J) ends on J and is `eligible` → `heat_at` with `split_days` only;
  keep those with heat.
- One `splits(kept)` call. No `splits` → events are empty. A raising `splits` → nothing listed,
  `skipped: "split check failed: <type>: <message>"` (cut to 200), and nothing written, so a later run can list.
- Pass 2 on the kept stocks with their events: `split_after` → dropped (counted); `heat_at` again with the events;
  `reverse_split_since` → `on_a` when its sessions ≤ `RS_SESSIONS`.
- Floats for the stocks with heat after pass 2: `saved` = `reading_of` of each `repo.saved_floats(...)` row,
  `fresh = floats(symbols)` (no `floats` → `{}`), `repo.save_floats` with one row per fresh reading (`symbol` and the
  reading's fields), `resolve(...)` with the stock's latest split event of any ratio;
  `on_f` when the reading's `float_shares < FLOAT_MAX` and the source is `yahoo` or `saved`. `float_value` =
  `float_shares × J's close`.
- Pre-market for the listed stocks only: `quotes_for(premarket, listed, closes)` (closes = J's close), the four
  premarket columns per row, summary `premarket` tally and `premarket_error` as `plus5/live.py._ordered` does.
- Store, in one transaction with Task 5's settling: the `spike_days` row (`day`, `j_day`, `priced`, `heat`, `on_a`,
  `on_f`, `listed`, `dropped_split`, the four float counts, `float_partial = coverage < PARTIAL_BELOW`) and one
  `spike_watch` row per listed stock: the name from the universe's `SymbolInfo`, `j_day`, J's close, the `Heat`
  numbers and flags, the split fields from `reverse_split_since`, the float fields from its reading and source, and
  the pre-market fields. A short store → `store_error: "stored k of n rows"`.
- Summary on a listing day: `day` (iso), `priced`, `heat`, `on_a`, `on_f`, `listed`, `dropped_split`,
  `float: {yahoo, saved, none, unknown, partial}`, plus `skipped` / `premarket` / `premarket_error` /
  `store_error` when they apply. Task 5 adds its counts.

**Wiring in `run.py`:** after the weekly5 block, the same shape: on `RunKind.PRE_OPEN and universe_ok` call
`spikes_stage(conn, bars, universes[Market.US], now_utc, splits=splits, premarket=deps.premarket,
floats=deps.floats)` in try/except → `spikes_summary` / `spikes_error`; `elif kind is RunKind.PRE_OPEN:` →
`spikes_error = "skipped: the universe did not load"`. Summary keys `"spikes"` and `"spikes_error"`, set as the
weekly5 ones are.

- [ ] **Step 1: Write the failing tests** (`test_spikes_stage.py`; reuse `cheap_bars`, `infos`, `with_bar` from
  `test_plus5_stage.py`; run at `datetime(2026, 12, 4, 13, 15, tzinfo=UTC)` so J = Thu 2026-12-03; fakes for
  `splits` and `floats` as plain functions):
  - `test_a_stock_with_heat_and_a_recent_reverse_split_is_on_list_a`: GOVX-shaped (+32% on J, a 0.0417 split 15
    sessions back) → one row `on_a`, `split_ratio` and `sessions_since_split == 15`; a quiet stock → not listed.
  - `test_a_stock_with_heat_and_a_float_under_a_million_is_on_list_f`: float 495,741 from the fake → `on_f`,
    `float_source == "yahoo"`, `float_value` = float × J close; float 1,000,000 → not listed.
  - `test_a_saved_float_stands_in_when_yahoo_refuses` (a `spike_floats` row read 10 days ago, the fake answers
    nothing → `saved`).
  - `test_every_float_refused_marks_the_day_partial_and_list_a_still_lists` (Review Focus 1).
  - `test_a_split_dated_after_j_drops_the_stock` (Review Focus 2): an event dated today → not listed,
    `dropped_split == 1`.
  - `test_a_failed_split_check_lists_nothing_and_a_later_run_lists` (Review Focus 4).
  - `test_a_morning_with_no_match_stores_an_empty_day` (Review Focus 5): `listed == 0` day row stored.
  - `test_running_the_same_morning_twice_keeps_the_first_list` (the second run's fakes would list differently).
  - `test_too_few_prices_lists_nothing` and `test_a_holiday_or_weekend_run_lists_nothing` (Sat 2026-12-05).
  - `test_a_bar_dated_today_is_not_read` and `test_the_premarket_move_is_stored_but_does_not_filter`.
  In `test_run.py`: add `"spikes": {...}` to the expected summary of the full-run test (this stage's output for that
  run); `test_a_failing_spikes_stage_is_named_in_the_summary_and_the_run_carries_on` (as the weekly5 one); extend the
  shared split-source test so `spikes_stage` gets the same `splits`, and the shared pre-market test so it gets the
  same `premarket`.
- [ ] **Step 2: Run to see them fail:** `TEST_DATABASE_URL=... .venv/Scripts/python.exe -m pytest tests/integration/test_spikes_stage.py tests/integration/test_run.py -q`.
- [ ] **Step 3: Implement the listing half of `live.py` and the wiring.** Module docstring as `plus5/live.py`
  (display only). Leave a call to the settling function Task 5 writes as a no-op stub returning its zero counts.
- [ ] **Step 4: Run them again.** Expected: PASS; ruff clean.
- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/spikes/live.py pipeline/src/advisor/run.py pipeline/tests/integration/test_spikes_stage.py pipeline/tests/integration/test_run.py
git commit -m "feat: spike watch pre-open stage lists A and F before the open"
```

---

### Task 5: The pre-open stage: settling and the whole-market count

**Files:**
- Modify: `pipeline/src/advisor/spikes/live.py`
- Test: `pipeline/tests/integration/test_spikes_stage.py`

**Interfaces:**
- Consumes: Task 1 `open_spike_rows, update_spike_row, unsettled_spike_days, spike_marks, settle_spike_day,
  prune_spikes`; Task 2 `next_day, voided, eligible, heat_at, reverse_split_since`.
- Produces: the stage summary's settle counts `settled`, `void`, `no_price`, `open`, `days_settled`, and
  `settle_splits_error` when the settle-time split fetch raises.

**Behaviour (every run, before listing, in the same transaction):**
- Rows: every `open_spike_rows(through=J)`. One `splits` call for their symbols (a raise → `settle_splits_error`;
  settle on `split_days` alone). Per row, from this run's series: no bar on D → `no_price` when the stock has a bar
  after D or at least `GIVE_UP` sessions after D are on or before J (as `plus5/live.py` computes `gave_up`), else
  leave it open; `voided` → `void`; else the `NextDay` fields and `status = settled`.
- Days: every `unsettled_spike_days(through=J)`. `priced_d` = universe stocks with bars on its J and D and J's close
  $0.20–$20 (this run's close). `up50_count` = those whose `next_day` is up50, leaving out any `split_days` marks on
  D. Doubler candidates = those whose `next_day` doubled. One `splits` call for them; the `voided` ones are dropped;
  the rest are the day's doublers. Each doubler's `on` is:
  - `A+F`, `A` or `F` from `spike_marks(day)`;
  - else `heat`, if it had heat on J by `heat_at` with `split_days` only;
  - else `split`, a reverse split 0–30 sessions before J per `reverse_split_since` with those events;
  - else `none`.
  Store with `settle_spike_day(day, priced_d=..., up50_count=..., doubled=[{"symbol", "high": high_change,
  "close": close_change, "on"}])`, doublers by `high` descending.
- Prune with `prune_spikes(today - KEPT)`.

- [ ] **Step 1: Write the failing tests** (same file; list on Thu 2026-12-03's run for D = Thu, then settle on Fri
  2026-12-04's run with D's bar added):
  - `test_the_next_morning_settles_a_double_a_fifty_and_a_fall`: three listed stocks; D highs 2.0×, 1.6×, 1.1× J's
    close with $300,000+ traded → `doubled`/`up50` true/true, false/true, false/false; `close_change` stored;
    `status == "settled"`.
  - `test_a_double_on_thin_dollars_is_not_doubled`: D's close × volume $200,000 → `doubled` false.
  - `test_a_halted_stock_waits_then_is_no_price` (Review Focus 3): no bar on D → still `open` on Friday; after the 5th
    session after D → `no_price`.
  - `test_a_split_on_d_voids_the_row` (an event dated D) and `test_a_split_day_by_shape_voids_the_row` (`split_days`
    marks D).
  - `test_the_day_counts_every_doubler_and_marks_the_misses`: a listed doubler (`A`), an unlisted doubler with heat
    but no split (`heat`), one with nothing (`none`) → `doubled` jsonb in that order by `high`, `priced_d` and
    `up50_count` set, `settled_at` not null.
  - `test_todays_list_is_not_settled_the_same_morning`.
  - `test_old_days_are_pruned`.
- [ ] **Step 2: Run to see them fail:** `TEST_DATABASE_URL=... .venv/Scripts/python.exe -m pytest tests/integration/test_spikes_stage.py -q`.
- [ ] **Step 3: Implement the settling.**
- [ ] **Step 4: Run them, then the whole pipeline suite once** (`TEST_DATABASE_URL=... .venv/Scripts/python.exe -m pytest -q`)
  and `ruff check src tests`. Expected: all PASS, ruff clean.
- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/spikes/live.py pipeline/tests/integration/test_spikes_stage.py
git commit -m "feat: spike watch settles each list and counts every doubler"
```

---

### Task 6: Web types, copy, pure functions, the loader and live prices

**Files:**
- Create: `web/lib/spikes.ts`, `web/lib/spikes-now.ts`, `web/lib/data/spikes.ts`, `web/app/(app)/spikes/actions.ts`
- Test: `web/lib/spikes.test.ts`, `web/lib/spikes-now.test.ts`

**Interfaces:**
- Produces, in `lib/spikes.ts`:
  - types `FloatSource = 'yahoo' | 'saved' | 'none' | 'unknown'`, `SpikeStatus = 'open' | 'settled' | 'void' | 'no_price'`,
    `SpikeRow` (camelCase of every `spike_watch` column but `created_at`, numerics as `number | null`, `premarket*`
    as `lib/premarket.ts`'s `PremarketReading` fields), `SpikeDoubler { symbol; high: number; close: number;
    on: 'A+F' | 'A' | 'F' | 'heat' | 'split' | 'none' }`, `SpikeDay` (camelCase of `spike_days`, `doubled:
    SpikeDoubler[] | null`), `SpikeCheck = { day: string; error: string | null; skipped: string | null } | null`,
    `SpikeTally { names; mornings; doubled; up50; medianClose: number | null; closedUp: number }`.
  - the copy constants of Global Constraints, exactly.
  - `orderRows(rows: SpikeRow[]): SpikeRow[]`, `listMark(row: SpikeRow): string`, `reasonsLine(row: SpikeRow): string`
    (yesterday's change, 5-session change, volume ×, the split as `1-for-N, K sessions ago`, the float as shares and
    dollar value with its source), `coverageLine(day: SpikeDay): string`,
    `tallyOf(rows: SpikeRow[], days: SpikeDay[], list: 'A' | 'F' | 'either'): SpikeTally` (settled rows only; List F
    and the F part of either leave out `floatPartial` days; mornings = settled days counted, partial ones left out
    for F), `partialMornings(days: SpikeDay[]): number`, `missesLine(days: SpikeDay[]): string`,
    `spikesNotice(newestDay: string | null, today: string, check: SpikeCheck): { failed: boolean; text: string } | null`.
- Produces, in `lib/spikes-now.ts`: `NOW_MAX = 60`, `interface NowQuote { price: number; dayHigh: number | null; at: string }`,
  `parseNow(body: unknown): NowQuote | null` (chart `meta.regularMarketPrice`, `regularMarketDayHigh`,
  `regularMarketTime`), `fetchNow(symbols: readonly string[], fetchImpl: typeof fetch): Promise<{ quotes:
  Record<string, NowQuote>; missing: string[] }>` (first `NOW_MAX` symbols, 6 at a time, `yahooUrl` and `getJson`
  from `lib/quotes.ts`).
- Produces, in `lib/data/spikes.ts`: `loadSpikes(supabase: Supabase): Promise<SpikesData>` with `SpikesData {
  lists: { day: SpikeDay; rows: SpikeRow[] }[] (the newest 6 days, newest first); settled: SpikeRow[]; days:
  SpikeDay[] (all settled days); lastCheck: SpikeCheck }`, the check read from `runs` as `loadChance` reads its own
  (`summary->>spikes_error`, `summary->spikes->>skipped`).
- Produces, in `app/(app)/spikes/actions.ts` (`'use server'`): `refreshSpikeNow(symbols: string[]): Promise<{ ok:
  boolean; message: string; quotes: Record<string, NowQuote>; at: number }>` (owner check as `refreshQuotes`;
  message `Live prices for {n} of {m}.` or `No live prices: Yahoo didn't answer.`).

- [ ] **Step 1: Write the failing tests** (Vitest):
  - `orderRows`: both-lists rows first, then float value ascending, rows without a float last, ties by symbol.
  - `reasonsLine`: a GOVX-like row → contains `+32.3%`, `1-for-24, 15 sessions ago`, `float 0.52M`.
  - `coverageLine` (Review Focus 1): `Float known for 126 of 137 stocks with heat (Yahoo 0, saved 126).`
  - `tallyOf` (Review Focus 3): open, void and no_price rows ignored; a partial day's F rows left out of `F` but its A
    rows kept in `either`; `medianClose` of [−0.1, 0.0, 0.3] is 0.0.
  - `missesLine`: two days with 3 and 2 doublers, one `A` → `Across all cheap stocks, 5 doubled on 2 mornings; 1 were on a list the night before.`
  - `spikesNotice`: the three notices, and null when the newest day is today.
  - `parseNow`: a chart body → price, day high, ISO time; a body without a price → null.
  - `fetchNow`: a fake fetch answering two of three → two quotes, one missing; 70 symbols → 60 asked.
- [ ] **Step 2: Run to see them fail** (PowerShell): `cd web; npx vitest run lib/spikes.test.ts lib/spikes-now.test.ts`.
- [ ] **Step 3: Implement the four files.**
- [ ] **Step 4: Run them again, then `npx vitest run` and `npx tsc --noEmit` and `npx eslint .`.** Expected: PASS, clean.
- [ ] **Step 5: Commit**

```bash
git add web/lib/spikes.ts web/lib/spikes-now.ts web/lib/data/spikes.ts "web/app/(app)/spikes/actions.ts" web/lib/spikes.test.ts web/lib/spikes-now.test.ts
git commit -m "feat: spike watch web types, record, loader and live prices"
```

---

### Task 7: The page, its components and the menu

**Files:**
- Create: `web/app/(app)/spikes/page.tsx`, `web/components/spikes/SpikeList.tsx` (`'use client'`: the table, its
  Refresh button and the Now cells), `web/components/spikes/SpikeRecord.tsx`, `web/e2e/spikes.spec.ts`
- Modify: `web/components/shell/nav.ts` (after `/chance`), `web/e2e/navigation.spec.ts` (the More list),
  `web/e2e/db.ts` (`resetData` truncates `spike_watch, spike_days, spike_floats`; add `seedSpikeDay` and
  `seedSpikeRow`)
- Test: `web/components/spikes/SpikeList.test.tsx`, `web/components/spikes/SpikeRecord.test.tsx`, the e2e specs

**Interfaces:**
- Consumes: Task 6 everything; `premarketLine` (`lib/premarket.ts`), `tickerHref` (`lib/ticker.ts`), `fmtPct`,
  `fmtPrice` (`lib/format.ts`), `nyTime` (`lib/daytrade.ts`), `longDay` (`lib/dates.ts`), `ownerClient`
  (`lib/auth.ts`).
- Produces: `SpikeList({ day, rows, now }: { day: SpikeDay; rows: SpikeRow[]; now?: boolean })`,
  `SpikeRecord({ settled, days }: { settled: SpikeRow[]; days: SpikeDay[] })`; the NAV entry
  `{ href: '/spikes', label: 'Spike watch', icon: Flame, tab: false, group: 'more' }`.

**The page** (as `chance/page.tsx`): head (label, title, `SPIKES_LINE` or `EMPTY_LINE` before the first list, the
notice); the newest list with `now` (rows by `orderRows`; each: symbol link and name, `listMark`, `reasonsLine`, the
8:20 `premarketLine`, the Now cell; `coverageLine`, `PARTIAL_LINE` on a partial day, `ORDER_NOTE`; `EMPTY_DAY_LINE`
when the day listed none); `SpikeRecord` (tallies for List A, List F, either; `missesLine`; partial mornings left out
of F; `RESEARCH_LINE`); the earlier lists (up to 5, each row with its result: `Doubled`, `Up 50%`, its
`close_change`, `Not settled yet`, `No price`, or `Void: split`); a Notes card with `NOTES`. Test ids:
`spike-list`, `spike-row`, `spike-record`, `spike-notice`, `spike-now`.

- [ ] **Step 1: Write the failing tests:**
  - `SpikeList.test.tsx` (`renderToStaticMarkup`): the order, the marks, `EMPTY_DAY_LINE` on an empty day,
    `PARTIAL_LINE` on a partial day, no Now column when `now` is false.
  - `SpikeRecord.test.tsx`: the three tallies and the misses line from seeded rows and days.
  - `spikes.spec.ts`: the menu opens Spike watch right after +5% Chance; today's list shows two seeded rows in order
    with the coverage line; the record shows a seeded settled double; a newest list from yesterday shows the
    "isn't stored yet" notice; a seeded empty day shows `EMPTY_DAY_LINE` (Review Focus 5).
  - `navigation.spec.ts`: the More list becomes `['Runners', '+5% Chance', 'Spike watch', 'History', 'Invest', 'Watchlist', 'Sources', 'Settings']`.
- [ ] **Step 2: Run to see them fail:** `cd web; npx vitest run components/spikes` (PowerShell); the e2e specs as the
  repo runs them (`npx playwright test e2e/spikes.spec.ts e2e/navigation.spec.ts`).
- [ ] **Step 3: Implement the page, the components and the menu entry.** Match the app's existing glass style
  (`page`, `page-head`, `card`, `banner info`, `dt-status` classes as the +5% page uses them).
- [ ] **Step 4: Run them again, then `npx vitest run`, `npx tsc --noEmit`, `npx eslint .` and the whole e2e suite.**
  Expected: PASS, clean.
- [ ] **Step 5: Commit**

```bash
git add "web/app/(app)/spikes/page.tsx" web/components/spikes web/components/shell/nav.ts web/e2e/spikes.spec.ts web/e2e/navigation.spec.ts web/e2e/db.ts
git commit -m "feat: Spike watch page with the list, its record and live prices on demand"
```

---

### Task 8: Sanity check against the PC trial (no commit)

The stage must pick the same stocks as the PC trial (`pipeline/.cache/diag/squeeze_watch.py`), which uses the same
definitions.

- [ ] **Step 1:** Write `pipeline/.cache/diag/spikes_sanity.py` (git-ignored). It does four things:
  - **Data:** loads the trial's universe (`squeeze_watch/universe.json`) and downloads 6 months of daily bars with
    split events, as `squeeze_watch.daily_bars` does. It builds `DailyBar` lists and `SymbolInfo`s, a `splits` fake
    from the downloaded events, and a `floats` fake answering from `squeeze_watch/float_cache.json`.
  - **Run:** runs `spikes_stage` on the TEST database at `2026-12-04 13:15 UTC`, so J = 2026-12-03.
  - **Compare:** compares the stored `on_a` and `on_f` sets with `squeeze_watch/lists/2026-12-03.csv`.
  - **Output:** prints the differences with each one's reason, and the stage's own run time (target: about 3 minutes
    at most with live float reads; here the floats are faked).
- [ ] **Step 2: Run it.** Expected: the two List A sets are identical. List F differs only where the float source
  differs. More than 2 unexplained differences on either list stops the build for a look.

---

## After the build (the owner's steps, then mine)

1. The owner reviews the branch, applies migration 0025 to Supabase, then merges and pushes `spike-watch`.
2. On the first live morning I check two things:
   - the pre-open run summary's `spikes` keys and the page;
   - the app's list against the trial's rules re-run by hand for the same night (`squeeze_watch.py`; nothing
     scheduled on the PC).
3. Done on 2026-12-04, before the build finished: the PC task was removed at the owner's request. Its
   `squeeze_watch/record.txt` stays as the trial's record.
