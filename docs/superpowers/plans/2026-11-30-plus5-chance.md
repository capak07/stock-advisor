# +5% Chance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new "+5% Chance" page that lists, each morning before the open, the 10 cheap US stocks most likely to reach +5% above that day's open, ranked by a LightGBM model, with each list's results and a running record.

**Architecture:** A new pipeline package `advisor.plus5`: features and a training/walk-forward module, a weekly job that trains on the training build and stores the model and its test record (`plus5_models`), and a pre-open stage that scores the universe from the bars the run already fetched, stores the top 10 (`plus5_picks`) and settles earlier lists. The web reads both tables on a new `/chance` page. Display only: nothing feeds Picks, Invest, Runners or the holdings advice.

**Tech Stack:** Python 3 (numpy, pandas, lightgbm 4.x, psycopg), Postgres/Supabase SQL migrations, Next.js (React server components), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-30-plus5-chance-design.md`

## Global Constraints

- Universe on day D: the price as it traded (`Series.raw_close`) $0.50-$5.00 and close x volume on D >= $1,000,000.
- Label and result: the next session E's high >= 1.05 x E's open; result 5.0% if so, else (E close / E open - 1) x 100.
- Likely high (owner, 2026-11-30): a second LightGBM model, same rows, features and settings but `objective: quantile`, `alpha: 0.5`, target `high_pct` = (E high / E open - 1) x 100; its prediction floored at 0 is `high_mid_pct` (percent). The ranking stays by the +5% chance.
- Features: exactly the 19 in the spec, in this order: `ret_1, ret_5, ret_20, vol_x50, vol_x5, close_pos, range_pct, gap_pct, dist_hi20, dist_hi50, volat_20, log_close, log_dollar_vol, runner_days_20, up30_days_20, touch5_20, up_open_20, down_open_20, oc_20`. No `rev_splits_730`.
- LightGBM: `{"objective": "binary", "num_leaves": 31, "learning_rate": 0.05, "min_data_in_leaf": 200, "feature_fraction": 0.8, "bagging_fraction": 1.0, "bagging_freq": 0, "seed": 19, "deterministic": True, "force_row_wise": True, "verbose": -1}`, 300 rounds; walk-forward test years from 2021.
- The list: top 10 by chance (ties: symbol A-Z); the record groups top 3, top 5, top 10 by the rank stored at listing; only settled rows (hit, miss) count.
- Cost: the Corwin-Schultz spread exactly as `advisor.runners.cost.spread_pct(s, i)`; net % = result % - spread %. $100 at the open makes `result_pct` dollars.
- Display only: the weekly job never fails the training job (`continue-on-error`), the stage never fails the run (`plus5_error` in the summary), as Runners.
- Units: `chance` and `prev_change` are fractions (0.71, 0.153); `spread_pct` and `result_pct` are percent (2.1, -8.4).
- Rows older than 730 days are pruned. A list once stored for a day is never changed by a re-run.
- Page: route `/chance`, nav label `+5% Chance`, lucide `Target` icon, right after Runners in `NAV`, `tab: false`, `group: 'more'`.
- Fixed copy (exact): `CHANCE_LINE` = "Ranked by the model's chance of reaching +5% above the open. Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered." Empty state: "The first list appears the morning after the next training run." No page copy says "buy", "will rise" or "recommend".
- Commands: pipeline tests with `.venv/Scripts/python.exe -m pytest` from `pipeline/` (never `uv run`; integration tests need the local Supabase stack); web Vitest from PowerShell (`npx vitest run <file>` in `web/`); Playwright with `npx playwright test e2e/chance.spec.ts`.
- Git: branch `plus5-chance` only; `git commit` as its own command; never `--no-verify`; never push. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A symbol whose bars stop before D (halted, delisted, a failed fetch) is never scored on stale data: only symbols whose last bar is D are scored. Test: Task 5 `test_a_stock_without_a_bar_on_d_is_not_listed`.
2. Fewer than 10 universe stocks on D lists ranks 1..n, not an error. Test: Task 5 `test_fewer_than_ten_candidates_lists_them_all`.
3. A listed stock with no bar on its day while later days exist is marked `no_price` and leaves the record. Tests: Task 5 `test_a_listed_stock_with_no_bar_that_day_is_no_price`, Task 6 `recordOf ignores open and no_price rows`.
4. A young stock with too few bars for the 50-bar features still scores (missing values, not a crash). Test: Task 5 `test_a_young_stock_with_missing_features_still_scores`.
5. A run on a date that is not a US session lists nothing but still settles. Test: Task 5 `test_a_holiday_run_lists_nothing_but_settles`.

---

### Task 1: Migration 0020 and the repository functions

**Files:**
- Create: `supabase/migrations/0020_plus5.sql`
- Modify: `pipeline/src/advisor/store/repo.py` (append after the runner functions, around line 1405)
- Test: `pipeline/tests/integration/test_schema.py`, `pipeline/tests/integration/test_repo.py`

**Interfaces:**
- Produces (repo.py):
  - `insert_plus5_model(conn, row: Mapping[str, Any]) -> int` (keys: `data_to`, `settings`, `model`, `high_model`, `backtest`; returns id)
  - `latest_plus5_model(conn) -> dict | None` (newest by `trained_at`, then `id`)
  - `plus5_listed(conn, day: date) -> bool`
  - `insert_plus5_picks(conn, rows: Sequence[Mapping[str, Any]]) -> int` (on conflict do nothing; returns rows inserted)
  - `unsettled_plus5_picks(conn) -> list[dict]` (status `open`, ordered by day, rank)
  - `update_plus5_pick(conn, id: int, **fields) -> None` (unknown column names raise `ValueError`, as `update_runner_signal`)
  - `prune_plus5_picks(conn, before: date) -> int`

- [ ] **Step 1: Write the failing tests**

In `test_schema.py`, one test per table in the style of `test_the_owner_reads_avoid_checks_and_only_the_pipeline_writes_them`: the owner reads a row and cannot insert, update or delete; the pipeline can. Plus:

```python
def test_plus5_picks_keep_one_row_per_day_and_symbol_and_per_day_and_rank(db):
    row = {"day": date(2026, 12, 1), "rank": 1, "symbol": "AAA", "chance": 0.7, "high_mid_pct": 8.5, "prev_close": 1.2, "spread_pct": 2.0}
    assert repo.insert_plus5_picks(db, [row]) == 1
    assert repo.insert_plus5_picks(db, [row | {"rank": 2}]) == 0          # same day and symbol
    assert repo.insert_plus5_picks(db, [row | {"symbol": "BBB"}]) == 0    # same day and rank
    with pytest.raises(psycopg.errors.CheckViolation):
        repo.insert_plus5_picks(db, [row | {"day": date(2026, 12, 2), "rank": 11}])
