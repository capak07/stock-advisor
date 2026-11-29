# Avoid by Model Rank Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A US stock in the bottom 5% of the screener's whole-market ranking (staying flagged until it leaves the bottom 10%) becomes an Avoid on the Watchlist and a Sell on My Portfolio, in place of the P(beat) 0.42 line for stocks, behind a weekly out-of-sample check that can switch the rule off.

**Architecture:** The live run already ranks every scored US stock in Phase 2.5 (`advisor/screen_rank.py`, table `screen_ranks`). It now also works out each stock's Avoid flag there, from the previous run's flags and the latest weekly check, stores it in `screen_ranks.avoid`, and hands the flagged ranks to the verdict and holdings stages. Weekly training walks the screener's own recipe forward over the training folds, applies the same flag, measures it and stores the result in a new `avoid_checks` table, which switches the rule. The web reads both tables to word the Avoid, the Sell and a stronger badge.

**Tech Stack:** Python 3 (pandas, LightGBM, psycopg, pytest), Postgres/Supabase migration with RLS, Next.js + Vitest + Playwright.

**Spec:** `docs/superpowers/specs/2026-11-29-avoid-by-rank-design.md` (approved by the owner 2026-11-29). Read it first; where this plan and the spec disagree, the spec wins.

## Global Constraints

- **The flag (spec, exact values):** a scored US stock is flagged when its screener percentile is at or under **0.05**, or at or under **0.10** and it was flagged in the previous run, meaning the latest earlier run with `screen_ranks` rows for the market. A stock the screener did not score has no flag.
- **The switch:** no stock is flagged while the market's latest weekly check is off or missing, or while the active model's screener is not the forest ranker (`FinalModel.screener_horizon is None`). Plan decision: a check older than **21 days** counts as missing.
- **Where it acts:** US stocks only (`screen_rank.MARKETS`). The P(beat) line (`policy.p_sell`, 0.42) no longer makes a US or TSX stock an Avoid or a Sell. Coins keep it, and the pick policy's early exit in `grade.py` is unchanged. A Buy is checked first everywhere: a stock that qualifies as a Buy is never an Avoid, and a holding that qualifies as one is never sold for its rank.
- **The weekly check (spec, exact values):** measured at 21 sessions and at 63. It is **on** when there are at least **30** sample days with flagged stocks, the 21-session measure is at or under **−1.0%**, and that measure is below zero in at least **3** of the **4** folds. It is stored every week whether or not the model is promoted. Plan decision: a check that raises is stored as off, with the reason `the check failed: <Type>: <message>`.
- **Exact copy, pipeline:** the reason is `model rank: bottom N% of S US stocks`, with the stock's market in place of US for another market. N is the percentile × 100 rounded to 6 decimals, then rounded up, and at least 1. S has thousands separators.
- **Exact copy, web:**
  - Rank sentence: `Bottom N% of the model’s ranking of S US stocks.` (curly apostrophe, as the Low model rank badge has).
  - Check sentence: `In testing, stocks flagged this way trailed the average US stock by A% over a month and B% over three months, and C% of them beat the S&P 500 (all stocks: D%).` A and B have one decimal; C and D are whole percents. The three-month clause appears only when the 63-session measure is below zero.
  - Badge: `Model rank: bottom N%`, in the avoid colour.
  - The Low model rank badge and its text are unchanged. A row whose verdict or action already says the rank does not repeat it as a badge.
- **Failure:** if the flags cannot be worked out or written, the market has no flags that run, `summary["model"][market]["avoid_failed"]` says why, and the run is degraded.
- **Rollout:** the owner applies migration `0019` to the hosted database before pushing, then runs `train.yml` once by hand.
- **Git:** work on branch `avoid-by-rank` (worktree `wt-avoid`). Run `git commit` as its own command. Never `--no-verify`. Do not push.
- **Local commands:**
  - Pipeline tests: `.venv/Scripts/python.exe -m pytest` from `pipeline/`. Not `uv run`, which can re-sync and break the venv on this machine. Integration tests need `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_test`.
  - Web Vitest and Playwright: from PowerShell in `web/`.
  - Apply the migration locally: `web\node_modules\.bin\supabase.cmd migration up --local` from the repo root.
- **Known local limit:** `test_schema.py` tests that switch to the `pipeline_rw` role fail locally with `permission denied to set role`. A new test that fails only at that step is expected locally; CI decides.

## Review Focus

1. **A watched or held stock the screener did not score this run** (under $1, thin trading, new, or the screener failed): no rank flag, so no rank Avoid or Sell; the other rules decide. (Tasks 4, 5)
2. **The weekly check is missing, off or older than 21 days** (train.yml failing for weeks): nothing is flagged, and the run summary says why in `avoid_off`. (Tasks 2, 3, 5)
3. **Tied scores at the cut-off** (a screener giving many stocks the same score): average ranks put the tie above 5%, so none of them is flagged, never the first few by alphabet. (Task 2)
4. **The hosted database has no migration 0019 yet** (pushed out of order): the pages show no rank flags instead of an error. (Task 9)
5. **The check has no 63-session data** (the newest weeks): `rel_63` is stored as null and the card leaves out the three-month clause. (Tasks 7, 9)

---

## File Structure

| File | Responsibility |
| --- | --- |
| `supabase/migrations/0019_avoid_by_rank.sql` | `screen_ranks.avoid`, table `avoid_checks`, RLS and grants |
| `pipeline/src/advisor/screen_rank.py` | the flag rule, the switch, the reason text |
| `pipeline/src/advisor/models.py` | `AvoidCheck` |
| `pipeline/src/advisor/store/repo.py` | write ranks with the flag; previous flags; latest check; write a check |
| `pipeline/src/advisor/recommend/verdicts.py` | Avoid by rank; the P line for coins only |
| `pipeline/src/advisor/portfolio/actions.py` | Sell by rank; the P line for coins only; Buy first |
| `pipeline/src/advisor/recommend/stage.py`, `portfolio/stage.py` | hand the flags to the verdicts and the holdings |
| `pipeline/src/advisor/run.py` | work out and store the flags in Phase 2.5; summary keys; degrade |
| `pipeline/src/advisor/model/train.py` | one screener recipe, shared by `fit_final` and the check |
| `pipeline/src/advisor/model/avoid_check.py` (new) | out-of-sample screener scores, the flag along sample days, measures, decision |
| `pipeline/src/advisor/model/weekly.py` | run, store and report the check |
| `web/lib/low-rank.ts`, `web/lib/data/low-rank.ts` | types, wording, parsing, loaders |
| `web/components/LowRankChip.tsx`, `web/app/styles/ledger.css` | the low and avoid badges |
| `web/lib/verdicts.ts`, `web/lib/portfolio/actions.ts` | Avoid and Sell wording |
| Watchlist, Portfolio, Day trade and Ticker pages and components | show the flag where the badge shows today |
| `web/e2e/db.ts` | seed helpers; empty `avoid_checks` between tests |
| `docs/superpowers/deferred.md` | limits and known gaps |

---

### Task 1: Migration 0019

**Files:**
- Create: `supabase/migrations/0019_avoid_by_rank.sql`
- Test: `pipeline/tests/integration/test_schema.py`

**Interfaces:**
- Produces: the column `screen_ranks.avoid boolean not null default false`, with the constraint `screen_ranks_avoid_is_low check (not avoid or low)`, and the table below.

```sql
create table avoid_checks (
  id bigint generated always as identity primary key,
  market text not null check (market in ('US', 'TSX')),
  checked_at timestamptz not null,
  enabled boolean not null,
  reason text not null,
  stats jsonb not null default '{}'::jsonb
);
create index avoid_checks_latest on avoid_checks (market, checked_at desc);
```

