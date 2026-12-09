# After-hours forecast Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** By about 4:15 PM New York time on each full US session day, a display-only list of the 10 cheap US stocks
a frozen model gives the highest chance to spike between 4:10 and 8:00 PM, settled that evening, with a running
record against the plain 3:30 PM movers and a pre-set check after 20 nights, shown first on `/extended`.

**Architecture:** A sibling of the Pre-market forecast. A local, git-ignored training script re-checks the study's
model M410 without `earn`, then freezes it into a constants module and a parity fixture. A new job
`python -m advisor.extended.afterhours` builds night T inside a 4:10-4:45 PM window from the lists' Yahoo spark pass
plus daily bars, stores the top 30 by chance and the top 10 movers at 3:30, and settles them from 8:30 PM. Migration
0028 adds two tables; pg_cron and the `extended` workflow start the job; a new card reads the tables. The Pre-market
forecast's code is reused through imports and is not changed in behaviour.

**Tech Stack:** Python 3.12 in `pipeline/` (psycopg, pandas, yfinance, pytest, ruff); scikit-learn 1.9.1 only in the
local training script; Postgres (Supabase) with RLS; GitHub Actions + pg_cron; Next.js 16 / React 19 in `web/`
(Vitest, Playwright).

**Spec:** `docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md` (approved by the owner 2026-12-09). Read
it in full; it is binding.

**Base:** branch `afterhours-forecast` (origin/main b7633f5 + the design commit). `WT` below is this branch's
worktree and `MAIN` the main checkout of the repo; the dispatch prompt gives both absolute paths. `DATA` is the
study's data folder named in the spec ("Training data").

## Global Constraints

- **Display only.** Nothing places an order, sizes a position or sends an alert. Page wording is facts and the
  spec's copy, never advice or a promise. The existing lists and the Pre-market forecast keep their behaviour: every
  existing test passes with only the edits this plan names.
- **Names.** Modules `advisor/extended/afterhours.py` (job), `afterhours_rule.py`, `afterhours_model.py`,
  `afterhours_store.py`. Tables `afterhours_forecast_days` and `afterhours_forecast` (the text `extended_forecast`
  must not appear in a table name: the Pre-market card's missing-table check matches on it). Model version
  `"m410-2026-12-09"`.
- **Times (New York).** Due from `DUE_FROM = 16:10` on a full session day T (a 4:00 PM close), once per T. The scan
  starts no earlier than `SCAN_FROM = 16:11`. A build that would end at or after `BUILD_BY = 16:45` writes nothing.
  The build never reads a bar starting at or after 4:10 PM (`CUTOFF = 16:10`). Settle from `SETTLE_FROM = 20:30` on
  T. No night on an early-close day.
- **Universe** (all must hold): an active US stock in `symbols` (`repo.daytrade_listings`, `Market.US`) that Yahoo
  answers with `regularMarketTime` on T; a regular-session trade by the 3:25 PM bar; T-1 daily dollar volume
  >= $250,000; P0 in $0.20-$20.00 (tolerance 1e-9), P0 = the last traded close of T's 4:00 and 4:05 PM bars, else
  T's close; no split event dated T-5 through T; T-1's daily close within 15% of T-1's last regular 5-minute close,
  and T's close (the scan's `regularMarketPrice`) within 15% of T's last regular 5-minute close (a missing 5-minute
  close cannot be checked: kept).
- **Features**, in this order (16; `earn` is not one): `day_chg, chg_30m, range_pos, gap_open, pre_move, pre_n,
  prev_post_move, prev_post_n, reg_n, log_price, log_dv, rel_dv, chg_5d, vol_20, rsplit_30, ah_move_410`. The first
  15 read T's bars through the 3:25 PM bar and daily bars through T-1; only P0, `ah_move_410` and the 15% check on
  T's close read later. Missing values take the training median; standardized; logistic regression C=1; trained on
  all 58 days (2026-09-15 to 2026-12-07). The chance shown is the raw chance through isotonic regression fitted on
  the pooled out-of-fold predictions.
- **Spike** (settle): some 3 consecutive traded bars from the 4:10 PM bar through the 7:55 PM bar include at least
  2 closes >= 1.10 x P0 (tolerance 1e-9). No trade from 4:10 on: `no_trade` (not a spike). A split event dated
  after T, known by the settle: `void`. No readable answer: the row waits; 5 sessions (`GIVE_UP`) on: `no_price`.
- **Stored:** chance ranks 1-30 and move ranks 1-10 (the biggest change from T-1's close to the last close by 3:30,
  ties by symbol), one row per stock in either, plus one row for the night. A stored night is never rebuilt.
- **Exit codes:** 0 when nothing is due, when it built or settled, and while migration 0028 is missing (the summary
  says `tables missing: apply migration 0028`). 1 for a build that started in the window and failed (too few
  answers, no daily bars, ran past 4:45 PM) and for a failed settle, which never stops a build. Past 4:45 PM the
  night is missed: later runs exit 0 and one summary names it, once.
- **The 20-night check:** over the first 20 built nights, once all 20 are complete, the model's top 10 must have
  caught MORE spikes than the movers' top 10 (a tie fails). The pipeline's summary states it once; the card shows it.
- **Schedule:** pg_cron `'10 20,21 * * 1-5'` and `'25 20,21 * * 1-5'` UTC; the same four backstop crons in
  `.github/workflows/extended.yml`.
- **TDD per task:** failing test first, see it fail, implement, see it pass, commit.
- **Python commands** (Git Bash, one pytest process at a time; the test database is shared), with `PY` =
  `MAIN/pipeline/.venv/Scripts/python.exe`, run from `WT/pipeline`:
  `PYTHONPATH="WT/pipeline/src" PYTHONUTF8=1 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_test "$PY" -m pytest -q <tests>`
  and `"$PY" -m ruff check src tests` (must pass). `TEST_DATABASE_URL` must name a local database ending in `_test`.
- **Web commands** run from PowerShell in `WT\web`, never Git Bash: `npx vitest run <files>`,
  `npx playwright test <specs>`, `npm run lint`, `npm run typecheck`. Run `npm ci` there first if `node_modules`
  is missing. Read the relevant guide in `web/node_modules/next/dist/docs/` before writing Next.js code
  (`web/AGENTS.md`).
- **Files:** LF line endings; never run `npx prettier`.
- **Never** read, print or copy `pipeline/.env.local`; never open `web/.local/`; never connect to the production
  database. Migration 0028 is applied to production only by the owner. No test touches the network.
- **The repo is public:** no trades, holdings, account details or secrets in code, tests, commits or this plan.
  Test stocks are made-up symbols, except the parity fixture, which holds public market data as the existing one.
- **Read-only research files** (never edit or move): `MAIN/pipeline/.cache/diag/extended_410_confirm.{py,txt}`,
  `extended_news_study.py`, `extended_predict_study.py`, `extended_forecast_train.py`,
  `spikes_recount_frames_2026-12-08.pkl`, and everything under `DATA`.
- **Git:** commit on the branch only; never push; never `--no-verify`. Write the message to a file outside the repo
  and run `git commit -F <file>` as its own command. End messages with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- **A scan still running at 4:10 PM and after:** an answer carrying the forming 4:10 bar, later bars or Yahoo's
  off-grid live tick must give the same P0, features and rows as one without them. Tests in Tasks 2 and 4.
- **The off-offset dispatch** (3:10/3:25 PM or 5:10/5:25 PM New York): nothing is built; at 3:10 PM today's night
  is not called missed; at 5:10 PM a stored night is left alone and an unstored one is named missed once. Tests in
  Task 4.
- **Early closes:** no night and no missed marker on a 1 PM close; the next session reads T-1's after-hours from
  1:00 PM and its last regular bar before 1:00 PM. Tests in Tasks 2 and 4.
- **A settle that runs a day or more late:** a split dated after T voids the row; an answer that no longer holds
  T's bars makes the row wait, then `no_price`, never `no_trade`. Tests in Task 4.
- **After 8 PM with rows still open, and a missed night:** the card says "After hours over" and "Not settled yet"
  without asking Yahoo, and a missed marker never shows as a night or counts in the record or the check. Tests in
  Tasks 6 and 7.

## File Structure

| File | Responsibility |
|---|---|
| `MAIN/pipeline/.cache/diag/extended_410_train.py` (local, git-ignored, not committed) | gate, fit, calibrate, write the module and the fixture; wide parity check |
| `pipeline/src/advisor/extended/afterhours_model.py` (generated) | frozen constants and `raw_chance` / `chance` |
| `pipeline/tests/fixtures/extended/afterhours_parity.json` (generated) | real stock-days with the study's own numbers |
| `pipeline/src/advisor/extended/afterhours_rule.py` | bars read for the inputs, universe and features, the two orders, the evening's result |
| `supabase/migrations/0028_afterhours_forecast.sql` | the two tables, RLS |
| `pipeline/src/advisor/extended/afterhours_store.py` | every SQL statement of the job |
| `pipeline/src/advisor/extended/afterhours.py` | due / missed / build / settle / check / `main` |
| `supabase/manual/extended_dispatch_cron.sql`, `.github/workflows/extended.yml` | on-time starts |
| `web/lib/afterhours-forecast.ts`, `web/lib/data/afterhours-forecast.ts` | types, copy, pure functions; the loader |
| `web/components/extended/AfterhoursCard.tsx`, `AfterhoursList.tsx` | the card |
| `web/app/(app)/extended/page.tsx`, `actions.ts` | placement first on the page; the Price now action |

---

### Task 1: Gate, train and freeze the model

**Files:**
- Create (local only, never `git add`): `MAIN/pipeline/.cache/diag/extended_410_train.py`; it writes
  `extended_410_train.txt` beside itself
- Create (written by the script): `pipeline/src/advisor/extended/afterhours_model.py`,
  `pipeline/tests/fixtures/extended/afterhours_parity.json`
- Test: `pipeline/tests/unit/test_afterhours_model.py`

**Interfaces:**
- Consumes: the study's code by import, never edited: `extended_news_study` (`build_d`, `earn_cached`, `eps`) and
  `extended_predict_study` (`run_folds`, `print_folds`, `model_ranks`, `ext_of`, `spike_keys`, `daily_arrays`,
  `F13`); `extended_forecast_train.py` as the pattern for the fit, the calibration, `write_model` and the fixture.