```

In `test_repo.py`: `test_latest_plus5_model_is_the_newest` (two inserts, the second returned), `test_unsettled_plus5_picks_are_the_open_ones_in_day_and_rank_order`, `test_update_plus5_pick_rejects_unknown_columns`, `test_prune_plus5_picks_drops_days_before_the_cutoff`, `test_plus5_listed_is_true_once_a_day_has_rows`.

- [ ] **Step 2: Run them to see them fail**

Run: `.venv/Scripts/python.exe -m pytest tests/integration/test_schema.py tests/integration/test_repo.py -k plus5 -v`
Expected: FAIL (`relation "plus5_picks" does not exist` / `AttributeError`).

- [ ] **Step 3: Write `0020_plus5.sql`**

Tables as the spec's "Database" section. `plus5_models`: `id bigint generated always as identity primary key, trained_at timestamptz not null default now(), data_to date not null, settings jsonb not null, model text not null, high_model text not null, backtest jsonb not null`. `plus5_picks`: `id` identity, `day date not null`, `rank int not null check (rank between 1 and 10)`, `symbol text not null`, `name text`, `chance numeric not null check (chance between 0 and 1)`, `high_mid_pct numeric not null check (high_mid_pct >= 0)`, `prev_close numeric not null`, `prev_change numeric`, `spread_pct numeric not null`, `open numeric`, `high numeric`, `close numeric`, `status text not null default 'open' check (status in ('open', 'hit', 'miss', 'no_price'))`, `result_pct numeric`, `created_at timestamptz not null default now()`, `unique (day, symbol)`, `unique (day, rank)`. Comment the units. RLS, the `owner_read` and `pipeline_write` policies and the grants exactly as `0018_runners.sql` lines 63-72 do for the runner tables.

- [ ] **Step 4: Write the repo functions** (patterns: `insert_runner_signal`, `update_runner_signal`, `prune_runner_signals`; `settings`, `backtest` written with `Jsonb`).

- [ ] **Step 5: Run the tests**

Run: the Step 2 command. Expected: PASS. Then the whole `tests/integration/test_schema.py` and `tests/integration/test_migrate.py`: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/0020_plus5.sql pipeline/src/advisor/store/repo.py pipeline/tests/integration/test_schema.py pipeline/tests/integration/test_repo.py
git commit -m "feat(db): plus5_models and plus5_picks for the +5% Chance list"
```

### Task 2: Features, universe and spreads

**Files:**
- Create: `pipeline/src/advisor/plus5/__init__.py` (docstring only), `pipeline/src/advisor/plus5/features.py`
- Test: `pipeline/tests/unit/test_plus5_features.py`

