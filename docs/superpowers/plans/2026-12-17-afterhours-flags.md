# After-hours flags Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A live card, first on Pre & after hours, that flags a cheap US stock the first time it holds 10% over the
4:00 PM close (checked every five minutes from the close to 8:00 PM and from 4:00 to 7:00 AM), marks the thin ones,
and records what each flag did by 9:25 AM counted from the price when the page first showed it.

**Architecture:** A new pipeline package `advisor.flags` (rule, store, alpaca, results, job) reuses the Yahoo spark
scan, the movers' split guard and the overnight module's Alpaca request shape by import. Migration 0035 adds two
tables (one row per night, one per flag). A dispatch-only workflow, started every five minutes by pg_cron, runs one
command that settles, fills the thin mark, then scans. The web reads the two tables into a pure library, shows the
card above the two forecasts, re-reads the page each minute while the window is open, and prices the newest 60 flags
live with the existing Yahoo fetch.

**Tech Stack:** Python 3.12 in `pipeline/` (psycopg 3, httpx, pytest, ruff, run with `uv`); Postgres (Supabase,
pg_cron); GitHub Actions; Next.js 16 / React 19 in `web/` (Vitest, Playwright).

**Spec:** `docs/superpowers/specs/2026-12-17-afterhours-flags-design.md` (approved by the owner 2026-12-17). Read it
in full; it is binding. Where this plan is silent, the spec decides.

**Base:** branch `afterhours-flags` in the main checkout (HEAD 34ecdc5 + this plan). `REPO` is the repo root; the
dispatch prompt gives its absolute path. Never write that path into a repo file.

**Order:** Tasks 1 to 4 are the pipeline, 5 to 7 the web. Task 2 does not depend on Task 1. Task 3 needs Task 1;
Task 4 needs 1 to 3; Task 5 needs Task 2's column names; Task 6 needs 5; Task 7 needs 2 and 6.

## Global Constraints

- **Display only.** Nothing places an order, sizes a position or sends an alert. A flag is a rule match, not a
  recommendation. No predictions, chances, ranks or scores; no "buy", "sell", "should", "will" in copy.
- **The repo is public:** no keys, tokens, machine paths, user names, account or broker names, trades, holdings or
  other personal details in code, tests, fixtures, docs, commits or reports. Made-up test symbols start with `Z`
  (pipeline) or `AH`/`ZH` (e2e); the one real-data fixture used is the existing public
  `pipeline/tests/fixtures/extended/spark-1d-post-2026-12-07.json`.
- **Never** read, print or copy any `.env*` file; never open `web/.local/`; never connect to the production
  database; never push. No test touches the network (Yahoo and Alpaca are faked: `Scan` fakes and
  `httpx.MockTransport` in the pipeline, `e2e/yahoo-stub.mjs` in the web).
- **Files:** LF line endings. Never run prettier or any formatter.
- **Git:** commit on `afterhours-flags` only. Write each message to a file outside the repo and run
  `git commit -F <file>` as its own Bash command (a hook false-positives on any `-n` elsewhere in the same command
  line). Never `--no-verify`. End every message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **TDD per task:** failing test first, see it fail, implement, see it pass, commit.
- **Pipeline commands** (Git Bash, from `REPO/pipeline`, one pytest process at a time):
  `PYTHONUTF8=1 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_test uv run pytest -q <files>`
  (the local Supabase stack's Postgres; start it with `npm run db:start` from PowerShell in `REPO\web` if it is
  down) and `uv run ruff check .` (must pass). `...` before `uv run pytest` in a step stands for that prefix.
- **Per-task pipeline gate:** the task's own test files plus any test file it touched. Never the full suite inside a
  task (each DB test rebuilds the schema: 45+ minutes); Task 7 runs it once. The full suite has 3 known Windows-only
  failures, none in `flags` code: anything else red is a regression. A new `*_owner_read_pipeline_write` test may
  fail locally exactly as `test_premarket_mover_tables_are_owner_read_pipeline_write` does (the local Postgres
  refuses `set role pipeline_rw`); the same outcome as that test is expected, and CI runs both.
- **Web commands** run from PowerShell in `REPO\web`, never Git Bash: `npx vitest run <files>`,
  `npx playwright test <specs>`, `npm run lint`, `npm run typecheck`. `lib/portfolio/trade-list.test.ts` "lists 5,000
  trades in well under a second" can flake under load: re-run it alone before calling it a failure. Read the guide
  in `web/node_modules/next/dist/docs/` before writing Next.js code (`web/AGENTS.md`): for this plan
  `01-app/02-guides/server-actions.md` and `01-app/03-api-reference/04-functions/use-router.md`.
- **Migration** `supabase/migrations/0035_afterhours_flags.sql`: `create table if not exists`, `create index if not
  exists`, `drop policy if exists` before each `create policy` (and `add column if not exists` for any column added
  to a table that exists), owner-readable like the other Pre & after hours tables. Tests apply it through
  `migrate(conn)`; Task 7 applies it to the LOCAL stack only. The owner applies it to production by hand before the
  push, and pastes `supabase/manual/afterhours_flags_dispatch_cron.sql`. Until then the job prints
  `{"skipped": "tables missing: apply migration 0035"}` and exits 0, and the card is left out.
- **The rule's numbers** (spec, "The rule"): base = T's regular close, US$0.20 to US$20 (`PRICE_MIN`, `PRICE_MAX`);
  a bar meets it when its close is at least +10% over the base (`close / base - 1 >= MOVE_MIN - TOLERANCE`,
  `MOVE_MIN` 0.10), at least 2 of the last 3 window bars closed that high, and it is at least the 5th window bar with
  a trade; window bars start from T's close (4:00 PM, 1:00 PM on an early close) to 8:00 PM and from D's 4:00 AM,
  the last one D's 6:55 AM bar; a split dated after T and on or before D, or an unchecked move of +300%
  (`MOVE_CHECK`), keeps a stock off.
- **The other numbers:** thin under US$100,000 traded by the flag; Alpaca asked only for what is at least 16 minutes
  old; settle from 9:50 AM New York on D, through D's 9:25 AM bar; bad-print guard: a high more than twice both its
  close and the previous bar's close counts as its close; `GIVE_UP` 5 sessions; Price now for at most `NOW_MAX` 60
  flags; a night counts toward the check when its first build was at or before 4:35 PM and it is settled; the check
  after 20 nights passes at 20% or more of not-thin flags reaching +20% and more than the thin flags' share; the
  cross-check counts prices more than 2% apart; partial under 80% answered, failed under 20%.
