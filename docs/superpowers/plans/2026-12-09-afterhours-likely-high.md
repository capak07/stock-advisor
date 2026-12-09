# After-hours forecast: likely high Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each stock on the 4:10 PM after-hours forecast card shows a "Likely high": a frozen model's middle estimate
of how high it gets that evening, as a percent above the 4:10 PM price, with "Reached it" / "Below it" once settled,
a count in the card's record and one note.

**Architecture:** A local, git-ignored training script fits one linear median regression on the study's rows and
prints its numbers; they are pasted into a new constants module `afterhours_high.py` and proved by a parity fixture.
The build stores the estimate in one new nullable column (`afterhours_forecast.likely_high`, migration 0029) for
every row it stores; the settle never touches it. The web card reads the column and adds a column, a record count
and a note. The chance model, the list, the spike rule, the timing and the 20-night check do not change.

**Tech Stack:** Python 3.12 in `pipeline/` (psycopg, pytest, ruff, run with `uv`); scikit-learn only in the local
training script; Postgres (Supabase); Next.js 16 / React 19 in `web/` (Vitest, Playwright).

**Spec:** `docs/superpowers/specs/2026-12-09-afterhours-likely-high-design.md` (approved by the owner 2026-12-09).
Read it in full; it is binding. It builds on `docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md`.

**Base:** branch `afterhours-likely-high` (HEAD c6c367c + this plan). `WT` is this branch's worktree, `MAIN` the main
checkout of the repo (its git-ignored `pipeline/.cache/diag/` holds the research scripts), `DATA` the study's cached
data folder and `PY` the Python that has scikit-learn; the dispatch prompt gives both absolute paths (and `WT`,
`MAIN`). Never write any of them into a repo file.

## Global Constraints

- **Display only.** Nothing places an order, sizes a position or sends an alert. No "target", "sell at" or
  price-prediction wording, never a promise; the likely high is shown as a percent only, never as a price.
- **No change** to the chance model (`afterhours_model.py` is generated: do not edit it), the list, the spike rule,
  the timing, the result columns, the 20-night check, or the Pre-market forecast card. Every existing test passes
  with only the edits this plan names.
- **The model is frozen in code**, like M410: no retraining and no scikit-learn at run time.
- **Names.** Module `advisor/extended/afterhours_high.py`, `VERSION = "m410-high-2026-12-09"`. Column
  `afterhours_forecast.likely_high` (numeric, nullable; a fraction above P0: 0.049 is +4.9%; not clipped, so it may
  be negative; null = no estimate). Migration file named exactly
  `supabase/migrations/0029_afterhours_likely_high.sql`: the owner already applied it in production on 2026-12-09
  under that name (the migrate tool records file names), so the name must match and the SQL must be safe to run
  again.
- **The empty mark** is the em dash `—` this card already uses for a missing value, in a `num sub` span.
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
- **Never** read, print or copy `pipeline/.env.local`; never open `web/.local/`; never connect to the production
  database. No test touches the network.
- **The repo is public:** no absolute path of this machine, no user name, no trades, holdings, account details or
  secrets in code, tests, fixtures, commits or reports. Test stocks are made-up symbols, except the parity fixture,
  which holds public market data as the existing one does.
- **Read-only research files** (never edit or move): everything under `MAIN/pipeline/.cache/diag/` except the one
  script Task 1 creates there, and everything under `DATA`.
- **Git:** commit on the branch only; never push; never `--no-verify`. Write the message to a file outside the repo
  and run `git commit -F <file>` as its own command. End messages with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- **Rows from before this change** (`likely_high` null), alone or beside new rows in one night and one record: the
  cell shows `—`, never "Reached it" or "Below it", and the row is left out of the record's count. Tests in Task 3.
- **An estimate with no high to compare** (open, `no_trade`, `void`, `no_price`, or settled with no stored high): the
  estimate shows alone, and the row is not counted. Tests in Task 3.
- **A negative estimate, and a high exactly at the estimate:** stored and shown as it is (`−1.2%`); equal counts as
  reached. Tests in Tasks 1, 2 and 3.
- **An estimate that cannot be computed** (a non-finite or absent input, an overflow, an unforeseen error): a missing
  or non-finite input takes the training set's median; anything else stores null for that row, and the night's list
  is still built. Tests in Tasks 1 and 2.
- **One more column on a narrow screen:** no sideways scroll at any width, and on a phone the likely high sits under
  its label in the stacked block. Test in Task 3.

## File Structure