RLS, the `owner_read` and `pipeline_write` policies and the grant are worded exactly as in `0015_screen_ranks.sql`. The file opens with a two-line comment naming the spec. `avoid_checks` keeps every row, about one a week per market, so nothing prunes it.

- [ ] **Step 1: Write the failing tests** (mirror `test_the_owner_reads_model_files_and_only_the_pipeline_writes_them`)

```python
def test_the_owner_reads_avoid_checks_and_only_the_pipeline_writes_them(owned_db):
    owned_db.execute("insert into avoid_checks (market, checked_at, enabled, reason) values ('US', now(), true, 'ok')")
    with acting_as(owned_db, "authenticated", OWNER):
        assert [r["reason"] for r in owned_db.execute("select reason from avoid_checks").fetchall()] == ["ok"]
        assert owned_db.execute("delete from avoid_checks").rowcount == 0
    with acting_as(owned_db, "authenticated", STRANGER):
        assert owned_db.execute("select * from avoid_checks").fetchall() == []
    with acting_as(owned_db, "pipeline_rw"):
        assert owned_db.execute("update avoid_checks set enabled = false").rowcount == 1


def test_an_avoid_flag_outside_the_bottom_tenth_is_rejected(owned_db):
    run_id = owned_db.execute("select id from runs").fetchone()["id"]
    with pytest.raises(psycopg.errors.CheckViolation):
        owned_db.execute(
            "insert into screen_ranks (run_id, symbol, market, pct, low, avoid, scored)"
            " values (%s, 'AAA', 'US', 0.5, false, true, 2)", (run_id,),
        )
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_test .venv/Scripts/python.exe -m pytest tests/integration/test_schema.py -q -k "avoid"`
Expected: FAIL, `relation "avoid_checks" does not exist`.

- [ ] **Step 3: Write the migration** as above.

- [ ] **Step 4: Apply it locally and run the whole schema file**

Run: `web\node_modules\.bin\supabase.cmd migration up --local` from the repo root (PowerShell), then `...pytest tests/integration/test_schema.py -q`.
Expected: PASS, except the known local `pipeline_rw` role failures. The generic RLS and pipeline-policy tests cover the new table.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/0019_avoid_by_rank.sql pipeline/tests/integration/test_schema.py
git commit -m "feat(db): store the avoid flag and the weekly avoid check"
```

### Task 2: The flag rule

**Files:**
- Modify: `pipeline/src/advisor/screen_rank.py`, `pipeline/src/advisor/models.py`
- Modify: `pipeline/tests/integration/test_repo.py` (its two `ScreenRank(...)` calls gain `scored`)
- Test: `pipeline/tests/unit/test_screen_rank.py`

**Interfaces:**
- Produces, in `advisor/models.py`: `@dataclass(frozen=True) class AvoidCheck: market: str; checked_at: datetime; enabled: bool; reason: str; stats: dict`
- Produces, in `advisor/screen_rank.py`:
  - `AVOID_SHARE = 0.05`
  - `AVOID_CHECK_MAX_AGE = timedelta(days=21)`
  - `ScreenRank(symbol: str, pct: float, low: bool, scored: int, avoid: bool = False)` (frozen)
  - `screen_ranks(scores) -> list[ScreenRank]`, now filling `scored` with how many were scored
  - `flagged(pct: float, was_flagged: bool) -> bool`
  - `with_avoid(ranks: Sequence[ScreenRank], previous: AbstractSet[str], enabled: bool) -> list[ScreenRank]`
  - `avoid_switch(check: AvoidCheck | None, forest: bool) -> tuple[bool, str | None]`
  - `rank_percent(pct: float) -> int`
  - `avoid_reason(rank: ScreenRank) -> str`

- [ ] **Step 1: Write the failing tests** (add to `test_screen_rank.py`; the three existing tests stay)

```python
SCORES = {f"S{i:03d}": float(i) for i in range(200)}
CHECK_ON = AvoidCheck("US", datetime(2026, 11, 28, tzinfo=UTC), True, "ok", {})


def test_ranks_carry_how_many_stocks_were_scored_and_no_flag():
    ranks = screen_ranks(SCORES)
    assert {r.scored for r in ranks} == {200} and not any(r.avoid for r in ranks)


def test_with_the_switch_on_the_bottom_twentieth_is_flagged():
    ranks = with_avoid(screen_ranks(SCORES), set(), True)
    assert sorted(r.symbol for r in ranks if r.avoid) == [f"S{i:03d}" for i in range(10)]


def test_a_flagged_stock_stays_flagged_until_it_leaves_the_bottom_tenth():
    ranks = {r.symbol: r for r in with_avoid(screen_ranks(SCORES), {"S015", "S025"}, True)}
    assert ranks["S015"].avoid  # 8%, flagged last run
    assert not ranks["S025"].avoid  # 13%: out of the bottom tenth
    assert not ranks["S012"].avoid  # 6.5%, not flagged last run


def test_nothing_is_flagged_while_the_switch_is_off():
    assert not any(r.avoid for r in with_avoid(screen_ranks(SCORES), {"S000"}, False))


def test_a_tie_at_the_bottom_is_not_flagged():
    scores = {f"S{i:03d}": 0.0 for i in range(150)} | {"TOP": 1.0}
    assert not any(r.avoid for r in with_avoid(screen_ranks(scores), set(), True))


def test_the_edges_of_the_flag():
    assert flagged(0.05, False) and not flagged(0.0501, False)
    assert flagged(0.10, True) and not flagged(0.1001, True)


def test_the_switch_says_why_it_is_off():
    assert avoid_switch(None, True) == (False, "no weekly check in the last 21 days")
    assert avoid_switch(replace(CHECK_ON, enabled=False, reason="x"), True) == (False, "the weekly check is off: x")
    assert avoid_switch(CHECK_ON, False) == (False, "the active model's screener is not the forest ranker")
    assert avoid_switch(CHECK_ON, True) == (True, None)


def test_the_reason_names_the_rank_rounded_up():
    assert avoid_reason(ScreenRank("AAA", 0.004, True, 3651, True)) == "model rank: bottom 1% of 3,651 US stocks"
    assert (rank_percent(0.05), rank_percent(0.0731), rank_percent(0.0001)) == (5, 8, 1)
    assert avoid_reason(ScreenRank("RY.TO", 0.05, True, 400, True)) == "model rank: bottom 5% of 400 TSX stocks"
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `.venv/Scripts/python.exe -m pytest tests/unit/test_screen_rank.py -q`
Expected: FAIL with `ImportError` (`AvoidCheck`, `with_avoid`, …).

- [ ] **Step 3: Implement**

- `flagged` is `pct <= AVOID_SHARE or (was_flagged and pct <= LOW_SHARE)`.
- `with_avoid` uses `dataclasses.replace`, so every rank keeps its other fields.
- The "21" in the switch's message comes from `AVOID_CHECK_MAX_AGE.days`.
- `avoid_reason` names the market with `advisor.markets.market_of(rank.symbol).value`.
- The module docstring says the bottom 5% is now the Avoid and Sell rule, and the bottom tenth stays the Low model rank badge.
- Update the two `ScreenRank("AAA", 0.05, True)`-style calls in `test_repo.py` to pass `scored=2`.

- [ ] **Step 4: Run them to make sure they pass**