**Interfaces:**
- Consumes: `advisor.runners.rule.Series`, `rule._close_pos`, `advisor.runners.cost.spread_pct` (the reference the tests compare against).
- Produces (`features.py`):
  - `FEATURES: list[str]` (the 19 names in the Global Constraints order)
  - `TARGET = 1.05`, `PRICE_MIN = 0.5`, `PRICE_MAX = 5.0`, `MIN_DOLLAR_VOLUME = 1_000_000.0`
  - `features(s: Series) -> dict[str, np.ndarray]`: one float32 array per name, one value per bar, NaN where the window is short; definitions in the spec's bullet list (the reference implementation is `features_of` in `pipeline/.cache/diag/picks_model.py` plus the four `*_20` features in `pipeline/.cache/diag/day5_model.py`, both local only; `rev_splits_730` is left out).
  - `in_universe(s: Series) -> np.ndarray` (bool per bar)
  - `spreads(s: Series) -> np.ndarray` (float per bar, equal to `cost.spread_pct(s, i)` for every i; vectorised as `spreads` in `picks_model.py`)

- [ ] **Step 1: Write the failing tests**

```python
def test_touch5_20_is_the_share_of_the_last_20_bars_that_reached_5pct_over_their_open():
    s = series_of_bars(opens=[1.0] * 25, highs=[1.06] * 5 + [1.01] * 20)   # helper in the test file
    f = features(s)
    assert np.isnan(f["touch5_20"][18]) and f["touch5_20"][19] == pytest.approx(0.25)
    assert f["touch5_20"][24] == pytest.approx(0.0)

def test_ret_1_and_gap_pct_read_the_previous_close():
    s = series_of_bars(opens=[1.0, 1.1], closes=[1.0, 1.2])
    f = features(s)
    assert f["ret_1"][1] == pytest.approx(0.2) and f["gap_pct"][1] == pytest.approx(0.1)

def test_vol_x50_needs_50_earlier_bars_and_excludes_d():
    s = series_of_bars(volumes=[100.0] * 50 + [1000.0])
    assert np.isnan(features(s)["vol_x50"][49]) and features(s)["vol_x50"][50] == pytest.approx(10.0)

def test_in_universe_is_the_raw_price_band_and_a_million_dollars_traded():
    s = series_of_bars(closes=[0.49, 0.5, 5.0, 5.01, 2.0], volumes=[3e6, 3e6, 3e5, 3e6, 4e5])
    assert in_universe(s).tolist() == [False, True, True, False, False]

def test_spreads_match_cost_spread_pct_on_every_bar():
    s = a_noisy_series(60, seed=19)   # helper: random walk highs/lows
    got = spreads(s)
    assert all(got[i] == pytest.approx(spread_pct(s, i)) for i in range(len(s.days)))

def test_features_has_the_19_names_in_order():
    assert list(features(series_of_bars(opens=[1.0] * 3))) == FEATURES and len(FEATURES) == 19
```

- [ ] **Step 2: Run them to see them fail** — `.venv/Scripts/python.exe -m pytest tests/unit/test_plus5_features.py -v`: FAIL (module not found).

- [ ] **Step 3: Implement `features.py`.**