- **Scans are full scans** (the spec's in-band-only remedy is not built). **No backfill, no alerts, no ranking.**
- **Not touched:** the two forecasts' pipeline code, models and tables; the movers package, its tables, workflow
  and cron file; `extended.yml`. The only edits to existing code are Task 1's `scan.traded_bars` extraction, Task
  5's `AH_PAGE_LINE` text, Task 6's page and actions, and Task 7's `e2e/db.ts`.
- **Formats in copy:** prices and percents from `fmtPrice`, `fmtPct`, `fmtUsdShort` (`web/lib/format.ts`), New York
  times from `etClock`, so the spec's "$1.42 +14% vs close" reads "US$1.42 · +14.1% vs close".

## Review Focus

- **A Friday (or pre-holiday) night:** D is the next session, days later. The list carries on at 4:00 AM on D in the
  same night, the bar count runs across both sessions, and Price now asks Yahoo nothing over the weekend (an hourly
  wait, not a minute one). Tests in Tasks 4 and 5.
- **Alpaca has nothing for a flagged stock** (no consolidated trade, or a symbol it does not know): the thin mark
  is US$0 ("thin"), `sip_listed_price` stays null, the settle keeps `high` = the flag price; no crash and no row
  stuck on "checking". Tests in Task 3.
- **Starts out of order or doubled** (a manual dispatch beside pg_cron's, a pending run that ends after a newer
  one): a stock keeps the `listed_at` and `listed_price` first stored, `first_cutoff` never moves later, the newer
  build's counts stand. Test in Task 2.
- **More than 60 flags in a night:** only the newest 60 are priced; an older row shows an empty Price now, not "No
  live price", and the status line says only the first 60 were asked. Tests in Tasks 5 and 6.
- **A page left open:** a flag stored after the last price answer shows an empty Price now until the next answer
  (not "No live price"); at the next night's first build the card moves to the new night without a reload; a flag
  made at 6:55 AM, settled at 9:51 before its dollars were read, still gets its thin mark. Tests in Tasks 4, 5, 7.

---

### Task 1: The rule

**Files:**
- Modify: `pipeline/src/advisor/extended/scan.py` (`traded_reading`, lines 101-143)
- Create: `pipeline/src/advisor/flags/__init__.py`, `pipeline/src/advisor/flags/rule.py`
- Create: `pipeline/tests/flags_data.py`
- Test: `pipeline/tests/unit/test_flags_rule.py`; unchanged and still green: `tests/unit/test_extended_scan.py`,
  `tests/unit/test_movers_rule.py`

**Interfaces:**
- Consumes: `advisor.extended.scan` (`Window`, `post_window`, `traded_reading`, `BAR`, `PRE_START`),
  `advisor.extended.rule` (`MOVE_MIN`, `CONFIRM`, `CONFIRM_OF`), `advisor.spikes.rule` (`PRICE_MIN`, `PRICE_MAX`,
  `TOLERANCE`).
- Produces:
  - `scan.traded_bars(resp: Mapping[str, Any], window: Window) -> dict[datetime, float]`: the close of each window
    bar with a trade, on the grid and complete at the cutoff, keyed by its start (New York time); `{}` when the
    closes are not lined up with their times. `traded_reading` calls it; its results are unchanged.
  - `rule.BARS_MIN = 5`, `rule.LAST_BAR = time(6, 55)`, `rule.PRE_END = time(7, 0)`
  - `@dataclass(frozen=True) class Night: night: date; result_day: date; close: time`, with the property
    `close_at -> datetime` (T's close, New York time)
  - `windows(night: Night, cutoff: datetime) -> tuple[Window, Window]`: T's after hours (`post_window` with
    `night.close`), then D from 4:00 to 7:00 AM
  - `@dataclass(frozen=True) class Seen: base: float; name: str | None; bars: tuple[tuple[datetime, float], ...]`
    (`(start, close)` in time order across both sessions)
  - `seen(resp: Mapping[str, Any], night: Night, cutoff: datetime) -> Seen | None` (None without a base dated T)
  - `in_band(s: Seen) -> bool`
  - `met_index(base: float, closes: Sequence[float]) -> int | None` (0-based index of the first bar that meets the
    rule)
  - `@dataclass(frozen=True) class Flag: base: float; name: str | None; met_at: datetime; met_price: float;
    met_bars: int; listed_price: float; listed_move: float`
  - `flag(s: Seen) -> Flag | None` (None out of the band or without a met bar; `listed_price` is the last bar's
    close, `met_bars` the met bar's 1-based place)
  - `tests/flags_data.py`: `T = date(2026, 12, 7)`, `D = date(2026, 12, 8)`, `NIGHT = Night(T, D, time(16, 0))`,
    `et(day, hh, mm, ss=0) -> datetime`, `answer(base, bars, *, base_day=T, name="Synthetic") -> dict` (one spark
    response; each bar is `(day, hh, mm, close)`; base timed 4:00 PM New York on `base_day`),
    `every5(day, start, end, close) -> list[tuple]`, `flags(db) -> dict[str, dict]` (every `afterhours_flags` row by
    symbol), `nights(db) -> list[dict]` (every `afterhours_flag_nights` row by night). Model it on
    `tests/movers_data.py`.

- [ ] **Step 1: Write the failing tests** in `tests/unit/test_flags_rule.py`

```python
def test_the_rules_numbers():
    assert (rule.BARS_MIN, rule.LAST_BAR, rule.PRE_END) == (5, time(6, 55), time(7, 0))
    assert (MOVE_MIN, CONFIRM, CONFIRM_OF, PRICE_MIN, PRICE_MAX) == (0.10, 2, 3, 0.20, 20.0)


@pytest.mark.parametrize(("closes", "k"), [
    ([1.2, 1.2, 1.2, 1.2], None),               # four traded bars: not yet
    ([1.2, 1.2, 1.2, 1.2, 1.2], 4),             # the 5th traded bar is the first that can meet it
    ([1.0, 1.0, 1.0, 1.0, 1.1], None),          # one bar up: 1 of the last 3
    ([1.0, 1.0, 1.0, 1.1, 1.1], 4),             # exactly +10%, 2 of the last 3
    ([1.0, 1.0, 1.2, 1.2, 1.0], None),          # 2 of the last 3 up, but the bar itself is not
    ([1.0, 1.0, 1.0, 1.0, 1.2, 1.0, 1.2], 6),   # up, down, up
    ([1.2] * 6 + [1.0] * 3, 4),                 # the first bar that meets it, whatever comes after
])
def test_the_first_bar_that_meets_the_rule(closes, k):
    assert met_index(1.0, closes) == k


def test_an_exact_ten_percent_counts_despite_floating_point():
    assert 1.21 / 1.1 - 1 < 0.10 and met_index(1.1, [1.21] * 5) == 4


def test_window_bars_run_from_the_close_to_8_pm_then_from_4_am_to_the_6_55_bar():
    resp = answer(2.0, [(T, 15, 55, 2.5), (T, 16, 0, 2.1), (T, 19, 55, 2.2), (T, 20, 0, 2.6),
                        (D, 3, 55, 2.7), (D, 4, 0, 2.3), (D, 6, 55, 2.4), (D, 7, 0, 2.8)])
    assert seen(resp, NIGHT, et(D, 7, 1)) == Seen(2.0, "Synthetic", (
        (et(T, 16, 0), 2.1), (et(T, 19, 55), 2.2), (et(D, 4, 0), 2.3), (et(D, 6, 55), 2.4)))


def test_a_bar_still_forming_at_the_cutoff_is_not_read():
    resp = answer(2.0, every5(T, (16, 0), (16, 20), 2.5))
    assert len(seen(resp, NIGHT, et(T, 16, 24, 59)).bars) == 4 and len(seen(resp, NIGHT, et(T, 16, 25)).bars) == 5


def test_no_base_unless_yahoos_close_is_dated_the_night():
    assert seen(answer(2.0, every5(T, (16, 0), (16, 20), 2.5), base_day=date(2026, 12, 4)), NIGHT, et(T, 17, 0)) is None


def test_on_an_early_close_the_window_opens_at_1_pm():
    early = Night(date(2026, 11, 27), date(2026, 11, 30), time(13, 0))
    resp = answer(2.0, [(early.night, 12, 55, 2.5), (early.night, 13, 30, 2.6)], base_day=early.night)
    assert seen(resp, early, et(early.night, 16, 6)).bars == ((et(early.night, 13, 30), 2.6),)


def test_a_flag_keeps_its_met_bar_and_takes_its_price_from_the_last_trade_at_the_cutoff():
    bars = [*every5(T, (16, 0), (16, 15), 2.0), (T, 16, 20, 2.3), (T, 16, 25, 2.4), (T, 16, 30, 2.1)]
    on_time = flag(seen(answer(2.0, bars), NIGHT, et(T, 16, 31)))  # the 4:25 bar is the last complete one
    assert on_time == Flag(2.0, "Synthetic", et(T, 16, 30), 2.4, 6, 2.4, pytest.approx(0.2))
    late = flag(seen(answer(2.0, bars), NIGHT, et(T, 16, 36)))     # a missed build: listed a bar later
    assert (late.met_at, late.met_price, late.met_bars) == (et(T, 16, 30), 2.4, 6)
    assert (late.listed_price, late.listed_move) == (2.1, pytest.approx(0.05))


@pytest.mark.parametrize(("base", "listed"), [(0.19, False), (0.20, True), (20.0, True), (20.01, False)])
def test_only_a_close_from_20_cents_to_20_dollars_is_in_the_band(base, listed):
    s = seen(answer(base, every5(T, (16, 0), (16, 20), base * 1.5)), NIGHT, et(T, 16, 26))
    assert in_band(s) is listed and (flag(s) is not None) is listed


def test_the_stored_night_of_dec_7_replays_to_the_flags_the_rule_says(fixtures_dir):
    raw = json.loads((fixtures_dir / "extended" / "spark-1d-post-2026-12-07.json").read_text(encoding="utf-8"))
    answers = {item["symbol"]: item["response"][0] for item in raw["spark"]["result"]}

    def at(hh, mm):
        found = {s: flag(seen(resp, NIGHT, et(T, hh, mm))) for s, resp in answers.items()}
        return {s: (f.met_at, f.met_price, f.met_bars, f.listed_price) for s, f in found.items() if f}

    assert at(16, 34) == {}
    assert at(16, 36) == {"FGL": (et(T, 16, 35), 1.2901, 7, 1.2901)}
    assert at(17, 1) == {"FGL": (et(T, 16, 35), 1.2901, 7, 1.2297), "TWG": (et(T, 16, 40), 2.4802, 8, 2.4806)}
    assert at(20, 1) == {"FGL": (et(T, 16, 35), 1.2901, 7, 1.12), "TWG": (et(T, 16, 40), 2.4802, 8, 2.91),
                         "LICN": (et(T, 18, 10), 1.95, 20, 1.85)}
```

- [ ] **Step 2: Run them to see them fail**

Run: `... uv run pytest -q tests/unit/test_flags_rule.py`
Expected: FAIL at import (`advisor.flags` does not exist)

- [ ] **Step 3: Extract `traded_bars` in `scan.py`**

Move the loop of `traded_reading` (the stamps and closes read, the window, grid and cutoff checks) into
`traded_bars`; `traded_reading` builds its `Reading` and its starts from that dict. No existing test is edited.

- [ ] **Step 4: Write `flags/__init__.py`, `flags/rule.py` and `tests/flags_data.py`**

`__init__.py` is one docstring line, as `advisor/movers/__init__.py`. `seen` takes the base and the name from
`traded_reading(resp, night.night, <the after-hours window>)` and joins `traded_bars` of both windows. `rule.py`'s
module docstring states the rule in the spec's words and ends with the spec's path.

- [ ] **Step 5: Run the tests**

Run: `... uv run pytest -q tests/unit/test_flags_rule.py tests/unit/test_extended_scan.py tests/unit/test_movers_rule.py tests/unit/test_extended_rule.py`
then `uv run ruff check .`
Expected: all pass; ruff clean

- [ ] **Step 6: Commit**

`git add pipeline/src/advisor/extended/scan.py pipeline/src/advisor/flags pipeline/tests/flags_data.py pipeline/tests/unit/test_flags_rule.py`,
then `git commit -F <file>` with `feat(flags): the after-hours flag rule` and the trailer.

---

### Task 2: Migration 0035 and the store

**Files:**
- Create: `supabase/migrations/0035_afterhours_flags.sql`, `pipeline/src/advisor/flags/store.py`
- Test: `pipeline/tests/integration/test_flags_store.py`; Modify: `pipeline/tests/integration/test_schema.py`
  (append two tests after the movers ones, about line 1010)

**Interfaces:**
- Consumes: `advisor.extended.store._checked` (as `advisor/movers/store.py` does).
- Produces (every function takes an open autocommit connection; the caller holds the transaction):
  - `NIGHT_COLUMNS = ("night", "result_day", "close_at", "cutoff", "universe", "answered", "in_band", "flagged",
    "dropped_split", "partial", "alpaca")`
  - `FLAG_COLUMNS = ("night", "symbol", "name", "base", "met_at", "met_price", "met_bars", "listed_at",
    "listed_price", "listed_move")`
  - `SETTLE_FIELDS = ("status", "high", "high_at", "high_change", "end_925", "end_change")`
  - `listed_symbols(conn, night: date) -> set[str]`
  - `store_build(conn, night: Mapping[str, Any], flags: Sequence[Mapping[str, Any]]) -> int`: how many flags were
    new. The night row is inserted (`builds` 1, both cutoffs = `cutoff`) or updated: `builds + 1`, `first_cutoff`
    the earlier, `last_cutoff` the later, and the counts, `partial` and `alpaca` taken only when this `cutoff` is
    not older than the stored `last_cutoff`. Flags go in `on conflict (night, symbol) do nothing`.
  - `nights_to_settle(conn, through: date) -> list[dict]` (`night`, `result_day`, `close_at`; `settled_at` null and
    `result_day <= through`; oldest first)
  - `open_rows(conn, through: date) -> list[dict]` (`id`, `night`, `result_day`, `close_at`, `symbol`, `listed_at`,
    `listed_price`; by night, then `listed_at`)
  - `settle_row(conn, id: int, **fields: Any) -> None` (`SETTLE_FIELDS` only; also sets `settled_at = now()`)
  - `close_night(conn, night: date) -> bool` (marks it settled once none of its flags is open; True when marked now)
  - `dollars_due(conn, listed_by: datetime) -> list[dict]` (`id`, `night`, `result_day`, `close_at`, `symbol`,
    `met_at`, `listed_at`; `dollars_at` null, status `open` or `settled`, `listed_at <= listed_by`; by night)
  - `set_dollars(conn, id: int, dollars: float, sip_listed_price: float | None) -> None` (writes only where
    `dollars_at is null`: once stored it is fixed)

- [ ] **Step 1: Write the failing tests**

In `tests/integration/test_flags_store.py` (helpers `night(**over)` and `stock(symbol, **over)` build the dicts
above for `T`/`D` of `flags_data`, cutoff 4:36 PM unless given):

```python
def test_a_build_stores_the_night_and_each_flag_once(db):
    with db.transaction():
        assert store.store_build(db, night(cutoff=et(T, 16, 36)), [stock("ZAA", listed_price=2.4)]) == 1
    with db.transaction():  # the next build sees ZAA again at another price, and a new stock
        again = [stock("ZAA", listed_at=et(T, 16, 41), listed_price=9.9), stock("ZBB", listed_at=et(T, 16, 41))]
        assert store.store_build(db, night(cutoff=et(T, 16, 41), flagged=2), again) == 1
    [n] = nights(db)
    assert (n["builds"], n["first_cutoff"], n["last_cutoff"], n["flagged"]) == (2, et(T, 16, 36), et(T, 16, 41), 2)
    assert (n["result_day"], n["close_at"], n["settled_at"]) == (D, et(T, 16, 0), None)
    zaa = flags(db)["ZAA"]
    assert (zaa["listed_at"], zaa["listed_price"], zaa["status"]) == (et(T, 16, 36), Decimal("2.4"), "open")
    assert store.listed_symbols(db, T) == {"ZAA", "ZBB"} and store.listed_symbols(db, D) == set()


def test_a_build_that_ends_after_a_newer_one_keeps_the_newer_counts_and_adds_only_new_flags(db):
    with db.transaction():
        store.store_build(db, night(cutoff=et(T, 16, 41), flagged=5), [stock("ZAA", listed_at=et(T, 16, 41))])
    with db.transaction():
        late = [stock("ZAA", listed_at=et(T, 16, 36), listed_price=9.9), stock("ZCC", listed_at=et(T, 16, 36))]
        assert store.store_build(db, night(cutoff=et(T, 16, 36), flagged=1), late) == 1
    [n] = nights(db)
    assert (n["builds"], n["first_cutoff"], n["last_cutoff"], n["flagged"]) == (2, et(T, 16, 36), et(T, 16, 41), 5)
    assert flags(db)["ZAA"]["listed_at"] == et(T, 16, 41)


def test_dollars_are_due_once_the_listing_is_old_enough_and_are_stored_once(db):
    with db.transaction():
        store.store_build(db, night(), [stock("ZAA", listed_at=et(T, 16, 36)), stock("ZBB", listed_at=et(T, 16, 41))])
    assert [r["symbol"] for r in store.dollars_due(db, et(T, 16, 40))] == ["ZAA"]
    with db.transaction():
        zaa = flags(db)["ZAA"]["id"]
        store.settle_row(db, zaa, status="settled", high=3.0, high_at=et(T, 17, 0), high_change=0.25,
                         end_925=2.2, end_change=-0.08)
    assert [r["symbol"] for r in store.dollars_due(db, et(T, 16, 40))] == ["ZAA"]  # settled rows still get it
    with db.transaction():
        store.set_dollars(db, zaa, 85_000.0, 2.41)
        store.set_dollars(db, zaa, 1.0, None)  # fixed once stored
    row = flags(db)["ZAA"]
    assert (row["dollars_by_flag"], row["sip_listed_price"]) == (85_000, Decimal("2.41")) and row["dollars_at"]
    assert store.dollars_due(db, et(T, 16, 40)) == []


def test_a_night_closes_once_none_of_its_flags_is_open_and_an_empty_night_closes_too(db):
    with db.transaction():
        store.store_build(db, night(), [stock("ZAA"), stock("ZBB")])
    assert store.nights_to_settle(db, T) == [] and [r["night"] for r in store.nights_to_settle(db, D)] == [T]
    assert [r["symbol"] for r in store.open_rows(db, D)] == ["ZAA", "ZBB"]
    with db.transaction():
        store.settle_row(db, flags(db)["ZAA"]["id"], status="void")
        assert store.close_night(db, T) is False
        store.settle_row(db, flags(db)["ZBB"]["id"], status="no_price")
        assert store.close_night(db, T) is True
    assert nights(db)[0]["settled_at"] is not None and flags(db)["ZAA"]["settled_at"] is not None
```

In `tests/integration/test_schema.py`, as the movers pair at lines 974-1009:
`test_afterhours_flag_tables_are_owner_read_pipeline_write(owned_db)` (pipeline_rw inserts and updates both tables;
the owner reads one row of each and can change neither; a stranger reads none) and
`test_a_flag_is_one_row_per_stock_per_night_and_goes_with_its_night(db)`: a second `(night, symbol)` raises
`UniqueViolation`; `met_bars = 4`, `listed_at < met_at`, `status = 'late'`, `result_day = night` and
`dollars_by_flag` without `dollars_at` each raise `CheckViolation`; deleting the night deletes its flags; and
`db.execute((MIGRATIONS_DIR / "0035_afterhours_flags.sql").read_text(encoding="utf-8"))` a second time raises
nothing and loses no row (the owner applies it by hand).

- [ ] **Step 2: Run them to see them fail**

Run: `... uv run pytest -q tests/integration/test_flags_store.py tests/integration/test_schema.py -k "flag"`
Expected: FAIL (`advisor.flags.store` missing; the tables do not exist)

- [ ] **Step 3: Write the migration**

```sql
-- After-hours flags: a display-only live list of the cheap US stocks that hold 10% over the 4:00 PM close, flagged
-- the first five-minute bar they do, from the close to 8:00 PM and from 4:00 to 7:00 AM New York time (owner
-- 2026-12-17). One afterhours_flag_nights row per night (a session T and the next session D); one afterhours_flags
-- row per stock per night, written by the build that first lists it and never moved. Results count from
-- listed_price, the price the page first showed, through D's 9:25 AM bar. Nothing here places an order.
-- Spec: docs/superpowers/specs/2026-12-17-afterhours-flags-design.md
-- Units: listed_move, high_change and end_change are fractions (0.32 is +32%); dollars_by_flag is US dollars.
create table if not exists afterhours_flag_nights (
  night date primary key,               -- T: moves are measured from its regular close
  result_day date not null,             -- D: the next session
  close_at timestamptz not null,        -- T's close used (4:00 PM New York; 1:00 PM on an early close)
  builds int not null default 1,        -- scans stored for the night
  first_cutoff timestamptz not null,    -- the first build's cutoff (the 20-night check: by 4:35 PM)
  last_cutoff timestamptz not null,     -- the latest build's cutoff ("last check")
  universe int not null,                -- the latest build: active US stocks asked
  answered int not null,                -- ... answered with a close dated T
  in_band int not null,                 -- ... of those, close US$0.20 to US$20
  flagged int not null,                 -- ... of those, with a met bar by the cutoff
  dropped_split int not null default 0, -- ... of those, kept off for a split or an unchecked +300%
  partial boolean not null default false,  -- the latest build answered for under 80%
  alpaca boolean not null default false,   -- the latest build had Alpaca's keys
  settled_at timestamptz,               -- set once none of the night's flags is open
  created_at timestamptz not null default now(),
  check (result_day > night)
);

create table if not exists afterhours_flags (
  id bigint generated always as identity primary key,
  night date not null references afterhours_flag_nights (night) on delete cascade,
  symbol text not null,
  name text,
  base numeric not null check (base > 0),                 -- T's regular close: shown, never the start of a result
  met_at timestamptz not null,                            -- the end of the met bar
  met_price numeric not null check (met_price > 0),       -- its close
  met_bars int not null check (met_bars >= 5),            -- window bars with a trade up to and including it
  listed_at timestamptz not null,                         -- the cutoff of the build that first listed it
  listed_price numeric not null check (listed_price > 0), -- the last traded close then: results count from this
  listed_move numeric not null,                           -- listed_price over base, minus one
  sip_listed_price numeric check (sip_listed_price > 0),  -- Alpaca's last close complete at listed_at: a cross-check
  dollars_by_flag numeric check (dollars_by_flag >= 0),   -- US$ traded from the close through the met bar (Alpaca)
  dollars_at timestamptz,                                 -- when Alpaca answered; null: not read yet
  status text not null default 'open' check (status in ('open', 'settled', 'void', 'no_price')),
  high numeric,                                           -- the highest five-minute high from the listing to 9:25 AM
  high_at timestamptz,                                    -- the end of its bar; null: no bar after the listing
  high_change numeric,                                    -- high over listed_price, minus one
  end_925 numeric,                                        -- the last close at or before D's 9:25 AM bar
  end_change numeric,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  unique (night, symbol),
  check (listed_at >= met_at),
  check ((dollars_by_flag is null) = (dollars_at is null))
);
create index if not exists afterhours_flags_status on afterhours_flags (status, night);

alter table afterhours_flag_nights enable row level security;
alter table afterhours_flags enable row level security;
drop policy if exists owner_read on afterhours_flag_nights;
drop policy if exists owner_read on afterhours_flags;
drop policy if exists pipeline_write on afterhours_flag_nights;
drop policy if exists pipeline_write on afterhours_flags;
create policy owner_read on afterhours_flag_nights for select to authenticated using ((select public.is_owner()));
create policy owner_read on afterhours_flags for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on afterhours_flag_nights for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on afterhours_flags for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on afterhours_flag_nights, afterhours_flags to pipeline_rw;
```

- [ ] **Step 4: Write `flags/store.py`** to the Interfaces above, in the shape of `advisor/movers/store.py` (SQL
  names only from the column tuples).

- [ ] **Step 5: Run the tests**

Run: `... uv run pytest -q tests/integration/test_flags_store.py tests/integration/test_schema.py` then
`uv run ruff check .`
Expected: pass, the `*_owner_read_pipeline_write` family aside where the local Postgres refuses the role (Global
Constraints); ruff clean

- [ ] **Step 6: Commit**

`git add supabase/migrations/0035_afterhours_flags.sql pipeline/src/advisor/flags/store.py pipeline/tests/integration/test_flags_store.py pipeline/tests/integration/test_schema.py`,
then `git commit -F <file>` with `feat(flags): migration 0035 and the store` and the trailer.

---

### Task 3: Alpaca's bars, the thin mark's dollars and the result maths

**Files:**
- Create: `pipeline/src/advisor/flags/alpaca.py`, `pipeline/src/advisor/flags/results.py`
- Test: `pipeline/tests/unit/test_flags_alpaca.py`, `pipeline/tests/unit/test_flags_results.py`

**Interfaces:**
- Consumes: `advisor.flags.rule.Night`; from `advisor.extended.overnight` by import, not edited: `BARS_URL`,
  `BATCH`, `PAGE_LIMIT`, `MAX_PAGES`, `TIMEOUT_SECONDS`, `_alpaca`, `_error`.
- Produces:
  - `alpaca.LAG = timedelta(minutes=16)`
  - `@dataclass(frozen=True) class SipBar: start: datetime; high: float; close: float; volume: float`
  - `SipFetch = Callable[[Sequence[str], datetime, datetime], Mapping[str, list[SipBar]]]`
  - `sip_bars(client: httpx.Client, key_id: str, secret: str, symbols: Sequence[str], start: datetime,
    end: datetime) -> dict[str, list[SipBar]]`: `boats_bars`' request with `feed=sip` (`timeframe=5Min`,
    `adjustment=raw`, `sort=asc`, `limit=10000`, 100 symbols a request, pages followed, keys in headers only);
    a symbol with no bar is left out; raises on an error answer
  - `from_env() -> SipFetch | None` (`ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`; None without both)
  - `error_line(exc: Exception) -> str` (`overnight._error`: an HTTP error names only its status)
  - `results.SETTLE_FROM = time(9, 50)`, `results.END_BAR = time(9, 25)`, `results.BAD_PRINT_X = 2.0`
  - `settle_through(now_utc: datetime) -> date`: New York's date from 9:50 AM, the day before until then
  - `dollars_by(bars: Sequence[SipBar], night: Night, met_at: datetime) -> float`: the sum of close times volume
    of the bars that start from T's close to before 8:00 PM, or from D's 4:00 AM, and end at or before `met_at`
  - `sip_price_at(bars: Sequence[SipBar], night: Night, listed_at: datetime) -> float | None`: the close of the
    last such bar that ends at or before `listed_at`
  - `result(bars: Sequence[SipBar], night: Night, listed_at: datetime, listed_price: float) -> dict`: the
    `store.SETTLE_FIELDS` of a settled row. The bars counted start at or after the five-minute bar in progress at
    `listed_at` and at or before D's 9:25 AM. `end_925` is the close of the last bar given that starts at or before
    D's 9:25 AM, bars before the listing included; `listed_price` when there is none.

- [ ] **Step 1: Write the failing tests**

`tests/unit/test_flags_results.py` (helper `bar(day, hh, mm, close, volume=1000.0, high=None) -> SipBar`, `high`
defaulting to `close`):

```python
def test_the_numbers():
    assert (alpaca.LAG, results.SETTLE_FROM, results.END_BAR, results.BAD_PRINT_X) == (
        timedelta(minutes=16), time(9, 50), time(9, 25), 2.0)


def test_dollars_sum_close_times_volume_from_the_close_through_the_met_bar():
    bars = [bar(T, 15, 55, 2.0, 9e6), bar(T, 16, 0, 2.0, 10_000), bar(T, 16, 20, 2.5, 20_000),
            bar(T, 16, 25, 3.0, 5_000), bar(T, 16, 30, 3.0, 1e6)]
    assert dollars_by(bars, NIGHT, et(T, 16, 30)) == 85_000.0  # under 100,000: thin


def test_dollars_cross_the_night_and_leave_out_the_hours_between():
    bars = [bar(T, 19, 55, 1.0, 50_000), bar(T, 20, 0, 1.0, 9e6), bar(D, 3, 55, 1.0, 9e6), bar(D, 4, 0, 1.0, 60_000)]
    assert dollars_by(bars, NIGHT, et(D, 4, 5)) == 110_000.0


def test_alpaca_with_nothing_for_a_stock_is_zero_dollars_no_cross_check_and_a_flat_result():
    assert dollars_by([], NIGHT, et(T, 16, 30)) == 0.0 and sip_price_at([], NIGHT, et(T, 16, 31)) is None
    assert result([], NIGHT, et(T, 16, 31), 2.4) == {
        "status": "settled", "high": 2.4, "high_at": None, "high_change": 0.0, "end_925": 2.4, "end_change": 0.0}


def test_the_cross_check_price_is_the_last_bar_complete_at_the_listing():
    bars = [bar(T, 16, 20, 2.4), bar(T, 16, 25, 2.5), bar(T, 16, 30, 2.6)]
    assert sip_price_at(bars, NIGHT, et(T, 16, 31, 20)) == 2.5


def test_the_high_runs_from_the_bar_in_progress_at_the_listing_through_the_9_25_bar():
    bars = [bar(T, 16, 20, 2.4, high=9.0), bar(T, 16, 25, 2.5, high=2.6), bar(T, 19, 55, 2.8, high=3.0),
            bar(D, 9, 25, 2.2, high=2.3), bar(D, 9, 30, 5.0, high=6.0)]
    assert result(bars, NIGHT, et(T, 16, 26, 10), 2.4) == {
        "status": "settled", "high": 3.0, "high_at": et(T, 20, 0), "high_change": pytest.approx(0.25),
        "end_925": 2.2, "end_change": pytest.approx(2.2 / 2.4 - 1)}


def test_a_high_over_twice_its_close_and_the_close_before_counts_as_its_close():
    bars = [bar(T, 16, 20, 2.0), bar(T, 16, 25, 2.1, high=4.3),  # over 2 x 2.1 and 2 x 2.0: a bad print
            bar(T, 16, 30, 2.0, high=4.1)]                        # over 2 x 2.0 but not 2 x 2.1: kept
    got = result(bars, NIGHT, et(T, 16, 26), 2.0)
    assert (got["high"], got["high_at"]) == (4.1, et(T, 16, 35))
    alone = result([bar(T, 16, 25, 2.1, high=4.3)], NIGHT, et(T, 16, 26), 2.0)  # no bar before it
    assert alone["high"] == 2.1


def test_no_bar_after_the_listing_keeps_the_flag_price_and_the_last_close():
    got = result([bar(T, 16, 20, 2.38)], NIGHT, et(T, 16, 26), 2.4)
    assert (got["high"], got["high_at"], got["high_change"]) == (2.4, None, 0.0)
    assert (got["end_925"], got["end_change"]) == (2.38, pytest.approx(2.38 / 2.4 - 1))


@pytest.mark.parametrize(("now", "through"), [
    (et(D, 9, 49, 59), T), (et(D, 9, 50), D), (et(D, 23, 0), D), (et(date(2026, 7, 7), 9, 50), date(2026, 7, 7))])
def test_the_settle_is_due_from_9_50_new_york(now, through):
    assert settle_through(now.astimezone(UTC)) == through
```

`tests/unit/test_flags_alpaca.py`, as `tests/unit/test_forecast_overnight.py` tests `boats_bars` (an
`httpx.MockTransport`): `test_sip_bars_asks_alpacas_raw_consolidated_bars_with_the_keys_in_headers_and_follows_the_pages`
(the first request's params are exactly `symbols=BRK.B,ZAA`, `timeframe=5Min`, `feed=sip`, `adjustment=raw`,
`sort=asc`, `limit=10000` and the UTC `start`/`end`; the keys are in `APCA-API-KEY-ID`/`APCA-API-SECRET-KEY` and
not in the URL; the second request carries `page_token`; a bar `{"t", "h": 2.6, "c": 2.5, "v": 1200}` comes back as
`SipBar(start, 2.6, 2.5, 1200.0)` under the symbol as asked, `BRK-B`);
`test_sip_bars_asks_in_batches_of_100`; `test_an_error_answer_raises_and_its_line_names_only_the_status` (a 403:
`pytest.raises(httpx.HTTPStatusError)`, `error_line(exc) == "HTTP 403"`, and neither key is in it);
`test_from_env_needs_both_keys(monkeypatch)`.

- [ ] **Step 2: Run them to see them fail**

Run: `... uv run pytest -q tests/unit/test_flags_results.py tests/unit/test_flags_alpaca.py`
Expected: FAIL at import

- [ ] **Step 3: Write `flags/alpaca.py` and `flags/results.py`** to the Interfaces above. The bad-print guard, for
  a bar with the previous bar given (any bar, before the listing included):

```python
def _high(bar: SipBar, prev_close: float | None) -> float:
    over_own = bar.high > BAD_PRINT_X * bar.close
    over_prev = prev_close is None or bar.high > BAD_PRINT_X * prev_close
    return bar.close if over_own and over_prev else bar.high
```

  On equal highs `high_at` is the earliest bar's end.

- [ ] **Step 4: Run the tests**

Run: `... uv run pytest -q tests/unit/test_flags_results.py tests/unit/test_flags_alpaca.py tests/unit/test_forecast_overnight.py`
then `uv run ruff check .`
Expected: pass; ruff clean

- [ ] **Step 5: Commit**

`git add pipeline/src/advisor/flags/alpaca.py pipeline/src/advisor/flags/results.py pipeline/tests/unit/test_flags_alpaca.py pipeline/tests/unit/test_flags_results.py`,
then `git commit -F <file>` with `feat(flags): Alpaca's consolidated bars, the thin mark's dollars and the result`
and the trailer.

---

### Task 4: The job, its workflow and the pg_cron file

**Files:**
- Create: `pipeline/src/advisor/flags/job.py`, `.github/workflows/afterhours-flags.yml`,
  `supabase/manual/afterhours_flags_dispatch_cron.sql`
- Test: `pipeline/tests/unit/test_flags_job.py`, `pipeline/tests/integration/test_flags_job_db.py`,
  `pipeline/tests/unit/test_flags_workflow.py`

**Interfaces:**
- Consumes: Tasks 1 to 3 (`rule.Night`, `seen`, `in_band`, `flag`, `Flag`; `store.*`; `alpaca.LAG`, `SipBar`,
  `SipFetch`, `from_env`, `error_line`; `results.*`); from the existing code: `advisor.extended.job` (`Scanner`,
  `Clock`, `ERROR_CHARS`), `advisor.extended.rule` (`FAILED_BELOW`, `PARTIAL_BELOW`, `MOVE_CHECK`, `TOLERANCE`,
  `split_between`), `advisor.extended.scan` (`Scan`, `yahoo_scan`), `advisor.run.runner_splits`,
  `advisor.runners.live.Splits`, `advisor.spikes.live.GIVE_UP`, `advisor.spikes.rule.SplitEvents`,
  `advisor.schedule` (`market_close_et`, `previous_sessions`, `sessions_after`), `repo.daytrade_listings`,
  `advisor.daytrade.bars` (`OPEN`, `YahooClient`), `advisor.training.prices.training_download`.
- Produces:
  - `OPEN_AFTER = timedelta(minutes=5)`, `EVENING_END = time(20, 5)`, `MORNING_FROM = time(4, 0)`,
    `MORNING_END = time(7, 5)`, `MISSING = "tables missing: apply migration 0035"`
  - `@dataclass(frozen=True) class Due: night: Night; cutoff: datetime` with `label` (`"2026-12-07 16:36"`: the
    night and the cutoff's New York time)
  - `due_build(now_utc: datetime) -> Due | None`: on a session day T from its close plus 5 minutes to before
    8:05 PM, the night T (D the next session); on a session day D from 4:00 to before 7:05 AM, the night of the
    session before; else None. `cutoff` is `now_utc`.
  - `list_rows(due: Due, found: Mapping[str, Flag], names: Mapping[str, str | None], listed: Collection[str],
    events: Mapping[str, SplitEvents] | None) -> tuple[int, list[dict]]`: how many new stocks were dropped, and the
    `store.FLAG_COLUMNS` rows of the rest (`listed_at` = `due.cutoff`; name Yahoo's, else the universe's). A stock
    in `listed` is neither. Dropped: `split_between(events[symbol], T, D)`; or, with no answer for it (`events`
    None or the symbol left out), `max(met_price, listed_price) / base - 1 >= MOVE_CHECK - TOLERANCE`.
  - `row_result(row: Mapping[str, Any], bars: Sequence[SipBar] | None, events: SplitEvents | None,
    gave_up: bool) -> dict`: `{"status": "void"}` on a split after T and on or before D; with `bars` None (no keys
    or a failed request) or `events` None, `{"status": "no_price"}` once `gave_up`, else `{}` (it waits); otherwise
    `results.result(...)`
  - `settle(conn, now_utc, fetch: SipFetch | None, splits: Splits) -> dict`,
    `fill_dollars(conn, now_utc, fetch: SipFetch | None) -> dict`,
    `build(conn, due: Due, universe: Sequence[Listing], scanner: Scanner, splits: Splits, alpaca: bool) -> dict`
  - `run_job(conn, now_utc, *, scanner: Scanner | None = None, fetch: SipFetch | None = None,
    splits: Splits | None = None, now: Clock | None = None, clock: Callable[[], float] = time.monotonic) -> dict`
  - `main() -> int`, run as `python -m advisor.flags.job`

**What each run does, in this order** (the spec's "The job and its schedule"):

1. `settle`: `through = settle_through(now_utc)`; the first statement is `store.nights_to_settle`, so missing
   tables raise `UndefinedTable` before any fetch. For each night due, one `fetch(symbols, close_at, D 9:30 AM)`
   for its open rows; one `splits(symbols)` for all of them. `gave_up` is
   `sessions_after(Market.US, result_day, GIVE_UP) <= through`. Writes and `close_night` in one transaction.
   Summary: `settled`, `void`, `no_price`, `open`, `nights_settled`; `settle_skipped: "no Alpaca keys"` when rows
   are due and `fetch` is None; `settle_error` (`error_line`) for a night's failed request (its rows wait);
   `settle_split_error` and `settle_unchecked` as the movers' settle.
2. `fill_dollars`: `store.dollars_due(conn, now_utc - LAG)`; nothing due returns `{}`; without keys
   `{"dollars_skipped": "no Alpaca keys"}`; else per night one
   `fetch(symbols, close_at, min(now_utc - LAG, D 9:30 AM))`, then `dollars_by` and `sip_price_at` per row, written
   in one transaction: `dollars_filled`, and `dollars_error` for a night whose request failed (its rows wait).
3. `due = due_build(wall())` (the clock is read after steps 1 and 2); None gives `built: None, skipped: "nothing
   due"`. Else `build`: no US stocks fails (`"no active US stocks in symbols"`); scan; read each answer with
   `seen` (one that raises is logged and left out, as `advisor.movers.job._read`); `answered` is the stocks with a
   base; under `FAILED_BELOW` answered fails (`f"Yahoo answered for only {answered} of {n} stocks"`) and writes
   nothing; `partial` under `PARTIAL_BELOW`; the new stocks are the flagged ones not in `store.listed_symbols`;
   `splits(new)` only when there are any (an error drops nothing but the unchecked +300% ones, named
   `split_error`; `split_unchecked` counts the symbols it left out); `store.store_build` in one transaction.
   Summary: `built` (the label), `universe`, `answered`, `partial`, `in_band`, `flagged`, `dropped_split`, `listed`
   (new rows stored), `failed_requests` and `scan_stopped` as the movers' build.

`run_job` adds `seconds`. `main` calls `run_job(conn, datetime.now(UTC), fetch=alpaca.from_env())`, prints one JSON
line, returns 1 when the summary has `failed`, and prints `{"skipped": MISSING}` with exit 0 on `UndefinedTable`.

- [ ] **Step 1: Write the failing unit tests** in `tests/unit/test_flags_job.py`

```python
def test_the_windows_edges_and_the_missing_tables_message():
    assert (job.OPEN_AFTER, job.EVENING_END, job.MORNING_FROM, job.MORNING_END) == (
        timedelta(minutes=5), time(20, 5), time(4, 0), time(7, 5))
    assert job.MISSING == "tables missing: apply migration 0035" and GIVE_UP == 5


@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # Tuesdays: New York on EST, then on EDT
@pytest.mark.parametrize(("hh", "mm", "night"), [
    (3, 59, None), (4, 0, "before"), (7, 4, "before"), (7, 5, None), (9, 51, None),
    (16, 4, None), (16, 5, "today"), (20, 4, "today"), (20, 5, None)])
def test_the_window_open_at_each_edge_in_both_dst_offsets(day, hh, mm, night):
    now = et(day, hh, mm).astimezone(UTC)
    got = due_build(now)
    before = previous_sessions(day - timedelta(days=1), 1)[0]
    want = {None: None, "before": Night(before, day, time(16, 0)),
            "today": Night(day, sessions_after(Market.US, day, 1), time(16, 0))}[night]
    assert (got and got.night) == want and (got is None or got.cutoff == now)


@pytest.mark.parametrize(("now", "night"), [
    (et(date(2026, 12, 4), 18, 0), Night(date(2026, 12, 4), date(2026, 12, 7), time(16, 0))),  # Friday evening
    (et(date(2026, 12, 5), 5, 0), None), (et(date(2026, 12, 5), 18, 0), None),                 # Saturday
    (et(date(2026, 12, 7), 4, 1), Night(date(2026, 12, 4), date(2026, 12, 7), time(16, 0))),   # Monday morning
    (et(date(2026, 11, 26), 5, 0), None), (et(date(2026, 11, 26), 17, 0), None),               # Thanksgiving
    (et(date(2026, 11, 27), 13, 4), None),                                                     # a 1:00 PM close
    (et(date(2026, 11, 27), 13, 5), Night(date(2026, 11, 27), date(2026, 11, 30), time(13, 0))),
    (et(date(2026, 11, 30), 6, 0), Night(date(2026, 11, 27), date(2026, 11, 30), time(13, 0))),
])
def test_the_night_over_a_weekend_a_holiday_and_an_early_close(now, night):
    got = due_build(now.astimezone(UTC))
    assert (got and got.night) == night


def test_a_split_drops_a_new_stock_and_one_already_listed_is_left_alone():
    due = Due(NIGHT, et(T, 16, 36))
    found = {s: fl(2.0, 2.4) for s in ("ZAA", "ZBB", "ZCC", "ZDD")}
    events = {"ZAA": [(D, 0.1)], "ZBB": [(T, 0.1)], "ZCC": [], "ZDD": [(D, 0.1)]}  # dated T: before the night
    dropped, rows = list_rows(due, found, {"ZBB": "Zbb Inc."}, {"ZDD"}, events)
    assert dropped == 1 and [r["symbol"] for r in rows] == ["ZBB", "ZCC"]
    assert rows[0] == {"night": T, "symbol": "ZBB", "name": "Zbb Inc.", "base": 2.0, "met_at": et(T, 16, 30),
                       "met_price": 2.4, "met_bars": 6, "listed_at": et(T, 16, 36), "listed_price": 2.4,
                       "listed_move": pytest.approx(0.2)}


def test_without_a_split_answer_only_a_move_of_300_percent_or_more_is_dropped():
    due = Due(NIGHT, et(T, 16, 36))
    found = {"ZBIG": fl(1.0, 3.9), "ZEDGE": fl(1.0, 4.0), "ZMET": fl(1.0, 2.0, met_price=4.5)}
    assert [r["symbol"] for r in list_rows(due, found, {}, set(), None)[1]] == ["ZBIG"]
    assert [r["symbol"] for r in list_rows(due, found, {}, set(), {"ZEDGE": []})[1]] == ["ZBIG", "ZEDGE"]


@pytest.mark.parametrize(("bars", "events", "gave_up", "status"), [
    ([], [], False, "settled"), ([], [(D, 0.1)], False, "void"), (None, [(D, 0.1)], False, "void"),
    ([], [(T, 0.1)], False, "settled"), (None, [], False, None), ([], None, False, None),
    (None, [], True, "no_price"), ([], None, True, "no_price")])
def test_a_rows_result_waits_voids_gives_up_or_settles(bars, events, gave_up, status):
    row = {"night": T, "result_day": D, "close_at": et(T, 16, 0), "listed_at": et(T, 16, 36), "listed_price": 2.4}
    assert row_result(row, bars, events, gave_up).get("status") == status
```

`fl(base, listed_price, *, met_price=None) -> Flag` builds a flag met at 4:30 PM on its 6th bar, named None
(`met_price` defaults to `listed_price`). Also, as `tests/unit/test_movers_job.py` lines 218-245:
`test_main_prints_one_json_line_and_fails_only_on_a_failed_summary`,
`test_main_skips_with_exit_0_while_the_tables_are_missing` (the line is exactly `{"skipped": "tables missing: apply
migration 0035"}`) and `test_main_lets_any_other_error_fail_the_job`.

- [ ] **Step 2: Write the failing database tests** in `tests/integration/test_flags_job_db.py`

`Calls` is `tests/integration/test_movers_job_db.py`'s, with `sip(symbols, start, end)` in place of `fetch_bars`
(it records `(list(symbols), start, end)`, raises `sip_error` when set, else returns `sip_bars` for those symbols);
`run(db, now, calls, *, keys=True)` calls `job.run_job(db, now.astimezone(UTC), scanner=calls.scanner,
fetch=calls.sip if keys else None, splits=calls.split_fetch, now=calls.wall, clock=lambda: 50.0)`. `STORED` is the
fixture's ten answers (Task 1's replay test reads them), seeded as the universe.

```python
def test_an_evening_of_builds_lists_each_flag_once_at_the_build_that_first_sees_it(db):
    universe(db, STORED)
    calls = Calls(STORED)
    first = run(db, et(T, 16, 36), calls)
    assert {k: first[k] for k in ("built", "universe", "answered", "in_band", "flagged", "dropped_split", "listed")} == {
        "built": "2026-12-07 16:36", "universe": 10, "answered": 10, "in_band": 9, "flagged": 1,
        "dropped_split": 0, "listed": 1}
    assert run(db, et(T, 16, 41), calls)["listed"] == 1 and calls.splits[-1] == ["TWG"]  # asked for the new one only
    assert run(db, et(T, 20, 1), calls)["listed"] == 1
    assert run(db, et(T, 20, 6), calls)["skipped"] == "nothing due"
    got = flags(db)
    assert {s: (r["met_at"], r["listed_at"], r["listed_price"]) for s, r in got.items()} == {
        "FGL": (et(T, 16, 35), et(T, 16, 36), Decimal("1.2901")),
        "TWG": (et(T, 16, 40), et(T, 16, 41), Decimal("2.4802")),
        "LICN": (et(T, 18, 10), et(T, 20, 1), Decimal("1.85"))}  # no build between: a later time and price
    [n] = nights(db)
    assert (n["builds"], n["first_cutoff"], n["last_cutoff"], n["flagged"], n["alpaca"]) == (
        3, et(T, 16, 36), et(T, 20, 1), 3, True)


def test_a_missed_build_lists_the_stock_at_the_later_builds_time_and_price(db):
    universe(db, STORED)
    run(db, et(T, 17, 1), Calls(STORED))
    fgl = flags(db)["FGL"]
    assert (fgl["met_at"], fgl["met_price"]) == (et(T, 16, 35), Decimal("1.2901"))
    assert (fgl["listed_at"], fgl["listed_price"]) == (et(T, 17, 1), Decimal("1.2297"))


def test_a_split_dated_the_result_day_keeps_a_stock_off_and_one_found_at_the_settle_voids_it(db):
    universe(db, STORED)
    calls = Calls(STORED, events={"FGL": [(D, 0.1)]})
    assert run(db, et(T, 17, 1), calls)["dropped_split"] == 1
    assert set(flags(db)) == {"TWG"} and nights(db)[0]["dropped_split"] == 1
    calls.events = {"TWG": [(D, 0.1)]}
    got = run(db, et(D, 9, 51), calls)
    assert (got["void"], got["settled"], got["nights_settled"]) == (1, 0, 1) and flags(db)["TWG"]["status"] == "void"


def test_on_a_1_pm_close_a_1_30_met_bar_is_listed_by_the_4_06_build_at_that_builds_price(db):
    t, d = date(2026, 11, 27), date(2026, 11, 30)
    answers = {"ZEC": answer(2.0, [*every5(t, (13, 10), (13, 30), 2.5), (t, 16, 0, 2.3)], base_day=t)}
    universe(db, answers)
    run(db, et(t, 16, 6), Calls(answers))
    zec = flags(db)["ZEC"]
    assert (zec["met_at"], zec["met_price"], zec["met_bars"]) == (et(t, 13, 35), Decimal("2.5"), 5)
    assert (zec["listed_at"], zec["listed_price"]) == (et(t, 16, 6), Decimal("2.3"))
    assert (nights(db)[0]["close_at"], nights(db)[0]["result_day"]) == (et(t, 13, 0), d)


def test_a_friday_night_carries_on_at_4_am_on_monday(db):
    fri, mon = date(2026, 12, 4), date(2026, 12, 7)
    answers = {"ZWK": answer(2.0, [*every5(fri, (19, 40), (19, 55), 2.5), (mon, 4, 0, 2.6)], base_day=fri)}
    universe(db, answers)
    assert run(db, et(fri, 20, 1), Calls(answers))["listed"] == 0  # four traded bars so far
    assert run(db, et(mon, 4, 6), Calls(answers))["built"] == "2026-12-04 04:06"
    zwk = flags(db)["ZWK"]
    assert (zwk["night"], zwk["met_at"], zwk["met_bars"], zwk["listed_price"]) == (fri, et(mon, 4, 5), 5, Decimal("2.6"))


def test_the_thin_mark_waits_16_minutes_then_is_read_once(db):
    universe(db, STORED)
    calls = Calls(STORED)
    calls.sip_bars = {"FGL": [sip(T, 16, 0, 0.9, 10_000), sip(T, 16, 30, 1.29, 50_000), sip(T, 16, 35, 9.0, 9e6)]}
    run(db, et(T, 16, 36), calls)
    assert "dollars_filled" not in run(db, et(T, 16, 51), calls) and calls.sips == []
    assert run(db, et(T, 16, 56), calls)["dollars_filled"] == 1
    assert calls.sips == [(["FGL"], et(T, 16, 0), et(T, 16, 40))]
    fgl = flags(db)["FGL"]
    assert (float(fgl["dollars_by_flag"]), fgl["sip_listed_price"]) == (pytest.approx(73_500.0), Decimal("1.29"))
    run(db, et(T, 17, 1), calls)
    assert all("FGL" not in asked for asked, *_ in calls.sips[1:])


def test_without_alpacas_keys_flags_are_still_listed_and_the_summary_says_so(db):
    universe(db, STORED)
    calls = Calls(STORED)
    run(db, et(T, 16, 36), calls, keys=False)
    got = run(db, et(T, 17, 1), calls, keys=False)
    assert got["dollars_skipped"] == "no Alpaca keys" and nights(db)[0]["alpaca"] is False
    got = run(db, et(D, 9, 51), calls, keys=False)
    assert (got["settle_skipped"], got["open"], got["settled"]) == ("no Alpaca keys", 2, 0) and calls.sips == []


def test_the_9_51_run_settles_the_night_and_a_row_settled_first_still_gets_its_dollars(db):
    universe(db, STORED)
    calls = Calls(STORED)
    calls.sip_bars = {"FGL": [sip(T, 16, 30, 1.29, 50_000), sip(T, 16, 35, 1.2, 100, high=1.5),
                              sip(D, 9, 25, 1.0, 100), sip(D, 9, 30, 4.0, 100, high=5.0)]}
    run(db, et(T, 16, 36), calls)
    assert run(db, et(D, 9, 49), calls)["settled"] == 0
    got = run(db, et(D, 9, 51), calls)
    assert (got["settled"], got["nights_settled"], got["dollars_filled"]) == (1, 1, 1)
    assert calls.sips[0] == (["FGL"], et(T, 16, 0), et(D, 9, 30))
    fgl = flags(db)["FGL"]
    assert (fgl["status"], fgl["high"], fgl["high_at"], fgl["end_925"]) == (
        "settled", Decimal("1.5"), et(T, 16, 40), Decimal("1.0"))
    assert float(fgl["high_change"]) == pytest.approx(1.5 / 1.2901 - 1) and fgl["dollars_at"] is not None
    assert nights(db)[0]["settled_at"] is not None


def test_a_failed_alpaca_request_leaves_the_rows_open_until_5_sessions_after_the_result_day(db):
    universe(db, STORED)
    calls = Calls(STORED)
    run(db, et(T, 16, 36), calls)
    calls.sip_error = httpx.HTTPStatusError("x", request=httpx.Request("GET", "https://example.test"),
                                            response=httpx.Response(403))
    got = run(db, et(D, 9, 51), calls)
    assert (got["open"], got["settle_error"]) == (1, "HTTP 403") and flags(db)["FGL"]["status"] == "open"
    assert run(db, et(date(2026, 12, 14), 9, 51), calls)["no_price"] == 0  # the 4th session after Dec 8
    got = run(db, et(date(2026, 12, 15), 9, 51), calls)                    # the 5th
    assert (got["no_price"], got["nights_settled"]) == (1, 1)


def test_too_few_answers_write_nothing_and_fail_and_one_bad_answer_does_not_stop_the_rest(db):
    universe(db, STORED)
    got = run(db, et(T, 17, 1), Calls({"FGL": STORED["FGL"]}))
    assert got["failed"] == "Yahoo answered for only 1 of 10 stocks" and nights(db) == []
    got = run(db, et(T, 17, 1), Calls({**STORED, "AAPL": {"meta": "not a mapping"}}))
    assert (got["answered"], got["listed"]) == (9, 2)


def test_without_the_tables_the_job_raises_undefined_table_before_any_fetch(db):
    universe(db, STORED)
    db.execute("drop table afterhours_flags, afterhours_flag_nights")
    calls = Calls(STORED)
    with pytest.raises(psycopg.errors.UndefinedTable):
        run(db, et(T, 17, 1), calls)
    assert calls.scans == [] and calls.sips == []
```

`sip(day, hh, mm, close, volume, high=None) -> SipBar`. In the thin-mark test the 4:35 bar starts after the met bar
ends, so the dollars are `0.9 * 10_000 + 1.29 * 50_000` = 73,500 and the cross-check price is the 4:30 bar's 1.29.

- [ ] **Step 3: Write the failing workflow and cron tests** in `tests/unit/test_flags_workflow.py`, as
  `tests/unit/test_movers_workflow.py`:

```python
MINUTES = "1,6,11,16,21,26,31,36,41,46,51,56"
CALL = "'select public.dispatch_afterhours_flags_workflow()'"


def test_it_starts_only_by_dispatch_with_its_own_queue_and_three_secrets():
    assert "workflow_dispatch:" in WORKFLOW
    assert "schedule:" not in WORKFLOW and "cron:" not in WORKFLOW and "workflow_run" not in WORKFLOW
    assert "group: afterhours-flags" in WORKFLOW and "cancel-in-progress: false" in WORKFLOW
    for name in ("DATABASE_URL", "ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY"):
        assert f"{name}: ${{{{ secrets.{name} }}}}" in WORKFLOW
    assert WORKFLOW.count("secrets.") == 3
    assert "run: uv run python -m advisor.flags.job" in WORKFLOW and "timeout-minutes: 15" in WORKFLOW
    assert "uv sync --locked --no-dev" in WORKFLOW and "enable-cache: false" in WORKFLOW and "contents: read" in WORKFLOW
    assert "advisor.flags" not in EXTENDED and "advisor.flags" not in MOVERS


def test_the_sql_schedules_the_five_minute_starts_and_the_settle_in_both_offsets():
    assert f"cron.schedule('afterhours-flags-dispatch-evening', '{MINUTES} 20-23 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('afterhours-flags-dispatch-evening-late', '{MINUTES} 0,1 * * 2-6', {CALL})" in SQL
    assert f"cron.schedule('afterhours-flags-dispatch-morning', '{MINUTES} 8-12 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('afterhours-flags-dispatch-settle', '51 13,14,15 * * 1-5', {CALL})" in SQL
    assert SQL.count("cron.schedule(") == 4


@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # EST, EDT
def test_the_starts_build_every_five_minutes_of_both_windows_and_nothing_else(day):
    after = day + timedelta(days=1)
    starts = [datetime(d.year, d.month, d.day, h, m, tzinfo=UTC)
              for d, hours in ((day, (8, 9, 10, 11, 12, 20, 21, 22, 23)), (after, (0, 1)))
              for h in hours for m in map(int, MINUTES.split(","))]
    built = [s.astimezone(ET).strftime("%H:%M") for s in starts if due_build(s)]
    every5 = lambda a, b: [f"{m // 60:02d}:{m % 60:02d}" for m in range(a, b + 1, 5)]  # noqa: E731
    assert built == every5(4 * 60 + 1, 7 * 60 + 1) + every5(16 * 60 + 6, 20 * 60 + 1)  # 37 + 48 = 85 builds
    assert len(starts) == 132


@pytest.mark.parametrize(("day", "hours"), [(date(2026, 12, 8), [14, 15]), (date(2026, 7, 7), [13, 14, 15])])
def test_the_settle_starts_are_9_51_am_new_york_and_an_hour_later(day, hours):
    assert [h for h in (13, 14, 15)
            if settle_through(datetime(day.year, day.month, day.day, h, 51, tzinfo=UTC)) == day] == hours
```

  Also `test_the_sql_dispatches_afterhours_flags_yml_on_main_and_is_locked_down` and
  `test_the_sql_names_its_migration_and_says_how_to_check_and_remove_it` (0035 before `create extension`; an
  `unschedule` line for each of the four names), as the movers file's two tests.

- [ ] **Step 4: Run them to see them fail**

Run: `... uv run pytest -q tests/unit/test_flags_job.py tests/unit/test_flags_workflow.py tests/integration/test_flags_job_db.py`
Expected: FAIL at import; the workflow tests fail on the missing files

- [ ] **Step 5: Write `flags/job.py`** to the Interfaces and the run order above, in the shape of
  `advisor/movers/job.py` (module docstring: what a run does, the exit codes, "display only", the spec's path).

- [ ] **Step 6: Write `.github/workflows/afterhours-flags.yml`**

`movers.yml`'s shape: `name: afterhours-flags`; `on: workflow_dispatch` only; `permissions: contents: read`;
`concurrency: group: afterhours-flags, cancel-in-progress: false`; one job, `timeout-minutes: 15`,
`working-directory: pipeline`, the same checkout, pinned `setup-uv` and `uv sync --locked --no-dev` steps; one run
step, `uv run python -m advisor.flags.job`, with the three secrets as env. The header comment says what a run does,
that only the pg_cron file starts it, that the job judges every start on New York time, and that a pending start
can replace an older one (correctness rests on the job).

- [ ] **Step 7: Write `supabase/manual/afterhours_flags_dispatch_cron.sql`**

`movers_dispatch_cron.sql`'s shape: the header (run by hand in the SQL editor, not a migration; why pg_cron; apply
`0035_afterhours_flags.sql` first, until then the job exits 0 with "skipped"; the same Vault token as
`run_dispatch_cron.sql`), the two `create extension if not exists` lines, the function
`public.dispatch_afterhours_flags_workflow()` posting to
`.../actions/workflows/afterhours-flags.yml/dispatches` with `{"ref": "main"}`, the `revoke`, then:

```sql
-- Why these lines (pg_cron runs in UTC; the job judges every start on New York time and builds only from 5 minutes
-- after the close to 8:05 PM and from 4:00 to 7:05 AM on a trading day). A start is at minute 1, 6, 11, ... so each
-- five-minute bar is read a minute after it ends.
-- Evening, 4:05 to 8:05 PM New York: 20:05 to 00:05 UTC on EDT and 21:05 to 01:05 UTC on EST, so hours 20 to 23,
--   then 0 and 1 of the next UTC day (Tuesday to Saturday for Monday to Friday evenings). On EST hour 20 is
--   3:00 PM (nothing due, except after a 1:00 PM close, when the list starts an hour early); on EDT hour 1 is
--   9:00 PM (nothing due). The starts after 8:01 PM still fill the thin mark of the evening's last flags.
-- Morning, 4:00 to 7:05 AM New York: 08:00 to 11:05 UTC on EDT and 09:00 to 12:05 UTC on EST, so hours 8 to 12.
--   On EST hour 8 is 3:00 AM (nothing due); on EDT hour 12 is 8:00 AM (nothing due). The starts after 7:01 AM
--   still fill the thin mark of the morning's last flags.
-- Settle, 9:51 AM New York (the job settles from 9:50) and a retry at 10:51: 13:51 and 14:51 UTC on EDT, 14:51 and
--   15:51 UTC on EST. On EST 13:51 is 8:51 AM (nothing to settle yet); on EDT 15:51 is 11:51 AM, a second retry.
-- 135 starts a day: 85 build, the rest only settle and fill, or do nothing.
select cron.schedule('afterhours-flags-dispatch-evening', '1,6,11,16,21,26,31,36,41,46,51,56 20-23 * * 1-5', 'select public.dispatch_afterhours_flags_workflow()');
select cron.schedule('afterhours-flags-dispatch-evening-late', '1,6,11,16,21,26,31,36,41,46,51,56 0,1 * * 2-6', 'select public.dispatch_afterhours_flags_workflow()');
select cron.schedule('afterhours-flags-dispatch-morning', '1,6,11,16,21,26,31,36,41,46,51,56 8-12 * * 1-5', 'select public.dispatch_afterhours_flags_workflow()');
select cron.schedule('afterhours-flags-dispatch-settle', '51 13,14,15 * * 1-5', 'select public.dispatch_afterhours_flags_workflow()');
```

  and the movers file's closing check (`net._http_response`, `cron.job_run_details`) and remove lines for the four
  names.

- [ ] **Step 8: Run the tests**

Run: `... uv run pytest -q tests/unit/test_flags_job.py tests/unit/test_flags_workflow.py tests/integration/test_flags_job_db.py tests/unit/test_movers_workflow.py`
then `uv run ruff check .`
Expected: pass; ruff clean

- [ ] **Step 9: Commit**

`git add pipeline/src/advisor/flags/job.py pipeline/tests/unit/test_flags_job.py pipeline/tests/unit/test_flags_workflow.py pipeline/tests/integration/test_flags_job_db.py .github/workflows/afterhours-flags.yml supabase/manual/afterhours_flags_dispatch_cron.sql`,
then `git commit -F <file>` with `feat(flags): the five-minute job, its workflow and the pg_cron starts` and the
trailer.

---

### Task 5: The web library and loader

**Files:**
- Create: `web/lib/afterhours-flags.ts`, `web/lib/afterhours-flags.test.ts`, `web/lib/data/afterhours-flags.ts`,
  `web/lib/data/afterhours-flags.test.ts`
- Modify: `web/lib/afterhours-forecast.ts:104-105` (`AH_PAGE_LINE`), `web/lib/afterhours-forecast.test.ts:87-89`

**Interfaces:**
- Consumes: Task 2's tables; `nyTime`, `etClock` (`lib/daytrade`), `shortDay` (`lib/dates`), `fmtPct`, `fmtPrice`,
  `fmtUsdShort` (`lib/format`), `AUTO_EVERY`, `NowQuote`, `NowResult`, `Updates` (`lib/spikes-now`), `fetchAll`
  (`lib/data/fetch`).
- Produces, from `lib/afterhours-flags.ts`:
  - `type FlagStatus = 'open' | 'settled' | 'void' | 'no_price'`
  - `interface FlagNight { night: string; resultDay: string; closeAt: string; builds: number; firstCutoff: string;
    lastCutoff: string; universe: number; answered: number; inBand: number; flagged: number; droppedSplit: number;
    partial: boolean; alpaca: boolean; settledAt: string | null }`
  - `interface FlagRow { night: string; symbol: string; name: string | null; base: number; metAt: string;
    listedAt: string; listedPrice: number; listedMove: number; sipListedPrice: number | null;
    dollarsByFlag: number | null; status: FlagStatus; highChange: number | null; endChange: number | null }`
  - `type FlagResult = Pick<FlagRow, 'night' | 'listedPrice' | 'sipListedPrice' | 'dollarsByFlag' | 'highChange' |
    'endChange'>` (a settled row, as the record reads it)
  - `interface FlagsData { nights: { night: FlagNight; rows: FlagRow[] }[]; settled: FlagResult[];
    allNights: FlagNight[] }` (newest first; `rows` newest flag first)
  - `FLAG_THIN_BELOW = 100_000`, `FLAG_UP20 = 0.2`, `FLAG_UP50 = 0.5`, `FLAG_CHECK_NIGHTS = 20`,
    `FLAG_CHECK_MIN = 0.2`, `FLAG_CHECK_BY = 16 * 60 + 35`, `FLAG_PRICE_GAP = 0.02`
  - `type RefreshFlagsNow = (symbols: string[], night: string, resultDay: string) => Promise<NowResult>`
  - `flagsHeadLabel(night: FlagNight, flags: number): string` ("Night of Thursday, Dec 17 · last check 6:41 PM · 23
    flags"; "1 flag")
  - `flagPriceCell(row): { price: string; change: string }` ("US$1.42", "+14.1% vs close")
  - `tradedCell(row, night): { kind: 'traded' | 'thin' | 'checking' | 'not_checked'; text: string }` ("US$310K",
    "thin · US$42K", "checking" while unread on a night with Alpaca, "not checked" on a night without)
  - `flagResultCell(row): { kind: 'open' } | { kind: 'void' | 'no_price'; text: string } | { kind: 'settled';
    text: string; from: string; endChange: number }` ("High +31.2% · 9:25 −8.0%" over "from US$1.42 at 4:36 PM";
    "split, not counted"; "No price")
  - `type FlagNow = { kind: 'blank' | 'wait' | 'over' | 'none' | 'no_trade' } | { kind: 'price'; price: number;
    change: number }` and `flagNow(row, quote: NowQuote | undefined, o: { asked: boolean; updates: Updates;
    answeredAt: number }): FlagNow`
  - `flagsNowSchedule(night: string, resultDay: string, now: string): { updates: Updates; next: number | null }`
  - `flagsRereadOpen(now: string): boolean`
  - `interface FlagTally { flags: number; up20: number; up50: number; medianHigh: number | null;
    median925: number | null }`; `flagRecord(settled: FlagResult[]): { all: FlagTally; notThin: FlagTally;
    thin: FlagTally; nights: number; since: string | null }`; `flagNightTally(rows: FlagRow[]): FlagTally`
  - `type Share = { hit: number; of: number }`; `type FlagCheck = { kind: 'counting'; done: number } |
    { kind: 'passed' | 'failed'; notThin: Share; thin: Share; apart: Share }`;
    `flagCheckOf(allNights: FlagNight[], settled: FlagResult[]): FlagCheck`; `flagCheckLine(check): string`
  - `flagsFootLine(night: FlagNight): string`; `isMissingFlags(error: unknown): boolean` (code `42P01` or
    `PGRST205` and a message that includes `afterhours_flag`)
  - the copy below
- Produces, from `lib/data/afterhours-flags.ts`: `loadFlags(supabase: Supabase): Promise<FlagsData | null>`

**Copy (exact):**

```ts
export const FLAGS_TITLE = 'After-hours flags'
export const FLAGS_LINE =
  'Cheap US stocks that held 10% or more over the 4:00 PM close, flagged the first five-minute bar they did (4:05 to 8:00 PM, then 4:00 to 7:00 AM New York time). A flag is a rule match, not a recommendation. Tested on a year of nights. Results count from the flag price. Nothing is ordered.'
export const FLAGS_EMPTY_LINE = 'The first list starts at 4:05 PM New York time on a trading day.'
export const FLAGS_NONE_LINE = 'No stock has met the rule yet.'
export const FLAGS_PARTIAL_LINE = 'Yahoo answered for fewer than 80% of the stocks at the last check: a flag may be missing or late.'
export const FLAGS_WAIT_LINE = 'No live prices between 8:00 PM and 4:00 AM New York time.'
export const FLAGS_OVER_LINE = 'Price now ended at the 9:30 AM open.'
export const FLAGS_RECORD_LINE =
  'Settled flags only, from the flag price: the highest five-minute high through the 9:25 AM bar, and the 9:25 AM price. A stock that split is not counted, and neither is one with no price. Thin: under US$100,000 traded between the close and the flag; "All flags" also counts the flags whose dollars were never read. Past days, not a forecast.'
export const FLAGS_NOTES: readonly string[] = [
  'The rule: a five-minute close 10% or more over the 4:00 PM close, on at least 2 of the last 3 traded bars, from the 5th traded bar after the close on. A stock is flagged once a night and stays listed whatever it does next.',
  'Flagged is when the list first showed the stock, and the flag price is its last trade then. Results count from that price, never from the close and never from an earlier bar.',
  'Tested on 250 nights (Dec 2025 to Dec 2026). On the second half, 23.5% of flags reached +20% from the flag price and 8.9% reached +50%; the typical high was +6% and the typical 9:25 AM price 8% under the flag price. Most flags fade.',
  'Thin flags did worse in the test: 12.5% reached +20%, against 28.4% of the rest. They are marked, not hidden: a thin flag can still run. The dollars come from consolidated bars that arrive about 16 minutes late, so a new flag says "checking" first.',
  'The list caught 43% of the big movers of that half (up 50% or more from the close to the pre-market high) with at least half of the move still ahead. Nothing here says which flag is one of them: the rows are in time order, with no rank, score or chance.',
  'Unlike the movers lists removed on Dec 9, this rule was tested on a year of nights, it flags the first moment a stock qualifies, and its record counts from the flag price.',
  'No flags from 8:00 PM to 4:00 AM, when Yahoo has no trades, or after 7:00 AM, when Pre-market movers starts. After a 1:00 PM close the list still starts after 4:00 PM.',
  'The check after 20 nights is the test on new days: at least 20% of the flags that are not thin reaching +20% from the flag price, and a larger share than the thin ones. A night counts when its first check was by 4:35 PM.',
]
```

and `AH_PAGE_LINE` becomes
`'A live after-hours list and two forecasts: from the close the cheap US stocks holding 10% over it, from 4:10 PM those most likely to spike in after hours, and after 8 PM those most likely to spike in the next pre-market. Nothing is ordered.'`

**Rules the signatures do not fix:**
- Thin is `dollarsByFlag !== null && dollarsByFlag < FLAG_THIN_BELOW`; not thin is `>=`; unread is neither.
- `flagNow`, in this order: not `asked` is blank; `updates` `'early'` is wait and `null` is over; no quote is blank
  when `Date.parse(row.listedAt) > o.answeredAt`, else none; a quote whose `at` is before the start of the
  five-minute bar in progress at `listedAt` is no_trade; else the price and `price / listedPrice - 1`.
- `flagsNowSchedule`, on New York's clock: before `night` or after `resultDay`, never (`null`, `null`); on
  `resultDay` before 4:00 AM `'early'` with `next` at 5 seconds past 4:00, from 4:00 to before 9:30 AM `'minute'`
  (`AUTO_EVERY`), from 9:30 AM never; on `night` before 8:00 PM `'minute'`; any other time from `night` to
  `resultDay` `'early'` with `next` 3,600,000.
- `flagsRereadOpen`: Monday to Friday, New York time from 4:00 PM to before 8:10 PM or from 4:00 to before 7:10 AM.
- `flagRecord` counts every settled row; `nights` is the distinct nights among them and `since` the earliest.
  Reached +20% is `highChange >= FLAG_UP20 - 1e-9`; the medians are of `highChange` and `endChange`.
- `flagCheckOf`: the counted nights are those with `settledAt` set whose `firstCutoff` is on the night's New York
  day at or before 4:35 PM; the first 20 by date; fewer than 20 is `counting` with how many. Over those nights'
  settled rows: `notThin` and `thin` are the shares reaching +20%; `apart` is, among rows with a
  `sipListedPrice`, those with `|listedPrice / sipListedPrice - 1| > FLAG_PRICE_GAP`. Passed when
  `notThin.of > 0`, `notThin.hit / notThin.of >= FLAG_CHECK_MIN - 1e-9`, and (`thin.of === 0` or the not-thin share
  is higher than the thin share); else failed.
- `flagCheckLine`: `Check after 20 nights: 7 of 20 so far`; `Passed after 20 nights: 27.1% of the flags that were
  not thin reached +20% from the flag price (130 of 480; the bar was 20%), thin 12.0% (24 of 200). Flag price and
  consolidated price were more than 2% apart on 14 of 650. Past days, not a forecast.`; failed is the same line
  starting `Failed after 20 nights:` with ` The list is under review.` before `Past days`.
- `flagsFootLine`: `Last check 6:41 PM · 31 checks · 5,412 of 5,584 stocks answered · 2,210 in the price band`, plus
  ` · 2 left out for a split` when `droppedSplit > 0`.
- `loadFlags`: the newest 7 nights (`afterhours_flag_nights`, by `night` descending); null when `isMissingFlags`,
  any other error throws; no night gives three empty lists. Then, together: those nights' rows (`.in('night', …)`,
  by `listed_at` descending then `symbol`), every settled row's `FlagResult` columns (`.eq('status', 'settled')`,
  by `night` descending then `symbol`) and every night, each through `fetchAll`. Numerics arrive as strings.

- [ ] **Step 1: Write the failing tests**

`lib/afterhours-flags.test.ts` (builders `night(over)` and `row(over)`: Mon 2026-12-07, result day 2026-12-08,
ZF1, base 1.25, listed at `2026-12-07T21:36:20Z` at 1.42, `listedMove` 0.136; `iso(day, 'HH:MM')` is New York
time in December, UTC-5):

```ts
it('pins the numbers', () => {
  expect([FLAG_THIN_BELOW, FLAG_UP20, FLAG_UP50, FLAG_CHECK_NIGHTS, FLAG_CHECK_MIN, FLAG_CHECK_BY, FLAG_PRICE_GAP]).toEqual(
    [100_000, 0.2, 0.5, 20, 0.2, 995, 0.02])
})
it('labels the night, the flag price and the traded dollars', () => {
  expect(flagsHeadLabel(night({ lastCutoff: '2026-12-07T23:41:00Z' }), 23)).toBe('Night of Monday, Dec 7 · last check 6:41 PM · 23 flags')
  expect(flagsHeadLabel(night(), 1)).toMatch(/ · 1 flag$/)
  expect(flagPriceCell(row())).toEqual({ price: 'US$1.42', change: '+13.6% vs close' })
  expect(tradedCell(row({ dollarsByFlag: 310_000 }), night())).toEqual({ kind: 'traded', text: 'US$310K' })
  expect(tradedCell(row({ dollarsByFlag: 100_000 }), night()).kind).toBe('traded')
  expect(tradedCell(row({ dollarsByFlag: 99_999.99 }), night()).kind).toBe('thin')
  expect(tradedCell(row({ dollarsByFlag: 42_000 }), night())).toEqual({ kind: 'thin', text: 'thin · US$42K' })
  expect(tradedCell(row({ dollarsByFlag: 0 }), night())).toEqual({ kind: 'thin', text: 'thin · US$0' })
  expect(tradedCell(row(), night({ alpaca: true })).text).toBe('checking')
  expect(tradedCell(row(), night({ alpaca: false })).text).toBe('not checked')
})
it('reads a result from the flag price', () => {
  expect(flagResultCell(row())).toEqual({ kind: 'open' })
  expect(flagResultCell(row({ status: 'settled', highChange: 0.312, endChange: -0.08 }))).toEqual({
    kind: 'settled', text: 'High +31.2% · 9:25 −8.0%', from: 'from US$1.42 at 4:36 PM', endChange: -0.08 })
  expect(flagResultCell(row({ status: 'void' }))).toEqual({ kind: 'void', text: 'split, not counted' })
  expect(flagResultCell(row({ status: 'no_price' }))).toEqual({ kind: 'no_price', text: 'No price' })
})
it('prices a flag from the flag price, and only with a trade since it', () => {
  const o = { asked: true, updates: 'minute' as const, answeredAt: Date.parse('2026-12-07T22:02:00Z') }
  const quote = (at: string) => ({ price: 1.61, dayHigh: null, open: null, at })
  expect(flagNow(row(), quote('2026-12-07T21:35:00Z'), o)).toEqual({ kind: 'price', price: 1.61, change: 1.61 / 1.42 - 1 })
  expect(flagNow(row(), quote('2026-12-07T21:30:00Z'), o)).toEqual({ kind: 'no_trade' }) // the met bar: before the flag
  expect(flagNow(row(), undefined, o)).toEqual({ kind: 'none' })
  expect(flagNow(row({ listedAt: '2026-12-07T22:06:10Z' }), undefined, o)).toEqual({ kind: 'blank' }) // newer than the answer
  expect(flagNow(row(), quote('2026-12-07T21:35:00Z'), { ...o, asked: false })).toEqual({ kind: 'blank' }) // past the newest 60
  expect(flagNow(row(), undefined, { ...o, updates: 'early' })).toEqual({ kind: 'wait' })
  expect(flagNow(row(), undefined, { ...o, updates: null })).toEqual({ kind: 'over' })
})
it.each([
  ['2026-12-07', '2026-12-08', iso('2026-12-07', '17:02'), 'minute', 60_000],
  ['2026-12-07', '2026-12-08', iso('2026-12-07', '20:00'), 'early', 3_600_000],
  ['2026-12-07', '2026-12-08', '2026-12-08T08:58:30Z', 'early', 95_000], // 3:58:30 AM: 5 seconds past 4:00
  ['2026-12-07', '2026-12-08', iso('2026-12-08', '04:00'), 'minute', 60_000],
  ['2026-12-07', '2026-12-08', iso('2026-12-08', '09:29'), 'minute', 60_000],
  ['2026-12-07', '2026-12-08', iso('2026-12-08', '09:30'), null, null],
  ['2026-12-07', '2026-12-08', iso('2026-12-09', '05:00'), null, null],
  ['2026-12-04', '2026-12-07', iso('2026-12-05', '12:00'), 'early', 3_600_000], // Saturday: Yahoo is not asked
  ['2026-12-04', '2026-12-07', iso('2026-12-07', '05:00'), 'minute', 60_000],
])('schedules Price now for the night of %s at %s', (n, d, now, updates, next) => {
  expect(flagsNowSchedule(n, d, now)).toEqual({ updates, next })
})
it.each([
  ['15:59', false], ['16:00', true], ['20:09', true], ['20:10', false], ['03:59', false], ['04:00', true], ['07:09', true], ['07:10', false],
])('re-reads the list at %s on a weekday: %s', (hhmm, open) => {
  expect(flagsRereadOpen(iso('2026-12-07', hhmm))).toBe(open)
  expect(flagsRereadOpen(iso('2026-12-05', hhmm))).toBe(false) // Saturday
})
it('keeps a record of all, not-thin and thin flags, and says nothing is settled without one', () => {
  const s = (night: string, highChange: number, endChange: number, dollarsByFlag: number | null): FlagResult =>
    ({ night, highChange, endChange, dollarsByFlag, listedPrice: 1, sipListedPrice: null })
  const rec = flagRecord([s('2026-12-07', 0.2, -0.1, 250_000), s('2026-12-07', 0.55, 0.3, 100_000),
    s('2026-12-08', 0.05, -0.2, 99_999), s('2026-12-08', 0.19, -0.3, null)])
  expect(rec.all).toEqual({ flags: 4, up20: 2, up50: 1, medianHigh: 0.195, median925: -0.15 })
  expect(rec.notThin).toEqual({ flags: 2, up20: 2, up50: 1, medianHigh: 0.375, median925: 0.1 })
  expect(rec.thin).toEqual({ flags: 1, up20: 0, up50: 0, medianHigh: 0.05, median925: -0.2 })
  expect([rec.nights, rec.since]).toEqual([2, '2026-12-07'])
  expect(flagRecord([]).all).toEqual({ flags: 0, up20: 0, up50: 0, medianHigh: null, median925: null })
})
```

Compare the medians with `toBeCloseTo` where floating point needs it. And for the check, with a helper that makes
`n` counted nights of given rows: `counts 7 of 20 until 20 counted nights are settled`; `leaves out a night whose
first check was at 4:36 PM, and one not settled` (21 nights, one of each: still counting 19); `passes at exactly 20%
of not-thin flags when the thin share is lower` (not thin 1 of 5, thin 0 of 5); `fails at 19%, and when the thin
share is as high` (not thin 1 of 5, thin 1 of 5); `passes without any thin flag on the bar alone`; `fails when no
flag had its dollars read`; `counts prices more than 2% apart` (`listedPrice` 1.021 against `sipListedPrice` 1.0
counts, 1.02 does not, a null one is left out); `ignores the 21st night`; and the three lines' exact text. Also
`isMissingFlags` (true for `{ code: 'PGRST205', message: "Could not find the table 'public.afterhours_flag_nights'" }`
and `{ code: '42P01', message: 'relation "afterhours_flags" does not exist' }`; false for a permission error and
for the forecast's `afterhours_forecast_days`), `flagsFootLine`'s two forms, and
`for (const line of [...FLAGS_NOTES, FLAGS_LINE, FLAGS_RECORD_LINE, AH_PAGE_LINE]) expect(line).not.toMatch(/\b(buy|sell|should|will)\b/i)`.

`lib/data/afterhours-flags.test.ts`, with `lib/data/afterhours-forecast.test.ts`'s `fakeClient`: `returns null when
the tables are missing`; `throws any other error`; `returns three empty lists before the first night and asks
nothing more`; `reads the newest 7 nights with their flags newest first, every settled flag and every night`
(numerics as strings become numbers; a null `dollars_by_flag` stays null; the rows query is filtered with `in` on
those nights and ordered by `listed_at` descending; the settled query is filtered `eq('status', 'settled')`).

In `lib/afterhours-forecast.test.ts` replace the pinned `AH_PAGE_LINE` string with the new one.

- [ ] **Step 2: Run them to see them fail**

Run (PowerShell, `REPO\web`): `npx vitest run lib/afterhours-flags.test.ts lib/data/afterhours-flags.test.ts lib/afterhours-forecast.test.ts`
Expected: FAIL (modules missing; the page line differs)

- [ ] **Step 3: Write `lib/afterhours-flags.ts` and `lib/data/afterhours-flags.ts`, and change `AH_PAGE_LINE`**

The library's header comment says what the card is, that it is display only, and names the spec. The loader follows
`lib/data/afterhours-forecast.ts` (`'server-only'`, `num`/`int`, column lists as constants).

- [ ] **Step 4: Run the tests**

Run: `npx vitest run lib/afterhours-flags.test.ts lib/data/afterhours-flags.test.ts lib/afterhours-forecast.test.ts`,
then `npm run typecheck` and `npm run lint`
Expected: pass; no type or lint error

- [ ] **Step 5: Commit**

`git add web/lib/afterhours-flags.ts web/lib/afterhours-flags.test.ts web/lib/data/afterhours-flags.ts web/lib/data/afterhours-flags.test.ts web/lib/afterhours-forecast.ts web/lib/afterhours-forecast.test.ts`,
then `git commit -F <file>` with `feat(flags): the card's library and loader` and the trailer.

---

### Task 6: The card and the page

**Files:**
- Create: `web/components/extended/FlagsCard.tsx`, `web/components/extended/FlagsList.tsx`,
  `web/components/extended/FlagsCard.test.tsx`
- Modify: `web/app/(app)/extended/page.tsx`, `web/app/(app)/extended/actions.ts`, `web/app/styles/pages.css`
  (after the After-hours forecast's rules, about line 624)

**Interfaces:**
- Consumes: Task 5's exports; `useLiveNow` (`components/useLiveNow`), `AutoRefresh`
  (`components/daytrade/AutoRefresh`), `K`, `toneOf` (`components/ListCells`), `nowStatus`, `isListDay`,
  `askedSymbols` (`lib/spikes-now`), `fetchExtendedNow`, `extendedMessage` (`lib/extended-now`), `serverNow`
  (`lib/data/clock`), `tickerHref` (`lib/ticker`).
- Produces:
  - `FlagsCard({ data, refresh }: { data: FlagsData; refresh?: RefreshFlagsNow })` (server-renderable)
  - `FlagsNewest({ night, rows, refresh })` and `FlagsFold({ night, rows })` in `FlagsList.tsx` (`'use client'`)
  - `refreshFlagsNow(symbols: string[], night: string, resultDay: string): Promise<NowResult>` in `actions.ts`

**The card** (the After-hours forecast card's markup and classes; ids and test ids `fl-`):
- No night: `section[data-testid=fl-card]` with `h2` `FLAGS_TITLE` and `p[data-testid=fl-empty]` `FLAGS_EMPTY_LINE`,
  and nothing else (no table: the other specs count the page's `.dt-scroll` elements).
- Newest night: `h2#fl-h` `FLAGS_TITLE`; `span[data-testid=fl-head]` `flagsHeadLabel(night, rows.length)`; the
  Refresh button as the forecast's; `p[data-testid=fl-line]` `FLAGS_LINE`; `p[data-testid=fl-now-status]`
  (`nowStatus(result)` while `result.updates === 'minute'`, else `result.message`); the table, or
  `p[data-testid=fl-none]` `FLAGS_NONE_LINE` with no row; `p[data-testid=fl-foot]` `flagsFootLine(night)`;
  `p[data-testid=fl-partial]` `FLAGS_PARTIAL_LINE` when `night.partial`.
- The table (`data-table ch-table fl-table`, plus `ch-live` with Price now), heads `Stock`, `Flagged`, `Flag
  price`, `Traded by flag`, `Price now` (only while live), `Result (after 9:30 AM)`. A row is
  `tr[data-testid=fl-row]`, with class `fl-thin` when its traded cell is thin: `td.ch-stock` (the symbol link and
  the name); `td.fl-at[data-testid=fl-at]` `etClock(listedAt)`; `td.fl-flag[data-testid=fl-flag]` the price over its
  change; `td.fl-traded[data-testid=fl-traded]` the traded text; `td.ch-now[data-testid=fl-now]`;
  `td.ch-result[data-testid=fl-result]`. Rows in the order given (newest flag first), all of them: thin rows are
  dimmed (the muted foreground, no new colour), never hidden.
- Price now is live while any row is open and `refresh` is given:
  `useLiveNow(open ? (symbols) => refresh(symbols, night.night, night.resultDay) : undefined, symbols, night.night)`.
  The cell by `flagNow` (with `answeredAt: result.at`): blank is empty; wait "From 4:00 AM"; over "Ended at 9:30
  AM"; none "No live price"; no_trade "No trade since the flag"; price `fmtPrice` over its change from the flag
  price (`fmtPct`, toned).
- Result cell by `flagResultCell`: open "—"; settled its `text` over its `from` line; void and no_price their text.
- Record (`div[data-testid=fl-record]`, a `ch-rec xf-rec` table): the label `since Dec 7 · 12 nights`; rows
  `fl-record-all` "All flags", `fl-record-notthin` "Not thin", `fl-record-thin` "Thin"; columns Flags, Reached
  +20% (`up20` and "of N"), Reached +50%, Median high, Median 9:25; a tally with no flag reads "Nothing settled
  yet" across. Under it `p[data-testid=fl-record-line]` `FLAGS_RECORD_LINE` and `p[data-testid=fl-check]`
  `flagCheckLine(flagCheckOf(data.allNights, data.settled))`.
- Earlier nights: the 6 before the newest, each `details[data-testid=fl-earlier]`, its summary the night ("Friday,
  Dec 4") and, by `flagNightTally` of its rows, "23 flags · 5 reached +20%" once `settledAt` is set, "Not settled
  yet" before, "No flags" with none; open, the same table without Price now and the foot line.
- Notes: `div[data-testid=fl-notes]`, folded, `FLAGS_NOTES`.
- `FlagsNewest` is keyed by the night, so a new night starts with fresh prices.

**The page:** `loadFlags` joins the two loads in `Promise.all` through `settle`. In order: the flags error banner
(`data-testid=fl-error`, "The after-hours flags could not load: …"), `<FlagsCard data={flags}
refresh={refreshFlagsNow} />` when `flags` is not null, then the two forecasts as now. `<AutoRefresh />` is
rendered when `flags !== null && flagsRereadOpen(await serverNow())`. The page's JSDoc gains a paragraph on the
card and how it differs from the lists removed on 2026-12-09.

**The action** `refreshFlagsNow`, as `refreshAfterhoursNow`: not the owner, "Only the owner can refresh prices.";
`night` or `resultDay` not `isListDay`, or `resultDay <= night`, "No flagged night to price."; no valid symbol, "No
flagged stocks to price."; then `flagsNowSchedule(night, resultDay, asked)`: `'early'` answers `FLAGS_WAIT_LINE`
and `null` answers `FLAGS_OVER_LINE`, both `ok: true` with no quotes and nothing asked of Yahoo; `'minute'` asks
`fetchExtendedNow(askedSymbols(wanted))` and answers `extendedMessage`.

- [ ] **Step 1: Read the two Next.js guides** named in Global Constraints.

- [ ] **Step 2: Write the failing tests** in `components/extended/FlagsCard.test.tsx` (`renderToStaticMarkup`, as
  `AfterhoursCard.test.tsx`; the same `night`/`row` builders as Task 5's test):

```tsx
it('before the first night says when the list starts, with no table', () => {
  const html = renderToStaticMarkup(<FlagsCard data={{ nights: [], settled: [], allNights: [] }} />)
  expect(html).toContain(FLAGS_EMPTY_LINE)
  expect(html).not.toContain('<table')
})
it('lists every flag in the order given, thin ones dimmed and never hidden', () => {
  const rows = [row({ symbol: 'ZF3', dollarsByFlag: null }), row({ symbol: 'ZF2', dollarsByFlag: 42_000 }), row({ symbol: 'ZF1', dollarsByFlag: 310_000 })]
  const html = renderToStaticMarkup(<FlagsCard data={{ nights: [{ night: night(), rows }], settled: [], allNights: [night()] }} />)
  expect([...html.matchAll(/class="sym"[^>]*>(\w+)</g)].map((m) => m[1])).toEqual(['ZF3', 'ZF2', 'ZF1'])
  expect(html.match(/data-testid="fl-row"/g)).toHaveLength(3)
  expect(html.match(/fl-thin/g)).toHaveLength(1)
  for (const text of ['checking', 'thin · US$42K', 'US$310K', 'US$1.42', '+13.6% vs close', '4:36 PM', FLAGS_LINE, FLAGS_RECORD_LINE]) expect(html).toContain(text)
  expect(html).toContain('Night of Monday, Dec 7 · last check')
  expect(html).not.toContain('Price now') // no refresh action given
})
```

  and: `adds Price now and Refresh while a flag is open and a refresh action is given; never once all are settled`;
  `shows a settled night: High and 9:25 from the flag price, "split, not counted" and "No price"`; `says no stock
  has met the rule on a night with no flag, and marks a partial night`; `keeps the record of all, not-thin and
  thin flags, and "Nothing settled yet" without any`; `shows the check: counting, passed, failed`; `folds the 6
  nights before the newest with their tallies, and the notes`; `prices only the newest 60 of 75 flags: the
  rest have an empty Price now` (render `FlagsNewest` with a `refresh` and assert 75 rows, each with an `fl-now`
  cell; the asked set is `askedSymbols`' first 60, which Task 5's `flagNow` test turns into blank).

- [ ] **Step 3: Run them to see them fail**

Run: `npx vitest run components/extended/FlagsCard.test.tsx`
Expected: FAIL (components missing)

- [ ] **Step 4: Write the components, the CSS, the action and the page change**

CSS, beside the forecast tables' rules: under the `ch-list` container's 760px the flags row stacks with no rank
column (`grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)`; areas `"stock flag" "at traded" "result result"`,
and with `ch-live` `"stock flag" "at traded" "now result"`); `.ch-table.fl-table tr.fl-thin td` takes
`color: var(--muted-foreground)`. No new colour, nothing that scrolls sideways.

- [ ] **Step 5: Run the tests**

Run: `npx vitest run components/extended lib/afterhours-flags.test.ts`, then `npm run typecheck` and `npm run lint`
Expected: pass; no type or lint error

- [ ] **Step 6: Commit**

`git add web/components/extended/FlagsCard.tsx web/components/extended/FlagsList.tsx web/components/extended/FlagsCard.test.tsx "web/app/(app)/extended/page.tsx" "web/app/(app)/extended/actions.ts" web/app/styles/pages.css`,
then `git commit -F <file>` with `feat(flags): the After-hours flags card, first on Pre & after hours` and the
trailer.

---

### Task 7: Browser tests and the branch check

**Files:**
- Modify: `web/e2e/db.ts` (`resetData`'s truncate list; two seed helpers after `seedAhRow`)
- Create: `web/e2e/afterhours-flags.spec.ts`
- Modify only if a test in them fails: `web/e2e/afterhours-forecast.spec.ts`, `web/e2e/extended-forecast.spec.ts`

**Interfaces:**
- Consumes: Tasks 2, 5 and 6; `e2e/yahoo-stub.mjs` unchanged (a symbol starting `AH` trades from 4:00 to 5:00 PM on
  Mon 2026-11-23, 100 rising to 112; any other symbol only that morning; `NOPE` fails).
- Produces: `seedFlagNight(over: Partial<FlagNight> = {})` (defaults: night 2026-11-23, result day 2026-11-24,
  close `2026-11-23T21:00:00Z`, 8 builds, first cutoff `21:06:20Z`, last cutoff `22:01:20Z`, 5,412 of 5,584
  answered, 2,210 in the band, `alpaca` true, not partial, not settled) and
  `seedFlag(over: Partial<FlagRow> & { metPrice?: number; metBars?: number } = {})` (defaults: AH01 "Ah One Corp",
  base 95, met at `21:35:00Z`, listed at `21:36:20Z` at 105, `listedMove` 0.1053, dollars 310,000 read, open);
  `resetData` also truncates `afterhours_flags, afterhours_flag_nights`.

- [ ] **Step 1: Apply 0035 to the LOCAL stack** (PowerShell, `REPO\web`; `npm run db:status`, and `npm run
  db:start` if it is down): `npx supabase migration up --workdir ..` (the local stack only: never `--linked`, never
  `db push`).

- [ ] **Step 2: Add the seed helpers and write the failing spec** `e2e/afterhours-flags.spec.ts`
  (`test.beforeEach(resetData)`; `pinServerClock` and `countAsks` as `afterhours-forecast.spec.ts`):

  - `the flags card is first, above both forecasts, under the page's new line`: the three cards' boxes in order;
    `AH_PAGE_LINE` visible.
  - `with nothing stored the card says when the list starts`: `fl-empty` reads `FLAGS_EMPTY_LINE`.
  - `a live night lists the flags newest first with a Price now from the flag price`: clock pinned to 5:02 PM on
    2026-11-23; AH03 (listed 4:51 PM, dollars unread), ZH02 (listed 4:41 PM, US$42,000) and AH01 (the default)
    plus NOPE (listed 4:31 PM). Symbols read `AH03, ZH02, AH01, NOPE`; `fl-head` is `Night of Monday, Nov 23 ·
    last check 5:01 PM · 4 flags`; `fl-at` reads `4:51 PM, 4:41 PM, 4:36 PM, 4:31 PM`; `fl-traded` reads `checking`,
    `thin · US$42K`, `US$310K`, `US$310K`; the ZH02 row alone has class `fl-thin`; AH01's `fl-flag` holds
    `US$105.00` and `+10.5% vs close`; its `fl-now` holds `US$112.00` and `+6.7%`; ZH02's reads `No trade since the
    flag`; NOPE's `No live price`; `fl-now-status` matches `Live prices for 3 of 4, pre- and after-hours included.`
    and `Updates every minute.`; one ask, and a second after `page.clock.runFor(61_000)`.
  - `a new flag appears without a reload`: the same clock with `page.clock.install()`; one flag shown; `seedFlag({
    symbol: 'AH02', listedAt: '2026-11-23T22:01:20Z' })`; after `page.clock.runFor(61_000)` the rows are `AH02,
    AH01`.
  - `the next night takes the card over at its first build, without a reload`: Friday 2026-11-20's night settled
    and shown, clock pinned to 4:07 PM on 2026-11-23; seed Monday's night with one flag; after
    `page.clock.runFor(61_000)` `fl-head` names Monday and Friday is the first `fl-earlier`.
  - `from 8 PM the cells wait and Yahoo is not asked every minute`: clock at 8:30 PM; `fl-now-status` is
    `FLAGS_WAIT_LINE`; every `fl-now` reads `From 4:00 AM`; one ask, still one after `runFor(120_000)`.
  - `a settled night shows each result from the flag price, and the record`: settled, void and no_price rows;
    `fl-result` reads `High +31.2% · 9:25 −8.0%` over `from US$105.00 at 4:36 PM`, `split, not counted`, `No price`;
    no `fl-now`; `fl-record-all`, `fl-record-notthin` and `fl-record-thin` show their counts; `fl-check` reads
    `Check after 20 nights: 1 of 20 so far`; a night first checked at 6:00 PM is shown and leaves the count at 1.
  - `after 20 counted nights the check says passed or failed`.
  - `when the flags cannot be read the page says so and still shows both forecasts` (`revoke select on
    afterhours_flag_nights from authenticated`, restored in `finally`): `fl-error` starts `The after-hours flags
    could not load: permission denied`; no `fl-card`; `ah-card` and `xf-card` visible.
  - `nothing scrolls sideways at any width, and on a phone each flag is a block`: a live night with a long name, a
    thin row and a settled earlier night opened; widths 1440, 1200, 1120, 1080, 1024, 800, 768 and 390; at 390 the
    stock sits beside the flag price and the values are labelled.

- [ ] **Step 3: Run the spec to see it fail, then make it pass**

Before every `npx playwright test`, both of these must print nothing (another server on the port is reused
otherwise): `Get-NetTCPConnection -State Listen -LocalPort 3100,3101 -ErrorAction SilentlyContinue` and
`Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object CommandLine -match 'next (dev|start)|playwright' | Select-Object ProcessId, CommandLine`.
If either prints a process this task did not start, wait and check again; report it if it stays.

Run: `npx playwright test e2e/afterhours-flags.spec.ts`
Expected: first FAIL on the missing helpers, then PASS. A failure that shows a fault in Task 5 or 6 code is fixed
there, with its unit test first.

- [ ] **Step 4: Run the page's other specs**

Run: `npx playwright test e2e/afterhours-forecast.spec.ts e2e/extended-forecast.spec.ts e2e/navigation.spec.ts`
Expected: PASS. They read `AH_PAGE_LINE` from the library and seed no flags, so the card shows its one empty line
and adds no table and no server-action call. If one fails, change only what the new card made untrue (a test's
name that says "the two forecasts only", a count of cards), never an assertion about a forecast.

- [ ] **Step 5: The whole web gate**

Run: `npm run lint`, `npm run typecheck`, `npm test`, `npm run e2e`
Expected: all pass (the trade-list timing test re-run alone if it flakes)

- [ ] **Step 6: The whole pipeline gate** (Git Bash, `REPO/pipeline`; about 45 minutes; never kill a quiet run)

Run: `... uv run pytest -q` then `uv run ruff check .`
Expected: only the 3 known Windows-only failures and the local `*_owner_read_pipeline_write` family; ruff clean

- [ ] **Step 7: The public-repo check**

Run from `REPO`: `git diff --stat 34ecdc5..HEAD` and
`git diff 34ecdc5..HEAD | grep -inE "apca|api[_-]?key|secret|token|password|c:\\\\|/users/|@gmail|@outlook"`
Expected: the only hits are the three secret names in the workflow and its test, the Alpaca header names in
`flags/alpaca.py` and its test, the made-up test keys, the Vault token's name in the cron file, and the local test
database URL in this plan. No value of a key, no machine path, no personal detail. Check `git ls-files --eol` shows
`i/lf` for every new file.

- [ ] **Step 8: Commit**

`git add web/e2e/db.ts web/e2e/afterhours-flags.spec.ts` (and either forecast spec if Step 4 changed it), then
`git commit -F <file>` with `test(flags): browser tests for the After-hours flags card` and the trailer. Do not
push.

**The owner's steps, after the branch review (not the implementer's):** apply
`supabase/migrations/0035_afterhours_flags.sql`; push; paste `supabase/manual/afterhours_flags_dispatch_cron.sql`.
On the first live night, the spec's checks: the keys return `feed=sip` bars (a refusal shows as `"dollars_error":
"HTTP 403"` in the run's summary line); a build every five minutes from 4:06 PM; flags one to four minutes after
their bar's end; `dollars_by_flag` filled 16 to 25 minutes after `met_at`; the 9:51 AM run settles the night; every
row's `listed_at` minus `met_at` under ten minutes. The 20-night check is the card's own.