Run: `.venv/Scripts/python.exe -m pytest tests/unit/test_screen_rank.py -q`
Expected: PASS (11 tests).

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/screen_rank.py pipeline/src/advisor/models.py pipeline/tests/unit/test_screen_rank.py pipeline/tests/integration/test_repo.py
git commit -m "feat(pipeline): the bottom-5% avoid flag, its switch and its reason"
```

### Task 3: Store the flag and the check

**Files:**
- Modify: `pipeline/src/advisor/store/repo.py`
- Test: `pipeline/tests/integration/test_repo.py`

**Interfaces:**
- Consumes: `ScreenRank`, `AVOID_CHECK_MAX_AGE` (Task 2); `AvoidCheck` (Task 2).
- Produces:
  - `write_screen_ranks(...)`, same signature, now also writing `avoid` and taking `scored` from each rank
  - `previous_avoid_flags(conn, market: Market, run_id: int) -> set[str]`: the flagged symbols of the latest run before `run_id` that has rows for `market`
  - `latest_avoid_check(conn, market: Market | str, now: datetime) -> AvoidCheck | None`: the newest row for the market whose `checked_at` is within `AVOID_CHECK_MAX_AGE` of `now`; ties go to the higher id
  - `write_avoid_check(conn, market: Market | str, checked_at: datetime, enabled: bool, reason: str, stats: Mapping) -> int`, returning the new id

- [ ] **Step 1: Write the failing tests** (extend `test_screen_ranks_are_written_and_only_the_latest_runs_kept` to assert `avoid` round-trips for `ScreenRank("AAA", 0.05, True, 2, True)`, then add:)

```python
def test_the_previous_flags_come_from_the_latest_earlier_run_that_ranked_the_market(db):
    r1, r2, r3 = (repo.create_run(db, RunKind.PRE_OPEN, DAY + timedelta(days=i)) for i in range(3))
    repo.write_screen_ranks(db, r1, Market.US, [ScreenRank("AAA", 0.05, True, 2, True), ScreenRank("BBB", 1.0, False, 2)])
    repo.write_screen_ranks(db, r2, Market.TSX, [ScreenRank("RY.TO", 0.05, True, 1, True)])
    assert repo.previous_avoid_flags(db, Market.US, r3) == {"AAA"}  # r2 ranked another market only
    assert repo.previous_avoid_flags(db, Market.US, r1) == set()
    assert repo.previous_avoid_flags(db, Market.TSX, r3) == {"RY.TO"}


def test_the_latest_avoid_check_is_the_newest_within_21_days(db):
    now = datetime(2026, 11, 29, 12, tzinfo=UTC)
    repo.write_avoid_check(db, Market.US, now - timedelta(days=30), True, "old", {"rel_21": -0.04})
    assert repo.latest_avoid_check(db, Market.US, now) is None
    repo.write_avoid_check(db, Market.US, now - timedelta(days=2), False, "off", {"rel_21": None, "days": 3})
    check = repo.latest_avoid_check(db, Market.US, now)
    assert (check.market, check.enabled, check.reason, check.stats) == ("US", False, "off", {"rel_21": None, "days": 3})
    assert repo.latest_avoid_check(db, Market.TSX, now) is None
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `TEST_DATABASE_URL=… .venv/Scripts/python.exe -m pytest tests/integration/test_repo.py -q -k "screen_ranks or avoid or previous"`
Expected: FAIL, with `AttributeError: module 'advisor.store.repo' has no attribute 'previous_avoid_flags'`.

- [ ] **Step 3: Implement** in `repo.py`.

- Previous flags: `select symbol from screen_ranks where market = %(m)s and avoid and run_id = (select max(run_id) from screen_ranks where market = %(m)s and run_id < %(run)s)`.
- The stats are written as `Jsonb(dict(stats))`.
- All SQL stays in this file.

- [ ] **Step 4: Run them to make sure they pass** (same command). Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/store/repo.py pipeline/tests/integration/test_repo.py
git commit -m "feat(pipeline): store the avoid flag, read the previous flags and the latest check"
```

### Task 4: Avoid and Sell by rank

**Files:**
- Modify: `pipeline/src/advisor/recommend/verdicts.py`, `pipeline/src/advisor/portfolio/actions.py`
- Test: `pipeline/tests/unit/test_recommend_verdicts.py`, `pipeline/tests/unit/test_portfolio_actions.py`

**Interfaces:**
- Consumes: `ScreenRank`, `avoid_reason` (Task 2).
- Produces:
  - `stock_verdict(symbol, rows, cost, sane, pick_details, why_no_forecast, policy=DEFAULT_POLICY, top=None, rank: ScreenRank | None = None, p_avoid: bool = False) -> Verdict`
  - A rank Avoid's details are `{"rule": "rank", "pct": rank.pct, "scored": rank.scored}`. `coin_verdict` passes `p_avoid=True`.
  - `Holding` gains a last field, `rank: ScreenRank | None = None`.

The verdict's order (a code note, since the order is the rule):
1. A Buy, as today.
2. A flagged rank (`rank is not None and rank.avoid`): Avoid, with the reason `avoid_reason(rank)`. This holds with or without forecast rows.
3. No rows: Hold, with `why_no_forecast`.
4. With `p_avoid`, today's P line.
5. Hold, as today.

`decide`:
- The P reason is added only for `AssetType.CRYPTO`.
- The rank reason is added when `choice is None and h.rank is not None and h.rank.avoid`, right after the trailing-stop reason.
- A rank Sell carries the best-ratio row's range and horizon, as a forecast Sell did; with no rows it carries none.

- [ ] **Step 1: Write the failing tests**

In `test_recommend_verdicts.py`, with `FLAG = ScreenRank("AAA", 0.004, True, 3651, True)`:

```python
def test_a_flagged_stock_is_avoid_with_its_rank():
    v = stock_verdict("AAA", [row(63, 0.50)], 0.001, True, None, None, rank=FLAG)
    assert (v.verdict, v.reasons) == ("avoid", ["model rank: bottom 1% of 3,651 US stocks"])
    assert v.details == {"rule": "rank", "pct": 0.004, "scored": 3651}


def test_a_flagged_stock_without_a_forecast_is_still_avoid():
    assert stock_verdict("AAA", [], 0.001, True, None, "no forecast this run", rank=FLAG).verdict == "avoid"


def test_a_buy_comes_before_the_rank():
    assert stock_verdict("AAA", [row(63, 0.62)], 0.031, True, {}, None, rank=FLAG).verdict == "buy"


def test_a_low_rank_that_is_not_flagged_changes_nothing():
    rank = replace(FLAG, pct=0.08, avoid=False)
    assert stock_verdict("AAA", [row(63, 0.50)], 0.001, True, None, None, rank=rank).verdict == "hold"


@pytest.mark.parametrize("symbol", ["AAA", "RY.TO"])
def test_low_odds_no_longer_make_a_stock_avoid(symbol):
    assert stock_verdict(symbol, [row(21, 0.30)], 0.001, True, None, None).verdict == "hold"
```

- Delete the four stock P-line tests: `test_a_higher_sell_line_avoids_a_stock_the_default_holds`, `test_low_odds_at_the_best_ratio_horizon_is_avoid`, `test_the_best_ratio_horizon_decides_avoid_not_the_other_horizons` and `test_odds_just_above_the_avoid_line_at_the_best_ratio_horizon_is_not_avoid`. The coin tests stay.
- Rewrite `test_a_watched_stock_is_avoid_exactly_when_holding_it_would_be_a_forecast_sell` as `test_a_watched_stock_is_avoid_exactly_when_holding_it_would_be_sold`:
  - parametrize it over the same `rows` list plus `[]`, and over `rank` in `(None, FLAG)`;
  - pass `rank=rank` to both `stock_verdict` (with the reason `"no forecast this run"`) and `Holding`;
  - keep both assertions: Avoid if and only if Sell, Buy if and only if Add.

In `test_portfolio_actions.py`, with the same `FLAG`:

```python
def test_a_flagged_holding_is_sold_for_its_rank():
    a = decide(_holding(rank=FLAG))
    assert (a.action, a.reasons, a.horizon) == ("sell", ["model rank: bottom 1% of 3,651 US stocks"], 10)


def test_a_flagged_holding_that_qualifies_as_a_buy_is_not_sold_for_its_rank():
    assert decide(_holding(rows=[_BUY_ROW], rank=FLAG)).action == "add"