| File | Responsibility |
|---|---|
| `MAIN/pipeline/.cache/diag/extended_410_likely_high_train.py` (local, git-ignored, never committed) | fit once, print the frozen numbers, write the fixture |
| `pipeline/src/advisor/extended/afterhours_high.py` | the frozen numbers and `likely_high(features)` |
| `pipeline/tests/fixtures/extended/afterhours_high_parity.json` (written by the script) | inputs and scikit-learn's estimate for sampled rows |
| `supabase/migrations/0029_afterhours_likely_high.sql` | the column |
| `pipeline/src/advisor/extended/afterhours_store.py`, `afterhours.py` | the column in the stored row; the build computes it |
| `web/lib/afterhours-forecast.ts`, `web/lib/data/afterhours-forecast.ts` | the field, copy and pure functions; the loader |
| `web/components/extended/AfterhoursList.tsx`, `AfterhoursCard.tsx`, `web/app/styles/pages.css` | the column, the record count, the stacked layout |

---

### Task 1: Fit and freeze the likely-high model

**Files:**
- Create (local only, never `git add`): `MAIN/pipeline/.cache/diag/extended_410_likely_high_train.py`; it writes
  `extended_410_likely_high_train.txt` beside itself
- Create: `pipeline/src/advisor/extended/afterhours_high.py`
- Create (written by the script): `pipeline/tests/fixtures/extended/afterhours_high_parity.json`
- Test: `pipeline/tests/unit/test_afterhours_high.py`

**Interfaces:**
- Consumes: `advisor.extended.afterhours_model` (`FEATURES`, 16 names; `linear(features) -> float`, the M410 logit;
  `raw_chance`; `VERSION`). Read, never edited, in `MAIN/pipeline/.cache/diag/`: `extended_410_train.py` (`load()`
  builds the study rows `f` with `sym`, `sidx`, `y10`, `hi410`, `base_rank` and the 16 inputs; `FEATS`, `SESS`,
  `eps`) and `extended_410_likely_high_study.py` (the passed study: how it imports the train module, builds `y`,
  fills, scales and fits M1).
- Produces: `afterhours_high` with `VERSION = "m410-high-2026-12-09"`,
  `INPUTS = (*afterhours_model.FEATURES, "m410_logit")` (17), `MEDIANS` (16 floats, `FEATURES` order), `MEANS`,
  `SCALES`, `COEFS` (17 floats each, `INPUTS` order), `INTERCEPT`, and
  `likely_high(features: Mapping[str, float | None]) -> float | None` (a fraction above P0; `None` when it cannot be
  computed).
- Produces: the fixture `{"about", "version", "m410_version", "cases": [...]}`; each case
  `{"label": "sample" | "missing" | "blanked", "symbol", "t", "features": {16 names: float | null}, "m410_logit",
  "likely_high"}`.

- [ ] **Step 1: Write the failing test** `pipeline/tests/unit/test_afterhours_high.py`

```python
DOC = json.loads((Path(__file__).parents[1] / "fixtures" / "extended" / "afterhours_high_parity.json").read_text("utf-8"))
CASES = DOC["cases"]
FULL = next(c["features"] for c in CASES if None not in c["features"].values())

def test_the_frozen_numbers_have_the_models_shape():
    assert h.VERSION == "m410-high-2026-12-09" and h.INPUTS == (*afterhours_model.FEATURES, "m410_logit")
    assert len(h.MEDIANS) == 16 and len(h.MEANS) == len(h.SCALES) == len(h.COEFS) == 17
    numbers = (*h.MEDIANS, *h.MEANS, *h.SCALES, *h.COEFS, h.INTERCEPT)
    assert all(isinstance(x, float) and math.isfinite(x) for x in numbers) and all(s > 0 for s in h.SCALES)

def test_the_fixture_is_the_shipped_models_and_has_missing_inputs():
    assert (DOC["version"], DOC["m410_version"]) == (h.VERSION, afterhours_model.VERSION)
    assert len(CASES) >= 32 and {c["label"] for c in CASES} >= {"sample", "blanked"}
    assert all(set(c["features"]) == set(afterhours_model.FEATURES) for c in CASES)
    assert sum(1 for c in CASES if None in c["features"].values()) >= 2

@pytest.mark.parametrize("case", CASES, ids=lambda c: f"{c['label']}-{c['t']}-{c['symbol']}")
def test_the_module_reproduces_the_training_scripts_estimates_to_1e_9(case):
    assert afterhours_model.linear(case["features"]) == pytest.approx(case["m410_logit"], rel=0, abs=1e-9)
    assert h.likely_high(case["features"]) == pytest.approx(case["likely_high"], rel=0, abs=1e-9)

@pytest.mark.parametrize("bad", [math.inf, -math.inf, math.nan])
def test_a_non_finite_input_is_a_missing_one(bad):
    assert h.likely_high({**FULL, "rel_dv": bad}) == h.likely_high({**FULL, "rel_dv": None})
    assert h.likely_high({k: v for k, v in FULL.items() if k != "rel_dv"}) == h.likely_high({**FULL, "rel_dv": None})

def test_a_negative_estimate_is_not_clipped(monkeypatch):
    monkeypatch.setattr(h, "INTERCEPT", h.INTERCEPT - 1.0)
    assert -1 < h.likely_high(FULL) < 0

def test_an_estimate_that_overflows_is_none(monkeypatch):
    monkeypatch.setattr(h, "INTERCEPT", 1000.0)
    assert h.likely_high(FULL) is None
```