- [ ] **Step 4: Run the tests** — same command: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/plus5/__init__.py pipeline/src/advisor/plus5/features.py pipeline/tests/unit/test_plus5_features.py
git commit -m "feat(plus5): the +5% model's features, universe and spreads"
```

### Task 3: Training rows, training and the walk-forward test

**Files:**
- Create: `pipeline/src/advisor/plus5/model.py`
- Test: `pipeline/tests/unit/test_plus5_model.py`

**Interfaces:**
- Consumes: Task 2's `features`, `in_universe`, `spreads`, `FEATURES`, `TARGET`; `advisor.runners.rule.split_days`; `advisor.runners.backtest.cutoff_of`.
- Produces (`model.py`):
  - `PARAMS: dict` (Global Constraints), `ROUNDS = 300`, `FIRST_TEST_YEAR = 2021`, `TOPS = (1, 3, 5, 10)`
  - `training_rows(series: Mapping[str, Series], sessions: Sequence[date]) -> pd.DataFrame` — columns `symbol, day, session` (index of D in `sessions`), the 19 features, `label` (int8), `result_pct`, `high_pct` ((E high / E open - 1) x 100), `spread_pct`
  - `HIGH_PARAMS: dict` = `PARAMS` with `objective: quantile`, `alpha: 0.5`
  - `train(rows: pd.DataFrame, rounds: int = ROUNDS) -> lgb.Booster` (the +5% chance) and `train_high(rows: pd.DataFrame, rounds: int = ROUNDS) -> lgb.Booster` (the likely high, target `high_pct`)
  - `likely_high(raw: np.ndarray) -> np.ndarray` (the high model's predictions floored at 0)
  - `walk_forward(rows: pd.DataFrame, sessions: Sequence[date], rounds: int = ROUNDS, first_year: int = FIRST_TEST_YEAR) -> dict` — `{"from": iso, "to": iso, "cutoff": iso, "top": {"1": T, "3": T, "5": T, "10": T}}` where `T = {"picks": int, "reached": float, "avg_gross_pct": float, "avg_net_pct": float, "miss_avg_pct": float, "reached_older": float, "reached_newer": float, "avg_mid_pct": float, "reached_mid": float}`

Rows: bar i of a series is a row when `in_universe(s)[i]`, bar i+1 exists, is the next market session (`sessions` index + 1), is not a `split_days(s)` bar, and has an open > 0. Walk-forward: for each year Y from `first_year` to the last year in `rows`, train on rows whose E (`session + 1`) is before Y's first session; score rows whose D is in Y; per D rank by score descending, ties by symbol; take the top k for each k in TOPS; pool all test years. `reached` = mean label; `avg_gross_pct` = mean `result_pct`; `avg_net_pct` = mean `result_pct - spread_pct`; `miss_avg_pct` = mean `result_pct` where label is 0; `reached_older` / `reached_newer` split the picks at `cutoff_of(sessions)`. Each test year also trains `train_high` on the same earlier rows: `avg_mid_pct` = mean likely high of the picks, `reached_mid` = share of picks whose `high_pct` >= their likely high.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_row_needs_the_next_session_and_labels_its_high_against_its_open():
    rows = training_rows({"AAA": two_day_series(next_open=2.0, next_high=2.1, next_close=1.9)}, SESSIONS)
    [row] = rows.to_dict("records")
    assert row["label"] == 1 and row["result_pct"] == pytest.approx(5.0)

def test_a_miss_records_the_close_against_the_open():
    rows = training_rows({"AAA": two_day_series(next_open=2.0, next_high=2.09, next_close=1.8)}, SESSIONS)
    assert rows["label"].tolist() == [0] and rows["result_pct"].tolist() == pytest.approx([-10.0])

def test_a_gap_in_sessions_or_a_split_suspect_next_bar_is_not_a_row():
    assert training_rows({"AAA": series_with_a_missing_session()}, SESSIONS).empty
    assert training_rows({"AAA": series_whose_next_bar_is_a_split()}, SESSIONS).empty

def test_walk_forward_trains_only_on_earlier_years_and_pools_the_top_k():
    rows = synthetic_rows(years=(2019, 2020, 2021, 2022), per_day=12, seed=19)   # feature f0 predicts the label
    got = walk_forward(rows, SESSIONS_2019_2022, rounds=5)
    assert got["from"].startswith("2021") and set(got["top"]) == {"1", "3", "5", "10"}
    assert got["top"]["3"]["picks"] == 3 * n_test_days(rows)
    assert got["top"]["1"]["reached"] > got["top"]["10"]["reached"]   # the informative feature ranks first
    assert 0 <= got["top"]["3"]["reached_mid"] <= 1 and got["top"]["3"]["avg_mid_pct"] >= 0

def test_the_high_model_learns_the_median_high():
    rows = synthetic_rows(years=(2019, 2020), per_day=12, seed=19)   # high_pct = 4 + 6 * f0 with noise
    got = likely_high(train_high(rows, rounds=50).predict(rows[FEATURES].to_numpy(np.float32)))
    assert (got >= 0).all() and abs(np.median(got) - rows["high_pct"].median()) < 1.0
```

(The helpers build tiny `Series` objects in the test file; `synthetic_rows` makes `label = f0 > 0.5` with noise so a 5-round model learns it.)

- [ ] **Step 2: Run them to see them fail** — `.venv/Scripts/python.exe -m pytest tests/unit/test_plus5_model.py -v`: FAIL.

- [ ] **Step 3: Implement `model.py`.**

