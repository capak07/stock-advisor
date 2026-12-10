# After-hours forecast: in on the day's own volume Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A stock gets onto the 4:10 PM after-hours forecast list when it traded US$250K the session before **or** in
the day's own regular session, with the chance model, its calibration, the likely high, the fixtures, the 20-night
check and the card's numbers all redone for that wider universe.

**Architecture:** `afterhours_rule.score` takes the day's volume (the scan's `regularMarketVolume`, already read) and
widens only the dollar-volume part of the band; the sixteen inputs are unchanged. Local, git-ignored scripts (copies
of the existing training scripts) re-run the pre-set gates on the new universe and, only if they pass, rewrite the
two frozen modules and their fixtures. The 20-night check and the card's record count only nights of the live
`model_version`; the card tags stocks that are in on the day's volume and quotes the retrained numbers. No migration.

**Tech Stack:** Python 3.12 in `pipeline/` (psycopg, pytest, ruff, run with `uv`); scikit-learn only in the local
scripts; Postgres (Supabase); Next.js 16 / React 19 in `web/` (Vitest, Playwright).

**Spec:** `docs/superpowers/specs/2026-12-10-afterhours-sameday-volume-design.md` (approved by the owner 2026-12-10).
Read it in full; it is binding. It builds on the two 2026-12-09 after-hours specs beside it.

**Base:** branch `afterhours-sameday-volume` (main 2735b09 + the spec + this plan). `WT` is this branch's worktree,
`MAIN` the main checkout (its git-ignored `pipeline/.cache/diag/` holds the research scripts), `DATA` the study's
cached data folder (with `hourly60m/`) and `PY` the Python that has scikit-learn; the dispatch prompt gives the four
absolute paths. Never write any of them into a repo file.

**Order:** Task 2's gate is the go / no-go for the whole change. Task 1 comes first only because Task 2's fixture
and wide parity run need the new `score`; if Task 2 or Task 3 stops, nothing is pushed.

## Global Constraints

- **Display only.** Nothing places an order, sizes a position or sends an alert. No price predictions in copy; no
  "buy", "sell", "should", "will", "target".
- **Never** read, print or copy `pipeline/.env.local` or any `.env*`; never open `web/.local/`; never connect to the
  production database. Tests use the local test database as the existing integration tests do. No test touches the
  network.
- **TDD per task:** failing test first, see it fail, implement, see it pass, commit.
- **Pipeline commands** (Git Bash, from `WT/pipeline`, one pytest process at a time; the test database is shared):
  `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_test uv run pytest -q <tests>` and
  `uv run ruff check .` (must pass); `...` before `uv run pytest` in a step stands for that `TEST_DATABASE_URL=`
  prefix. The local Postgres 17 refuses `set role pipeline_rw`, so the `*_owner_read_pipeline_write` tests fail
  locally and run in CI: expected, not a finding.
- **Web commands** run from PowerShell in `WT\web`, never Git Bash: `npx vitest run <files>`,
  `npx playwright test <specs>`, `npm run lint`, `npm run typecheck`. Run `npm ci` there first if `node_modules` is
  missing. Read the relevant guide in `web/node_modules/next/dist/docs/` before writing Next.js code
  (`web/AGENTS.md`).
- **Files:** LF line endings; never run `npx prettier` or any formatter.
- **The repo is public:** no absolute path of this machine, no user name, no trades, holdings, account details or
  secrets in code, tests, fixtures, commits or reports. Test stocks are made-up symbols, except the parity fixtures,
  which hold public market data as the existing ones do.
- **Training tasks** run the local scripts with `PY` (`-I -B`); they read only `DATA` and `MAIN/pipeline/.cache/diag`,
  no network, no database. **Read-only research files** (never edit or move): everything already under
  `MAIN/pipeline/.cache/diag/` and everything under `DATA`. New scripts are copies under new names; they are never
  `git add`ed.
- **A gate that fails is a stop, not a problem to solve:** on a script's exit 2, 3, 4 or 5, report its `.txt` and
  change nothing (no tuning of a rule, a threshold, a seed or a pass bar).
- **Generated modules:** `afterhours_model.py` is written by the script; `afterhours_high.py`'s numbers are pasted
  from the script's block. Never edit either by hand beyond what a task says.
- **Names.** `afterhours_model.VERSION = "m410-2026-12-10"`, `afterhours_high.VERSION = "m410-high-2026-12-10"`.
  The dollar minimum is `advisor.extended.rule.DOLLAR_MIN` (250,000.0); in the web `AH_DOLLAR_MIN = 250_000`.