def test_a_flagged_holding_without_a_forecast_is_sold():
    a = decide(_holding(rows=[], why_no_forecast="no forecast this run", rank=FLAG))
    assert a.action == "sell" and a.horizon is None


def test_the_stop_and_the_rank_both_give_their_reason():
    a = decide(_holding(price=90.0, rank=FLAG))
    assert a.reasons == ["closed at 90.00, under its trailing stop 90.00", "model rank: bottom 1% of 3,651 US stocks"]


def test_low_odds_no_longer_sell_a_stock():
    assert decide(_holding(rows=[_row(p=0.30)])).action == "hold"
```

Turn `test_a_higher_sell_line_sells_a_forecast_the_default_holds` and `test_a_best_horizon_at_or_under_0_42_sells` into coin tests: `symbol="ETH"`, `asset_type=AssetType.CRYPTO`, `benchmark="BTC"`, rows at `h=7`. The second keeps its reason, `"P(beat BTC) 0.42 over 7 trading days"`.

- [ ] **Step 2: Run them to make sure they fail**

Run: `.venv/Scripts/python.exe -m pytest tests/unit/test_recommend_verdicts.py tests/unit/test_portfolio_actions.py -q`
Expected: FAIL, with `TypeError: ... unexpected keyword argument 'rank'`.

- [ ] **Step 3: Implement** both modules as the notes above say. Update both module docstrings: stocks are judged by rank, coins by the P line.

- [ ] **Step 4: Run them to make sure they pass**, adding `tests/unit/test_recommend_stage.py tests/unit/test_portfolio_stage.py tests/unit/test_grade.py` to the same command. Expected: PASS; the stage and grading tests are unchanged.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/recommend/verdicts.py pipeline/src/advisor/portfolio/actions.py pipeline/tests/unit/test_recommend_verdicts.py pipeline/tests/unit/test_portfolio_actions.py
git commit -m "feat(pipeline): Avoid and Sell by model rank; the P line is for coins only"
```

### Task 5: The live run