- [ ] **Step 4: Run the tests** — PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/plus5/model.py pipeline/tests/unit/test_plus5_model.py
git commit -m "feat(plus5): training rows, LightGBM training and the walk-forward test"
```

### Task 4: The weekly job, its workflow step, and the one-time check on real data

**Files:**
- Create: `pipeline/src/advisor/plus5/weekly.py`
- Modify: `.github/workflows/train.yml` (a step right after "Runners backtest")
- Test: `pipeline/tests/integration/test_plus5_weekly.py`, `pipeline/tests/unit/test_plus5_workflow.py`

**Interfaces:**
- Consumes: Task 3 (`training_rows`, `train`, `walk_forward`, `PARAMS`, `ROUNDS`), Task 2 (`FEATURES`), Task 1 (`insert_plus5_model`), `advisor.runners.weekly._prices`, `advisor.runners.backtest.load_series`, `sessions_of`.
- Produces: `run(conn, data: Path, rounds: int = ROUNDS) -> dict` (returns `{"rows": int, "data_to": iso, "backtest": dict}`; stores `model` from `train` and `high_model` from `train_high`) and `main(argv: list[str] | None = None) -> int` (0 on success; logs and returns 1 on any exception), run as `python -m advisor.plus5.weekly --data DIR`. The stored `settings` is `{"features": FEATURES, "params": PARAMS, "high_params": HIGH_PARAMS, "rounds": rounds}`; `data_to` is the last day of `_prices(data)`.

- [ ] **Step 1: Write the failing tests**

```python
# test_plus5_weekly.py
def test_the_weekly_run_stores_a_model_and_its_test(db, tmp_path):
    write_training_files(tmp_path)   # as test_runners_weekly.py, with enough cheap synthetic stocks and years 2019-2022
    got = weekly.run(db, tmp_path, rounds=5)
    row = repo.latest_plus5_model(db)
    assert row["settings"]["features"] == FEATURES and row["settings"]["rounds"] == 5
    assert row["backtest"] == got["backtest"] and row["model"].startswith("tree")
    assert lgb.Booster(model_str=row["model"]).num_feature() == 19
    assert lgb.Booster(model_str=row["high_model"]).num_feature() == 19

def test_main_returns_1_and_stores_nothing_when_the_build_failed(db, tmp_path, monkeypatch):
    (tmp_path / "manifest.json").write_text(json.dumps({"failed": {"error": "boom"}}))
    monkeypatch.setenv("DATABASE_URL", db_url)   # as the runners weekly test does
    assert weekly.main(["--data", str(tmp_path)]) == 1
    assert repo.latest_plus5_model(db) is None

# test_plus5_workflow.py (pattern: test_runners_workflow.py)
def test_the_plus5_step_follows_the_runners_step_and_cannot_fail_the_job():
    # the step runs `uv run python -m advisor.plus5.weekly --data "$RUNNER_TEMP/training"`, has
    # continue-on-error: true and timeout-minutes: 30, and comes after the runners step and before
    # "Train, backtest and promote the stock models"
```

- [ ] **Step 2: Run them to see them fail** — `.venv/Scripts/python.exe -m pytest tests/integration/test_plus5_weekly.py tests/unit/test_plus5_workflow.py -v`: FAIL.

- [ ] **Step 3: Implement `weekly.py` and add the workflow step** (name "+5% Chance model (never fails the training job)", env `DATABASE_URL`, the command above, `continue-on-error: true`, `timeout-minutes: 30`).

- [ ] **Step 4: Run the tests** — PASS.

- [ ] **Step 5: The one-time check on real data** (no database write): from `pipeline/`, load `c:/Users/athar/OneDrive/Desktop/repos/stock-advisor/pipeline/.cache/benchmark-2026-11-01/training` with `_prices` and `load_series`, build `training_rows`, run `walk_forward` with 300 rounds, and print `top["1"]["reached_older"]`, `reached_newer`, `avg_net_pct`, `picks`, and for the top 3 `avg_mid_pct` and `reached_mid` (report them; `reached_mid` far from 0.5 is a finding to report, not a stop).
Expected: `reached_older` within 0.05 of 0.705 and `reached_newer` within 0.05 of 0.747 (the research's numbers with `rev_splits_730`). Outside that: stop and report to the controller with the numbers; do not tune.

- [ ] **Step 6: Commit**

```bash
git add pipeline/src/advisor/plus5/weekly.py .github/workflows/train.yml pipeline/tests/integration/test_plus5_weekly.py pipeline/tests/unit/test_plus5_workflow.py
git commit -m "feat(plus5): weekly training job and its step in the training workflow"
```

### Task 5: The pre-open stage and its wiring into the run

**Files:**
- Create: `pipeline/src/advisor/plus5/live.py`
- Modify: `pipeline/src/advisor/run.py` (after the Runners block near line 662; summary keys near line 875)
- Test: `pipeline/tests/integration/test_plus5_stage.py`, `pipeline/tests/integration/test_run.py` (one test)

**Interfaces:**
- Consumes: Task 1 repo functions; Task 2 (`features`, `in_universe`, `spreads`, `TARGET`); `advisor.runners.rule.series_of`; `advisor.schedule.previous_sessions`, `market_close_et`; `advisor.models.DailyBar`, `SymbolInfo`, `ET`.
- Produces: `plus5_stage(conn, bars: Mapping[str, Sequence[DailyBar]], universe: Sequence[SymbolInfo], now_utc: datetime, *, scorer: Callable[[np.ndarray], np.ndarray] | None = None, high_scorer: Callable[[np.ndarray], np.ndarray] | None = None) -> dict[str, int | str]`, `TOP_N = 10`, `KEPT = timedelta(days=730)`. Summary keys: `{"scored": n_universe, "listed": n, "settled": n, "no_price": n}`, or `{"skipped": "no model yet"}` when `latest_plus5_model` is None and no `scorer` is given (settling still runs).

Behaviour: today = the run's New York date; D = `previous_sessions(today - 1 day, 1)[0]`; series = each symbol's bars dated D or earlier (`series_of`). Settle every unsettled row whose `day` <= D: its bar on `day` gives open, high, close, `status` hit/miss and `result_pct`; no bar on `day` gives `no_price`. List only when `market_close_et(today)` is not None and `plus5_listed(conn, today)` is False: score universe symbols whose last bar is D and `in_universe` holds on D, with the model's stored feature order; default scorer = `lgb.Booster(model_str=row["model"]).predict`, default high scorer = `likely_high` of `lgb.Booster(model_str=row["high_model"]).predict` (a test passing `scorer` without `high_scorer` gets 0.0); store the top `TOP_N` (ties: symbol A-Z) with `day = today`, `rank`, `symbol`, `name`, `chance`, `high_mid_pct`, `prev_close` = D's close, `prev_change` = D close / previous close - 1, `spread_pct` = `spreads(s)[D]`. Prune rows before today - KEPT. All writes in one transaction.

- [ ] **Step 1: Write the failing tests** (`NOW = datetime(2026, 12, 1, 13, 20, tzinfo=UTC)`: Tue 8:20 in New York, D = Mon 2026-11-30; `scorer = lambda x: x[:, FEATURES.index("ret_1")]` with features in `FEATURES` order, so the biggest one-day gain ranks first)

```python
def test_the_top_ten_are_stored_for_today_in_chance_order(db):
    bars = {f"S{k:02d}": cheap_bars(last_day=D, last_change=k / 100) for k in range(12)}
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert got == {"scored": 12, "listed": 10, "settled": 0, "no_price": 0}
    rows = db.execute("select rank, symbol from plus5_picks where day = '2026-12-01' order by rank").fetchall()
    assert [r["symbol"] for r in rows] == [f"S{k:02d}" for k in range(11, 1, -1)]