(`h` is `advisor.extended.afterhours_high`.)

- [ ] **Step 2: Run it to see it fail**

Run: `... uv run pytest -q tests/unit/test_afterhours_high.py` — Expected: an error collecting (no
`advisor.extended.afterhours_high`, no fixture).

- [ ] **Step 3: Write `extended_410_likely_high_train.py`** (local; usage
  `"$PY" -I -B extended_410_likely_high_train.py DATA OUT_TXT WT/pipeline`)

It starts as `extended_410_likely_high_study.py` does (sets `sys.argv` to
`[extended_410_train.py, "parity", DATA, OUT_TXT, WT/pipeline]`, puts its own folder on `sys.path`, imports
`extended_410_train as tr`; its own `out()` and `write_and_exit(code)`), with `DATA` from `argv`, never hard-coded.
Cached data only: no network, no database, no `.env` file. It writes only `OUT_TXT` and, on success, the fixture.
In order:
  1. `L = tr.load()`; `f, days = L["f"], L["days"]`. Harness: `len(f) == 112515`, `int(f["y10"].sum()) == 488`,
     `len(days) == 58`; otherwise exit 2.
  2. The shipped M410: load `WT/pipeline/src/advisor/extended/afterhours_model.py` by file path
     (`importlib.util.spec_from_file_location`; no package import) and require `list(m.FEATURES) == tr.FEATS`. For
     every row, with its 16 inputs by name (NaN as `None`): `p = m.raw_chance(...)`, `m410_logit = m.linear(...)`.
     `rank = tr.eps.model_ranks(f.assign(p=p), "p")` (ties by `base_rank`: the bigger 4:10 move, then symbol, as the
     live list).
  3. `y = np.log1p(f["hi410"])` (NaN: no trade from 4:10). Training set: `rank <= 30` and `y` finite, on all 58
     nights. Print its names, its nights (must be 58, else exit 2) and how many no-trade names were left out.
  4. Inputs as the study's `inputs()`: the 16 columns with infinities as NaN, filled with the training set's own
     medians (`imed`; any median NaN: exit 3), then the `m410_logit` column. `StandardScaler().fit` (any
     `var_ == 0`: exit 3, naming the input), then
     `QuantileRegressor(quantile=0.5, alpha=0, solver="highs").fit(Xz, y)` (a non-finite coefficient: exit 3).
  5. Checks and description: the in-sample reached share `mean(y >= prediction)` must be within 45%-55% (else
     exit 3); print it, the estimate's 10th / 50th / 90th percentile in % above P0 over the training set's ranks
     1-10, its smallest and largest, and how many estimates are negative.
  6. The paste block: `MEDIANS`, `MEANS` (`mean_`), `SCALES` (`scale_`), `COEFS` (`coef_`) as tuples, one
     `repr(float)` a line with its input's name as a comment (the layout of `afterhours_model.py`'s tuples), and
     `INTERCEPT`. `exec` that block in memory and, from its numbers alone, compute in pure Python
     `math.expm1(INTERCEPT + sum(COEFS[j] * (v[j] - MEANS[j]) / SCALES[j]))` for every training-set row (`v`: the
     filled inputs, then the logit); the worst difference from `np.expm1(qr.predict(...))` above 1e-9: exit 4,
     nothing written. Then print the block.
  7. The fixture, `numpy.random.default_rng(19)`: 30 random training-set rows (`"sample"`); up to 8 other
     training-set rows with at least one missing input (`"missing"`); and 2 made from the first two sampled rows
     with `rel_dv` and `prev_post_move` set to null (`"blanked"`; their logit is the shipped `linear` of the blanked
     inputs, their estimate the same fill, scale and predict; each is checked against the pure-Python formula as
     in 6 before the file is written). Each case holds the 16 inputs (null for missing),
     `m410_logit` and `likely_high = expm1(prediction)`, with `symbol` and `t` (ISO). `version` is
     `"m410-high-2026-12-09"`, `m410_version` the shipped `m.VERSION`; `about` says what the file is and names no
     path outside the repo. Compact JSON, UTF-8, LF, to
     `WT/pipeline/tests/fixtures/extended/afterhours_high_parity.json`.