**Files:**
- Modify: `pipeline/src/advisor/run.py` (Phase 2.5 near line 674, the stage calls near line 795, `models_ok` near line 876)
- Modify: `pipeline/src/advisor/recommend/stage.py`, `pipeline/src/advisor/portfolio/stage.py`
- Test: `pipeline/tests/unit/test_recommend_stage.py`, `pipeline/tests/unit/test_portfolio_stage.py`, `pipeline/tests/integration/test_run.py`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces:
  - `watch_verdicts(..., avoid: Mapping[str, ScreenRank] | None = None)`, which passes `rank=avoid.get(symbol)` for stocks
  - `recommend_stage(..., avoid: Mapping[str, ScreenRank] | None = None)`
  - `RunView.avoid: Mapping[str, ScreenRank] = field(default_factory=dict)`; `holding_inputs` sets `Holding.rank` for stocks
  - `advise_stage(..., avoid: Mapping[str, ScreenRank] | None = None)`
  - Run summary keys per ranked market: `low_rank` (as today), `avoid` (count), `avoid_off` (the switch's reason, only when off) and `avoid_failed` (the error, which degrades the run). The old `low_rank_failed` key goes.

Phase 2.5, in order:

```python
avoid: dict[str, ScreenRank] = {}  # before the loop; passed as avoid=avoid to both stages
...
if market in screen_rank.MARKETS and market in scores:
    try:
        ranks = screen_rank.screen_ranks(scores[market])
        on, off = screen_rank.avoid_switch(
            repo.latest_avoid_check(conn, market, now_utc), model.active.model.screener_horizon is not None
        )
        ranks = screen_rank.with_avoid(ranks, repo.previous_avoid_flags(conn, market, run_id) if on else set(), on)
        with conn.transaction():
            repo.write_screen_ranks(conn, run_id, market, ranks)
        model_summary[market.value] |= {"low_rank": sum(r.low for r in ranks), "avoid": sum(r.avoid for r in ranks)}
        if off is not None:
            model_summary[market.value]["avoid_off"] = off
        avoid |= {r.symbol: r for r in ranks if r.avoid}
    except Exception as exc:  # flags now drive verdicts: none this run, and the run is degraded
        model_summary[market.value]["avoid_failed"] = f"{type(exc).__name__}: {exc}"[:200]
```

`models_ok` also requires `not any("avoid_failed" in m for m in model_summary.values())`.

- [ ] **Step 1: Write the failing tests**

- **Unit, `test_recommend_stage.py`:** `test_a_flagged_watched_stock_is_avoid`. Build the inputs as `test_the_models_stored_policy_makes_the_pick_and_the_watched_buy` does, with a second watched stock, and call `watch_verdicts(..., avoid={"AAA": ScreenRank("AAA", 0.004, True, 3651, True)})`. Assert that AAA's verdict is `avoid` with `details["rule"] == "rank"`, and that the second stock, which is missing from `avoid` (not scored this run), is not an Avoid.
- **Unit, `test_portfolio_stage.py`:** `test_a_flagged_holding_is_sold_through_the_run_view`. With `_view(avoid={"RY.TO": ScreenRank("RY.TO", 0.004, True, 400, True)})`, `holding_inputs(...)[0].rank` is that flag, and `action_rows` gives `sell` with reasons[0] `"model rank: bottom 1% of 400 TSX stocks"`.
- **Integration, `test_run.py`.** All of these use `activate_tsx`, monkeypatch `advisor.screen_rank.MARKETS` to `frozenset({Market.TSX})`, `MIN_SCORED` to 2, and `LOW_SHARE` and `AVOID_SHARE` to 0.5, and score `RY.TO` 2.0 and `TD.TO` 1.0 through `advisor.run.screen_scores`, as `test_a_flagged_market_stores_each_scored_stocks_low_rank` does.
  - `test_an_enabled_check_flags_the_bottom_and_the_verdict_and_holding_follow`. Setup: `repo.write_avoid_check(db, Market.TSX, NOW - timedelta(days=1), True, "ok", {})`, a watchlist row for `TD.TO`, and `hold(db, "TD.TO")`. Assert:
    - `screen_ranks` has `TD.TO` with `avoid` true and `RY.TO` with it false;
    - TD.TO's `watchlist_verdicts` row is `avoid` with `details->>'rule' = 'rank'`;
    - its `holding_actions` row is `sell` with reasons[0] `"model rank: bottom 50% of 2 TSX stocks"`;
    - `summary["model"]["TSX"]["avoid"] == 1` and there is no `avoid_off` key.
  - `test_without_a_recent_check_nothing_is_flagged_and_the_summary_says_why`. The same setup, but with no check row. Assert no `avoid` rows, `summary["model"]["TSX"]["avoid_off"] == "no weekly check in the last 21 days"`, and TD.TO's verdict is not `avoid`.
  - `test_a_stock_flagged_last_run_stays_flagged_inside_the_bottom_tenth`. With the check written, run once (`RunKind.PRE_OPEN`); then monkeypatch `AVOID_SHARE` to 0.4 and run again (`RunKind.PRE_CLOSE`, as `test_the_coin_list_is_stored_once_a_day` runs twice). Assert that TD.TO is still flagged in the second run.
  - Rename `test_a_failed_low_rank_write_is_recorded_and_the_run_still_succeeds` to `test_a_failed_rank_write_degrades_the_run_and_flags_nothing`. It now asserts `RunStatus.DEGRADED`, `summary["model"]["TSX"]["avoid_failed"] == "RuntimeError: no table"`, and that forecasts still went on.
  - `test_a_flagged_market_stores_each_scored_stocks_low_rank` keeps its assertions.

- [ ] **Step 2: Run them to make sure they fail**

Run: `TEST_DATABASE_URL=… .venv/Scripts/python.exe -m pytest tests/unit/test_recommend_stage.py tests/unit/test_portfolio_stage.py tests/integration/test_run.py -q -k "flag or rank or avoid"`
Expected: FAIL. The new keyword arguments don't exist yet, and the failed write still succeeds.

- [ ] **Step 3: Implement** the wiring above.

- [ ] **Step 4: Run all of `test_run.py`, both stage files and the Task 4 files.** Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/run.py pipeline/src/advisor/recommend/stage.py pipeline/src/advisor/portfolio/stage.py pipeline/tests/unit/test_recommend_stage.py pipeline/tests/unit/test_portfolio_stage.py pipeline/tests/integration/test_run.py
git commit -m "feat(pipeline): each run flags the bottom ranks and the verdicts and holdings follow"
```

### Task 6: One screener recipe

**Files:**
- Modify: `pipeline/src/advisor/model/train.py` (the screener block of `fit_final`, near line 719)
- Test: `pipeline/tests/unit/test_model_train.py`

**Interfaces:**
- Produces:
  - `screener_recipe(data: MarketData, horizons: Sequence[int], garch: bool) -> tuple[list[str], int]`: the screener's features (`PRICE_FEATURES + RS_FEATURES`, or every feature when the market lacks them, plus `garch_vol` for a garch model) and its target horizon (21, or the horizon nearest it when the rows have no `y_21`)
  - `fit_screener(train: pd.DataFrame, features: Sequence[str], horizon: int, params: dict) -> lgb.Booster`: the forest (`forest_params(params, len(train))`, `FOREST_ROUNDS`) learning `daily_rank` of `y_{horizon}`
- `fit_final` calls both and gives the same screener as before.

- [ ] **Step 1: Write the failing tests**

```python
def test_the_screener_recipe_is_price_and_relative_strength_at_21_sessions():
    data = SimpleNamespace(features=[*PRICE_FEATURES, *RS_FEATURES, "rev_growth"], rows=pd.DataFrame(columns=["y_21", "y_63"]))
    assert screener_recipe(data, (5, 21, 63), garch=False) == ([*PRICE_FEATURES, *RS_FEATURES], 21)
    assert screener_recipe(data, (5, 21, 63), garch=True) == ([*PRICE_FEATURES, *RS_FEATURES, "garch_vol"], 21)


def test_a_coin_screener_reads_every_feature_at_the_horizon_nearest_21_days():
    data = SimpleNamespace(features=["ret_5", "vol_20"], rows=pd.DataFrame(columns=["y_7", "y_14", "y_30"]))
    assert screener_recipe(data, (7, 14, 30), garch=False) == (["ret_5", "vol_20"], 14)
```

- [ ] **Step 2: Run them to make sure they fail.** `ImportError`.
- [ ] **Step 3: Implement.** Move the code out of `fit_final` without changing what it computes.
- [ ] **Step 4: Run `tests/unit/test_model_train.py tests/unit/test_model_train_garch.py tests/integration/test_model_predict.py`.** Expected: PASS. The existing screener tests show `fit_final` is unchanged.
- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/model/train.py pipeline/tests/unit/test_model_train.py
git commit -m "refactor(pipeline): one screener recipe for the final model and its checks"
```

### Task 7: The weekly check

**Files:**
- Create: `pipeline/src/advisor/model/avoid_check.py`
- Test: `pipeline/tests/unit/test_avoid_check.py`

**Interfaces:**
- Consumes:
  - from Task 2: `screen_rank.flagged`;
  - from Task 6: `train.screener_recipe`, `train.fit_screener`;
  - from `train`: `training_rows`, `fold_garch`, `_garch_column`, `screener_garch_horizon`, `Fold`, `TrainConfig`.
- Produces:
  - Constants: `MEASURE_HORIZONS = (21, 63)`, `MIN_DAYS = 30`, `MAX_REL = -0.01`, `MIN_FOLDS_BELOW = 3`.
  - `screener_scores(data: MarketData, folds: Sequence[Fold], config: TrainConfig, garch: bool) -> pd.DataFrame`, with the columns `day, symbol, fold, pct, y_21, y_63`. For each fold:
    - train on `training_rows(data.rows, data.calendar, horizon, fold.start)`;
    - score every row with `fold.start <= day < fold.end`, whether or not its target is known;
    - skip the fold if either set is empty;
    - for a garch model, assign `garch_vol` to both sets from `fold_garch(data, fold.start, config.horizons)` at `screener_garch_horizon(config.horizons)`;
    - `pct` is the score's rank within its day, `method="average", pct=True`, as live.
  - `flags_along_days(scores: pd.DataFrame) -> pd.Series`: a bool Series on the same index. Walk each symbol's rows in day order and apply `flagged(pct, was)`. `was` is the symbol's flag on the immediately preceding sample day, where the sample days are the sorted distinct days of `scores`; a symbol not scored on that day starts fresh.
  - `measure(scores: pd.DataFrame, flags: pd.Series, folds: int) -> dict`, with the keys below. It returns plain floats, ints and None, never NaN.
  - `decide(stats: Mapping) -> tuple[bool, str]`
  - `run_check(data, folds, config, garch) -> tuple[bool, str, dict]`, which runs the four above in order.

| Key | Meaning |
| --- | --- |
| `horizon` | 21 |
| `days` | sample days with at least one flagged stock with a known 21-session target |
| `flagged_share` | flagged stock-days over all stock-days, both with a known 21-session target |
| `rel_21` | over those days, the mean of (the flagged stocks' mean `y_21` − all stocks' mean `y_21`) |
| `rel_63` | the same at 63 sessions; None when no day has both |
| `folds_21` | `rel_21` per fold in fold order, `folds` entries; None for a fold with no such day |
| `beat_21`, `beat_all_21` | the share of flagged, and of all, stock-days with `y_21 > 0` |

`decide` gives the first failing reason in this order, else the reason for "on":

- `only {days} sample days with flagged stocks (needs 30)`
- `flagged stocks did {rel_21:+.1%} against the average over 21 sessions (needs -1.0% or lower)`
- `flagged stocks were below the average in only {k} of {n} test periods (needs 3)`
- on: `flagged stocks trailed the average by {-rel_21:.1%} over 21 sessions, below it in {k} of {n} test periods`

The 21 in each reason is `stats["horizon"]`.

- [ ] **Step 1: Write the failing tests**

```python
COLUMNS = ["day", "symbol", "fold", "pct", "y_21", "y_63"]
D = pd.bdate_range("2024-01-01", periods=4)


def test_a_flag_stays_inside_the_bottom_tenth_and_a_missing_day_resets_it():
    scores = pd.DataFrame([
        (D[0], "A", 0, 0.04, 0, 0), (D[1], "A", 0, 0.08, 0, 0), (D[2], "A", 0, 0.12, 0, 0), (D[3], "A", 0, 0.08, 0, 0),
        (D[0], "B", 0, 0.04, 0, 0), (D[2], "B", 0, 0.08, 0, 0),  # B was not scored on D[1]
    ], columns=COLUMNS)
    flags = flags_along_days(scores)
    assert list(flags[scores["symbol"] == "A"]) == [True, True, False, False]
    assert list(flags[scores["symbol"] == "B"]) == [True, False]


def _days(n=40, y63=-0.10):
    rows = [(day, f"S{i:02d}", k // 10, (i + 1) / 100, -0.05 if i < 5 else 0.0, y63 if i < 5 else 0.0)
            for k, day in enumerate(pd.bdate_range("2024-01-01", periods=n)) for i in range(100)]
    return pd.DataFrame(rows, columns=COLUMNS)


def test_the_measure_is_the_flagged_stocks_against_all_stocks_day_by_day():
    scores = _days()
    stats = measure(scores, flags_along_days(scores), folds=4)
    assert (stats["horizon"], stats["days"]) == (21, 40)
    assert stats["rel_21"] == pytest.approx(-0.0475) and stats["rel_63"] == pytest.approx(-0.095)
    assert stats["folds_21"] == pytest.approx([-0.0475] * 4)
    assert (stats["beat_21"], stats["beat_all_21"]) == (0.0, 0.0)
    assert stats["flagged_share"] == pytest.approx(0.05)


def test_without_63_session_targets_rel_63_is_none_and_an_empty_fold_is_none():
    scores = _days(y63=float("nan"))
    scores.loc[scores["fold"] == 3, "y_63"] = float("nan")
    scores.loc[scores["fold"] == 3, "pct"] += 0.5  # nobody in the bottom in the last period
    stats = measure(scores, flags_along_days(scores), folds=4)
    assert stats["rel_63"] is None and stats["folds_21"][3] is None


GOOD = {"horizon": 21, "days": 40, "rel_21": -0.04, "folds_21": [-0.05, -0.02, -0.01, -0.04]}


def test_the_decision_and_its_reasons():
    assert decide(GOOD) == (True, "flagged stocks trailed the average by 4.0% over 21 sessions, below it in 4 of 4 test periods")
    assert decide({**GOOD, "rel_21": -0.01})[0] is True
    assert decide({**GOOD, "days": 29}) == (False, "only 29 sample days with flagged stocks (needs 30)")
    assert decide({**GOOD, "rel_21": -0.009}) == (
        False, "flagged stocks did -0.9% against the average over 21 sessions (needs -1.0% or lower)")
    assert decide({**GOOD, "folds_21": [-0.05, 0.01, None, -0.02]}) == (
        False, "flagged stocks were below the average in only 2 of 4 test periods (needs 3)")


def test_the_screener_scores_are_out_of_sample(tmp_path, monkeypatch):
    # write_market + load_market (TSX), FAST from test_model_weekly_job, folds = make_folds(days, FAST)
    # wrap avoid_check.fit_screener to record train["day"].max() per call
    # assert: each recorded day's 21-session target ended before its fold's start
    #   (calendar.searchsorted(max_day) + 21 < calendar.searchsorted(fold.start));
    # every row's day lies inside its fold; the columns are COLUMNS; 0 < pct <= 1
```

Write the last test's body from its comments, with the helpers named there.

- [ ] **Step 2: Run them to make sure they fail.** `ModuleNotFoundError: advisor.model.avoid_check`.
- [ ] **Step 3: Implement** `avoid_check.py`. Its docstring cites the spec and says the check's sample days are about ten sessions apart while live runs twice a day, so its numbers are a little weaker than live.
- [ ] **Step 4: Run them to make sure they pass.** `.venv/Scripts/python.exe -m pytest tests/unit/test_avoid_check.py -q`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add pipeline/src/advisor/model/avoid_check.py pipeline/tests/unit/test_avoid_check.py
git commit -m "feat(pipeline): the weekly out-of-sample check of the avoid rule"
```

### Task 8: Weekly training runs and stores the check

**Files:**
- Modify: `pipeline/src/advisor/model/weekly.py`
- Test: `pipeline/tests/integration/test_model_weekly_job.py`

**Interfaces:**
- Consumes: `avoid_check.run_check` (Task 7), imported as the module (`from advisor.model import avoid_check`) so tests can replace it; `repo.write_avoid_check` (Task 3); `screen_rank.MARKETS`.
- Produces: for a market in `screen_rank.MARKETS`, `_train_market`'s report gains `"avoid_check": {"enabled", "reason", "rel_21", "folds_21", "days", "seconds"}`, and one `avoid_checks` row is written per training run.
  - The check runs after the model is saved and promoted, on the same `data`, `wf.folds`, `config` and `model_config.garch`, so it reuses the walk-forward's GARCH cache.
  - If `run_check` raises, the row and the block are off, with the reason `the check failed: <Type>: <message>` (cut to 200 characters).
  - If storing raises, the block is `{"error": "<Type>: <message>"}` and the training result stands.

- [ ] **Step 1: Write the failing tests**

```python
def test_the_weekly_job_checks_the_avoid_rule_and_stores_it(db, tmp_path, monkeypatch):
    monkeypatch.setattr("advisor.screen_rank.MARKETS", frozenset({Market.TSX}))
    write_market(tmp_path, Market.TSX, stocks=40)
    block = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)["TSX"]["avoid_check"]
    assert {"enabled", "reason", "rel_21", "folds_21", "days", "seconds"} <= set(block)
    check = repo.latest_avoid_check(db, Market.TSX, NOW)
    assert (check.checked_at, check.enabled, check.reason) == (NOW, block["enabled"], block["reason"])
    assert {"horizon", "days", "flagged_share", "rel_21", "rel_63", "folds_21", "beat_21", "beat_all_21"} <= set(check.stats)