- Produces: `afterhours_model` with `VERSION = "m410-2026-12-09"`, `TRAINED_FROM = "2026-09-15"`,
  `TRAINED_THROUGH = "2026-12-07"`, `DAYS = 58`, `FEATURES` (the 16 names in the Global Constraints order),
  `MEDIANS`, `MEANS`, `SDS`, `WEIGHTS` (16 floats each), `INTERCEPT`, `ISO_X`, `ISO_Y`, and
  `linear(features) -> float`, `raw_chance(features) -> float`, `calibrated(raw: float) -> float`,
  `chance(features) -> float`, with `features: Mapping[str, float | None]`; same bodies as `forecast_model.py`.
- Produces: the fixture, `{"about", "model_version", "cases": [...]}`; each case
  `{"label", "symbol", "t", "prev", "prev_close" ("16:00" or "13:00"), "spark": {"timestamp": [...], "indicators":
  {"quote": [{"close": [...]}]}}, "daily": [[day, Close, Volume, Stock Splits], ...], "t_close", "expected": {...}}`.
  `spark` is the raw 5-minute answer cut to all of T-1 and all of T (T's bars after 4:10 PM included); `daily` runs
  from 45 sessions before T through T (through the last cached day for a split-after-T case). `expected` holds
  `kept`; for a stock-day left out, `reason` (`"no_trade"`, `"band"`, `"split"` or `"check"`); for a kept one
  `p_ah` (null with no 4:00/4:05 PM trade), `p0`, `features` (16, null for missing), `day_change`, `ah_move` (null
  with no `p_ah`), `dollar_volume`, `dollar_multiple` (null when unknown), `raw_chance`, `chance`, and `result`:
  `{"status": "settled" | "no_trade", "spiked", "end_change", "high_change"}` (the changes absent on `no_trade`).

- [ ] **Step 1: Write the failing test** `pipeline/tests/unit/test_afterhours_model.py`

```python
DOC = json.loads((Path(__file__).parents[1] / "fixtures" / "extended" / "afterhours_parity.json").read_text("utf-8"))
CASES = DOC["cases"]
KEPT = [c for c in CASES if c["expected"]["kept"]]
ORDER = ("day_chg", "chg_30m", "range_pos", "gap_open", "pre_move", "pre_n", "prev_post_move", "prev_post_n", "reg_n",
         "log_price", "log_dv", "rel_dv", "chg_5d", "vol_20", "rsplit_30", "ah_move_410")

def test_the_model_is_m410_without_earn_trained_on_the_58_days():
    assert m.VERSION == "m410-2026-12-09" and m.FEATURES == ORDER and "earn" not in m.FEATURES
    assert (m.TRAINED_FROM, m.TRAINED_THROUGH, m.DAYS) == ("2026-09-15", "2026-12-07", 58)
    assert len(m.MEDIANS) == len(m.MEANS) == len(m.SDS) == len(m.WEIGHTS) == 16 and all(sd > 0 for sd in m.SDS)

def test_the_fixture_is_the_shipped_models_and_mixed():
    assert DOC["model_version"] == m.VERSION and len(CASES) >= 30 and len(KEPT) >= 24
    assert {c["expected"]["reason"] for c in CASES if not c["expected"]["kept"]} == {"no_trade", "band", "split", "check"}
    assert all(c["t"] != "2026-09-15" for c in CASES)  # the first day has no T-1 after-hours in the data
    results = [c["expected"]["result"] for c in KEPT]
    assert any(r["spiked"] for r in results) and any(r["status"] == "no_trade" for r in results)
    assert any(c["expected"]["p_ah"] is None for c in KEPT) and any(c["prev_close"] == "13:00" for c in KEPT)
    assert any(c["expected"]["features"]["rel_dv"] is None for c in KEPT)

@pytest.mark.parametrize("case", KEPT, ids=lambda c: f"{c['t']}-{c['symbol']}")
def test_the_module_reproduces_the_training_scripts_chances_to_1e_9(case):
    e = case["expected"]
    assert m.raw_chance(e["features"]) == pytest.approx(e["raw_chance"], rel=0, abs=1e-9)
    assert m.chance(e["features"]) == pytest.approx(e["chance"], rel=0, abs=1e-9)

def test_a_missing_input_takes_its_training_median():
    assert m.raw_chance({}) == m.raw_chance(dict(zip(m.FEATURES, m.MEDIANS, strict=True)))
```

Add `test_the_calibration_is_increasing_within_0_1` and
`test_the_calibration_interpolates_exactly_as_numpy_interp_after_clipping`, copied from
`tests/unit/test_extended_forecast_parity.py` with `afterhours_model` (drop its `ys[-1] < 0.5` line: this model's
top step is not known before the fit).

- [ ] **Step 2: Run it to see it fail**

Run: `... -m pytest -q tests/unit/test_afterhours_model.py` — Expected: an error collecting (no
`advisor.extended.afterhours_model`, no fixture).

- [ ] **Step 3: Write `extended_410_train.py`** (local; usage
  `<python> -I -B extended_410_train.py {train|parity} DATA OUT_TXT WT/pipeline [N]`; it sets `sys.argv` for the
  study modules as `extended_forecast_train.py` does, and writes only `OUT_TXT`, the module and the fixture)

`train` mode, in order:
  1. Load the rows exactly as `extended_410_confirm.py`'s `main` does (its lines from `uni = pd.read_csv` through
     `f["a2_rank"] = ...`, including the integrity line), giving `f` with `P0`, `has_ah`, `y10`, `hi410`,
     `move_raw`, `ah_move_410`, `base_rank` (plain at 4:10) and `a2_rank` (plain at 3:30).
  2. **Harness check, with `earn`** (`eps.F13 + ["earn", "ah_move_410"]`): `eps.run_folds(f, feats, "y10", days,
     "M410", full=False)` and the 3:30 list's top-10 hits per fold must give rows 112,515, spikes 488, fold A
     64 / 16 / 54 and fold B 40 / 19 / 32 (model / plain 4:10 / plain 3:30). Otherwise exit 2.
  3. **THE GATE, without `earn`** (`FEATS = eps.F13 + ["ah_move_410"]`, 16 features): PASS only if, in BOTH folds,
     the model's top-10 spikes beat the plain 4:10 list AND the plain 3:30 list, Brier skill > 0 (`c2`), and the
     model is above random's 95th percentile (`c3`), and the sample is testable. On a fail print `BLOCKED`, write
     `OUT_TXT`, exit 2; nothing is written to the repo.
  4. **Page numbers.** The card's notes (Task 6) carry: fold A 64 vs 54, fold B 40 vs 32, pooled top 10 104 of 580,
     the 3:30 movers 86 of 580, ranks 1-3 54 of 174, ranks 4-10 50 of 406, and the median highest close after 4:10
     over P0 of +20.0% on a hit and +4.8% over all top-10 names (`hi410`, one decimal). If the without-`earn`
     numbers differ from any of these, print them, write `OUT_TXT` and exit 3; nothing is written to the repo.
  5. Fit the final model on all rows: training medians, `StandardScaler`, `LogisticRegression(C=1.0,
     max_iter=10000, tol=1e-8)`.
  6. `IsotonicRegression(increasing=True, out_of_bounds="clip")` on the pooled out-of-fold raw chances of step 3;
     print the calibrated chance against the actual rate for the top 10 and ranks 1-3, 4-10, 11-30, in sample and
     cross-fitted, as `extended_forecast_train.py`'s `cal_table`.
  7. Build the module's source as `write_model` does (docstring: generated, the study, the 58 days, rows and
     spikes, the calibration; no scikit-learn at runtime). Before writing the file, execute the source in memory
     and compare with scikit-learn on all 112,515 rows: raw chance and calibrated chance within 1e-9, else exit 4.
  8. Write the fixture with `default_rng(19)`, never a case with T = 2026-09-15. Picks, each with its `label`:
     spike with a 4:00/4:05 PM trade (4); spike without one (2, if any exist); no spike with a trade from 4:10 on
     (4); no trade from 4:10 on (3); no 4:00/4:05 PM trade (2); `rel_dv` missing (2); no pre-market trade (2); no
     T-1 after-hours trade (2); T-1 an early close, T = 2026-11-30 (2); no trade by the 3:00 PM bar (2); one
     regular bar by 3:25 (2); a split after T (2, if any exist); and left out, 2 each: split, 15% check, band by
     price, band by T-1 dollar volume, no regular trade by 3:25. A left-out case's `reason` follows the study's
     order: no regular trade, band, split, check. Never a stock-day without a daily bar on T (the study drops
     those 2; a live build always has T's close). Expected values are the study's own arrays, the result from
     `y10`, `hi410` and the last close from the 4:10 bar through 7:55 PM.

`parity` mode (run in Task 2; needs no scikit-learn): put `WT/pipeline/src` first on `sys.path` and import
`advisor.extended.afterhours_rule` and `afterhours_model` from it; for `N` (default 3000) random kept stock-days plus every spike row (never
T = 2026-09-15), run the repo's `reading` (P0), `intraday`, `score`, the model and `evening_result` on the raw
answers and daily frames, and compare with the study: kept, P0, each feature and both chances within 1e-9, and the
result. For 500 random answered stock-days the study left out, `score` must return a reason. Print the counts and
the worst difference; exit 5 on any disagreement.

- [ ] **Step 4: Run the gate and the training**

Run with a Python 3.12 that has scikit-learn 1.9.1, numpy 2.5.3, pandas 3.1.1, scipy 1.18.1 and
pandas-market-calendars 5.5.0 (the session scratchpad's `venv-xp` if it still exists; otherwise create a venv
outside the repo and any synced folder with those versions):
`<sk python> -I -B MAIN/pipeline/.cache/diag/extended_410_train.py train DATA MAIN/pipeline/.cache/diag/extended_410_train.txt WT/pipeline`

Expected: `VERDICT: PASS` for the 16 features with fold A 64 vs 16 and 54, fold B 40 vs 19 and 32, skill +0.0779
and +0.0528; the two files written; "module vs scikit-learn" worst difference under 1e-9.
**If it exits 2, 3 or 4: STOP. Do not go on to Task 2. Report the printed numbers to the coordinator.**

- [ ] **Step 5: Run the tests and ruff** — `tests/unit/test_afterhours_model.py`: PASS. `ruff check src tests`: clean.

- [ ] **Step 6: Commit** the module, the fixture and the test (`feat(extended): the after-hours forecast's frozen
  model`). The script and its `.txt` stay local.

---

### Task 2: The rule: bars, universe, features, orders, result

**Files:**
- Create: `pipeline/src/advisor/extended/afterhours_rule.py`
- Test: `pipeline/tests/unit/test_afterhours_rule.py`, `pipeline/tests/unit/test_afterhours_parity.py`

**Interfaces:**
- Consumes: from `advisor.extended.forecast_rule`: `DailyRow`, `traded_bars(resp, day)`, `spiked(closes, r)`, `BAR`,
  `CHECK_GAP`, `SPLIT_BEFORE`, `ROLL`, `ROLL_MIN`, `REVERSE_SESSIONS`, `CHG_SESSIONS`; from `advisor.extended.rule`:
  `DOLLAR_MIN`; from `advisor.spikes.rule`: `PRICE_MIN`, `PRICE_MAX`, `TOLERANCE`; `afterhours_model.FEATURES`.
- Produces:

```python
CUT_MINUTE = 16 * 60 + 10   # 4:10 PM: the build reads no bar starting at or after it; the result starts with it
R325_MINUTE = 15 * 60 + 25  # the last regular bar the inputs read
P300_MINUTE = 15 * 60       # chg_30m's earlier price: the last close from 4:00 AM through this bar

@dataclass(frozen=True)
class Day410:                      # T's and T-1's traded 5-minute bars as the inputs use them
    reg_n: int                     # T's regular bars with a trade, 9:30 AM through the 3:25 PM bar
    reg_first: float | None        # the first of them (its close)
    reg_last: float | None         # the last of them: the last close by 3:30
    reg_low: float | None          # the lowest and the highest close of them
    reg_high: float | None
    p_300: float | None            # T's last close from 4:00 AM through the 3:00 PM bar
    pre_n: int                     # T's pre-market bars with a trade (4:00 through the 9:25 AM bar)
    pre_last: float | None
    close_last: float | None       # T's last regular close of the whole session: the 15% check only
    prev_reg_last: float | None    # T-1's last regular close (before T-1's own close)
    prev_post_n: int               # T-1's after-hours bars with a trade (its close through the 7:55 PM bar)
    prev_post_last: float | None

@dataclass(frozen=True)
class Scored410:
    features: dict[str, float | None]   # the 16 inputs by name; None is missing
    p0: float                           # the price by 4:10, as traded
    has_ah: bool                        # a trade in the 4:00 or 4:05 PM bar
    t_close: float
    day_change: float | None            # the last close by 3:30 over T-1's close, minus one
    ah_move: float | None               # P0 over T's close, minus one; None without an after-hours trade by 4:10
    dollar_volume: float                # T-1's close x T-1's volume
    dollar_multiple: float | None       # ... over its median of the 20 sessions through T-1

def intraday(resp: Mapping[str, Any], t: date, prev: date, prev_close: time) -> Day410 | None
def score(t: date, t_close: float, p_ah: float | None, day: Day410, rows: Sequence[DailyRow],
          sessions: Sequence[date]) -> Scored410 | str
def movers_order(scored: Mapping[str, Scored410]) -> list[str]
def chance_order(raw: Mapping[str, float], scored: Mapping[str, Scored410]) -> list[str]
def evening_bars(resp: Mapping[str, Any], t: date) -> list[tuple[datetime, float]] | None
def reaches(resp: Mapping[str, Any], t: date) -> bool
def evening_result(bars: Sequence[tuple[datetime, float]], p0: float) -> dict
```

  - `intraday` is None when `traded_bars(resp, t)` is None (no answer). T always closes at 4:00 PM; `prev_close` is
    T-1's own close (1:00 PM after an early close).
  - `score` returns the first reason that applies, in the study's order: `"no_trade"` (`reg_n == 0`), `"band"`,
    `"split"`, `"check"`. `sessions`: NYSE sessions ascending from at least 31 before T through T (and any later
    row's day). `rows` on T give only T's split event; T's close is `t_close`.
  - `movers_order`: the biggest `day_change` first, unknown last, ties by symbol A-Z. `chance_order`: the highest
    raw chance first, ties by the bigger `p0 / t_close - 1`, then symbol A-Z (the study's order).
  - `evening_bars`: T's traded bars from the 4:10 PM bar through the 7:55 PM bar; None for no answer. `reaches`:
    a close (or a null) for every timestamp, and some bar dated T in New York.
  - `evening_result`: no bars -> `{"status": "no_trade", "spiked": False}`; else `{"end_price", "end_change",
    "high_change", "spiked": spiked(closes, p0), "status": "settled"}`, the changes over `p0` minus one, every bar
    in the windows (P0 is not one of them).

The inputs, with `i` = T's place in `sessions`, `c[k]` / `dv[k]` the daily close and close x volume, `cP = c[i-1]`,
`last = day.reg_last`, `ln` the natural log (a ratio that is not a positive finite number, or a missing part, makes
the input None), and `after` = the product of the split ratios dated after T in `rows` (1 in a live build):

| Input | Value |
|---|---|
| `day_chg` | ln(last / cP) |
| `chg_30m` | ln(last / p300), p300 = `day.p_300`, else cP |
| `range_pos` | (last - reg_low) / (reg_high - reg_low); 0.5 when high = low |
| `gap_open` | ln(reg_first / cP) |
| `pre_move`, `pre_n` | ln(pre_last / cP), 0.0 with no pre-market trade; ln(1 + pre_n) |
| `prev_post_move`, `prev_post_n` | ln(prev_post_last / cP), 0.0 with none; ln(1 + prev_post_n) |
| `reg_n` | ln(1 + reg_n) |
| `log_price` | ln(last x after) |
| `log_dv`, `rel_dv` | ln(dv[i-1]); ln(dv[i-1] / median of dv over the 20 sessions through T-1, at least 5 present), None when that median is missing or 0 |
| `chg_5d` | ln(c[i-1] / c[i-6]) |
| `vol_20` | sample s.d. of the daily log returns of the 20 sessions through T-1, at least 5 present |
| `rsplit_30` | 1.0 when a split with ratio under 1 is dated in the 30 sessions through T-1, else 0.0 |
| `ah_move_410` | ln(p0 / t_close) with `p_ah`, else 0.0 |

  Left out: `"band"` when `p0 x after` is outside $0.20-$20.00 (+-1e-9) or `dv[i-1]` is not >= 250,000 (a missing
  T-1 bar included); `"split"` when a split event of any ratio is dated T-5 through T+1 (T+1 only when `rows` hold
  it: a build never does); `"check"` when `abs(cP / prev_reg_last - 1) > 0.15` or
  `abs(t_close / close_last - 1) > 0.15` (an unknown 5-minute close is not checked).

- [ ] **Step 1: Write the failing tests**

`tests/unit/test_afterhours_rule.py`, with `FRI, T = date(2026, 12, 4), date(2026, 12, 7)`, `et(day, hh, mm)` as
the other extended tests and `answer(bars)` building a spark response from `(day, hh, mm, close)`:

```python
SESSIONS = sessions_between(date(2026, 8, 20), T)
ROWS = [DailyRow(d, 2.00, 1_000_000.0) for d in SESSIONS[-41:-1]]  # the 40 sessions through FRI
BARS = [(FRI, 15, 55, 1.90), (FRI, 16, 0, 1.95), (FRI, 19, 55, 2.05), (FRI, 20, 0, 9.0),
        (T, 4, 0, 2.10), (T, 9, 25, 2.20), (T, 9, 30, 2.00), (T, 12, 0, 2.60), (T, 15, 0, 2.40), (T, 15, 25, 2.50),
        (T, 15, 30, 2.70), (T, 15, 55, 2.80), (T, 16, 0, 2.85), (T, 16, 5, 2.90), (T, 16, 10, 9.0)]
DAY = Day410(reg_n=4, reg_first=2.00, reg_last=2.50, reg_low=2.00, reg_high=2.60, p_300=2.40, pre_n=2,
             pre_last=2.20, close_last=2.80, prev_reg_last=1.90, prev_post_n=2, prev_post_last=2.05)

def test_intraday_reads_t_through_the_3_25_bar_and_t_minus_1s_evening():
    assert intraday(answer(BARS), T, FRI, time(16, 0)) == DAY

def test_bars_from_4_10_on_and_the_live_tick_change_nothing():
    later = BARS + [(T, 16, 15, 9.0), (T, 19, 55, 9.0)]
    tick = answer(later)
    tick["timestamp"].append(int(et(T, 16, 12).timestamp()) + 30)
    tick["indicators"]["quote"][0]["close"].append(9.0)
    assert intraday(tick, T, FRI, time(16, 0)) == DAY

def test_after_an_early_close_t_minus_1s_after_hours_start_at_1_pm():
    bars = [(FRI, 12, 55, 1.90), (FRI, 13, 0, 1.95), (FRI, 15, 55, 2.05), (T, 9, 30, 2.00)]
    got = intraday(answer(bars), T, FRI, time(13, 0))
    assert (got.prev_reg_last, got.prev_post_n, got.prev_post_last) == (1.90, 2, 2.05)

def test_score_gives_the_16_inputs_and_what_the_card_shows():
    got = score(T, 2.80, 2.90, DAY, ROWS, SESSIONS)
    assert list(got.features) == list(afterhours_model.FEATURES)
    want = {"day_chg": log(1.25), "chg_30m": log(2.5 / 2.4), "range_pos": 0.5 / 0.6, "gap_open": 0.0,
            "pre_move": log(1.1), "pre_n": log(3), "prev_post_move": log(1.025), "prev_post_n": log(3),
            "reg_n": log(5), "log_price": log(2.5), "log_dv": log(2e6), "rel_dv": 0.0, "chg_5d": 0.0,
            "vol_20": 0.0, "rsplit_30": 0.0, "ah_move_410": log(2.9 / 2.8)}
    assert got.features == pytest.approx(want, abs=1e-12)
    assert (got.p0, got.has_ah, got.t_close, got.dollar_volume, got.dollar_multiple) == (2.90, True, 2.80, 2e6, 1.0)
    assert got.day_change == pytest.approx(0.25) and got.ah_move == pytest.approx(2.9 / 2.8 - 1)

def test_without_a_4_00_or_4_05_trade_p0_is_ts_close():
    got = score(T, 2.80, None, DAY, ROWS, SESSIONS)
    assert (got.p0, got.has_ah, got.ah_move, got.features["ah_move_410"]) == (2.80, False, None, 0.0)
```

One test each, by name, for: `"no_trade"` (`reg_n=0`); `"band"` at P0 0.19 and 20.01, kept at 0.20 and 20.00, and
the band read on P0, not on `reg_last`; `"band"` at a T-1 dollar volume of 249,999 and with no T-1 daily row;
`"split"` for an event on T-5, on T (a row on T with a NaN close) and on T+1, kept for T-6; `"check"` for T-1's
daily close 16% from `prev_reg_last` and for `t_close` 16% from `close_last`, kept at 15% and with either 5-minute
close None; a zero 20-session median giving `rel_dv` None and `dollar_multiple` None; `p_300` None taking T-1's
close; `movers_order` (unknown `day_change` last, ties A-Z); `chance_order` (ties by the bigger 4:10 move, then
A-Z); `evening_bars` (the 4:05 PM bar left out, the 4:10 and 7:55 PM bars in, an 8:00 PM bar out); `reaches` (false
for fewer closes than timestamps, and for an answer whose bars are all dated after T); and:

```python
def test_the_evenings_result_from_the_4_10_price():
    bars = [(et(T, 16, 10), 3.0), (et(T, 16, 20), 3.2), (et(T, 17, 0), 3.1), (et(T, 19, 55), 3.3)]
    assert evening_result(bars, 2.9) == {"end_price": 3.3, "end_change": pytest.approx(3.3 / 2.9 - 1),
                                         "high_change": pytest.approx(3.3 / 2.9 - 1), "spiked": True, "status": "settled"}
    quiet = [(b, p) for (b, _), p in zip(bars, [3.2, 3.0, 3.0, 3.2], strict=True)]
    assert evening_result(quiet, 2.9)["spiked"] is False  # never 2 of 3 in a row
    assert evening_result(bars[:2], 2.9)["spiked"] is False  # fewer than 3 traded bars
    assert evening_result([], 2.9) == {"status": "no_trade", "spiked": False}
```

`tests/unit/test_afterhours_parity.py`, over the fixture's cases:

```python
def _p_ah(case, t):  # the live reader of P0: the lists' Reading, cut at 4:10 PM
    meta = {"regularMarketPrice": case["t_close"], "regularMarketTime": int(et(t, 16, 0).timestamp())}
    return reading({"meta": meta, **case["spark"]}, t, post_window(t, et(t, 16, 10))).price

def _scored(case):
    t, prev = date.fromisoformat(case["t"]), date.fromisoformat(case["prev"])
    rows = [DailyRow(date.fromisoformat(d), c, v, s) for d, c, v, s in case["daily"]]
    day = intraday(case["spark"], t, prev, time.fromisoformat(case["prev_close"]))
    return score(t, case["t_close"], _p_ah(case, t), day, rows, sessions_between(rows[0].day, max(t, rows[-1].day)))
```

  - `test_each_stock_days_inputs_and_chances_match_the_study_to_1e_9` (every case): a left-out case returns its
    `reason`; a kept one has `_p_ah` equal to `expected["p_ah"]`, every feature within 1e-9 (None where expected is
    null), `raw_chance` and `chance` within 1e-9.
  - `test_each_stock_days_shown_values_match_the_studys` (kept): `p0`, `day_change`, `ah_move`, `dollar_volume`,
    `dollar_multiple`.
  - `test_each_stock_days_result_matches_the_studys` (kept): `evening_result(evening_bars(case["spark"], t),
    expected["p0"])` equals `expected["result"]` (status and spiked exactly, the changes within 1e-9).

- [ ] **Step 2: Run them to see them fail** — both files: an import error (no `afterhours_rule`).
- [ ] **Step 3: Implement `afterhours_rule.py`** from the Interfaces block and the table above; module docstring
  states the rules as `forecast_rule.py`'s does and ends "Nothing here orders anything or says what a price will
  do."
- [ ] **Step 4: Run the tests** — both files and `tests/unit/test_extended_forecast_rule.py`: PASS. Ruff clean.
- [ ] **Step 5: Wide parity on the cached days (local)** — with `PY` (no scikit-learn needed):
  `"$PY" -I -B MAIN/pipeline/.cache/diag/extended_410_train.py parity DATA MAIN/pipeline/.cache/diag/extended_410_parity.txt WT/pipeline`
  Expected: 0 disagreements over the 3,000 sampled stock-days and every spike row, worst feature difference under
  1e-9, and a reason for all 500 left-out stock-days. A disagreement is a bug in the rule (or in the script's
  comparison): fix it before going on; if the study's own numbers look wrong, stop and report.
- [ ] **Step 6: Commit** (`feat(extended): the after-hours forecast's inputs, orders and result`).

---

### Task 3: Migration 0028 and the store

**Files:**
- Create: `supabase/migrations/0028_afterhours_forecast.sql`, `pipeline/src/advisor/extended/afterhours_store.py`
- Test: `pipeline/tests/integration/test_schema.py` (add), `pipeline/tests/integration/test_afterhours_db.py`
  (create; Task 4 adds the job's tests to it)

**Interfaces:**
- Produces (store; functions take an open autocommit connection, the caller holds the transaction; SQL names come
  only from the column tuples, as `forecast_store.py`):

```python
DAY_COLUMNS = ("day", "cutoff", "universe", "answered", "in_band", "scored", "partial", "missed", "model_version")
ROW_COLUMNS = ("day", "symbol", "name", "chance_rank", "move_rank", "chance", "raw_chance", "p0", "p0_at", "t_close",
               "day_change", "ah_move", "dollar_volume", "dollar_multiple")
SETTLE_FIELDS = ("end_price", "end_change", "high_change", "spiked", "status")

def night_stored(conn, day: date) -> bool                      # a built night or a missed marker
def insert_night(conn, night: Mapping, rows: Sequence[Mapping]) -> int | None   # None: already there, nothing written
def mark_missed(conn, day: date, cutoff: datetime, model_version: str) -> bool  # True when the marker went in now
def nights_to_settle(conn, through: date) -> list[dict]        # built, not settled, day <= through; oldest first
def open_rows(conn, through: date) -> list[dict]               # id, day, symbol, p0 (float); by day, then symbol
def settle_row(conn, id: int, **fields) -> None
def close_night(conn, day: date) -> bool                       # settled_at once none of its rows is open
def check_counts(conn, nights: int = 20) -> dict               # {"nights", "complete", "model", "movers"}
```

  `check_counts` reads the first `nights` built nights by day (`missed` false): `nights` = how many there are;
  `complete` = how many are complete, a night being complete when `settled_at` is set, or it has at least one row
  with `chance_rank <= 10` or `move_rank <= 10` and none of those rows is open; `model` / `movers` = rows with
  `spiked` true among `chance_rank <= 10` / `move_rank <= 10` of those nights.

- [ ] **Step 1: Write the failing tests**

In `test_schema.py`, beside the Pre-market forecast's two tests and with the same assertions on the new tables:
`test_afterhours_tables_are_owner_read_pipeline_write` and
`test_an_afterhours_night_keeps_one_row_per_symbol_and_rank_and_goes_with_its_night` (chance rank 31 and move rank
11 refused, a row with neither rank refused, `p0 = 0` refused, status `'late'` refused, the five statuses accepted,
deleting the night deletes its rows).

In `test_afterhours_db.py` (fixture `db`; T = Mon 2026-12-07):
  - `test_a_night_is_stored_once`: `insert_night` returns the row count, then None for the same day with nothing
    written; `night_stored` true; a `ValueError` for a column outside `DAY_COLUMNS` / `ROW_COLUMNS`.
  - `test_a_missed_marker_goes_in_once_and_is_never_a_night_to_settle`: `mark_missed` True then False;
    `night_stored` true; `nights_to_settle` and `check_counts` leave it out; `mark_missed` False for a built night.
  - `test_open_rows_and_closing_a_night`: `open_rows(T)` gives `id, day, symbol, p0`; `close_night` False while a
    row is open, True once none is, False the second time; a night after `through` is not returned.
  - `test_the_check_counts_the_first_20_built_nights`: 21 built nights; night 3 with an open rank-25 row but its
    top 10 and movers settled is complete; a night with no rows is complete only once `settled_at` is set; a
    missed marker dated before them does not take a place; `model` and `movers` count `spiked` rows of ranks 1-10
    only, over the first 20, not the 21st.

- [ ] **Step 2: Run them to see them fail** — `tests/integration/test_schema.py
  tests/integration/test_afterhours_db.py`: the schema tests fail (no such table), the store tests on the import.

- [ ] **Step 3: Write the migration** `supabase/migrations/0028_afterhours_forecast.sql`

```sql
-- After-hours forecast: a display-only list, built from 4:10 PM ET on a full US session day T, of the cheap US
-- stocks a model of T's trading and the first ten minutes after the close gives the highest chance to spike between
-- 4:10 and 8:00 PM (owner 2026-12-09; study extended_410_confirm.py, model M410 without earn). One
-- afterhours_forecast_days row per night; its stocks in afterhours_forecast: the 30 highest chances (chance_rank)
-- and the 10 biggest movers at 3:30 PM (move_rank), one row per stock in either. A run from 8:30 PM ET settles each
-- row from the price by 4:10 (P0). Nothing here places an order.
-- Spec: docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md
-- Units: day_change, ah_move, end_change and high_change are fractions (0.32 is +32%); chance and raw_chance are
-- 0-1; dollar_volume is US dollars; prices are US dollars as they traded.
create table afterhours_forecast_days (
  day date primary key,             -- T: a session with a 4:00 PM close
  cutoff timestamptz not null,      -- 4:10 PM ET on T: no bar starting at or after it was read
  built_at timestamptz not null default now(),  -- when the forecast was stored (a missed night: when it was marked)
  universe int not null default 0,  -- active US stocks asked
  answered int not null default 0,  -- of those, the ones Yahoo answered with a close on T
  in_band int not null default 0,   -- of those: a trade by 3:25 PM, P0 $0.20-$20, T-1 dollar volume >= $250,000
  scored int not null default 0,    -- of those: no split T-5..T, daily closes within 15% of the 5-minute ones
  partial boolean not null default false,  -- Yahoo answered for fewer than 80% (quotes, or daily bars on T-1)
  missed boolean not null default false,   -- no forecast: not built by 4:45 PM ET; a marker with no stocks
  model_version text not null,      -- afterhours_model.VERSION
  settled_at timestamptz
);

create table afterhours_forecast (
  id bigint generated always as identity primary key,
  day date not null references afterhours_forecast_days (day) on delete cascade,
  symbol text not null,
  name text,
  chance_rank int check (chance_rank between 1 and 30),  -- by the model's chance, highest first
  move_rank int check (move_rank between 1 and 10),      -- the biggest change from T-1's close by 3:30 PM
  chance numeric not null check (chance between 0 and 1),          -- calibrated: the chance shown
  raw_chance numeric not null check (raw_chance between 0 and 1),  -- the model's own
  p0 numeric not null check (p0 > 0),  -- the price by 4:10: the last traded close of the 4:00 and 4:05 PM bars, else T's close
  p0_at timestamptz not null,       -- the end of that bar, or T's 4:00 PM close
  t_close numeric not null,         -- T's close
  day_change numeric,               -- the last close by 3:30 PM over T-1's close, minus one
  ah_move numeric,                  -- P0 over T's close, minus one (null: no after-hours trade by 4:10)
  dollar_volume numeric not null,   -- T-1's dollar volume
  dollar_multiple numeric,          -- ... over its median of the 20 sessions through T-1
  end_price numeric,                -- the last after-hours close through the 7:55 PM bar
  end_change numeric,               -- end_price over P0, minus one
  high_change numeric,              -- the highest close from the 4:10 PM bar on over P0, minus one
  spiked boolean,                   -- 3 consecutive traded bars from 4:10 PM with 2 closes >= 1.10 x P0; false on no_trade
  status text not null default 'open'
    check (status in ('open', 'settled', 'no_trade', 'void', 'no_price')),
  created_at timestamptz not null default now(),
  check (chance_rank is not null or move_rank is not null),
  unique (day, symbol),
  unique (day, chance_rank),
  unique (day, move_rank)
);

alter table afterhours_forecast_days enable row level security;
alter table afterhours_forecast enable row level security;
create policy owner_read on afterhours_forecast_days for select to authenticated using ((select public.is_owner()));
create policy owner_read on afterhours_forecast for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on afterhours_forecast_days for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on afterhours_forecast for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on afterhours_forecast_days, afterhours_forecast to pipeline_rw;
```

- [ ] **Step 4: Implement `afterhours_store.py`.**
- [ ] **Step 5: Run the tests** — `tests/integration/test_schema.py tests/integration/test_afterhours_db.py`: PASS.
  Ruff clean.
- [ ] **Step 6: Commit** (`feat(extended): migration 0028 and the after-hours forecast's store`).

---

### Task 4: The job

**Files:**
- Create: `pipeline/src/advisor/extended/afterhours.py`
- Test: `pipeline/tests/unit/test_afterhours_job.py`, `pipeline/tests/integration/test_afterhours_db.py` (add)

**Interfaces:**
- Consumes: Task 1's model, Task 2's rule, Task 3's store; `scan.reading`, `scan.post_window`, `scan.yahoo_scan`,
  `Scan`; from `advisor.extended.forecast`: `yahoo_daily` (daily rows through `end`, the row on `end` kept without a
  close) and `DAILY_REACH`, `SPLIT_REACH`, `MAX_RANGE_DAYS`, `ERROR_CHARS`; `rule.FAILED_BELOW`, `PARTIAL_BELOW`;
  `spikes.live.GIVE_UP` (5); `schedule.market_close_et`, `previous_sessions`, `sessions_after`, `sessions_between`.
  `forecast.py` itself is not edited.
- Produces:

```python
DUE_FROM, SCAN_FROM, BUILD_BY, SETTLE_FROM = dtime(16, 10), dtime(16, 11), dtime(16, 45), dtime(20, 30)
CUTOFF = dtime(16, 10)
CHANCE_TOP, MOVERS_TOP, CHECK_NIGHTS = 30, 10, 20
MISSING = "tables missing: apply migration 0028"

@dataclass(frozen=True)
class Night:
    day: date
    cutoff: datetime   # 4:10 PM ET on T

def due_night(now_utc: datetime) -> Night | None      # today is a 4:00 PM-close session and DUE_FROM <= now < BUILD_BY
def missed_night(now_utc: datetime) -> date | None    # the latest 4:00 PM-close session whose 4:45 PM has passed
def settled_through(now_utc: datetime) -> date        # the latest session whose 8:30 PM has passed
def night_rows(night: Night, quotes: Mapping[str, Reading], scored: Mapping[str, Scored410],
               names: Mapping[str, str | None]) -> list[dict]
def build(conn, night: Night, universe: Sequence[Listing], scanner: Scanner, daily: DailyFetch, now: Clock) -> dict
def row_result(row: Mapping[str, Any], resp: Mapping[str, Any] | None,
               events: Mapping[str, Sequence[tuple[date, float]]] | None, gave_up: bool, late: bool) -> dict
def settle(conn, now_utc: datetime, spark: Spark, daily: DailyFetch) -> dict
def run_job(conn, now_utc: datetime, *, scanner=None, spark=None, daily=None, now=None,
            sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic) -> dict
def main() -> int
```

  `Scanner`, `Spark`, `DailyFetch`, `Clock` as `forecast.py` types them.

**Behaviour the tests pin (decisions the spec leaves to the builder are marked [call]):**
- `run_job`, in order: (1) `store.night_stored` is the first statement, so missing tables raise
  `psycopg.errors.UndefinedTable` before any fetch and `main` prints `{"skipped": MISSING}` and returns 0. (2) The
  night due and not stored is built first [call: the build is due for 35 minutes, the settle can wait]: if `now()`
  is before `SCAN_FROM`, `sleep` the difference, then `build`. (3) With nothing built: if `missed_night` is not
  stored, `store.mark_missed` it and set `summary["missed"]` to its ISO day [call: the marker row is what makes
  "names the missed night once" true]; `summary["skipped"] = "nothing due"`. (4) `settle`, inside try/except: any
  error but `UndefinedTable` is logged and named under `settle_failed`. (5) `seconds`. `main` returns 1 when the
  summary has `failed` or `settle_failed`.
- `build`: one `scanner(symbols)` pass (the lists' two-day query). Per answer: `quote = reading(resp, T,
  post_window(T, night.cutoff))` (None: not answered); `p_ah = quote.price`; `day = intraday(resp, T, prev,
  market_close_et(prev))` with `prev` the session before T. Daily bars are asked, `daily(asked, T - DAILY_REACH,
  T)`, only for answered stocks with `day.reg_n > 0` and `quote.price or quote.base_close` in the price band. Then
  `score(T, quote.base_close, p_ah, day, rows, sessions)`. An answer of an unforeseen shape, or a score that
  raises, is logged and counted (`dropped["error"]`), never fatal. Failures (nothing written, `failed` names why):
  no active US stocks; `answered < FAILED_BELOW x universe`; the daily fetch raising; fewer than `FAILED_BELOW` of
  the stocks asked holding a daily bar on T-1; `now() >= BUILD_BY` after the scan or just before the write ("the
  build ran past 4:45 PM"). `partial` below `PARTIAL_BELOW` of either. Stored in one transaction; `insert_night`
  returning None sets `already_stored`. Summary keys: `universe`, `answered`, `asked_daily`, `daily_on_prev`,
  `in_band` (scored + split + check), `dropped` (`split`, `check`, `error`), `scored`, `partial`, `built`, `listed`.
- `night_rows`: `p0_at` = the quote's `price_at` (4:05 or 4:10 PM), else 4:00 PM on T; `name` = Yahoo's, else the
  universe's; rows ordered by chance rank, then move rank.
- `settle`: `through = settled_through(now_utc)`; one `spark(symbols, f"{reach}d")` pass for the open rows' stocks
  (`reach` as `forecast.settle`); a row is `late` when its day is before today's New York date. Only late rows
  need the split check [call: on T itself no event dated after T can be known]: one `daily(symbols, oldest -
  SPLIT_REACH, today)` call for the late rows that `reaches`. `row_result`: `resp` None or not `reaches(resp, T)`
  -> wait, `no_price` once `gave_up` (`sessions_after(US, T, GIVE_UP) <= through`); late and the split check
  missing for the symbol -> wait / `no_price`; late and an event dated after T -> `void`; else
  `evening_result(evening_bars(resp, T), p0)`. Errors are named as `forecast.settle` names them (`settle_error`,
  `settle_split_error`, `settle_unreadable`, `settle_unchecked`). Writes in one transaction, then
  `store.close_night` for each night due. `store.check_counts` is read before the writes and after them; when the
  check becomes ready in this run (`nights == 20 and complete == 20` after, not before) the counts carry
  `"check_20": {"model": N, "movers": M, "passed": N > M}`.

- [ ] **Step 1: Write the failing unit tests** `tests/unit/test_afterhours_job.py` (fakes for the scan, the daily
  fetch, the clock and sleep; `FRI, T, T1 = date(2026, 12, 4), date(2026, 12, 7), date(2026, 12, 8)`,
  `WED, THANKS, BLACK_FRI, MON = date(2026, 11, 25), date(2026, 11, 26), date(2026, 11, 27), date(2026, 11, 30)`)

```python
@pytest.mark.parametrize(("now", "expected"), [
    (et(T, 15, 10), None), (et(T, 16, 9, 59), None),
    (et(T, 16, 10), Night(T, et(T, 16, 10))), (et(T, 16, 25), Night(T, et(T, 16, 10))),
    (et(T, 16, 44, 59), Night(T, et(T, 16, 10))), (et(T, 16, 45), None), (et(T, 17, 10), None),
    (et(BLACK_FRI, 16, 10), None),              # a 1 PM close: no list
    (et(THANKS, 16, 10), None), (et(date(2026, 12, 5), 16, 10), None),
    (et(date(2026, 7, 6), 16, 10), Night(date(2026, 7, 6), et(date(2026, 7, 6), 16, 10))),  # summer time
])
def test_the_night_due(now, expected):
    assert due_night(now.astimezone(UTC)) == expected

@pytest.mark.parametrize(("now", "expected"), [
    (et(T, 15, 10), FRI), (et(T, 16, 44, 59), FRI), (et(T, 16, 45), T), (et(T, 17, 10), T), (et(T1, 9, 0), T),
    (et(T1, 16, 45), T1), (et(BLACK_FRI, 17, 0), WED), (et(MON, 10, 0), WED),
])
def test_the_night_missed(now, expected):
    assert missed_night(now.astimezone(UTC)) == expected

@pytest.mark.parametrize(("now", "through"), [
    (et(T, 20, 29, 59), FRI), (et(T, 20, 30), T), (et(T1, 9, 0), T), (et(date(2026, 12, 5), 12, 0), FRI),
])
def test_a_night_settles_from_8_30_pm_on_t(now, through):
    assert settled_through(now.astimezone(UTC)) == through

def test_the_windows_and_the_sizes():
    assert (DUE_FROM, SCAN_FROM, BUILD_BY, SETTLE_FROM, CUTOFF) == (time(16, 10), time(16, 11), time(16, 45), time(20, 30), time(16, 10))
    assert (CHANCE_TOP, MOVERS_TOP, CHECK_NIGHTS, MISSING) == (30, 10, 20, "tables missing: apply migration 0028")
```

By name, each with the one assertion its name states (build tests use a `conn` that fails on use unless a write is
expected, as `test_extended_forecast_job.py` does):
  - `test_p0_is_the_last_traded_close_of_the_4_00_and_4_05_bars_else_ts_close`: 4:00 at 2.0 and 4:05 at 2.2 ->
    `p0` 2.2, `p0_at` 4:10 PM; only 4:00 at 3.1 -> 3.1, 4:05 PM; neither -> T's close, 4:00 PM, `ah_move` None.
  - `test_a_bar_from_4_10_on_or_off_the_grid_changes_no_stored_row`: the same answers plus a 4:10 bar at 5x the
    price, a 4:20 bar and a tick at 4:12:30 give identical rows.
  - `test_daily_bars_are_asked_only_for_stocks_in_the_price_band_with_a_trade_by_3_25`, and they are asked from
    `T - DAILY_REACH` through `T`.
  - `test_ts_close_is_the_scans_and_never_the_daily_bars`; `test_a_split_on_t_in_the_daily_bars_drops_the_stock`.
  - `test_too_few_answers_fails_and_writes_nothing`; `test_too_few_daily_bars_on_t_minus_1_fails`;
    `test_a_daily_fetch_error_fails_with_its_name`; `test_no_active_us_stocks_fails`;
    `test_a_build_past_4_45_writes_nothing` (the clock at 4:45:00 after the scan; and at 4:44 after the scan but
    4:45 before the write); `test_under_80_percent_answered_is_stored_partial`;
    `test_one_stocks_odd_answer_is_counted_and_the_others_still_score`.
  - `test_the_stored_rows_are_the_30_highest_chances_and_the_10_biggest_movers_at_3_30`: 45 scored stocks with
    `afterhours_model.raw_chance` patched; chance ranks 1-30, move ranks 1-10, one row per stock in either, ties as
    Task 2's orders, `chance` and `raw_chance` both stored.
  - `row_result`: on T without a split check it settles; a late row waits without the check and is `no_price`
    once given up; a split dated after T voids a late row and one dated on T or before does not; an answer that
    does not reach T waits, then `no_price`, never `no_trade`; bars only before 4:10 PM give `no_trade`.
  - `run_job` / `main`: `test_it_waits_until_4_11_before_the_scan` (now 4:10:20 -> `sleep(40.0)`, then the scan);
    `test_started_after_4_11_it_does_not_wait`; `test_a_failed_settle_is_named_and_the_night_is_still_built`;
    `test_main_exits_0_and_says_so_while_the_tables_are_missing`; `test_main_exits_1_on_a_failed_build`;
    `test_main_exits_1_on_a_failed_settle`; `test_main_exits_0_when_nothing_is_due`.

- [ ] **Step 2: Add the failing database tests** to `tests/integration/test_afterhours_db.py` (made-up stocks AAA
  to FFF; the fakes record what they were asked):
  - `test_the_night_is_built_once_at_4_11_and_never_rebuilt`: a run at 4:11 PM stores the night and its rows; a
    run at 4:25 PM is `nothing due`, asks no scan and names no missed night.
  - `test_outside_the_window_nothing_is_built_and_a_missed_night_is_named_once`: at 3:10 PM on T (Friday's night
    stored) nothing is written; at 5:10 PM with T not stored the summary has `"missed": "2026-12-07"` and exit 0;
    the next run does not name it; the marker has `missed` true and no rows; with T stored, the 5:10 PM run writes
    nothing.
  - `test_no_night_and_no_marker_on_an_early_close_day`: runs at 1:10, 4:10 and 5:10 PM on 2026-11-27 with
    Wednesday's night stored write nothing.
  - `test_the_evening_settles_from_8_30_pm`: at 8:29 PM nothing is asked; at 8:30 PM AAA (closes 1.12 and 1.15 x P0
    in three bars from 4:10) is `settled` and spiked with its end and high, BBB is `settled` and not spiked, CCC
    (trades at 4:00 and 4:05 PM only) is `no_trade`, the night has `settled_at`, and no daily call was made.
  - `test_a_late_settle_voids_a_split_and_gives_up_after_5_sessions`: a row open on T1 with a split dated T1 is
    `void`; a row whose answer never reaches T waits on T1 and is `no_price` from the 5th session after T.
  - `test_the_20_night_check_is_stated_once`: 19 complete nights seeded by SQL and the 20th settled by the job ->
    that summary has `check_20` with the counts and `passed` (a tie is `False`); the next run has no `check_20`.
  - `test_the_job_skips_while_migration_0028_is_missing`: with both tables dropped, `main` prints `MISSING`,
    returns 0 and asks nothing.

- [ ] **Step 3: Run them to see them fail** — an import error (no `advisor.extended.afterhours`).
- [ ] **Step 4: Implement `afterhours.py`**; module docstring in `forecast.py`'s style (what is due when, the
  build, the failures, the settle, the check, how to run it, the exit codes, "Display only"), naming the spec.
- [ ] **Step 5: Run the tests** — `tests/unit/test_afterhours_job.py tests/integration/test_afterhours_db.py
  tests/unit/test_extended_forecast_job.py tests/integration/test_extended_forecast_db.py`: PASS. Ruff clean.
- [ ] **Step 6: Commit** (`feat(extended): the after-hours forecast job`).

---

### Task 5: The schedule

**Files:**
- Modify: `supabase/manual/extended_dispatch_cron.sql`, `.github/workflows/extended.yml`
- Test: `pipeline/tests/unit/test_extended_workflow.py`

**Interfaces:**
- Consumes: `python -m advisor.extended.afterhours` (Task 4).
- Produces: nothing later tasks use.

- [ ] **Step 1: Change the tests first**
  - The workflow's crons: the six existing lines plus `'cron: "10 20 * * 1-5"'`, `"10 21 * * 1-5"`,
    `"25 20 * * 1-5"`, `"25 21 * * 1-5"`; `WORKFLOW.count("cron:") == 10`.
  - `WORKFLOW.count("secrets.") == WORKFLOW.count("DATABASE_URL: ${{ secrets.DATABASE_URL }}") == 3`.
  - `test_the_after_hours_forecast_runs_first_and_the_others_run_even_when_it_fails`: the index of
    `run: uv run python -m advisor.extended.afterhours` is before the lists' and the Pre-market forecast's, and
    `if: ${{ !cancelled() }}` appears between the new step's `run:` and the lists' `run:`.
  - The SQL: `cron.schedule('extended-dispatch-afterhours', '10 20,21 * * 1-5', {call})` and
    `cron.schedule('extended-dispatch-afterhours-retry', '25 20,21 * * 1-5', {call})`;
    `SQL.count("cron.schedule(") == 6`; both names in the `cron.unschedule` list; the text `0028` in the header.
- [ ] **Step 2: Run to see them fail** — `tests/unit/test_extended_workflow.py`: FAIL on the new assertions.
- [ ] **Step 3: Edit the two files**
  - Workflow: the four crons with comments (20:10 UTC = 4:10 PM EDT, 21:10 = 4:10 PM EST, the :25 pair the
    retry); a first step "Settle and build the after-hours forecast" with `DATABASE_URL` and
    `run: uv run python -m advisor.extended.afterhours`, placed before the lists' step [call: its build has a
    35-minute window]; `if: ${{ !cancelled() }}` added to the lists' step so a failed build does not skip it; the
    header comment says what the new step does and when.
  - SQL: the two `cron.schedule` lines, the two `cron.unschedule` names, and header comments: 4:10 PM ET and a
    4:25 PM retry in both offsets (the run an hour off finds nothing due), the evening settle rides the existing
    9:10 PM dispatch, and "apply `supabase/migrations/0028_afterhours_forecast.sql` first; until then the job
    exits 0 with skipped".
- [ ] **Step 4: Run the tests** — PASS.
- [ ] **Step 5: Commit** (`feat(extended): start the after-hours forecast at 4:10 PM New York time`).

---

### Task 6: Web: types, copy, pure functions and the loader

**Files:**
- Create: `web/lib/afterhours-forecast.ts`, `web/lib/data/afterhours-forecast.ts`
- Modify: `web/lib/extended-forecast.ts` (parameter types only), `web/lib/extended-now.ts`
- Test: `web/lib/afterhours-forecast.test.ts`, `web/lib/data/afterhours-forecast.test.ts`,
  `web/lib/extended-now.test.ts` (add)

**Interfaces:**
- Consumes (shared with the Pre-market card, by widening parameter types in `lib/extended-forecast.ts`, behaviour
  unchanged and its tests unedited): `scoredLabel(night: Pick<ForecastNight, 'cutoff' | 'scored'>, shown)`,
  `footLine(night: Pick<ForecastNight, 'inBand' | 'scored' | 'answered' | 'universe'>)`,
  `shownRows<T extends Pick<ForecastRow, 'chanceRank'>>(rows: T[]): T[]`, and with
  `TallyRow = Pick<ForecastRow, 'day' | 'chanceRank' | 'moveRank' | 'status' | 'spiked' | 'endChange'>` and
  `TallyNight = Pick<ForecastNight, 'day' | 'settledAt'>` (both exported): `inRecord(night: TallyNight, rows:
  TallyRow[])`, `tallyOf(rows: TallyRow[], nights: TallyNight[], group)`, `nightTally(rows: TallyRow[], group)`.
  Also `chanceText`, `shareOf`, `NONE_SCORED_LINE`, `PARTIAL_LINE`, `ForecastStatus`, `TOP`.
- Produces (`lib/afterhours-forecast.ts`):

```ts
export interface AhNight { day: string; cutoff: string; builtAt: string; universe: number; answered: number; inBand: number; scored: number; partial: boolean; settledAt: string | null }
export interface AhRow { day: string; symbol: string; name: string | null; chanceRank: number | null; moveRank: number | null; chance: number; p0: number; p0At: string; tClose: number; dayChange: number | null; ahMove: number | null; dollarVolume: number; dollarMultiple: number | null; endChange: number | null; spiked: boolean | null; status: ForecastStatus }
export interface AhData { nights: { night: AhNight; rows: AhRow[] }[]; history: AhRow[]; allNights: AhNight[] }  // newest first; missed markers never loaded
export const AH_LINE, AH_PAGE_LINE, AH_EMPTY_LINE, AH_RECORD_LINE, AH_OVER_LINE: string
export const AH_NOTES: readonly string[]
export const CHECK_NIGHTS = 20
export const ahTitle: (night: AhNight) => string
export const ahWhyLines: (row: AhRow) => [string, string]
export const ahFootLine: (night: AhNight) => string
export type AhResult = { kind: 'spiked' | 'no_spike'; end: number | null } | { kind: 'no_trade' | 'void' | 'no_price' | 'open' }
export function ahResultOf(row: AhRow): AhResult
export const AH_RESULT_LABEL: Record<AhResult['kind'], string>
export const ahEndLine: (end: number) => string
export const afterHoursOver: (at: string, day: string) => boolean   // from 8:00 PM New York on `day`, or a later day
export type AhNow = { kind: 'blank' | 'over' | 'none' | 'no_trade_yet' } | { kind: 'price'; price: number; change: number }
export function afterhoursNow(row: AhRow, quote: NowQuote | undefined, o: { asked: boolean; over: boolean; day: string }): AhNow
export type AhCheck = { kind: 'counting'; done: number } | { kind: 'passed' | 'failed'; model: number; movers: number }
export function checkOf(nights: AhNight[], rows: AhRow[]): AhCheck
export const checkLine: (check: AhCheck) => string
export function isMissingAfterhours(error: unknown): boolean   // 42P01 or PGRST205 naming 'afterhours_forecast'
```

- Produces (`lib/extended-now.ts`): `afterhoursSchedule(day: string, now: string): { updates: Updates; next: number
  | null }`: on New York day `day` before 8:00 PM, `{ updates: 'minute', next: AUTO_EVERY }`; otherwise
  `{ updates: null, next: null }`.
- Produces (`lib/data/afterhours-forecast.ts`): `loadAfterhours(supabase: Supabase): Promise<AhData | null>`, as
  `loadForecast`: the newest 7 nights, every night, and every night's chance ranks 1-10 and movers; every query
  on `afterhours_forecast_days` filters `missed = false`; `raw_chance` is never selected; null when the tables are
  missing; any other error throws.

**The copy** (the first is the spec's, verbatim):
- `AH_LINE`: "Cheap US stocks most likely to spike in after hours, by a model of the day's trading and the first ten
  minutes after the close: the 10 highest chances. A spike: 2 of 3 traded five-minute bars 10% or more above the
  4:10 PM price, by 8 PM. A forecast, not a promise; nothing is ordered."
- `AH_PAGE_LINE`: "First, two forecasts: from 4:10 PM the cheap US stocks most likely to spike in after hours, and
  after 8 PM those most likely to spike in the next pre-market. Below them, cheap US stocks trading at least 10%
  above the last close before the open or after the close: the 10 biggest moves, listed twice a trading day, moves
  already happening. Nothing is ordered."
- `AH_EMPTY_LINE`: "The first forecast is built at 4:10 PM New York time on a trading day."
- `AH_OVER_LINE`: "After hours over."
- `AH_RECORD_LINE`: "Settled nights only, each from the 4:10 PM price. A stock with no trade from 4:10 PM on counts
  as no spike; one that split is left out, and so is one Yahoo never priced. Median at 7:55: the last after-hours
  price against the 4:10 PM price, over the names that traded from 4:10 PM on."
- `ahTitle`: "Wednesday, Dec 9 · after hours, 4:10 to 8 PM". The label is `scoredLabel`: "10 of 812 scored · as of
  4:10 PM".
- `ahWhyLines`: line 1 "Day +31.2% at 3:30 · after hours +3.1% by 4:10" (without an after-hours trade "· no
  after-hours trade by 4:10"; an unknown day change leaves its part out); line 2 "US$2.30 at 4:10 · prior session
  US$55.4M traded, 4.2× usual" (an unknown multiple leaves ", 4.2× usual" out).
- `ahFootLine`: "Built at 4:19 PM · " + `footLine(night)`.
- `AH_RESULT_LABEL`: spiked "Spiked", no_spike "No spike", no_trade "No after-hours trade", void "Void: split",
  no_price "No price", open "Not settled yet". `ahEndLine`: "7:55 +4.1%".
- `checkLine`: "Check after 20 nights: 7 of 20 so far", "Passed: model 41 vs movers 33 spikes", "Failed: model 33 vs
  movers 33 spikes".
- `AH_NOTES` (9; the numbers are Task 1's and must not be changed):
  1. "Tested on 58 days (Sep 15 to Dec 7, 2026; the 1 PM close on Nov 27 left out), each half trained on the other:
     18 in 100 of the top 10 spiked (104 of 580), against 15 in 100 of the biggest movers at 3:30 (86 of 580) and
     fewer than 1 in 100 of all the stocks scored."
  2. "The lead over the 3:30 movers is modest: 64 spikes against 54 in one half and 40 against 32 in the other, of
     290 names each."
  3. "By place, picks 1 to 3 spiked 31 in 100 times and picks 4 to 10 12 in 100."
  4. "A spike is not a gain. On a spike, the highest five-minute close after 4:10 PM was typically 20% above the
     4:10 PM price; over all top-10 stocks, 4.8%. That is the best price seen, not one anyone could be sure to get."
  5. "The test that confirmed the model re-used the same 58 days it was found on, not a new sample. The check after
     20 nights is the test on new days."
  6. "The move in the first ten minutes after the close adds little: the day's trading does most of the work."
  7. "The chance is the model's, adjusted on the test days."
  8. "60 days of Yahoo data and today's stock list (no delisted stocks), which flatters it."
  9. "No list on a day the market closes at 1 PM. A list that cannot be finished by 4:45 PM is not shown."

**Rules the tests pin:**
- `afterhoursNow`, in this order: not asked -> `blank`; `over` -> `over`; no quote -> `none`; the quote's `at` is
  not on `day` at or after 4:10 PM New York -> `no_trade_yet`; else `price` with `change = price / row.p0 - 1`.
- `checkOf`: the first 20 nights by day ascending; `done` = how many of them `inRecord`; with 20 nights all done,
  `model` / `movers` = their rows with `spiked === true` among chance ranks 1-10 / move ranks 1-10; `passed` only
  when `model > movers`.

- [ ] **Step 1: Write the failing tests**
  - `lib/afterhours-forecast.test.ts`: each copy constant equals its text above exactly; `AH_NOTES` has 9 lines
    and none of them, nor `AH_LINE` / `AH_PAGE_LINE`, matches `/\b(buy|sell|should|will)\b/i`; `ahTitle` for
    2026-12-09 and for a Friday; `scoredLabel` with a 4:10 PM cutoff in winter (`2026-12-07T21:10:00Z`) and summer
    (`2026-07-06T20:10:00Z`) reads "as of 4:10 PM"; `ahWhyLines` in its four shapes; `ahFootLine`; `ahResultOf` for
    the five statuses and both spiked values; `afterHoursOver` (7:59 PM false, 8:00 PM true, the next day true);
    `afterhoursNow` in each of its five kinds, with a 4:05 PM quote `no_trade_yet` and a 4:10 PM one a price;
    `checkOf`: 7 of 20 with 9 nights of which 2 are open; 19 of 20 while the 3rd night is open though 25 nights
    exist; passed at 41 vs 33; failed on a tie and when behind; a 21st night's spikes do not count; a night with no
    rows counts once `settledAt` is set; `tallyOf` and `nightTally` accept `AhRow[]`; `isMissingAfterhours` true
    for both codes naming `afterhours_forecast_days`, false for a permission error and for a missing
    `extended_forecast_days`.
  - `lib/extended-now.test.ts`: `afterhoursSchedule('2026-12-07', ...)` at 4:12 PM and 7:59 PM New York -> every
    minute; at 8:00 PM, and at 9:00 AM the next day -> never.
  - `lib/data/afterhours-forecast.test.ts`, with the fake client of `lib/data/extended-forecast.test.ts`: null on
    `PGRST205`; throws a permission error; empty before the first night without reading the rows; rows grouped by
    night with numerics read from strings; every `afterhours_forecast_days` query calls `eq('missed', false)`; the
    row select never names `raw_chance`.
- [ ] **Step 2: Run them to see them fail** — PowerShell in `WT\web`:
  `npx vitest run lib/afterhours-forecast.test.ts lib/data/afterhours-forecast.test.ts lib/extended-now.test.ts`
- [ ] **Step 3: Implement** the two new files, the widened types and `afterhoursSchedule`.
- [ ] **Step 4: Run** the three files plus `lib/extended-forecast.test.ts lib/data/extended-forecast.test.ts
  components/extended`: PASS. `npm run typecheck` and `npm run lint`: clean.
- [ ] **Step 5: Commit** (`feat(extended): the after-hours forecast's wording, record check and loader`).

---

### Task 7: Web: the card, its Price now, first on the page

**Files:**
- Create: `web/components/extended/AfterhoursCard.tsx`, `web/components/extended/AfterhoursList.tsx`,
  `web/e2e/afterhours-forecast.spec.ts`
- Modify: `web/app/(app)/extended/actions.ts`, `web/app/(app)/extended/page.tsx`, `web/e2e/db.ts`,
  `web/e2e/extended-forecast.spec.ts`, `web/e2e/extended.spec.ts`
- Test: `web/components/extended/AfterhoursCard.test.tsx`, the e2e specs

**Interfaces:**
- Consumes: everything Task 6 produces; `useLiveNow`, `K`, `toneOf`, `CloseLine`, `nowStatus`, `fetchExtendedNow`,
  `extendedMessage`, `serverNow`, `askedSymbols`, `isListDay`; the Pre-market card's CSS classes (`xf-title`,
  `xf-part`, `xf-rec`, `ch-*`, `sw-*`): no new CSS.
- Produces: `AfterhoursCard({ data, refresh }: { data: AhData; refresh?: RefreshNow })`;
  `AfterhoursNewest({ night, rows, refresh })` and `AfterhoursFold({ night, rows })`;
  `refreshAfterhoursNow(symbols: string[], day: string): Promise<NowResult>`; e2e seeds `seedAhNight(over?)` and
  `seedAhRow(over?)`.

**What the card is** (sibling components of `ForecastCard` / `ForecastList`, same markup pattern, test ids and
element ids prefixed `ah-` so they never collide with `xf-`):
- `ah-card`. Kicker "After-hours forecast" (`id="ah-kicker"`), `<h2 id="ah-h">` = `ahTitle`, `ah-scored` =
  `scoredLabel`, `ah-line` = `AH_LINE`. Before the first night: the heading "After-hours forecast" and `ah-empty` =
  `AH_EMPTY_LINE`, nothing else.
- Table columns `#`, `Stock`, `Why` (`ah-why`: the two `ahWhyLines`), `Chance` (`ah-chance`, `chanceText`),
  `Price now` (`ah-now`, only while a shown row is open), `Result` (`ah-result`: the label, and under "Spiked" /
  "No spike" the `ahEndLine`, titled "The last after-hours price against the 4:10 PM price").
- Price now cell by `afterhoursNow` kind: `blank` nothing; `over` "After hours over"; `none` "No live price";
  `no_trade_yet` "No trade since 4:10 PM"; `price` the price, the existing `CloseLine` (`ah-now-close`), and
  `ah-now-since` "+10.9% since 4:10" (titled "Since the 4:10 PM price", toned). `over` is
  `afterHoursOver(result.at, night.day)`; when over, the status line `ah-now-status` is the action's message alone
  and there is no Refresh button; otherwise `nowStatus(result)` and the Refresh button as the Pre-market card.
- Foot: `ah-none-scored` (`NONE_SCORED_LINE`) when nothing is shown, `ah-foot` = `ahFootLine`, `ah-partial`
  (`PARTIAL_LINE`).
- Record (`ah-record`, `<h3>` "Record", label "since the first forecast"): rows `ah-record-model` "Model top 10"
  and `ah-record-movers` "Biggest movers at 3:30", columns Nights, Names, Spiked (count and share), "Median at
  7:55", from `tallyOf(data.history, data.allNights, group)`; `ah-record-line` = `AH_RECORD_LINE`; under it
  `ah-check` = `checkLine(checkOf(data.allNights, data.history))`.
- "Earlier forecasts" (label "top 10 · from the 4:10 PM price"): the 6 nights before, each `ah-earlier`, folded:
  "3 of 10 spiked · movers 2 of 10", or "Not settled yet" / "Nothing settled" / "None scored" as the Pre-market
  fold.
- Notes folded (`ah-notes`): `AH_NOTES`, "9 notes".
- `refreshAfterhoursNow`: the owner and symbol checks of `refreshForecastNow`; `schedule =
  afterhoursSchedule(day, serverNow)`; when `schedule.updates === null` it asks nothing of Yahoo and returns
  `{ ok: true, message: AH_OVER_LINE, quotes: {}, at, ...schedule }`; otherwise `fetchExtendedNow` and
  `extendedMessage` as the others.
- Page: `loadAfterhours` joins the page's `Promise.all` through the same `settle` helper; the card renders first,
  above the Pre-market forecast card, with its own error banner `ah-error` ("The after-hours forecast could not
  load: ...") above it; null (tables missing) renders nothing and the page is as before. The page's line:
  `data && lists.length === 0 ? EMPTY_LINE : afterhours ? AH_PAGE_LINE : forecast ? PAGE_LINE : EXTENDED_LINE`.
  The page's doc comment gains a paragraph on the card.

- [ ] **Step 1: Write the failing component test** `components/extended/AfterhoursCard.test.tsx`
  (`renderToStaticMarkup`, as `ForecastCard.test.tsx`): the empty card; the newest night's title, label, line and
  ten rows in chance-rank order with ranks 11-30 and mover-only rows not shown; both Why lines; the five result
  labels with "7:55 +12.3%" under Spiked; no Price now column when every shown row is settled or no `refresh` is
  given; the record's two rows with their labels and "Median at 7:55"; the check line in its three states; an
  earlier night's fold line; the notes fold with "9 notes"; a partial night and one that scored nothing.
- [ ] **Step 2: Write the e2e seeds and the failing spec**
  - `e2e/db.ts`: add `afterhours_forecast, afterhours_forecast_days` to `resetData`'s truncate; `seedAhNight`
    (defaults: day `2026-12-07`, cutoff `2026-12-07T21:10:00Z`, builtAt `2026-12-07T21:19:00Z`, universe 5588,
    answered 5412, inBand 830, scored 812, not partial, not settled, `missed` false, model version `m410-test`;
    `over` may set `missed`) and `seedAhRow` (defaults: `ZH1`, "Zh One Corp", chance rank 1, chance 0.225, raw
    chance 0.301, p0 2.30 at `2026-12-07T21:10:00Z`, close 2.23, day change 0.312, after-hours move 0.031, dollar
    volume 55,400,000, multiple 4.2, open).
  - `e2e/afterhours-forecast.spec.ts` (clock pinned with `E2E_NOW_COOKIE` as the Pre-market spec; the Yahoo stub
    trades symbols starting `AH` from 4:00 to 5:00 PM on Mon 2026-11-23, 100 rising to 112 after a close of 100):
    1. "the after-hours forecast sits first, above the pre-market forecast and the lists": both cards and a list
       seeded; the card's bottom is at or above the Pre-market card's top; `AH_PAGE_LINE` is visible.
    2. "the newest night shows its 10 highest chances with a live Price now" (night 2026-11-23 with its cutoff
       and built time on that day, clock 5:02 PM):
       title "Monday, Nov 23 · after hours, 4:10 to 8 PM", `ah-scored` "10 of 812 scored · as of 4:10 PM",
       `AH_LINE`, ten symbols and ranks, the chances to one decimal, both Why lines, `ah-foot` "Built at 4:19 PM ·
       18 dropped for a recent split or a close that did not match · Yahoo answered for 5,412 of 5,588 stocks.";
       for `AH01` with p0 101: "US$112.00", `ah-now-close` "+12.0% after hours", `ah-now-since` "+10.9% since
       4:10"; a non-`AH` symbol "No trade since 4:10 PM"; `NOPE` "No live price"; the page asks again after a
       minute.
    3. "after 8 PM it says after hours is over and asks nothing of Yahoo" (clock 8:30 PM, rows open): every
       `ah-now` cell "After hours over", every result "Not settled yet", `ah-now-status` "After hours over.", no
       Refresh button, exactly one server action call.
    4. "a settled night shows its results and no Price now": "Spiked" with "7:55 +12.3%", "No spike" with
       "7:55 −0.6%", "No after-hours trade", "Void: split", "No price"; no `ah-now`.
    5. "the record counts settled nights against the 3:30 movers, with the 20-night check": two nights (one open);
       the two record rows' cells; `ah-check` "Check after 20 nights: 1 of 20 so far"; the earlier fold's line.
    6. "after 20 complete nights the check says passed or failed": 20 settled nights seeded in a loop with model 21
       and movers 20 spikes -> "Passed: model 21 vs movers 20 spikes"; with one model spike fewer -> "Failed: model
       20 vs movers 20 spikes".
    7. "a missed night never shows": a marker for 2026-12-08 newer than a built 2026-12-07 night; the title is
       Monday's and no fold or record night comes from the marker; with only a marker, the empty line.
    8. "when the after-hours forecast cannot be read the page says so and still shows the rest" (`revoke select on
       afterhours_forecast_days from authenticated`, restored in `finally`): `ah-error` starts "The after-hours
       forecast could not load: permission denied for table afterhours_forecast_days"; no `ah-card`; the
       Pre-market card and the lists still show.
    9. "nothing scrolls sideways at any width, and on a phone each stock is a block": the widths and the block
       checks of the Pre-market spec's last test, on `ah-` ids.
  - In `e2e/extended-forecast.spec.ts` and `e2e/extended.spec.ts`, the assertion on `PAGE_LINE` becomes
    `AH_PAGE_LINE` (the local stack has both forecasts' tables); nothing else in them changes unless a test fails
    for a reason this card causes, and then only that assertion.
- [ ] **Step 3: Apply 0028 to the LOCAL stack and see the tests fail** — PowerShell in `WT\web`, with the local
  stack running (`npm run db:status`; `npm run db:start` if it is not):
  `npx supabase migration up --workdir ..` (the local stack only: never `--linked`, never `db push`), then
  `npx vitest run components/extended/AfterhoursCard.test.tsx` and
  `npx playwright test e2e/afterhours-forecast.spec.ts`: FAIL (no components, no card).
- [ ] **Step 4: Implement** the two components, the action and the page change.
- [ ] **Step 5: Run** `npx vitest run`, `npm run typecheck`, `npm run lint`, then
  `npx playwright test e2e/afterhours-forecast.spec.ts e2e/extended-forecast.spec.ts e2e/extended.spec.ts
  e2e/navigation.spec.ts`: PASS.
- [ ] **Step 6: Commit** (`feat(extended): the after-hours forecast card, first on Pre & after hours`).

---

### Task 8: The whole branch

**Files:** none new.

- [ ] **Step 1: Pipeline** — the full suite `... -m pytest -q` and `ruff check src tests`: PASS, clean.
- [ ] **Step 2: Web** — PowerShell in `WT\web`: `npx vitest run`, `npm run typecheck`, `npm run lint`,
  `npx playwright test`: PASS.
- [ ] **Step 3: What must not be in the branch** — `git status --short` is clean; `git diff origin/main --stat`
  names only files this plan lists; `git diff origin/main` holds no secret, no account detail, no `.env` content
  and no absolute path of this machine; the training script and its `.txt` files are not tracked.
- [ ] **Step 4: Spec check** — read the spec's "What gets built" once more against the branch and list anything
  not built, or built differently, in the report. No commit unless a fix is needed.

## After the branch (the owner and the coordinator; not the executor)

- The owner merges and pushes, applies `supabase/migrations/0028_afterhours_forecast.sql` to production, and runs
  the two new `cron.schedule` lines of `supabase/manual/extended_dispatch_cron.sql` in the SQL editor. Until 0028
  is applied the job prints `tables missing: apply migration 0028` and exits 0, and the page is as before.
- The scan alone takes about 4 minutes (the 8:25 AM list's run) and the daily bars a few more, so expect a built
  time nearer 4:18-4:20 PM than the spec's "about 4:15 PM"; the card shows it.
- First live night, before saying it works: the night's `built_at` is before 4:45 PM New York time; every `p0_at`
  is 4:00, 4:05 or 4:10 PM on T; `answered` is near the lists' count; `t_close` matches the official close for a
  few stocks (Yahoo's `regularMarketPrice` at 4:11 PM is what the build takes as T's close); the 9:10 PM run
  settles the rows.
- On a failed 20-night check Claude tells the owner; the card comes off the page on the owner's word.