def test_running_the_same_morning_twice_keeps_the_first_list(db): ...          # second call: "listed": 0, rows unchanged
def test_fewer_than_ten_candidates_lists_them_all(db): ...                     # 4 stocks -> ranks 1..4
def test_a_stock_without_a_bar_on_d_is_not_listed(db): ...                     # last bar Fri 11-27 -> not scored
def test_a_stock_outside_the_price_band_or_under_a_million_traded_is_not_listed(db): ...
def test_a_young_stock_with_missing_features_still_scores(db): ...             # 25 bars of history, listed
def test_the_next_morning_settles_a_hit_and_a_miss(db):
    # list on 12-01, then run 12-02 with 12-01 bars: open 2.00 high 2.10 -> hit, result 5.0;
    # open 2.00 high 2.05 close 1.80 -> miss, result -10.0
def test_a_listed_stock_with_no_bar_that_day_is_no_price(db): ...
def test_a_holiday_run_lists_nothing_but_settles(db): ...                      # NOW on 2026-12-25: listed 0, settled > 0
def test_with_no_model_the_stage_is_skipped_but_settles(db): ...               # no scorer, no model row -> {"skipped": "no model yet"}

# test_run.py
def test_a_failing_plus5_stage_is_named_in_the_summary_and_the_run_carries_on(...): ...   # pattern of the runners_error test
```

- [ ] **Step 2: Run them to see them fail** — `.venv/Scripts/python.exe -m pytest tests/integration/test_plus5_stage.py -v`: FAIL.

- [ ] **Step 3: Implement `live.py` and wire it into `run.py`**: inside the same `kind is RunKind.PRE_OPEN and universe_ok` branch as Runners, its own `try`/`except Exception` setting `plus5_error = f"{type(exc).__name__}: {exc}"[:200]`; the summary gets `plus5` and `plus5_error` the way it gets `runners` and `runners_error`.

- [ ] **Step 4: Run the tests** — the Step 2 command plus `tests/integration/test_run.py`: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/plus5/live.py pipeline/src/advisor/run.py pipeline/tests/integration/test_plus5_stage.py pipeline/tests/integration/test_run.py
git commit -m "feat(plus5): the pre-open stage lists the top 10 and settles earlier lists"
```

### Task 6: Web data and record logic

**Files:**
- Create: `web/lib/chance.ts`, `web/lib/chance.test.ts`, `web/lib/data/chance.ts`