def test_a_failed_avoid_check_is_stored_off_and_training_carries_on(db, tmp_path, monkeypatch):
    monkeypatch.setattr("advisor.screen_rank.MARKETS", frozenset({Market.TSX}))

    def broken(*args, **kwargs):
        raise RuntimeError("no screener")

    monkeypatch.setattr("advisor.model.avoid_check.run_check", broken)
    write_market(tmp_path, Market.TSX, stocks=40)
    report = weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)["TSX"]
    assert report["promoted"] is True
    assert (report["avoid_check"]["enabled"], report["avoid_check"]["reason"]) == (False, "the check failed: RuntimeError: no screener")
    assert repo.latest_avoid_check(db, Market.TSX, NOW).enabled is False


def test_a_market_without_the_flag_is_not_checked(db, tmp_path):
    write_market(tmp_path, Market.TSX, stocks=40)
    assert "avoid_check" not in weekly.run(tmp_path, [Market.TSX], db, NOW, FAST)["TSX"]
    assert db.execute("select count(*) as n from avoid_checks").fetchone()["n"] == 0
```

- [ ] **Step 2: Run them to make sure they fail.** `KeyError: 'avoid_check'`.
- [ ] **Step 3: Implement** a small `_avoid_check(...) -> dict` in `weekly.py`, called at the end of `_train_market`.
- [ ] **Step 4: Run the whole `test_model_weekly_job.py`.** Expected: PASS.
- [ ] **Step 5: Measure the added time on real data.**
  - From `pipeline/`, time `avoid_check.run_check` on `load_market(Path(".cache/benchmark-2026-11-01/training"), Market.US)`, with `folds = make_folds(<the rows' days>, TrainConfig())` and `garch=False`. In the job, the GARCH volatility comes from the walk-forward's cache, so the forest fits are what is added.
  - If memory is short (check free memory first; a running game leaves little), use `.cache/diag/q1` and multiply by 4.
  - Expected: a few minutes. If it is over 20 minutes for the full US market, stop and report before going on.
  - Put the number in the commit message.
- [ ] **Step 6: Commit**

```bash
git add pipeline/src/advisor/model/weekly.py pipeline/tests/integration/test_model_weekly_job.py
git commit -m "feat(pipeline): weekly training checks the avoid rule and stores the result"
```

### Task 9: Web wording, loaders and badge

**Files:**
- Modify: `web/lib/low-rank.ts`, `web/lib/data/low-rank.ts`, `web/components/LowRankChip.tsx`, `web/app/styles/ledger.css`
- Modify, rename only: every caller of `loadLowRanks` and of `LowRankChip`. These are the Watchlist, Portfolio, Day trade and Ticker pages; `components/watchlist/Watchlist.tsx` (`WatchRow.lowRank` becomes `rank`); `components/portfolio/Cards.tsx` (the `lowRanks` prop becomes `flags`); `components/portfolio/HoldList.tsx` (`HoldLine.lowRank` becomes `rank`); `components/daytrade/SignalCard.tsx` (the `lowRank` prop becomes `rank`); and `components/ticker/OutlookCard.tsx` (the `lowRank?: number` prop becomes `rank?: RankFlag`). Update their existing tests the same way (grep `lowRank`).
- Test: `web/lib/low-rank.test.ts`; create `web/components/LowRankChip.test.tsx`

**Interfaces:**
- Produces (in `lib/low-rank.ts`):

```ts
export interface RankFlag { pct: number; scored: number; avoid: boolean }
export interface AvoidCheck { rel21: number; rel63: number | null; beat21: number; beatAll21: number }
export function rankPercent(pct: number): number            // the pipeline's rounding
export function avoidLabel(pct: number): string             // 'Model rank: bottom N%'
export function rankSentence(pct: number, scored: number): string
export function checkSentence(check: AvoidCheck): string
export function avoidWhy(rank: { pct: number; scored: number }, check: AvoidCheck | null): string  // rank sentence, then the check's
export function parseAvoidReason(reason: string): { pct: number; scored: number } | null  // the pipeline's reason
export function isMissingScreenRanks(error: unknown): boolean   // also 42703, the avoid column before 0019
export function isMissingAvoidChecks(error: unknown): boolean
```

- Produces (in `lib/data/low-rank.ts`):
  - `loadRankFlags(supabase, symbols): Promise<Map<string, RankFlag>>`. It replaces `loadLowRanks` and runs the same query, selecting `symbol, pct, scored, avoid`.
  - `loadAvoidCheck(supabase): Promise<AvoidCheck | null>`: the newest `avoid_checks` row with `market = 'US'`, on or off, as the spec says.
    - It maps `rel_21`, `rel_63`, `beat_21` and `beat_all_21`.
    - It returns null when the table is missing, or when any of the three required numbers is not finite (a failed check stores `{}`), so a card then shows the rank sentence alone.
- Produces: `LowRankChip({ flag, check = null }: { flag: RankFlag; check?: AvoidCheck | null })`.
  - An avoid flag renders `<span class="chip rank-avoid">`, with `avoidLabel` as its text and `avoidWhy` as its title and accessible description.
  - Otherwise it renders today's `chip low-rank`.
- CSS: `.chip.rank-avoid { color: var(--loss); background: var(--loss-soft); cursor: help; }`, beside `.chip.low-rank`.

- [ ] **Step 1: Write the failing tests**

```ts
const CHECK = { rel21: -0.036, rel63: -0.0832, beat21: 0.35, beatAll21: 0.45 }

it('rounds the rank up to a whole percent', () => {
  expect([rankPercent(0.05), rankPercent(0.0731), rankPercent(0.0001)]).toEqual([5, 8, 1])
})
it('words the rank and the check', () => {
  expect(avoidLabel(0.004)).toBe('Model rank: bottom 1%')
  expect(rankSentence(0.004, 3651)).toBe('Bottom 1% of the model’s ranking of 3,651 US stocks.')
  expect(checkSentence(CHECK)).toBe(
    'In testing, stocks flagged this way trailed the average US stock by 3.6% over a month and 8.3% over three months, and 35% of them beat the S&P 500 (all stocks: 45%).')
  expect(checkSentence({ ...CHECK, rel63: null })).toBe(
    'In testing, stocks flagged this way trailed the average US stock by 3.6% over a month, and 35% of them beat the S&P 500 (all stocks: 45%).')
  expect(avoidWhy({ pct: 0.004, scored: 3651 }, null)).toBe('Bottom 1% of the model’s ranking of 3,651 US stocks.')
})
it("reads the pipeline's reason", () => {
  expect(parseAvoidReason('model rank: bottom 1% of 3,712 US stocks')).toEqual({ pct: 0.01, scored: 3712 })
  expect(parseAvoidReason('P(beat SPY) 0.40 over 21 trading days')).toBeNull()
})
it('treats a database without migration 0019 as no flags', () => {
  expect(isMissingScreenRanks({ code: '42703', message: 'column screen_ranks.avoid does not exist' })).toBe(true)
  expect(isMissingAvoidChecks({ code: 'PGRST205', message: "Could not find the table 'public.avoid_checks' in the schema cache" })).toBe(true)
  expect(isMissingAvoidChecks({ code: '42501', message: 'permission denied for table avoid_checks' })).toBe(false)
})
```

In `LowRankChip.test.tsx` (render with `renderToStaticMarkup`, as `OutlookCard.test.tsx` does):
- an avoid flag `{ pct: 0.004, scored: 3651, avoid: true }` with `CHECK` gives `class="chip rank-avoid"`, the text `Model rank: bottom 1%`, and a title starting `Bottom 1% of the model’s ranking of 3,651 US stocks. In testing,`;
- `{ pct: 0.08, scored: 3651, avoid: false }` gives `class="chip low-rank"` and the text `Low model rank`.

- [ ] **Step 2: Run them to make sure they fail.** `npx vitest run lib/low-rank.test.ts components/LowRankChip.test.tsx`. Expected: FAIL (the exports are missing).
- [ ] **Step 3: Implement**, then do the renames: callers pass `RankFlag` maps where they passed counts. Behaviour is the same as today for a low flag, and an avoid flag shows the strong badge.
- [ ] **Step 4: Run `npx vitest run` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add web/lib web/components web/app
git commit -m "feat(web): the avoid badge, its wording and its loaders"
```

### Task 10: Watchlist, Portfolio and Day trade

**Files:**
- Modify: `web/lib/verdicts.ts`, `web/lib/portfolio/actions.ts`, `web/app/(app)/watchlist/page.tsx`, `web/components/watchlist/Watchlist.tsx`, `web/app/(app)/portfolio/page.tsx`, `web/components/portfolio/Cards.tsx`, `web/components/portfolio/HoldList.tsx`, `web/app/(app)/daytrade/page.tsx`, `web/components/daytrade/SignalCard.tsx`, `web/e2e/db.ts`
- Test: `web/lib/verdicts.test.ts`, the test file of `lib/portfolio/actions.ts`, `web/components/watchlist/Watchlist.test.tsx`, `web/e2e/watchlist-settings.spec.ts`, `web/e2e/portfolio.spec.ts`

**Interfaces:**
- Consumes: Task 9.
- Produces:
  - `verdictWhy(v, form, check: AvoidCheck | null = null)`. A rank Avoid (`isRankVerdict`) gives `avoidWhy(details, check)` in the long form and `avoidLabel(details.pct)` in the short form, with no "picks off" suffix.
  - `isRankVerdict(v: Pick<VerdictLike, 'verdict' | 'details'>): boolean`, which is true for `verdict === 'avoid'` with `details.rule === 'rank'`.
  - `HeldCall.rank: boolean`, which is true when the chosen action is a Sell whose first reason parses with `parseAvoidReason`.
  - `cardReason(a, check: AvoidCheck | null = null)`. A first reason that parses gives `avoidWhy(parsed, check)`; anything else is as today.
  - New props: `WatchList({ rows, withVerdicts, check })`, `ActionsCard({ ..., flags, check })`, `HoldList({ lines, check })`, `SignalCard({ ..., rank, check })`.
  - In `e2e/db.ts`: `seedScreenRanks(runId, rows: { symbol: string; pct: number; avoid?: boolean; scored: number }[])` (with `low = pct <= 0.10` and market US), `seedAvoidCheck({ enabled?: boolean, stats })`, and `avoid_checks` added to the `truncate` in `resetData`.
- Pages:
  - The Watchlist row's `rank` is the flag, unless the row's text already says the rank (`held ? held.rank : v !== null && isRankVerdict(v)`), in which case it is null. Its `why` is `verdictWhy({ ...v, market }, 'long', check)`.
  - A Portfolio action card shows the badge unless `a.action === 'sell'` and its first reason parses. The card's text is `cardReason(a, check)`.
  - Each of the three pages loads `loadAvoidCheck` alongside its flags.

- [ ] **Step 1: Write the failing tests**
  - **`verdicts.test.ts`.** For the rank verdict `{ verdict: 'avoid', market: 'US', reasons: ['model rank: bottom 1% of 3,712 US stocks'], details: { rule: 'rank', pct: 0.004, scored: 3712, market_picks_enabled: false } }`:
    - the long form with `CHECK` is the rank sentence for 3,712, a space, then the check sentence;
    - the short form is `Model rank: bottom 1%`;
    - `verdictHorizon` is null and `isRankVerdict` is true;
    - `heldCalls` of a `sell` with that reason gives `rank: true` and the why `You hold it · Bottom 1% of the model’s ranking of 3,712 US stocks.`
  - **Actions tests.** `cardReason({ action: 'sell', review: false, reasons: ['model rank: bottom 1% of 3,712 US stocks'] }, CHECK)` gives the two sentences; a trailing-stop reason is unchanged.
  - **`Watchlist.test.tsx`.** A row with verdict `avoid` and `rank: null` has no `.chip.rank-avoid`; a Hold row with an avoid flag has one.
  - **e2e, `watchlist-settings.spec.ts`: "a watched stock in the model's bottom 5% is an Avoid, with its rank and the check's numbers".**
    - Seed AAPL as watched; a published run; `seedScreenRanks(run, [{ symbol: 'AAPL', pct: 0.004, avoid: true, scored: 3712 }])`; the rank verdict above, through `seedVerdict`; and `seedAvoidCheck({ stats: { rel_21: -0.036, rel_63: -0.0832, beat_21: 0.35, beat_all_21: 0.45 } })`.
    - The AAPL row's `.chip.avoid` reads `Avoid`.
    - The row contains `Bottom 1% of the model’s ranking of 3,712 US stocks. In testing, stocks flagged this way trailed the average US stock by 3.6% over a month and 8.3% over three months, and 35% of them beat the S&P 500 (all stocks: 45%).`
    - The row has no `.chip.rank-avoid` and no `.chip.low-rank`.
  - **e2e, `portfolio.spec.ts`: "a holding sold for its model rank says so once".**
    - Seed an AAPL lot; a run with a `sell` action whose reasons are `['model rank: bottom 1% of 3,712 US stocks']` (seed it as the file's existing Sell tests do); the AAPL screen rank; and the check.
    - The Sell card contains both sentences and has no `.chip.rank-avoid`.
- [ ] **Step 2: Run them to make sure they fail.** First `npx vitest run lib/verdicts.test.ts components/watchlist`, then `npx playwright test e2e/watchlist-settings.spec.ts e2e/portfolio.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to make sure they pass**, with `npx vitest run` in full and the two e2e files. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add web/lib web/components web/app web/e2e
git commit -m "feat(web): Watchlist Avoid and Portfolio Sell by model rank, with the check's numbers"
```

### Task 11: Ticker page

**Files:**
- Modify: `web/components/ticker/OutlookCard.tsx`, `web/app/(app)/ticker/[symbol]/page.tsx`
- Test: `web/components/ticker/OutlookCard.test.tsx`, `web/e2e/ticker.spec.ts`

**Interfaces:**
- Consumes: Task 9 (`RankFlag`, `AvoidCheck`, `avoidWhy`, `LowRankChip`, `loadRankFlags`, `loadAvoidCheck`).
- Produces:
  - `OutlookCard` takes `rank?: RankFlag` and `check?: AvoidCheck | null`.
  - `PhoneOutlook` takes `rankAvoid?: boolean`.
  - The page passes `check` (loaded only when the flag is an avoid) and `rankAvoid = flag?.avoid === true && verdict?.verdict !== 'buy'`.
- Behaviour, with `rankAvoid = rank?.avoid === true && verdict !== 'buy'`:
  - **With a forecast:**
    - the headline (`data-testid="edge"`) says `Avoid`;
    - under it, `<p className="sub small" data-testid="rank-avoid">` holds `avoidWhy(rank, check ?? null)`;
    - there is no "The verdict is for …" line;
    - the badge shows only when `rank && !rankAvoid`, so a Buy with an avoid flag shows the strong badge.
  - **Without a forecast:** when `rankAvoid`, the same headline and line come before the existing text; when the flag is only low, the Low model rank badge shows there too, which closes today's gap.
  - **`PhoneOutlook`:** `Avoid`, at the selected horizon, with no judged horizon.

- [ ] **Step 1: Write the failing tests** (extend the file's `render` helper with `rank` and `check`)

```ts
const FLAG = { pct: 0.004, scored: 3651, avoid: true }

it('says Avoid by rank for a flagged stock without a verdict, with the rank and the check', () => {
  const out = text(render(forecast(), { rank: FLAG, check: CHECK }))
  expect(out).toContain('Outlook (21 trading days): Avoid.')
  expect(out).toContain('Bottom 1% of the model’s ranking of 3,651 US stocks. In testing,')
  expect(out).not.toContain('The verdict is for')
})
it('keeps a Buy and shows the rank badge beside it', () => {
  const out = text(render(forecast(), { verdict: 'buy', judgedAt: 21, rank: FLAG }))
  expect(out).toContain('Buy')
  expect(out).toContain('Model rank: bottom 1%')
})
it('says Avoid by rank without a forecast too', () => {
  const out = text(render(null, { rank: FLAG, check: CHECK }))
  expect(out).toContain('Avoid')
  expect(out).toContain('Bottom 1% of the model’s ranking of 3,651 US stocks.')
  expect(out).toContain('No forecast yet.')
})
it('shows the Low model rank badge without a forecast', () => {
  expect(text(render(null, { rank: { pct: 0.08, scored: 3651, avoid: false } }))).toContain('Low model rank')
})
```

e2e, `ticker.spec.ts`: **"a flagged stock you don't watch says Avoid on its page, even without a forecast".**
- Seed the stock as the file's other tests do, a published run, its screen rank with `avoid: true`, and the check.
- `getByTestId('edge')` reads `Avoid`, and `getByTestId('rank-avoid')` contains the rank sentence.

- [ ] **Step 2: Run them to make sure they fail.** First `npx vitest run components/ticker`, then `npx playwright test e2e/ticker.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to make sure they pass**, plus `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add web/components/ticker web/app web/e2e/ticker.spec.ts
git commit -m "feat(web): the Ticker page says Avoid for any flagged stock, with or without a forecast"
```

### Task 12: Docs and the whole suite

**Files:**
- Modify: `docs/superpowers/deferred.md` (a new section, "Avoid by model rank (2026-11-29)")

The new section covers:
- **Limits:**
  - survivorship;
  - four test periods, with overlapping 63-session windows;
  - the check's sample days are about ten sessions apart, while live runs twice a day;
  - odds, not a promise (AKAN doubled while in the bottom 1%);
  - TSX and coins are not covered.
- **The owner's rollout steps:** apply `0019` to the hosted database before pushing, then run `train.yml` once by hand; until the first check is stored, nothing is flagged.
- **Parked:** the Ticker page's Avoid for a stock you neither watch nor hold has no grading of its own.

- [ ] **Step 1: Write the section.**
- [ ] **Step 2: Run everything.**
  - Pipeline: `TEST_DATABASE_URL=… .venv/Scripts/python.exe -m pytest -q` and `.venv/Scripts/python.exe -m ruff check src tests`.
  - Web, from PowerShell: `npm run typecheck`, `npm run lint`, `npx vitest run`, and `npx playwright test e2e/watchlist-settings.spec.ts e2e/portfolio.spec.ts e2e/ticker.spec.ts e2e/daytrade.spec.ts`.
  - Expected: all pass, except the known local `pipeline_rw` role failures.
- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/deferred.md
git commit -m "docs: avoid by model rank, limits and rollout"
```