- [ ] **Step 4: Run the script**

Run (Git Bash, from `MAIN/pipeline/.cache/diag`):
`"$PY" -I -B extended_410_likely_high_train.py "$DATA" extended_410_likely_high_train.txt "$WT/pipeline"` —
Expected: exit 0; the `.txt` holds the harness line (112,515 rows, 488 spikes, 58 nights), the training-set size,
a reached share between 45% and 55%, a worst difference at or below 1e-9 and the paste block; the fixture exists.
On exit 2, 3 or 4: stop and report the `.txt`; do not adjust the fit.

- [ ] **Step 5: Write `afterhours_high.py`**

The module docstring says what the spec's "The model, frozen" says, with the training-set size and the date the
script printed, and that the numbers are pasted from the local script (do not edit by hand). The constants are the
paste block, verbatim. `likely_high(features)`: each of the 16 inputs is `features.get(name)`, replaced by its
`MEDIANS` entry when `None`, a `bool` or not finite; the 17th is `afterhours_model.linear(features)`; the estimate is
`math.expm1(INTERCEPT + sum(COEFS[j] * (v[j] - MEANS[j]) / SCALES[j]))`; an `OverflowError` or a non-finite result
returns `None`. Pure Python.

- [ ] **Step 6: Run the tests**

Run: `... uv run pytest -q tests/unit/test_afterhours_high.py tests/unit/test_afterhours_model.py` and
`uv run ruff check .` — Expected: PASS, clean.

- [ ] **Step 7: Commit** `afterhours_high.py`, the fixture and the test
  (`feat(extended): the after-hours likely high, a frozen median model`). `git status --short` in `WT` shows nothing
  else; the script and its `.txt` live in `MAIN`'s ignored cache and are not tracked.

---

### Task 2: Store it: migration 0029 and the build