**Interfaces:**
- Produces (`web/lib/chance.ts`):
  - `type ChanceStatus = 'open' | 'hit' | 'miss' | 'no_price'`
  - `interface ChancePick { id: number; day: string; rank: number; symbol: string; name: string | null; chance: number; highMidPct: number; prevClose: number; prevChange: number | null; spreadPct: number; open: number | null; high: number | null; close: number | null; status: ChanceStatus; resultPct: number | null }`
  - `interface ChanceTest { picks: number; reached: number; avgGrossPct: number; avgNetPct: number; missAvgPct: number; avgMidPct: number; reachedMid: number }`
  - `interface ChanceModel { trainedAt: string; dataTo: string; from: string; top: Record<'1' | '3' | '5' | '10', ChanceTest> }`
  - `interface ChanceTally { top: 3 | 5 | 10; settled: number; hits: number; reachedMid: number; dollars: number; dollarsNet: number }` (`reachedMid` = settled picks whose high >= open x (1 + highMidPct / 100))
  - `reachedLikelyHigh(p: ChancePick): boolean | null` (null while open or no_price)
  - `LIKELY_HIGH_NOTE` = "Likely high is the model's middle estimate of the day's high above the open: in testing, about half went higher and half did not."
  - `recordOf(picks: ChancePick[], top: 3 | 5 | 10): ChanceTally` — rank <= top and status hit/miss only; `dollars` = sum of `resultPct` ($100 each), `dollarsNet` = sum of `resultPct - spreadPct`
  - `testLine(model: ChanceModel): string`, `CHANCE_LINE`, `EMPTY_LINE` (Global Constraints copy)
- Produces (`web/lib/data/chance.ts`, `import 'server-only'`): `loadChance(supabase: Supabase): Promise<ChanceData>` with `interface ChanceData { lists: { day: string; picks: ChancePick[] }[]; settled: ChancePick[]; model: ChanceModel | null }` — `lists` = the 6 newest days, newest first, picks by rank; `settled` = up to 5000 hit/miss rows; `model` = the newest `plus5_models` row's `trained_at`, `data_to`, `backtest.from`, `backtest.top` (the `model` text column is never selected). Numerics through `num` as `web/lib/data/runners.ts`; failures through `must`.

- [ ] **Step 1: Write the failing tests** (`chance.test.ts`)

```ts
it('recordOf counts the top N settled picks and their $100 results', () => {
  const picks = [pick(1, 'hit', 5, 2), pick(2, 'miss', -10, 1.5), pick(3, 'hit', 5, 2), pick(4, 'hit', 5, 1)]
  expect(recordOf(picks, 3)).toEqual({ top: 3, settled: 3, hits: 2, reachedMid: 1, dollars: 0, dollarsNet: -5.5 })   // pick() rows: open 2.00, highMidPct 8; highs 2.20, 2.05, 2.12
})
it('recordOf ignores open and no_price rows', () => {
  expect(recordOf([pick(1, 'open', null, 2), pick(2, 'no_price', null, 2)], 5)).toEqual({ top: 5, settled: 0, hits: 0, reachedMid: 0, dollars: 0, dollarsNet: 0 })
})
it('testLine reads the top 3 test with a real minus sign', () => {
  expect(testLine(model({ from: '2021-01-04', reached: 0.708, avgNetPct: -1.74 }))).toBe(
    'In testing since 2021 on stocks still listed today, the top 3 reached +5% on 71% of picks; average after costs −1.7% a pick',
  )
})
```

(`pick(rank, status, resultPct, spreadPct)` and `model(...)` are helpers in the test file.)

- [ ] **Step 2: Run them to see them fail** — PowerShell, in `web/`: `npx vitest run lib/chance.test.ts`: FAIL.

- [ ] **Step 3: Implement `chance.ts` and `data/chance.ts`** (percent formatting through `fmtPct` from `web/lib/format.ts`).

- [ ] **Step 4: Run the tests** — PASS; `npx tsc --noEmit` clean.

- [ ] **Step 5: Commit**

```bash
git add web/lib/chance.ts web/lib/chance.test.ts web/lib/data/chance.ts
git commit -m "feat(web): +5% Chance data loader and record logic"
```

### Task 7: The /chance page, its components and the menu entry