- **No migration**, no change to the stored columns, the spike rule, the timing or the Pre-market forecast.
- **Git:** commit on the branch only; never push; never `--no-verify`. Write the message to a file outside the repo
  and run `git commit -F <file>` as its own command. End messages with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- **A stock with no volume at all the session before, in on the day's volume:** `log(0)` must not raise; `log_dv`
  and `rel_dv` are missing (the model's medians), the row is stored with `dollar_volume` 0 and the card reads
  "prior session US$0 traded … · in on the day's volume". Tests in Tasks 1 and 6.
- **Yahoo's answer without a usable `regularMarketVolume`** (absent, null, negative, not a number): the stock
  qualifies on T-1 only, is counted under `no_day_volume`, and nothing raises. Tests in Task 1.
- **A stock that already qualified on T-1:** its inputs, chance and stored values are the same whatever the day's
  volume says. Tests in Task 1; the fixture's shared stock-days in Task 2.
- **Nights of the earlier model beside new ones:** out of the 20-night check and the record in the pipeline and on
  the card, still listed under Earlier forecasts; with only one model's nights nothing on the card changes. Tests in
  Tasks 4 and 5.
- **A thinly traded newcomer and the likely high's tested range:** the range must come from the new training set, so
  a stock in on the day's volume gets an estimate, not a dash, and a crash far beyond the tested days still gets a
  dash. Tests in Task 3.

## File Structure

| File | Responsibility |
|---|---|
| `pipeline/src/advisor/extended/afterhours_rule.py` | `score` takes the day's volume; `Scored410.day_dollar_volume` |
| `pipeline/src/advisor/extended/afterhours.py` | the build passes the scan's volume, counts `sameday` and `no_day_volume`; the check by version |
| `pipeline/src/advisor/extended/afterhours_store.py` | `check_counts` by `model_version` |
| `MAIN/pipeline/.cache/diag/extended_410_sameday_train.py` (local) | gate, model, calibration, module, fixture, wide parity |
| `MAIN/pipeline/.cache/diag/extended_410_sameday_high_study.py`, `…_high_train.py` (local) | the likely high's pass bar, then its numbers, range and fixture |
| `pipeline/src/advisor/extended/afterhours_model.py`, `afterhours_high.py`, `pipeline/tests/fixtures/extended/afterhours_parity.json`, `afterhours_high_parity.json` | the retrained frozen numbers and their cases |
| `web/lib/afterhours-forecast.ts`, `web/lib/data/afterhours-forecast.ts` | `modelVersion`, the live model's nights, the Why tag, the notes |
| `web/components/extended/AfterhoursCard.tsx` | the record and check over the live model's nights, the "counted from" line |

---

### Task 1: The rule and the build read the day's volume

**Files:**
- Modify: `pipeline/src/advisor/extended/afterhours_rule.py` (`score`, `Scored410`, the module docstring's "Left out"
  and inputs paragraphs), `pipeline/src/advisor/extended/afterhours.py` (`build`, the module docstring's build step 3)
- Test: `pipeline/tests/unit/test_afterhours_rule.py`, `pipeline/tests/unit/test_afterhours_job.py`,
  `pipeline/tests/integration/test_afterhours_db.py`

**Interfaces:**
- Consumes: `scan.Reading.volume` (`meta.regularMarketVolume`: a finite number >= 0, else `None`) and
  `Reading.base_close`; `rule.DOLLAR_MIN`.
- Produces:
  - `score(t, t_close, p_ah, day, rows, sessions, t_volume: float | None = None) -> Scored410 | str`. `t_volume` is
    T's share volume; `None`, a negative or a non-finite value is no volume. The dollar-volume part of the band
    passes when T-1's dollar volume is finite and (it is `>= DOLLAR_MIN` or `t_volume * t_close >= DOLLAR_MIN`).
  - `Scored410.day_dollar_volume: float | None = None` (the last field): `t_volume * t_close`, `None` without a
    volume. `Scored410.dollar_volume` stays T-1's (it may now be under `DOLLAR_MIN`, or 0).
  - `features["log_dv"]` is `None` when T-1's dollar volume is not above 0 (no `math.log` error).
  - The build's summary gains, beside `scored`: `sameday` (scored stocks whose T-1 dollar volume is under
    `DOLLAR_MIN`) and `no_day_volume` (stocks asked for daily bars whose reading has `volume is None`).

- [ ] **Step 1: Write the failing tests**

`tests/unit/test_afterhours_rule.py`, after `test_no_daily_row_on_t_minus_1_is_out_of_the_band`:

```python
LOW = with_row(ROWS, DailyRow(FRI, 2.00, 31_000.0))  # T-1 traded $62,000


@pytest.mark.parametrize(("t_volume", "kept"), [(None, False), (89_285.0, False), (89_286.0, True), (7e6, True)])
def test_under_250_000_the_session_before_a_stock_is_in_on_the_days_own_volume(t_volume, kept):
    # at T's close of 2.80: 89,285 shares are $249,998 and 89,286 are $250,000.80
    got = score(T, 2.80, 2.90, DAY, LOW, SESSIONS, t_volume)
    assert isinstance(got, Scored410) is kept and (kept or got == "band")


def test_the_inputs_still_read_t_minus_1s_dollar_volume():
    base = score(T, 2.80, 2.90, DAY, ROWS, SESSIONS)
    got = score(T, 2.80, 2.90, DAY, LOW, SESSIONS, 7e6)
    assert (got.dollar_volume, got.dollar_multiple) == (62_000.0, pytest.approx(0.031))
    assert got.day_dollar_volume == pytest.approx(19.6e6)
    assert got.features["log_dv"] == pytest.approx(log(62_000.0))
    assert got.features["rel_dv"] == pytest.approx(log(62_000.0 / 2e6))
    others = [n for n in afterhours_model.FEATURES if n not in ("log_dv", "rel_dv")]
    assert {n: got.features[n] for n in others} == {n: base.features[n] for n in others}


@pytest.mark.parametrize("t_volume", [None, 0.0, 5.0, 7e6])
def test_a_stock_in_on_t_minus_1_scores_the_same_whatever_the_days_volume(t_volume):
    base = score(T, 2.80, 2.90, DAY, ROWS, SESSIONS)
    got = score(T, 2.80, 2.90, DAY, ROWS, SESSIONS, t_volume)
    assert got.features == base.features and got.dollar_volume == base.dollar_volume == 2e6
    assert got.day_dollar_volume == (None if t_volume is None else pytest.approx(2.80 * t_volume))
    assert base.day_dollar_volume is None


def test_no_volume_at_all_the_session_before_leaves_log_dv_and_rel_dv_missing():
    silent = with_row(ROWS, DailyRow(FRI, 2.00, 0.0))
    assert score(T, 2.80, 2.90, DAY, silent, SESSIONS) == "band"
    got = score(T, 2.80, 2.90, DAY, silent, SESSIONS, 7e6)
    assert (got.dollar_volume, got.dollar_multiple) == (0.0, 0.0)
    assert got.features["log_dv"] is None and got.features["rel_dv"] is None


def test_without_a_usable_daily_bar_on_t_minus_1_the_days_volume_does_not_let_it_in():
    assert score(T, 2.80, 2.90, DAY, ROWS[:-1], SESSIONS, 7e6) == "band"
    assert score(T, 2.80, 2.90, DAY, with_row(ROWS, DailyRow(FRI, 2.00, math.nan)), SESSIONS, 7e6) == "band"


@pytest.mark.parametrize("bad", [math.nan, math.inf, -1.0])
def test_a_days_volume_that_is_not_a_volume_counts_as_none(bad):
    assert score(T, 2.80, 2.90, DAY, LOW, SESSIONS, bad) == "band"
    assert score(T, 2.80, 2.90, DAY, ROWS, SESSIONS, bad).day_dollar_volume is None


def test_the_price_band_the_split_and_the_15_percent_checks_still_apply_to_it():
    assert score(T, 2.80, 25.0, DAY, LOW, SESSIONS, 7e6) == "band"
    assert score(T, 2.80, 2.90, DAY, with_row(LOW, DailyRow(SESSIONS[-6], 2.0, 1e6, 2.0)), SESSIONS, 7e6) == "split"
    assert score(T, 2.80, 2.90, replace(DAY, close_last=2.0), LOW, SESSIONS, 7e6) == "check"
```

`tests/unit/test_afterhours_job.py`, after `test_ts_close_is_the_scans_and_never_the_daily_bars`:

```python
def test_a_stock_is_in_on_the_days_volume_from_the_scans_own_answer(monkeypatch):
    thin = daily_rows(2.0, 31_000.0)  # $62,000 every session through T-1
    answers = {
        "DAY": answer(2.0, regular(2.0), regularMarketVolume=7_000_000),  # $14M on T
        "THIN": answer(2.0, regular(2.0), regularMarketVolume=124_999),   # $249,998 on T
        "NOVOL": answer(2.0, regular(2.0), regularMarketVolume=None),     # no usable volume: T-1 only
        "NEG": answer(2.0, regular(2.0), regularMarketVolume=-5),         # the same
        "PREV": answer(2.0, regular(2.0), regularMarketVolume=None),      # in on T-1, with no volume on T
    }
    rows = {"DAY": thin, "THIN": thin, "NOVOL": thin, "NEG": thin, "PREV": daily_rows(2.0)}
    got, stored, _ = built(monkeypatch, answers, rows)
    assert set(stored) == {"DAY", "PREV"}
    assert (got["asked_daily"], got["in_band"], got["scored"]) == (5, 2, 2)
    assert (got["sameday"], got["no_day_volume"]) == (1, 3)
    assert (stored["DAY"]["dollar_volume"], stored["DAY"]["dollar_multiple"]) == (62_000.0, 1.0)  # still T-1's
    assert stored["PREV"]["dollar_volume"] == 2e6
```

`tests/integration/test_afterhours_db.py`, `test_the_night_is_built_once_at_4_11_and_never_rebuilt`: the expected
summary dict gains `"sameday": 0, "no_day_volume": 0`.

- [ ] **Step 2: Run them to see them fail**

Run: `... uv run pytest -q tests/unit/test_afterhours_rule.py tests/unit/test_afterhours_job.py
tests/integration/test_afterhours_db.py` — Expected: the new tests FAIL (`score()` takes 6 arguments; no `sameday`
key); the others pass.

- [ ] **Step 3: Implement `score` and `Scored410`** as the Interfaces block says. `log_dv` becomes
  `_log_ratio(dollars, 1.0)`. The docstring's "Left out" paragraph states the rule in the spec's words ("The rule"),
  and the inputs paragraph says `log_dv` and `rel_dv` still read T-1's dollar volume and are missing when it is 0.

- [ ] **Step 4: Implement the build.** `build` passes `quote.volume` as `t_volume`, and its
  `summary.update(in_band=…, …)` gains the two counts (always present from there on, 0 included). The module
  docstring's build step 3 names the rule and the two counts; `afterhours_forecast_days.in_band` keeps its meaning
  (scored plus the split and check drops).

- [ ] **Step 5: Run the tests**

Run: the Step 2 command, then `... uv run pytest -q` and `uv run ruff check .` — Expected: PASS and clean, the
`*_owner_read_pipeline_write` tests aside. `tests/unit/test_afterhours_parity.py` still passes unchanged (its cases
give no day volume, so every one is judged on T-1 as before).

- [ ] **Step 6: Commit** (`feat(extended): a stock is scored at 4:10 PM on the day's own volume too`).

---

### Task 2: Retrain M410 on the wider universe (the gate, the model, the fixture)

**Files:**
- Create (local only, never `git add`): `MAIN/pipeline/.cache/diag/extended_410_sameday_train.py`; it writes
  `extended_410_sameday_train.txt`, `extended_410_sameday_train.json` and (parity mode)
  `extended_410_sameday_parity.txt` beside itself
- Rewritten by the script: `pipeline/src/advisor/extended/afterhours_model.py`,
  `pipeline/tests/fixtures/extended/afterhours_parity.json`
- Modify: `pipeline/tests/unit/test_afterhours_model.py`, `pipeline/tests/unit/test_afterhours_parity.py`, the spec
  (its last section)

**Interfaces:**
- Consumes: Task 1's `score(..., t_volume)` and `Scored410.day_dollar_volume`. Read, never edited, in
  `MAIN/pipeline/.cache/diag/`: `extended_410_train.py` (the script to copy: rows, gate, model, calibration,
  `model_source`, `build_fixture`, `parity`), `extended_410_samedayvol_confirm2.py` (imported as `c2`: `c2.cs1.build_v`
  the builder with a dollar-volume rule, `c2.parse_hourly` / `c2.answer_parts` / `c2.load_json` / `c2.num` /
  `c2.HDIR` the hourly reader, `c2.sd` helpers `mark_in` and `frames_equal`, `c2.ns`, `c2.eps`).
- Produces:
  - `afterhours_model.py` with `VERSION = "m410-2026-12-10"`, the same names and functions as now.
  - The fixture: every case gains `"t_volume": float | null` (T's hourly regular-session share volume; null without
    a readable hourly answer); a kept case's `expected` gains `"day_dollar_volume": float | null`
    (`t_volume * t_close`); `model_version` is the new one.
  - `extended_410_sameday_train.json` (local): `{"version", "days", "rows", "spikes", "added_rows", "added_spikes",
    "A": [model, plain410, plain330], "B": [...], "pooled": [spikes, listed], "movers": [spikes, listed],
    "ranks_1_3": [s, n], "ranks_4_10": [s, n], "base_rate", "median_high_hits", "median_high_all"}`. Task 3's scripts
    read it as their harness.
  - A `load()` whose frame `f` has, besides the columns `extended_410_train.load()` gives, `added` (bool: in on the
    day's volume alone), `t_volume` and `day_dv`; and `FEATS`, `eps`, `SESS` as module names. Task 3 imports them.
  - The `CARD NUMBERS` block (Step 3, item 6) in the `.txt`, pasted into the spec.

- [ ] **Step 1: Write the failing tests**

`tests/unit/test_afterhours_model.py`: the version in `test_the_model_is_m410_without_earn_trained_on_the_58_days`
becomes `"m410-2026-12-10"`; in `test_the_fixture_is_the_shipped_models_and_mixed` add

```python
    sameday = [c for c in KEPT if c["expected"]["dollar_volume"] < 250_000]
    assert len(sameday) >= 4 and any(c["expected"]["result"]["spiked"] for c in sameday)
    assert all(c["expected"]["day_dollar_volume"] >= 250_000 for c in sameday)
    assert all("t_volume" in c for c in CASES) and any(c["t_volume"] is None for c in CASES)
    labels = {c["label"] for c in CASES if not c["expected"]["kept"]}
    assert "left out: band, both dollar volumes under $250,000" in labels
```

`tests/unit/test_afterhours_parity.py`: read the day's volume as the live build does. Replace `_p_ah` by

```python
def _quote(case: dict, t: date) -> Reading:  # the live reader: the lists' Reading, cut at 4:10 PM
    meta = {"regularMarketPrice": case["t_close"], "regularMarketTime": int(et(t, 16, 0).timestamp()),
            "regularMarketVolume": case["t_volume"]}
    return reading({"meta": meta, **case["spark"]}, t, post_window(t, et(t, 16, 10)))
```

`_scored` passes `_quote(case, t).price` and `_quote(case, t).volume` to `score`; the `p_ah` assertion reads
`_quote(...).price`; `test_each_stock_days_shown_values_match_the_studys` also checks `day_dollar_volume` with
`_near`. Both files' docstrings name the new script.

- [ ] **Step 2: Run them to see them fail**

Run: `... uv run pytest -q tests/unit/test_afterhours_model.py tests/unit/test_afterhours_parity.py` — Expected:
FAIL (the version; `KeyError: 't_volume'`).

- [ ] **Step 3: Write `extended_410_sameday_train.py`** (usage
  `"$PY" -I -B extended_410_sameday_train.py {train|parity} DATA OUT_TXT WT/pipeline [N]`)

A copy of `extended_410_train.py` with exactly these changes; everything not named stays as it is (folds, model
settings, `rank_by`, `calibration` and `TOP_STEP_MIN = 20`, `cal_predict`, `model_source`'s code part, the in-memory
check of step 7, the seed 19, the exit codes).

  1. **Imports.** Before importing, `sys.argv = [str(HERE / "extended_410_samedayvol_confirm2.py"), str(DATA),
     str(OUT_TXT.with_suffix(".study-unused"))]`; then `import extended_410_samedayvol_confirm2 as c2` and
     `ns, eps = c2.ns, c2.eps`. `VERSION = "m410-2026-12-10"`.
  2. **The day's volume.** `hourly_volume(syms) -> pd.Series` indexed `(sym, sidx)`: `c2.parse_hourly` with the sum of
     the counted bars' **volume** in place of `close * volume` (same files, same parsable rule, same counted bars:
     starting from 9:30 AM and before T's close, a finite close above 0 and a finite volume >= 0; duplicate
     timestamps keep the last). A stock-day with no counted bar has no entry.
  3. **The rows** (`load()`): U0 as now (`f0` from `ns.build_d`, kept for the harness). The new frame
     `f, st = c2.cs1.build_v(sp, dd, days, earn, codes_ok, syms, ds_idx, p_ah, rule)` with
     `rule(s, t, dvp, dvt) = np.isfinite(dvp) & ((dvp >= MIN) | (hv(s, t) * dd["C"][s, t] >= MIN))`,
     `MIN = eps.DOLLAR_MIN`, `hv(s, t)` the series reindexed (NaN where absent; a NaN compares false), `dvt` unused.
     The outcome lines of the copied `load()` (`y10`, `hi410`, `y_l1`, `move_raw`, `ah_move_410`, `base_rank`,
     `a2_rank`, the non-finite clean-up, `end410`) run on both frames through one helper. `f["t_volume"]`,
     `f["day_dv"] = t_volume * R`, `f["added"] = ~c2.sd.mark_in(f, f0)`. Integrity, each a `STOP` with exit 2:
     `c2.cs1.build_v` given the T-1 rule returns `build_d`'s frame exactly (`c2.sd.frames_equal`, as confirm2 does);
     every U0 stock-day is in `f`; on those shared stock-days `P0`, `y10`, `hi410`, `end410` and the sixteen inputs
     are equal in the two frames (NaN equal to NaN). `study_reasons` uses the same rule for `dv_ok` and also returns
     `dv_prev`, `day_dv` and `covered` (an hourly entry exists). `load()` returns `f0` too.
  4. **Harness** (replaces the old step 2; no `earn` run): the shipped sixteen inputs on **U0**, out of fold: rows
     112,515, spikes 488, fold A (64, 16, 54), fold B (40, 19, 32) (model / plain 4:10 / plain 3:30); otherwise
     `BLOCKED`, exit 2.
  5. **THE GATE** on the new frame, the old step 3 plus one check; PASS only if, in BOTH folds, test fold only: the
     model's top-10 spikes are above the harness's 64 (fold A) and 40 (fold B), above the plain 4:10 list and the
     plain 3:30 list of the new frame, C2 (Brier skill > 0) and C3 (above random's 95th percentile) hold, and the
     sample is testable. Otherwise `BLOCKED`, exit 2, nothing written. Print per fold the added stock-days in the
     model's top 10 and how many spiked (description).
  6. **The card's numbers** (replaces the old step 4's comparison), from the gate's out-of-fold run. Exit 3 here if
     the pooled names listed are not 580 or the base rate is 1% or more (the card says "fewer than 1 in 100"). The
     block below is printed, and the `.json` of the Interfaces block written, as the last thing train mode does
     (after the fixture), so the calibration's line is in it:

```
CARD NUMBERS (m410-2026-12-10)
  days 58 (2026-09-15..2026-12-07)
  stock-days N, spikes S (base rate x.xxx%); in on the day's volume alone: N stock-days, S spikes
  fold A (test newer): model a vs plain 4:10 b and plain 3:30 c
  fold B (test older): model a vs plain 4:10 b and plain 3:30 c
  pooled top 10: S of 580 (xx.x%); pooled 3:30 movers: S of 580 (xx.x%)
  ranks 1-3: S of 174 (xx.x%); ranks 4-10: S of 406 (xx.x%); ranks 11-30: S of 1160
  median highest close after 4:10 over P0: hits +xx.x%; all top-10 names +x.x%
  calibration top step: xx.x% on n out-of-fold stock-days (s spikes)
  for comparison, confirm2 (hourly close x volume): 121,819 stock-days, 702 spikes, 86 / 58, 144 of 580
```
  7. **The module's docstring** (`model_source`): written by this script on the run's date; the spec is
     `docs/superpowers/specs/2026-12-10-afterhours-sameday-volume-design.md`; one sentence on the universe (a stock
     is scored with US$250K traded the session before or, by the sum of the hourly regular-session volumes times T's
     close, in the day's own regular session); rows and spikes from the run.
  8. **The fixture** (`build_fixture`): each case gains `t_volume` (`None` for NaN); a kept case's `expected` gains
     `day_dollar_volume`. Added picks, in this order after the existing ones: `"in on the day's volume, spike"`
     (`added & y`, 2), `"in on the day's volume, no spike"` (`added & ~y`, 3), `"in on the day's volume, no T-1
     volume"` (`added` with a T-1 dollar volume of 0, 2, optional), `"no hourly answer"` (kept, `t_volume` NaN, 2,
     optional). Left-out picks: `"left out: band by T-1 dollar volume"` becomes `"left out: band, both dollar volumes
     under $250,000"` (price in the band, a finite `dv_prev` under MIN, covered, `day_dv` under MIN); add `"left out:
     band, no T-1 daily bar"` (price in the band, `dv_prev` NaN, `day_dv` >= MIN; 2, skipped with a printed line when
     fewer than 2 exist) and `"left out: band, no hourly answer"` (price in the band, a finite `dv_prev` under MIN,
     not covered; the same). If no case has a null `t_volume` after these, take one kept stock-day and null its
     `t_volume` only when it qualifies on T-1 (label `"no day volume given"`), so the live "missing field" path is
     in the file. The `about` text says what `t_volume` is.
  9. **Parity mode:** `score` gets the case's `t_volume`; `day_dollar_volume` is compared with the study's `day_dv`;
     the 500 left-out stock-days use the new `study_reasons`. Exit 5 on any disagreement, as now.

- [ ] **Step 4: Run the training**

Run (Git Bash, from `MAIN/pipeline/.cache/diag`):
`"$PY" -I -B extended_410_sameday_train.py train "$DATA" extended_410_sameday_train.txt "$WT/pipeline"` —
Expected: exit 0; the `.txt` holds the three integrity lines, the harness `True`, `VERDICT: PASS`, the `CARD NUMBERS`
block, a worst module difference at or below 1e-9, and the two "wrote" lines. On any other exit: stop and report
the `.txt` (Global Constraints). `git -C "$WT" status --short` then shows the module and the fixture beside Step
1's two test files, and nothing else.

- [ ] **Step 5: Run the tests**

Run: `... uv run pytest -q tests/unit/test_afterhours_model.py tests/unit/test_afterhours_parity.py
tests/unit/test_afterhours_rule.py tests/unit/test_afterhours_job.py tests/integration/test_afterhours_db.py` and
`uv run ruff check .` — Expected: PASS and clean. `tests/unit/test_afterhours_high.py` FAILS for now (its fixture
holds the earlier model's logits): expected, Task 3 fixes it; nothing else may fail.

- [ ] **Step 6: Run the wide parity**

Run: `"$PY" -I -B extended_410_sameday_train.py parity "$DATA" extended_410_sameday_parity.txt "$WT/pipeline"` —
Expected: exit 0, no disagreement on the kept stock-days (every spike row included) nor on the 500 left out.

- [ ] **Step 7: Paste the block into the spec.** Under "The retrain's numbers", replace the placeholder line's first
  half with a `### M410 (m410-2026-12-10)` heading and the `CARD NUMBERS` block verbatim in a code fence (keep the
  sentence that Task 3 adds its blocks).

- [ ] **Step 8: Commit** the module, the fixture, the two tests and the spec
  (`feat(extended): retrain the after-hours model on the day's-volume universe`). The local script and its outputs
  are not tracked.

---

### Task 3: Re-check and refit the likely high

**Files:**
- Create (local only): `MAIN/pipeline/.cache/diag/extended_410_sameday_high_study.py` and
  `extended_410_sameday_high_train.py`; each writes a `.txt` of its own name beside itself
- Modify: `pipeline/src/advisor/extended/afterhours_high.py` (the numbers, `VERSION`, the docstring)
- Rewritten by the script: `pipeline/tests/fixtures/extended/afterhours_high_parity.json`
- Modify: `pipeline/tests/unit/test_afterhours_high.py`, the spec (its last section)

**Interfaces:**
- Consumes: Task 2's `afterhours_model.py` (`VERSION == "m410-2026-12-10"`), `extended_410_sameday_train.py`
  (`load()`, `FEATS`, `eps`; `f["added"]`) and `extended_410_sameday_train.json`. Read, never edited:
  `extended_410_likely_high_study.py`, `extended_410_likely_high_train.py`, `extended_410_likely_high_ranges.py`.
- Produces: `afterhours_high` with `VERSION = "m410-high-2026-12-10"` and new `MEDIANS`, `MEANS`, `SCALES`, `COEFS`,
  `INTERCEPT`, `LOWS`, `HIGHS` (same shapes; `MARGIN` stays 0.10; no function changes); the fixture in its present
  shape with the new versions and a new label `"sameday"`; two blocks of numbers in the spec.

- [ ] **Step 1: Write the failing tests** (`tests/unit/test_afterhours_high.py`)

The version in `test_the_frozen_numbers_have_the_models_shape` becomes `"m410-high-2026-12-10"`; in
`test_the_fixture_is_the_shipped_models_and_has_missing_inputs` the labels must include `"sameday"`, and

```python
def test_a_stock_in_on_the_days_volume_is_inside_the_tested_range():
    thin = [c for c in CASES if c["label"] == "sameday"]
    assert len(thin) >= 4
    for c in thin:
        dv = c["features"]["log_dv"]
        assert dv is None or dv < math.log(250_000)
        assert h.likely_high(c["features"]) is not None
```

`test_a_crash_after_the_close_far_beyond_the_tested_days_gives_no_estimate` stays as it is. The docstring names the
new scripts.

- [ ] **Step 2: Run to see it fail** — `... uv run pytest -q tests/unit/test_afterhours_high.py`: FAIL (the version,
  the fixture's `m410_version`, no `"sameday"` label).

- [ ] **Step 3: Write and run `extended_410_sameday_high_study.py`** (usage
  `"$PY" -I -B extended_410_sameday_high_study.py DATA OUT_TXT WT/pipeline`)

A copy of `extended_410_likely_high_study.py` with exactly these changes: `DATA`, `OUT_TXT`, `PIPE` come from `argv`
(no path in the file); it sets `sys.argv` for and imports `extended_410_sameday_train as tr` in place of
`extended_410_train`; `HARNESS` is read from `extended_410_sameday_train.json` (`rows`, `spikes`, `A[0]`, `B[0]`,
`pooled`); a verdict other than PASS exits 3. Definitions, estimators, the pass bar P1 to P3, the bootstrap (2,000
reps, seed 19) and the description are untouched. After the description it prints

```
CARD NUMBERS (likely high, study on m410-2026-12-10's rows)
  P1 … ; P2 … ; P3 … ; VERDICT: PASS
  estimate as the card prints it (pooled test names with a trade): p10 +x.x%, p50 +x.x%, p90 +x.x% above P0
  reached their estimate: spiked xx.x% (n names); not spiked xx.x% (n names)
```

Run it from `MAIN/pipeline/.cache/diag` with `OUT_TXT = extended_410_sameday_high_study.txt` — Expected: exit 0, the
harness `MATCH`, `VERDICT: PASS`. On exit 2 or 3: stop and report the `.txt`; the Likely high is not refitted.

- [ ] **Step 4: Write and run `extended_410_sameday_high_train.py`** (usage
  `"$PY" -I -B extended_410_sameday_high_train.py DATA OUT_TXT WT/pipeline`)

A copy of `extended_410_likely_high_train.py` with exactly these changes: it imports `extended_410_sameday_train as
tr`; `HARNESS` (`rows`, `spikes`, `nights` = `days`) from the `.json`; the shipped model loaded from `WT` must have
`VERSION == "m410-2026-12-10"` (else exit 2); `VERSION = "m410-high-2026-12-10"`; `ABOUT` names this script and the
new versions. Added:
  - **The tested range**, as `extended_410_likely_high_ranges.py` computes it: for each of the 17 inputs, the lowest
    and highest finite value on the training set (the sixteen before the median fill, then the logit), printed in
    the paste block as `LOWS` and `HIGHS` in the layout of the other tuples. The in-memory check also requires every
    training-set row to be inside the range with the 10% margin (else exit 4).
  - **The fixture's `"sameday"` cases:** after the samples, up to 6 other training-set rows with `added` true (same
    generator); fewer than 4: exit 3.
  - Three printed lines after the description: the training-set size and how many no-trade names were left out;
    how many training-set rows are `added`; and `lowest ah_move_410 on the training set: x (−yy.y% from the close)`.

Run it with `OUT_TXT = extended_410_sameday_high_train.txt` — Expected: exit 0; a reached share within 45%-55%; a
worst difference at or below 1e-9; the paste block; the fixture written.

- [ ] **Step 5: Update `afterhours_high.py`.** Replace the seven tuples / numbers with the paste block verbatim and
  set `VERSION`. In the docstring: the scripts' new names and run date, the training-set size and the no-trade
  count from the `.txt`, the model version it ranks by, and in the tested-range paragraph the new lowest move by
  4:10 PM (from the printed line) in place of "-53%". No code changes.

- [ ] **Step 6: Run the tests**

Run: `... uv run pytest -q tests/unit/test_afterhours_high.py tests/unit/test_afterhours_job.py
tests/integration/test_afterhours_db.py`, then `... uv run pytest -q` and `uv run ruff check .` — Expected: PASS and
clean. If `test_a_crash_after_the_close_far_beyond_the_tested_days_gives_no_estimate` fails (the new tested days
reach an 80% fall), do not change the test or the margin: stop and report the printed lowest move.

- [ ] **Step 7: Paste the two blocks into the spec** under "The retrain's numbers", each in a code fence under a
  `### Likely high` heading: the study's `CARD NUMBERS` block, then the train script's three printed lines. Remove
  what is left of the placeholder sentence.

- [ ] **Step 8: Commit** (`feat(extended): refit the after-hours likely high on the retrained model`).

---

### Task 4: The 20-night check counts the live model's nights (pipeline)

**Files:**
- Modify: `pipeline/src/advisor/extended/afterhours_store.py` (`check_counts`),
  `pipeline/src/advisor/extended/afterhours.py` (`settle`, the docstring's "The check" paragraph)
- Test: `pipeline/tests/integration/test_afterhours_db.py`

**Interfaces:**
- Produces: `check_counts(conn, model_version: str, nights: int = 20) -> dict` — as now, over the first `nights`
  built nights **whose `model_version` is `model_version`** (a missed marker and a night of another model take no
  place). `settle` calls it with `afterhours_model.VERSION` and `CHECK_NIGHTS`, before and after its writes.

- [ ] **Step 1: Write the failing tests** (`tests/integration/test_afterhours_db.py`)

Every existing `store.check_counts(db…)` call gains `VERSION` as its second argument (`store.check_counts(db,
VERSION)`, `store.check_counts(db, VERSION, nights=21)`). New:

```python
EARLIER = "m410-2026-12-09"


def test_the_check_counts_only_the_nights_of_the_given_model(db):
    for day in (date(2026, 12, 9), date(2026, 12, 10)):  # the earlier model: a spike in both top 10s each night
        store.insert_night(db, night(day, model_version=EARLIER), [row("OLD", 1, 1, day=day)])
        store.settle_row(db, ids(db, day)["OLD"], spiked=True, status="settled")
    new = date(2026, 12, 11)
    store.insert_night(db, night(new), [row("NEW", 1, day=new), row("OPEN", 2, day=new)])
    store.settle_row(db, ids(db, new)["NEW"], spiked=True, status="settled")
    assert store.check_counts(db, VERSION) == {"nights": 1, "complete": 0, "model": 1, "movers": 0}
    assert store.check_counts(db, EARLIER) == {"nights": 2, "complete": 2, "model": 2, "movers": 2}
    assert store.check_counts(db, "no-such-model") == NO_CHECK
```

In `test_the_20_night_check_is_stated_once`, before the loop: two more complete nights of the earlier model on the
two sessions before `before_t[0]`, each with one `XXX` row at chance rank 1 that spiked (inserted like the loop's,
with `EARLIER`). The test's three assertions do not change: the stated check is still
`{"model": 20, "movers": 20, "passed": False}` and `check_counts(db, VERSION)` still
`{"nights": 20, "complete": 19, "model": 19, "movers": 19}`.

- [ ] **Step 2: Run to see them fail** — `... uv run pytest -q tests/integration/test_afterhours_db.py`: FAIL
  (`check_counts` takes no model).

- [ ] **Step 3: Implement** `check_counts` (the `first` CTE gains `and model_version = %s`) and the two calls in
  `settle`. The docstrings say the check is over the first 20 built nights of the running model
  (`afterhours_model.VERSION`), so a retrained model starts its own check.

- [ ] **Step 4: Run the tests** — the Step 2 command, `... uv run pytest -q tests/unit/test_afterhours_job.py`, then
  `uv run ruff check .`: PASS and clean.

- [ ] **Step 5: Commit** (`feat(extended): the 20-night check counts the running model's nights`).

---

### Task 5: The card's record and check count the live model's nights

**Files:**
- Modify: `web/lib/afterhours-forecast.ts`, `web/lib/data/afterhours-forecast.ts`,
  `web/components/extended/AfterhoursCard.tsx`, `web/e2e/db.ts` (`seedAhNight`)
- Test: `web/lib/afterhours-forecast.test.ts`, `web/lib/data/afterhours-forecast.test.ts`,
  `web/components/extended/AfterhoursCard.test.tsx`, `web/e2e/afterhours-forecast.spec.ts`

**Interfaces:**
- Consumes: column `afterhours_forecast_days.model_version` (text, not null; already there and readable).
- Produces, in `web/lib/afterhours-forecast.ts`:
  - `AhNight.modelVersion: string`;
  - `liveNights(nights: AhNight[]): AhNight[]` — the nights whose `modelVersion` is that of the night with the
    latest `day`, in the order given; `[]` for none;
  - `recordLabel(nights: AhNight[]): string` — `'since the first forecast'` when every night is live, else
    `` `since ${shortDay(first)}` `` with `first` the earliest live night's day;
  - `countedFromLine(nights: AhNight[]): string | null` — null when every night is live; else
    `` `Counted from ${shortDay(first)}, when the list's rules last changed: ${n} earlier ${n === 1 ? 'night is' : 'nights are'} left out.` ``
    with `n` the nights that are not live.
- The card's `Record` gives `tallyOf`, `likelyHighTally` and `checkOf` the live nights and only the history rows of
  those nights; its label is `recordLabel(data.allNights)`; when `countedFromLine(data.allNights)` is not null it is
  one more `<p className="sub ch-fine" data-testid="ah-counted">` after the check line. Earlier forecasts are
  untouched.

- [ ] **Step 1: Write the failing unit tests**

The `night()` helpers of the three unit test files gain `modelVersion: 'm410-2026-12-10'`.

`lib/afterhours-forecast.test.ts`:

```ts
describe('the live model', () => {
  const old = (day: string) => night({ day, modelVersion: 'm410-2026-12-09', settledAt: `${day}T23:35:00Z` })
  const live = (day: string) => night({ day, settledAt: `${day}T23:35:00Z` })
  const mixed = [old('2026-12-09'), live('2026-12-14'), old('2026-12-10'), live('2026-12-11')]

  it("keeps the nights built by the newest night's model, in the order given", () => {
    expect(liveNights(mixed).map((n) => n.day)).toEqual(['2026-12-14', '2026-12-11'])
    expect(liveNights([old('2026-12-09'), old('2026-12-10')])).toHaveLength(2)
    expect(liveNights([])).toEqual([])
  })

  it('says from when it counts, only when earlier nights are left out', () => {
    expect(recordLabel(mixed)).toBe('since Dec 11')
    expect(countedFromLine(mixed)).toBe("Counted from Dec 11, when the list's rules last changed: 2 earlier nights are left out.")
    expect(countedFromLine([live('2026-12-11'), old('2026-12-10')])).toBe(
      "Counted from Dec 11, when the list's rules last changed: 1 earlier night is left out.",
    )
    for (const same of [[live('2026-12-11'), live('2026-12-14')], [old('2026-12-09')], []]) {
      expect(recordLabel(same)).toBe('since the first forecast')
      expect(countedFromLine(same)).toBeNull()
    }
  })
})
```

`lib/data/afterhours-forecast.test.ts`: `NIGHT` gains `model_version: 'm410-2026-12-10'`; the mapped night gains
`modelVersion: 'm410-2026-12-10'`; both night queries' `select` argument contains `model_version`.

`components/extended/AfterhoursCard.test.tsx`, a new test beside the record's:

```tsx
  it('counts the record and the check over the live model only, and says so', () => {
    const settled = (day: string, modelVersion?: string) =>
      night({ day, cutoff: `${day}T21:10:00Z`, settledAt: `${day}T23:35:00Z`, ...(modelVersion ? { modelVersion } : {}) })
    const spike = (day: string, symbol: string) =>
      row({ day, symbol, chanceRank: 1, moveRank: 1, status: 'settled', spiked: true, endChange: 0.05, highChange: 0.3 })
    const allNights = [night(), settled('2026-12-04'), settled('2026-12-03', 'm410-2026-12-09'), settled('2026-12-02', 'm410-2026-12-09')]
    const history = [spike('2026-12-04', 'N1'), spike('2026-12-03', 'O1'), spike('2026-12-02', 'O2')]
    const html = renderToStaticMarkup(<AfterhoursCard data={data({ history, allNights })} />)
    expect(recordText(html, 'ah-record-model')).toMatch(/^Model top 10Nights1Names1Spiked1 \(100\.0%\)/)
    expect(recordText(html, 'ah-record-movers')).toMatch(/^Biggest movers at 3:30Nights1Names1Spiked1 /)
    expect(html).toContain('since Dec 4')
    expect(html).not.toContain('since the first forecast')
    expect(lineOf(html, 'ah-check')).toBe('Check after 20 nights: 1 of 20 so far')
    expect(lineOf(html, 'ah-counted')).toBe("Counted from Dec 4, when the list's rules last changed: 2 earlier nights are left out.")
    // one model only: as before
    const one = renderToStaticMarkup(<AfterhoursCard data={data({ history: history.slice(0, 1), allNights: allNights.slice(0, 2) })} />)
    expect(one).toContain('since the first forecast')
    expect(one).not.toContain('data-testid="ah-counted"')
  })
```

- [ ] **Step 2: Run them to see them fail** — PowerShell, `WT\web`: `npx vitest run lib/afterhours-forecast.test.ts
  lib/data/afterhours-forecast.test.ts components/extended/AfterhoursCard.test.tsx`: FAIL (no `liveNights`, no
  `modelVersion`).

- [ ] **Step 3: Implement** the library, the loader (`model_version` joins `NIGHT_COLUMNS`, `NightDb`, `toNight`) and
  the card, as the Interfaces block says. The library's header comment names this spec beside the two others.

- [ ] **Step 4: Run the unit tests** — `npx vitest run`, `npm run typecheck`, `npm run lint`: PASS.

- [ ] **Step 5: Extend the end-to-end tests**

`e2e/db.ts` `seedAhNight`: `modelVersion` defaults to `'m410-test'` and is what goes into `model_version` (its doc
comment says so). `e2e/afterhours-forecast.spec.ts`, a new test after the record's:
"nights of an earlier model are left out of the record and the check" — seed three nights: 2026-12-03
(`modelVersion: 'm410-old'`, settled) with ZO1 at chance rank 1 and move rank 1, settled, spiked; 2026-12-04
(settled) with ZA1 at chance rank 1, settled, no spike; 2026-12-07 (open) with one open row. Expect: the model
record's cells start `['1', '1', '0 (0.0%)']`; `ah-check` reads `Check after 20 nights: 1 of 20 so far`;
`ah-counted` reads `Counted from Dec 4, when the list's rules last changed: 1 earlier night is left out.`; the
record's label reads `since Dec 4`; and the spec file's `folds(page)` has two (Dec 4 and Dec 3).

- [ ] **Step 6: Run them** — the local stack running (`npm run db:status`; `npm run db:start` if not):
  `npx playwright test e2e/afterhours-forecast.spec.ts e2e/extended-forecast.spec.ts e2e/extended.spec.ts`: PASS.

- [ ] **Step 7: Commit** (`feat(extended): the after-hours record and check count the live model's nights`).

---

### Task 6: The Why tag and the notes' numbers

**Files:**
- Modify: `web/lib/afterhours-forecast.ts`
- Test: `web/lib/afterhours-forecast.test.ts`, `web/components/extended/AfterhoursCard.test.tsx`,
  `web/e2e/afterhours-forecast.spec.ts`

**Interfaces:**
- Consumes: the three blocks under "The retrain's numbers" in the spec (Tasks 2 and 3). They are the only source of
  the numbers below; nothing is taken from this plan, the research files or the earlier copy.
- Produces, in `web/lib/afterhours-forecast.ts`: `AH_DOLLAR_MIN = 250_000`; `ahWhyLines` ends its second line with
  `" · in on the day's volume"` when `row.dollarVolume < AH_DOLLAR_MIN`; `AH_RULE_NOTE`; `AH_NOTES` with twelve
  notes; `AH_LIKELY_HIGH_NOTE` with the re-run study's numbers.
- Copy, exact, `{…}` filled from the spec's blocks. "N in 100" is `Math.round(100 * spikes / names)`; a percent
  keeps the block's own digits unless a rule here says otherwise.
  - `AH_NOTES[0]`: `Tested on 58 days (Sep 15 to Dec 7, 2026; the 1 PM close on Nov 27 left out), each half trained on the other: {top 10 in 100} in 100 of the top 10 spiked ({pooled top 10 spikes} of 580), against {movers in 100} in 100 of the biggest movers at 3:30 ({pooled movers spikes} of 580) and fewer than 1 in 100 of all the stocks scored.`
  - `AH_NOTES[1]`: `The lead over the 3:30 movers is modest: {fold A model} spikes against {fold A plain 3:30} in one half and {fold B model} against {fold B plain 3:30} in the other, of 290 names each.`
  - `AH_NOTES[2]`: `By place, picks 1 to 3 spiked {ranks 1-3 in 100} in 100 times and picks 4 to 10 {ranks 4-10 in 100} in 100.`
  - `AH_NOTES[3]`: `A spike is not a gain. On a spike, the highest five-minute close after 4:10 PM was typically {hits, rounded to a whole percent}% above the 4:10 PM price; over all top-10 stocks, {all, one decimal}%. That is the best price seen, not one anyone could be sure to get.`
  - `AH_NOTES[4]` (the high) is unchanged. `AH_NOTES[5]` is `AH_LIKELY_HIGH_NOTE`: today's text with `+2.3%`,
    `+8.9%`, `+4.9%` replaced by the study block's p10, p90, p50 (as printed, one decimal), and `98` and `39` by its
    reached shares for spiked and not spiked, each `Math.round`ed.
  - `AH_NOTES[6]`: unchanged (`The test that confirmed the model re-used the same 58 days …`).
  - `AH_NOTES[7]` is `AH_RULE_NOTE`: `A stock qualifies with US$250K traded the session before, or in the day's own regular session ("in on the day's volume" under Why). The second way was added in December 2026 after a test on the same 58 days, not a new sample; the check after 20 nights started again with it.`
  - `AH_NOTES[8..11]`: today's last four notes, unchanged and in the same order.
- **Stop and report instead of writing the copy** if a block is missing from the spec, or if the model's lead over
  the 3:30 movers is above 29 spikes in either half ("modest" would no longer be true: the controller rewords it).

- [ ] **Step 1: Write the failing unit tests**

`lib/afterhours-forecast.test.ts`, in "says why":

```ts
    // under US$250K the session before: it can only be in on the day's own volume
    expect(ahWhyLines(row({ dollarVolume: 62_000, dollarMultiple: 0.3 }))[1]).toBe(
      "US$2.30 at 4:10 · prior session US$62K traded, 0.3× usual · in on the day's volume",
    )
    expect(ahWhyLines(row({ dollarVolume: 0, dollarMultiple: 0 }))[1]).toBe(
      "US$2.30 at 4:10 · prior session US$0 traded, 0.0× usual · in on the day's volume",
    )
    expect(ahWhyLines(row({ dollarVolume: 249_999, dollarMultiple: null }))[1]).toBe(
      "US$2.30 at 4:10 · prior session US$250K traded · in on the day's volume",
    )
    expect(ahWhyLines(row({ dollarVolume: 250_000, dollarMultiple: null }))[1]).toBe('US$2.30 at 4:10 · prior session US$250K traded')
    expect(AH_DOLLAR_MIN).toBe(250_000)
```

In "the copy": the expected `AH_NOTES` array becomes the twelve notes above, written out in full with the spec's
numbers; `toHaveLength(12)`; `AH_LIKELY_HIGH_NOTE` and `AH_RULE_NOTE` each equal their exact text; the
`not.toMatch(/\b(buy|sell|should|will)\b/i)` loop stays and covers the new note. Rename the test to say twelve.
`components/extended/AfterhoursCard.test.tsx`: `toHaveLength(12)` and `'12 notes'`.

- [ ] **Step 2: Run to see them fail** — `npx vitest run lib/afterhours-forecast.test.ts
  components/extended/AfterhoursCard.test.tsx`: FAIL.

- [ ] **Step 3: Implement** the constant, the Why tag and the notes. `AfterhoursList.tsx` needs no change (it
  renders both Why lines); the `ahWhyLines` doc comment and `AhRow.dollarVolume`'s say a value under US$250K means
  the stock is in on the day's volume.

- [ ] **Step 4: Run the unit tests** — `npx vitest run`, `npm run typecheck`, `npm run lint`: PASS.

- [ ] **Step 5: Extend the end-to-end tests** (`e2e/afterhours-forecast.spec.ts`)

- "the newest night shows its 10 highest chances with a live Price now": seed its second stock with
  `dollarVolume: 62_000, dollarMultiple: 0.3`; that row's `ah-why` text ends `in on the day's volume`, the first
  row's does not contain it.
- "nothing scrolls sideways at any width, and on a phone each stock is a block": one live row and the settled row
  get `dollarVolume: 62_000, dollarMultiple: 0.3` (the longest Why line); the test's existing no-overflow
  assertions must hold at every width it already checks.
- The notes' own assertions need no change (they read `AH_NOTES`).

- [ ] **Step 6: Run them** — `npx playwright test e2e/afterhours-forecast.spec.ts e2e/extended-forecast.spec.ts
  e2e/extended.spec.ts`: PASS. If the sideways test finds an overflow, stop and report the width and the pixels (no
  font, breakpoint or column change here).

- [ ] **Step 7: Commit** (`feat(extended): the after-hours card marks stocks in on the day's volume; retrained notes`).

---

### Task 7: The whole branch

**Files:** none new.

- [ ] **Step 1: Pipeline** — `... uv run pytest -q` and `uv run ruff check .`: PASS and clean, the
  `*_owner_read_pipeline_write` tests aside (they run in CI).
- [ ] **Step 2: Web** — PowerShell in `WT\web`: `npx vitest run`, `npm run typecheck`, `npm run lint`,
  `npx playwright test`: PASS.
- [ ] **Step 3: The numbers agree** — every number in `AH_NOTES` is in the spec's blocks;
  `afterhours_model.VERSION`, the parity fixture's `model_version` and the high fixture's `m410_version` are
  `m410-2026-12-10`; `afterhours_high.VERSION` and its fixture's `version` are `m410-high-2026-12-10`; the 12-09
  versions remain only in `docs/`, in migration 0029's comment, in the stored string of
  `tests/integration/test_schema.py` and as the "earlier model" in tests; nothing in `web/` or `pipeline/src` still
  quotes `104 of 580`, `64 spikes`, `1,605` or `1605`.
- [ ] **Step 4: What must not be in the branch** — `git status --short` is clean; `git diff main --stat` names only
  files this plan lists (and the spec and this plan); the diff holds no secret, no account detail, no `.env`
  content, no user name and no absolute path of this machine (search it for a drive letter followed by `:\` or `:/`,
  and for `Users`); no local script or `.txt` / `.json` output is tracked; every changed file has LF endings (no
  whole-file rewrites in the stat, the two generated modules and fixtures aside).
- [ ] **Step 5: Spec check** — read the spec's Goals, "What gets built" and Go-live against the branch and list
  anything not built, or built differently, in the report. No commit unless a fix is needed.

## After the branch (the controller and the owner; not an implementer)

- [ ] **The go-live check, before any push** (network; a local script in `MAIN/pipeline/.cache/diag`, never
  committed). On a full session day T:
  1. At about 4:11 PM New York time: one spark pass with the build's own code (`scan.yahoo_scan` with `QUERY`,
     `scan.reading(resp, T, post_window(T, 4:10 PM))`, `afterhours_rule.intraday`) over the US stock list
     (`DATA/universe.csv`), saving the raw answers. In-band stocks are the build's `asked` set: answered on T, a
     regular trade by the 3:25 PM bar, the price by 4:10 in US$0.20-20.
  2. After 4:30 PM: Yahoo's hourly bars for the in-band stocks (as `DATA/hourly60m` was fetched: interval 60m, no
     pre/post), summed as Task 2's `hourly_volume` does.
  3. **Pass** = `Reading.volume` is not `None` for at least 95% of the in-band stocks **and** the median of
     (`Reading.volume` / the hourly sum), over the in-band stocks with both and a sum above 0, is within 0.9-1.1.
     Also reported, not judged: the ratio's 10th and 90th percentile, and how many in-band stocks fall on different
     sides of US$250K by the two volumes (each x the scan's close).
  4. A fail: no push; report the numbers to the owner (a different live source needs a new design).
- [ ] **Push** (the owner) after the check passes and before 4:10 PM of the next session. No migration to apply.
  Until that session's build the newest list on the card is the earlier model's, under the new notes.
- [ ] **First live night, before saying it works** (read-only): the run's summary shows `sameday` and
  `no_day_volume` (a `no_day_volume` above 5% of `asked_daily` is a finding); the stored night's `model_version` is
  `m410-2026-12-10`; any stored row with `dollar_volume` under 250,000 shows the Why tag; every row has a chance and
  most a likely high; the record's label and the "Counted from" line name that night; after the 9:10 PM settle the
  results fill in. Compare two or three `sameday` stocks' day volume with Yahoo's final daily bar the next morning.
- [ ] **Later:** the forecast replay (branch `forecast-replay`) is built after this and replays with the new model
  and rule.