**Files:**
- Create: `supabase/migrations/0029_afterhours_likely_high.sql`
- Modify: `pipeline/src/advisor/extended/afterhours_store.py` (`ROW_COLUMNS`, the module docstring),
  `pipeline/src/advisor/extended/afterhours.py` (`night_rows`, the module docstring's build step 3)
- Test: `pipeline/tests/integration/test_schema.py`, `pipeline/tests/integration/test_afterhours_db.py`,
  `pipeline/tests/unit/test_afterhours_job.py`

**Interfaces:**
- Consumes: `afterhours_high.likely_high(features) -> float | None` (Task 1).
- Produces: every row `night_rows` returns has `"likely_high": float | None`; `afterhours_store.ROW_COLUMNS` ends
  with `"likely_high"`; `SETTLE_FIELDS` is unchanged. Column `afterhours_forecast.likely_high numeric` (nullable),
  which Task 3 reads.

- [ ] **Step 1: Write the failing tests**

`tests/integration/test_schema.py` (import `MIGRATIONS_DIR` from `advisor.store.db`):

```python
def test_an_afterhours_row_keeps_a_likely_high_or_none(db):
    db.execute(AFTERHOURS_DAY)
    db.execute(AFTERHOURS_ROW, ("AAA", 1, None))
    read = "select likely_high from afterhours_forecast"
    assert db.execute(read).fetchone()["likely_high"] is None
    for value in (0.049, -0.012, 0.0):
        db.execute("update afterhours_forecast set likely_high = %s", (value,))
        assert float(db.execute(read).fetchone()["likely_high"]) == pytest.approx(value)
    column = db.execute("select data_type, is_nullable from information_schema.columns"
                        " where table_name = 'afterhours_forecast' and column_name = 'likely_high'").fetchone()
    assert (column["data_type"], column["is_nullable"]) == ("numeric", "YES")
    # production had the column before the branch: the file runs again without an error or a change
    db.execute((MIGRATIONS_DIR / "0029_afterhours_likely_high.sql").read_text("utf-8"))
    assert float(db.execute(read).fetchone()["likely_high"]) == pytest.approx(0.0)
```

`tests/integration/test_afterhours_db.py`: the `row()` helper gains `"likely_high": 0.049`; and

```python
def test_a_rows_likely_high_is_stored_and_the_settle_never_changes_it(db):
    rows = [row("AAA", 1), row("BBB", 2, likely_high=None), row("CCC", 3, likely_high=-0.012)]
    assert store.insert_night(db, night(), rows) == 3
    got = ids(db)
    store.settle_row(db, got["AAA"], end_price=1.62, end_change=0.08, high_change=0.2, spiked=True, status="settled")
    with pytest.raises(ValueError, match="likely_high"):
        store.settle_row(db, got["BBB"], likely_high=0.3, status="settled")
    stored = stocks(db)
    assert float(stored["AAA"]["likely_high"]) == pytest.approx(0.049) and stored["AAA"]["status"] == "settled"
    assert stored["BBB"]["likely_high"] is None and stored["BBB"]["status"] == "open"
    assert float(stored["CCC"]["likely_high"]) == pytest.approx(-0.012)
```

In `test_the_night_is_built_once_at_4_11_and_never_rebuilt`, inside its loop over `stored.values()`:
`assert r["likely_high"] is not None and float(r["likely_high"]) > -1`. In `test_the_evening_settles_from_8_30_pm`,
read `{s: r["likely_high"] for s, r in stocks(db).items()}` after the build and assert it is the same after the
settle.

`tests/unit/test_afterhours_job.py` (import `afterhours_high`; in its "the stored rows" section, after `quote_of`):

```python
HIGH_STOCKS = {"AAA": scored(0.3, 0.1), "BBB": scored(0.2, 0.5), "CCC": scored(0.1, 0.2)}

def high_rows(monkeypatch) -> dict[str, dict]:
    monkeypatch.setattr(afterhours_model, "raw_chance", lambda features: features["rel_dv"])
    quotes = {s: quote_of(v) for s, v in HIGH_STOCKS.items()}
    return {r["symbol"]: r for r in night_rows(NIGHT, quotes, HIGH_STOCKS, {})}

def test_each_stored_row_carries_its_likely_high(monkeypatch):
    rows = high_rows(monkeypatch)
    assert set(rows) == set(HIGH_STOCKS)
    for symbol, r in rows.items():  # chance rows and movers alike
        assert r["likely_high"] == afterhours_high.likely_high(HIGH_STOCKS[symbol].features) > -1

def test_a_likely_high_that_cannot_be_computed_is_none_and_the_row_is_still_stored(monkeypatch):
    real = afterhours_high.likely_high

    def flaky(features):
        if features["rel_dv"] == 0.2:
            raise ValueError("boom")
        return None if features["rel_dv"] == 0.1 else real(features)

    monkeypatch.setattr(afterhours_high, "likely_high", flaky)
    rows = high_rows(monkeypatch)
    assert rows["AAA"]["likely_high"] == real(HIGH_STOCKS["AAA"].features)
    assert rows["BBB"]["likely_high"] is None and rows["CCC"]["likely_high"] is None and len(rows) == 3
```

- [ ] **Step 2: Run them to see them fail**

Run: `... uv run pytest -q tests/integration/test_schema.py tests/integration/test_afterhours_db.py
tests/unit/test_afterhours_job.py` — Expected: FAIL (no column `likely_high`, no migration file, `KeyError:
'likely_high'`); the tests this plan does not touch still pass (the `*_owner_read_pipeline_write` ones aside).

- [ ] **Step 3: Write the migration** `supabase/migrations/0029_afterhours_likely_high.sql`

A `--` header in 0028's style (what the column is, its unit: a fraction above P0, 0.049 is +4.9%, not clipped; null =
no estimate: a row built before it, or one the model could not estimate; set by the build for every stored row,
never changed by the settle; display only; the spec's path), then exactly:

```sql
alter table afterhours_forecast add column if not exists likely_high numeric;
```

- [ ] **Step 4: Implement the store and the build**

`afterhours_store.ROW_COLUMNS` gains `"likely_high"` at its end (its docstring names migration 0029 beside 0028).
In `afterhours.py`, `night_rows` sets `"likely_high"` on every row from `afterhours_high.likely_high(s.features)`,
called through the module (`afterhours_high.likely_high`, so a test can replace it); an exception from it is logged
as a warning naming the symbol and stored as `None` (the file's `# noqa: BLE001` pattern), never raised. The module
docstring's build step 3 says each row also carries its likely high. Nothing else in the job changes: `MISSING`,
the exit codes and the settle are as they are.

- [ ] **Step 5: Run the tests**

Run: the Step 2 command, then `... uv run pytest -q` and `uv run ruff check .` — Expected: PASS and clean, except the
`*_owner_read_pipeline_write` tests (see Global Constraints).

- [ ] **Step 6: Commit** (`feat(extended): store each after-hours row's likely high (migration 0029)`).

---

### Task 3: Show it on the card

**Files:**
- Modify: `web/lib/afterhours-forecast.ts`, `web/lib/data/afterhours-forecast.ts`,
  `web/components/extended/AfterhoursList.tsx`, `web/components/extended/AfterhoursCard.tsx`,
  `web/app/styles/pages.css`, `web/e2e/db.ts` (`seedAhRow`)
- Test: `web/lib/afterhours-forecast.test.ts`, `web/lib/data/afterhours-forecast.test.ts`,
  `web/components/extended/AfterhoursCard.test.tsx`, `web/e2e/afterhours-forecast.spec.ts`

**Interfaces:**
- Consumes: column `afterhours_forecast.likely_high` (Task 2).
- Produces, in `web/lib/afterhours-forecast.ts`:
  - `AhRow.likelyHigh: number | null` (a fraction above P0; may be negative; null = no estimate);
  - `likelyHighText(row: Pick<AhRow, 'likelyHigh'>): string` — `fmtPct(likelyHigh * 100)`, or `'—'` for null;
  - `reachedLikelyHigh(row: AhRow): boolean | null` — null unless `status === 'settled'` with `likelyHigh` and
    `highChange` both known; else `highChange >= likelyHigh`;
  - `likelyHighTally(rows: AhRow[], nights: AhNight[], group: RecordGroup): { reached: number; names: number }` —
    over the nights in the record (`inRecord`), the group's rows (chance rank or move rank 1 to `TOP`) whose
    `reachedLikelyHigh` is not null: how many there are, and how many are true;
  - `AH_LIKELY_HIGH_NOTE`, also `AH_NOTES[5]` (11 notes); `AH_RECORD_LINE` with one sentence added.
- Copy, exact:
  - `AH_LIKELY_HIGH_NOTE`: `"Likely high is the model's middle estimate of the high, shown from the 4:10 PM price: in testing, about half went higher and half did not. The estimates are narrow: 8 in 10 were between +2.3% and +8.9%, the middle one +4.9%. Stocks that spiked reached theirs 98 in 100 times, the rest 39 in 100. Tested on the same 58 days the model was chosen on. An estimate, not a promise of any price."`
  - `AH_RECORD_LINE` ends with the added sentence
    `" Reached likely high: the names whose high got to their likely high, over the names that have both."`
  - Column head and phone label `Likely high`; under the estimate `Reached it` or `Below it`; record head and label
    `Reached likely high`, its value `1 of 2`.

- [ ] **Step 1: Write the failing unit tests**

The `row()` helpers of `lib/afterhours-forecast.test.ts` and `components/extended/AfterhoursCard.test.tsx` gain
`likelyHigh: 0.049`.

`lib/afterhours-forecast.test.ts`:

```ts
describe('the likely high', () => {
  const settled = (over: Partial<AhRow>) => row({ status: 'settled', spiked: false, highChange: 0.05, ...over })

  it('reads as a percent above the 4:10 PM price, as it is, or a dash without one', () => {
    expect(likelyHighText(row())).toBe('+4.9%')
    expect(likelyHighText(row({ likelyHigh: -0.012 }))).toBe('−1.2%')
    expect(likelyHighText(row({ likelyHigh: null }))).toBe('—')
  })

  it('is reached when the stored high got to it, and unknown without both', () => {
    expect(reachedLikelyHigh(settled({}))).toBe(true)
    expect(reachedLikelyHigh(settled({ highChange: 0.049 }))).toBe(true)
    expect(reachedLikelyHigh(settled({ highChange: 0.048 }))).toBe(false)
    expect(reachedLikelyHigh(settled({ likelyHigh: -0.012, highChange: -0.005 }))).toBe(true)
    expect(reachedLikelyHigh(settled({ likelyHigh: null }))).toBeNull()
    expect(reachedLikelyHigh(settled({ highChange: null }))).toBeNull()
    expect(reachedLikelyHigh(row({ highChange: 0.9 }))).toBeNull() // open
    for (const status of ['no_trade', 'void', 'no_price'] as const) expect(reachedLikelyHigh(row({ status, highChange: 0.9 }))).toBeNull()
  })

  it('is counted over the settled nights, per list, leaving out rows without an estimate or a high', () => {
    const done = night({ day: '2026-12-04', settledAt: '2026-12-05T01:35:00Z' })
    const a = { day: '2026-12-04' }
    const rows = [
      settled({ ...a, symbol: 'A1', chanceRank: 1, moveRank: 2, highChange: 0.3 }),
      settled({ ...a, symbol: 'A2', chanceRank: 2, highChange: 0.01 }),
      settled({ ...a, symbol: 'A3', chanceRank: 3, likelyHigh: null, highChange: 0.5 }), // built before the column
      row({ ...a, symbol: 'A4', chanceRank: 4, status: 'no_trade', spiked: false }),
      settled({ ...a, symbol: 'A5', chanceRank: 11, moveRank: 1, highChange: 0.2 }),
      settled({ symbol: 'B1', chanceRank: 1, highChange: 0.9 }), // Monday's night is not in the record yet:
      row({ symbol: 'B2', chanceRank: 2 }), // this one is still open
    ]
    const nights = [night(), done]
    expect(likelyHighTally(rows, nights, 'model')).toEqual({ reached: 1, names: 2 })
    expect(likelyHighTally(rows, nights, 'movers')).toEqual({ reached: 2, names: 2 })
    expect(likelyHighTally([], nights, 'model')).toEqual({ reached: 0, names: 0 })
  })
})
```

In "the copy": `AH_RECORD_LINE`'s expected text gains the added sentence; `AH_NOTES`'s expected array gains
`AH_LIKELY_HIGH_NOTE` at index 5 (after the note that starts "The high is"), its length is 11, the note equals the
exact copy above, and `AH_LIKELY_HIGH_NOTE` does not match `/\b(buy|sell|should|will|target)\b/i`.

`lib/data/afterhours-forecast.test.ts`: `ROW` gains `likely_high: '0.049'` and the second row `likely_high: null`;
the first mapped row's expected object gains `likelyHigh: 0.049`, the second matches `{ likelyHigh: null }`; the
rows query's `select` argument contains `likely_high` and still not `raw_chance`.

`components/extended/AfterhoursCard.test.tsx`:
- the head list in the chance-ranks test becomes
  `['#', 'Stock', 'Why', 'Chance', 'Likely high', '4:10 PM price', 'From 4:10 PM']`, and its first row has
  `text(cellOf(first, 'ah-high'))` `'Likely high+4.9%'`;
- a new test renders `AfterhoursNewest` with six rows and expects the `ah-high` cells, in order:
  settled with `highChange: 0.25` `'Likely high+4.9%Reached it'`; settled with `highChange: 0.02`
  `'Likely high+4.9%Below it'`; settled with `likelyHigh: null, highChange: 0.25` `'Likely high—'`; `no_trade`
  `'Likely high+4.9%'`; settled with `likelyHigh: -0.012, highChange: -0.012` `'Likely high−1.2%Reached it'`; open
  `'Likely high+4.9%'`;
- in the record test: the markup contains `>Reached likely high</th>`; the model row reads
  `'Model top 10Nights1Names3Spiked1 (33.3%)Median at 7:55−2.5%Median high+13.0%Reached likely high1 of 2'`, the
  movers row ends `'Median high+40.0%Reached likely high2 of 2'`; and with every history row's `likelyHigh` null the
  model row ends `'Reached likely high—'`.

- [ ] **Step 2: Run them to see them fail**

Run (PowerShell, `WT\web`): `npx vitest run lib/afterhours-forecast.test.ts lib/data/afterhours-forecast.test.ts
components/extended/AfterhoursCard.test.tsx` — Expected: FAIL (no `likelyHighText`, no `ah-high` cell).

- [ ] **Step 3: Implement the library and the loader**

`lib/afterhours-forecast.ts` as the Interfaces block says (its header comment names this spec beside the first).
`lib/data/afterhours-forecast.ts`: `likely_high` joins `ROW_COLUMNS` after `chance`, `RowDb.likely_high: unknown`,
`toRow` maps `likelyHigh: num(r.likely_high)`.

- [ ] **Step 4: Implement the card**

- `AfterhoursList.tsx`: a head `Likely high` after `Chance`, and in `Row` after the chance cell
  `<td role="cell" className="ch-high r" data-testid="ah-high">`: `<K>Likely high</K>`, the text in a `num` span
  (`num sub` for the dash) and, when `reachedLikelyHigh(row)` is not null, `<div className="sub">` with
  `Reached it` or `Below it` (plain, as +5% Chance's cell in `components/chance/ChanceList.tsx`). The table's class
  list gains `ah-table`. The doc comments of `Row`'s table and of `AfterhoursNewest` name the new column.
- `AfterhoursCard.tsx`: `COLS = 6`; a head `Reached likely high` after `Median high`; `RecordRow` takes
  `high: { reached: number; names: number }` (from `likelyHighTally(data.history, data.allNights, group)`) and adds
  a cell: `<K>Reached likely high</K>`, then `<span className="num">{high.reached}</span>{' '}<span
  className="ch-of">{`of ${high.names}`}</span>`, or the `num sub` dash when `high.names === 0`. The notes need no
  markup change (they render `AH_NOTES`).
- `app/styles/pages.css`, after the forecasts' `xf-table` container rule: where the table is stacked, the likely high
  sits under the result, beside Price now while live (`td.ch-high` already takes the `high` area, right-aligned):

```css
@container ch-list (max-width: 759.98px) {
  .ch-table.xf-table.ah-table tbody tr { grid-template-areas: "rk stock pre" "rk start result" "rk . high" "rk why why"; }
  .ch-table.xf-table.ah-table.ch-live tbody tr { grid-template-areas: "rk stock pre" "rk start result" "rk now high" "rk why why"; }
}
```

  with one comment line above it in the section's style. The record needs no CSS (six values still fill three rows
  beside the name on a phone).

- [ ] **Step 5: Run the unit tests**

Run: `npx vitest run`, `npm run typecheck`, `npm run lint` — Expected: PASS.

- [ ] **Step 6: Extend the end-to-end tests** (`e2e/db.ts`, `e2e/afterhours-forecast.spec.ts`)

- `seedAhRow`: default `likelyHigh: 0.049`, inserted as `likely_high` (its doc comment says so).
- "a settled night shows its results and no Price now": the heads gain `'Likely high'` after `'Chance'`; seed ZA5
  with `likelyHigh: null`; the `ah-high` cells read, for ZA1 to ZA5, `'Likely high+4.9%Reached it'`,
  `'Likely high+4.9%'`, `'Likely high+4.9%'`, `'Likely high+4.9%'`, `'Likely high—'`.
- "the newest night shows its 10 highest chances with a live Price now": the first row's `ah-high` reads
  `'Likely high+4.9%'`.
- "the record counts settled nights …": the cells become `['1', '3', '1 (33.3%)', '−4.0%', '+6.0%', '1 of 2']` and
  `['1', '2', '2 (100.0%)', '+20.0%', '+30.0%', '2 of 2']`; the heads gain `'Reached likely high'`; in the opened
  fold ZA2's `ah-high` reads `'Likely high+4.9%Below it'`.
- "nothing scrolls sideways …": the settled ZE1 gets `likelyHigh: 0.123` (its high 0.2062 reaches it). On the phone,
  the live first row's `ah-high` box is on Price now's row to its right (`|high.y - now.y| < 2`,
  `high.x >= now.x + now.width - 1`) and its `.ch-k` is visible with the text `Likely high`; in the opened fold the
  settled row's `ah-high` reads `'Likely high+12.3%Reached it'` and starts at or below the bottom of its `ah-result`
  box.

- [ ] **Step 7: Apply 0029 to the LOCAL stack and run them** — PowerShell in `WT\web`, the local stack running
  (`npm run db:status`; `npm run db:start` if it is not): `npx supabase migration up --workdir ..` (the local stack
  only: never `--linked`, never `db push`), then
  `npx playwright test e2e/afterhours-forecast.spec.ts e2e/extended-forecast.spec.ts e2e/extended.spec.ts` —
  Expected: PASS. If the sideways test finds an overflow at a width where the table is not stacked, the one allowed
  fix is `.ch-table.ah-table .sw-why { min-width: 16ch; }` in `pages.css` (the Why column gives the room; no font,
  breakpoint or other column changes); if it still overflows, stop and report the widths and the pixels.

- [ ] **Step 8: Commit** (`feat(extended): a Likely high column on the after-hours forecast card`).

---

### Task 4: The whole branch, and going live

**Files:** none new.

- [ ] **Step 1: Pipeline** — `... uv run pytest -q` and `uv run ruff check .`: PASS and clean, the
  `*_owner_read_pipeline_write` tests aside (they run in CI).
- [ ] **Step 2: Web** — PowerShell in `WT\web`: `npx vitest run`, `npm run typecheck`, `npm run lint`,
  `npx playwright test`: PASS.
- [ ] **Step 3: What must not be in the branch** — `git status --short` is clean; `git diff origin/main --stat` names
  only files this plan lists (and the spec and this plan); `git diff origin/main` holds no secret, no account
  detail, no `.env` content, no user name and no absolute path of this machine (search the diff for a drive letter
  followed by `:\` or `:/`, and for `Users`); the training script and its `.txt` are not tracked; every changed
  file has LF endings (`git diff origin/main --stat` shows no whole-file rewrites).
- [ ] **Step 4: Spec check** — read the spec's Goals, Non-goals, "The model, frozen" and Storage against the branch
  and list anything not built, or built differently, in the report. No commit unless a fix is needed.

## After the branch (the owner and the coordinator; not the executor)

- **Go-live order.** Migration 0029 was applied in production on 2026-12-09, before the push, with the repo's
  migrate tool; it is recorded as `0029_afterhours_likely_high.sql`, so the tool will not run the file again, and
  `add column if not exists` makes a re-run anywhere harmless. The push may go as soon as the branch is verified
  (Task 4). The owner pushes.
- From the first build after the push, each new row carries its likely high; rows built before show `—` and stay
  out of the "Reached likely high" count.
- First live night, before saying it works: every stored row of the night has a `likely_high` (read-only query);
  the top 10's values sit in the range the script printed (most between about +2% and +9%); after the 9:10 PM
  settle, "Reached it" / "Below it" agree with each row's stored `high_change`.