**Files:**
- Create: `web/app/(app)/chance/page.tsx`, `web/components/chance/ChanceList.tsx`, `web/components/chance/ChanceList.test.tsx`, `web/components/chance/ChanceRecord.tsx`, `web/components/chance/ChanceRecord.test.tsx`, `web/e2e/chance.spec.ts`
- Modify: `web/components/shell/nav.ts`, `web/e2e/db.ts` (add `plus5_models, plus5_picks` to `resetData`'s truncate list; seed helpers `seedPlus5Model(...)`, `seedPlus5Pick(...)`)

**Interfaces:**
- Consumes: Task 6 (`loadChance`, `recordOf`, `testLine`, `CHANCE_LINE`, `EMPTY_LINE`, types); `ownerClient` from `@/lib/auth`; `fmtPct`, `fmtMoney` from `@/lib/format`.
- Produces: `ChanceList({ day, picks }: { day: string; picks: ChancePick[] })`, `ChanceRecord({ records, model }: { records: ChanceTally[]; model: ChanceModel | null })`, default export `ChancePage`, `metadata = { title: '+5% Chance' }`.

Page layout (classes as the Runners page: `page`, `page-head enter`, `label`): the label line "Under $5 · ranked before the open", `<h1>+5% Chance</h1>`, `CHANCE_LINE` under it; with no model and no lists, `EMPTY_LINE` only. Then the newest list (`ChanceList`), the record (`ChanceRecord` with `recordOf` for 3, 5, 10), and the 5 earlier lists (`ChanceList` each). A `ChanceList` row: rank, symbol and name, chance as a whole percent ("71%"), "Likely high +9.2%" (`fmtPct(highMidPct)`), and once settled "Reached the likely high" or "Below the likely high"; the previous close in US$ and its move (`fmtPct`), and the result: `open` -> "Not settled yet", `hit` -> "Reached +5%" and "+US$5.00", `miss` -> `fmtPct(resultPct)` and its US$ amount on $100, `no_price` -> "No price". Under the list, `LIKELY_HIGH_NOTE`. `ChanceRecord` shows per group "Top 3: 2 of 3 reached +5%", "1 of 3 reached the likely high", the $100 total before costs and after the estimated spread (`fmtMoney(..., { prefix: 'US$', digits: 2, signed: true })`), and `testLine(model)` when a model exists.

- [ ] **Step 1: Write the failing tests**

```tsx
// ChanceList.test.tsx
it('shows a hit, a miss, an open and a no_price row', () => {
  const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[hit, miss, open, noPrice]} />)
  expect(html).toContain('Reached +5%')
  expect(html).toContain('+US$5.00')
  expect(html).toContain('−10.0%')
  expect(html).toContain('−US$10.00')
  expect(html).toContain('Not settled yet')
  expect(html).toContain('No price')
  expect(html).toContain('71%')
  expect(html).toContain('Likely high +9.2%')
  expect(html).toContain('Reached the likely high')
})
// ChanceRecord.test.tsx
it('reads each group and the test line', () => {
  const html = renderToStaticMarkup(<ChanceRecord records={[{ top: 3, settled: 3, hits: 2, reachedMid: 1, dollars: 0, dollarsNet: -5.5 }]} model={model} />)
  expect(html).toContain('Top 3: 2 of 3 reached +5%')
  expect(html).toContain('1 of 3 reached the likely high')
  expect(html).toContain('−US$5.50')
  expect(html).toContain('In testing since 2021 on stocks still listed today')
})
it('never says buy, will rise or recommend', () => { /* render both components; lower-cased HTML has none of the three */ })
```

```ts
// e2e/chance.spec.ts
test('the menu opens +5% Chance after Runners and the page shows the list and its record', async ({ page }) => {
  await seedPlus5Model(); await seedPlus5Pick({ day: today, rank: 1, symbol: 'AKAN', chance: 0.71 })
  await seedPlus5Pick({ day: yesterday, rank: 1, symbol: 'JAGX', status: 'hit', resultPct: 5 })
  // the link order in the desktop sidebar has '+5% Chance' right after 'Runners'; clicking it opens /chance
  // the page shows 'AKAN', '71%', 'Not settled yet', 'JAGX', 'Reached +5%', 'Top 3: 1 of 1 reached +5%'
})
test('with no model and no lists the page shows the empty state', async ({ page }) => { /* EMPTY_LINE visible */ })
```

- [ ] **Step 2: Run them to see them fail** — PowerShell in `web/`: `npx vitest run components/chance`: FAIL.

- [ ] **Step 3: Implement the components, the page and the nav entry** (`{ href: '/chance', label: '+5% Chance', icon: Target, tab: false, group: 'more' }` right after the Runners entry; update the comment above `NAV`).

- [ ] **Step 4: Run the tests** — `npx vitest run components/chance lib/chance.test.ts`, the full `npx vitest run`, `npx tsc --noEmit`, then `npx playwright test e2e/chance.spec.ts e2e/navigation.spec.ts`: PASS.

- [ ] **Step 5: Commit**

```bash
git add "web/app/(app)/chance/page.tsx" web/components/chance web/components/shell/nav.ts web/e2e/chance.spec.ts web/e2e/db.ts
git commit -m "feat(web): the +5% Chance page and its menu entry"
```

## Rollout (the owner, after the final review)

1. Apply `supabase/migrations/0020_plus5.sql` to the hosted database.
2. Push the branch's work to `main`.
3. Run the training workflow (`train.yml`) once by hand: it stores the first model; the next pre-open run lists the first 10.
