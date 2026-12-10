# Pre-market movers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new page, Pre-market movers (`/movers`), lists the cheap US stocks already up 10% or more before the
open, built at 7:00, 7:30, 8:00, 8:30 and 9:00 AM New York time each trading morning, and keeps a record of what each
stock did that day from its first-listed price.

**Architecture:** A new pipeline package `advisor.movers` (rule, store, job) reuses the old lists' Yahoo scan, reading,
split check and settle maths by import; migration 0030 adds two tables (one row per build, one row per stock per day).
A dispatch-only workflow `movers.yml`, started on time by pg_cron, runs one command that settles earlier mornings and
then builds the slot that is open. The web reads the two tables into a pure library and shows the newest morning, the
record, earlier mornings and notes.

**Tech Stack:** Python 3.12 in `pipeline/` (psycopg 3, pytest, ruff, run with `uv`); Postgres (Supabase, pg_cron);
GitHub Actions; Next.js 16 / React 19 in `web/` (Vitest, Playwright).

**Spec:** `docs/superpowers/specs/2026-12-10-premarket-movers-design.md` (approved by the owner 2026-12-10). Read it in
full; it is binding. Where this plan is silent, the spec decides.

**Base:** branch `premarket-movers` (main 2735b09 + the spec + this plan). `WT` is this branch's worktree; the dispatch
prompt gives its absolute path. Never write that path into a repo file.

**Order:** Tasks 1 to 4 are the pipeline, Tasks 5 and 6 the web. Task 1 and Task 2 do not depend on each other; Task 3
needs both; Task 6 needs Task 1 (the migration, for the local stack) and Task 5.

## Global Constraints

- **Display only.** Nothing places an order, sizes a position or sends an alert. No price predictions, likely highs,
  chances or buy/sell wording in copy. The page lists rule matches and says so.
- **Never** read, print or copy any `.env*` file; never open `web/.local/`; never connect to the production database.
- **The repo is public:** no absolute path of this machine, no user name, email, trades, holdings, account details or
  secrets in code, tests, fixtures, commits or reports. Test stocks are made-up symbols (`Z…`).
- **Network:** no test touches the network. Yahoo is faked or stubbed as the existing tests do (`Scan` fakes in the
  pipeline, `e2e/yahoo-stub.mjs` in the web).
- **TDD per task:** failing test first, see it fail, implement, see it pass, commit.
- **Pipeline test database for this branch is its own:**
  `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_movers_test`. Another branch's build uses
  `advisor_test` at the same time: never use that one.
- **Pipeline commands** run in Git Bash from `WT/pipeline`:
  `PYTHONUTF8=1 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/advisor_movers_test uv run pytest -q <files>`
  and `uv run ruff check .` (must pass). `...` before `uv run pytest` in a step stands for that prefix. One pytest
  process at a time.
- **Per-task test gate:** the task's own tests plus the test files it touched, run in the foreground with a long
  timeout (10 minutes; Task 1's run takes about 8). Never the full pipeline suite inside a task (514 DB tests, each
  rebuilds the schema: 45+ minutes on this PC); the controller runs it once before the final review. Never kill and
  restart a run because it is quiet.
- **Known Windows-only reds, not regressions:** `test_the_markdown_report_is_utf8_whatever_the_machine_locale`,
  `test_a_build_writes_every_file_and_a_manifest`. The local Postgres 17 refuses `set role pipeline_rw`, so every
  `*_owner_read_pipeline_write` test (Task 1's new one included) fails locally and runs in CI: expected, not a finding.
- **Web commands** run from PowerShell in `WT\web`, never Git Bash: `npx vitest run <files>`,
  `npx playwright test <specs>`, `npm run lint`, `npm run typecheck`; `npm ci` first if `node_modules` is missing. Read
  the relevant guide in `web/node_modules/next/dist/docs/` before writing Next.js code (`web/AGENTS.md`).
- **The e2e gate.** Playwright uses the one shared local Supabase stack and reuses a server already listening on port
  3100. Another branch's build also runs e2e on this PC (the controller keeps the two builds' web tasks apart). So
  before every `npx playwright test`, both of these must print nothing:
  `Get-NetTCPConnection -State Listen -LocalPort 3100,3101 -ErrorAction SilentlyContinue` and
  `Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object CommandLine -match 'next (dev|start)|playwright' | Select-Object ProcessId, CommandLine`.
  If either prints a process, do not stop it: wait and check again, and report to the controller if it stays. Stop
  only a server this task itself started.
- **Migration 0030** is written and tested on the test database (the tests apply every migration through
  `migrate(conn)`) and applied to the LOCAL stack for the e2e. The owner alone applies it to production, and pastes
  the pg_cron file under `supabase/manual/`. Until 0030 is in production the job prints
  `{"skipped": "tables missing: apply migration 0030"}` and exits 0, and the page says the lists are not set up yet.
- **Not touched:** the Pre & after hours page and its components (`web/app/(app)/extended/`,
  `web/components/extended/`), the two forecasts, the old lists' job, rule and store (`advisor/extended/job.py`,
  `rule.py`, `store.py`), tables `extended_days` and `extended_watch`, `extended.yml` and its pg_cron file. The one
  edit to old pipeline code is Task 2's: `scan.reading` returns the first part of the new `scan.traded_reading`; no
  existing test is edited for it.
- **The rule's numbers** (spec, "My calls" 1 to 3): move at least `MOVE_MIN` 0.10 over the previous regular close;
  a trade in at least 5 of the last 6 five-minute bars complete at the cutoff; at least 2 of the last 3 traded bars at
  least 10% up; previous close US$0.20 to US$20; no dollar floor; a move of +300% or more only when the split check
  answered; the top 30 by move, ties by symbol A to Z; partial under 80% answered, failed under 20%.
- **Formats in copy:** prices and percents come from `fmtPrice`, `fmtPct` and `fmtUsdShort` (`web/lib/format.ts`), so
  the spec's "US$0.78 · +148%" reads "US$0.7751 · +148.1%" on the page; New York times from `etClock`.
- **Files:** LF line endings; never run prettier or any formatter.
- **Git:** commit on the branch only; never push; never `--no-verify`. Write the message to a file outside the repo
  and run `git commit -F <file>` as its own command. End messages with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- **Yahoo's live tick and the bar still forming at the cutoff:** they count for neither the price nor the 5 of 6, so a
  stock quiet for ten minutes is not listed on one fresh print. Test in Task 2.
- **The split check fails, or leaves a stock out, at a build:** the list is still stored; nothing is dropped except a
  move of +300% or more; the summary names the error; at the settle the rows wait. Tests in Task 3.
- **A morning with no stock at all:** each build is stored with 0 listed, the morning settles without a Yahoo request,
  the card shows the builds' counts and "No stock matched on this list.", and the record counts the morning with no
  stocks. Tests in Tasks 1, 3, 5 and 6.
- **Yahoo gave no volume for the day before (`base_dollar` null):** the stock is still listed (there is no floor), its
  line leaves "traded yesterday" out, and it counts under All listed stocks but in neither dollar row. Tests in Tasks
  2, 3 and 5.
- **Monday, the day after a holiday, and a 1:00 PM close:** the base is the session before (Friday; Wednesday before
  Thanksgiving), nothing is built on a holiday or a weekend, and an early-close day settles from 1:30 PM. Tests in
  Task 3.

## File Structure

| File | Responsibility |
|---|---|
| `supabase/migrations/0030_premarket_movers.sql` | the two tables, RLS, grants |
| `pipeline/src/advisor/movers/__init__.py`, `store.py` | every SQL statement of the job |
| `pipeline/src/advisor/extended/scan.py` | `traded_reading`: the Reading with the traded bars' starts |
| `pipeline/src/advisor/movers/rule.py` | the last six bars, the candidate, matched, ranked |
| `pipeline/src/advisor/movers/job.py` | the open slot, build, settle, the summary and exit codes |
| `pipeline/tests/movers_data.py` | made-up spark answers shared by the new tests |
| `.github/workflows/movers.yml`, `supabase/manual/movers_dispatch_cron.sql` | the dispatch-only workflow and its on-time starts |
| `web/lib/movers.ts`, `web/lib/data/movers.ts` | types, copy, every label and tally; the loader |
| `web/components/movers/MoversList.tsx`, `MoversRecord.tsx` | the morning's card and folds; the record |
| `web/app/(app)/movers/page.tsx`, `actions.ts` | the page; `refreshMoversNow` |
| `web/components/shell/nav.ts` | the nav entry |

---

### Task 1: Migration 0030 and the store

**Files:**
- Create: `supabase/migrations/0030_premarket_movers.sql`, `pipeline/src/advisor/movers/__init__.py` (a one-line
  docstring), `pipeline/src/advisor/movers/store.py`
- Test: `pipeline/tests/integration/test_movers_store.py` (new), `pipeline/tests/integration/test_schema.py`

**Interfaces:**
- Consumes: `advisor.extended.store._checked(row, allowed, table) -> list[str]` (raises `ValueError("unknown <table>
  columns: …")`).
- Produces (functions take an open autocommit connection with `dict_row`; the caller holds the transaction):
  - `BUILD_COLUMNS = ("day", "slot", "base_day", "cutoff", "universe", "answered", "matched", "dropped_split",
    "listed", "partial")`
  - `ROW_COLUMNS = ("day", "symbol", "name", "base_close", "base_dollar", "rank", "price", "price_at", "move",
    "active")`: one listed stock as a build read it; the store maps `rank`, `price`, `price_at` and `move` to both
    the `first_*` and the `last_*` columns of a new row, `active` to `last_active`, and the build's slot to
    `first_slot`, `last_slot` and `slots`.
  - `SETTLE_FIELDS = ("r_open", "r_high", "r_low", "r_close", "high_change", "close_change", "up30", "up50",
    "status")`
  - `build_stored(conn, day: date, slot: str) -> bool`
  - `insert_build(conn, build: Mapping[str, Any], rows: Sequence[Mapping[str, Any]]) -> int | None`: stores a build
    once. `None` when its build row was already there (nothing is written); otherwise how many of `rows` are first
    listed on this build, which it also writes to the build's `first_time`.
  - `days_to_settle(conn, through: date) -> list[date]`: the days with a build not yet settled, on or before
    `through`, ascending.
  - `open_rows(conn, through: date) -> list[dict]`: the open stocks of days on or before `through`, each
    `{"id", "symbol", "result_day", "base_day", "price"}` where `result_day` is the row's `day`, `price` its
    `first_price` and `base_day` its first build's; ordered by day, `first_slot`, `first_rank`. These are the keys
    `advisor.extended.job.row_result` reads.
  - `settle_row(conn, id: int, **fields) -> None` (only `SETTLE_FIELDS`; anything else raises `ValueError`).
  - `close_day(conn, day: date) -> bool`: sets `settled_at = now()` on all the day's builds that have none, once no
    stock of that day is open; True when it marked any.

- [ ] **Step 1: Write the failing tests**

`tests/integration/test_movers_store.py`:

```python
J, D = date(2026, 12, 7), date(2026, 12, 8)  # Monday, Tuesday


def et(day: date, hh: int, mm: int) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, tzinfo=ET)


def build(slot: str, **over) -> dict:
    return {"day": D, "slot": slot, "base_day": J, "cutoff": et(D, int(slot[:2]), int(slot[3:]) + 1),
            "universe": 5600, "answered": 5400, "matched": 2, "dropped_split": 0, "listed": 2, "partial": False, **over}


def stock(symbol: str, rank: int, price: float, **over) -> dict:
    return {"day": D, "symbol": symbol, "name": f"{symbol} Inc", "base_close": 2.0, "base_dollar": 60_000.0,
            "rank": rank, "price": price, "price_at": et(D, 7, 0), "move": price / 2.0 - 1, "active": 6, **over}


def movers(db) -> dict[str, dict]:
    return {r["symbol"]: r for r in db.execute("select * from premarket_movers").fetchall()}


def builds(db) -> list[dict]:
    return db.execute("select * from premarket_mover_builds order by day, slot").fetchall()


def test_a_build_is_stored_once_with_its_stocks(db):
    assert store.build_stored(db, D, "07:00") is False
    with db.transaction():
        assert store.insert_build(db, build("07:00"), [stock("AAA", 1, 2.6), stock("BBB", 2, 2.4)]) == 2
    assert store.build_stored(db, D, "07:00") is True
    [b] = builds(db)
    assert (b["base_day"], b["cutoff"], b["listed"], b["first_time"], b["settled_at"]) == (J, et(D, 7, 1), 2, 2, None)
    aaa = movers(db)["AAA"]
    assert (aaa["first_slot"], aaa["first_rank"], aaa["first_price"], aaa["first_price_at"]) == (
        "07:00", 1, Decimal("2.6"), et(D, 7, 0))
    assert (aaa["last_slot"], aaa["last_rank"], aaa["last_price"], aaa["last_active"], aaa["slots"]) == (
        "07:00", 1, Decimal("2.6"), 6, ["07:00"])
    assert float(aaa["first_move"]) == float(aaa["last_move"]) == pytest.approx(0.3)
    assert (aaa["name"], aaa["base_close"], aaa["base_dollar"], aaa["status"]) == ("AAA Inc", 2, 60_000, "open")
    with db.transaction():  # a second start for the same slot writes nothing
        assert store.insert_build(db, build("07:00", listed=1), [stock("CCC", 1, 9.9)]) is None
    assert set(movers(db)) == {"AAA", "BBB"} and builds(db)[0]["listed"] == 2


def test_a_later_build_keeps_the_first_appearance_and_moves_the_last_fields(db):
    with db.transaction():
        store.insert_build(db, build("07:00"), [stock("AAA", 1, 2.6), stock("BBB", 2, 2.4)])
        # 7:30: BBB is off the list, CCC is new, AAA is second
        late = {"price_at": et(D, 7, 30)}
        assert store.insert_build(db, build("07:30"), [stock("CCC", 1, 3.0, **late),
                                                       stock("AAA", 2, 2.8, active=5, **late)]) == 1
        # 8:00: BBB is back
        assert store.insert_build(db, build("08:00", matched=1, listed=1),
                                  [stock("BBB", 1, 2.5, price_at=et(D, 8, 0))]) == 0
    assert [(b["slot"], b["first_time"]) for b in builds(db)] == [("07:00", 2), ("07:30", 1), ("08:00", 0)]
    aaa, bbb, ccc = (movers(db)[s] for s in ("AAA", "BBB", "CCC"))
    assert (aaa["first_slot"], aaa["first_rank"], aaa["first_price"], aaa["first_price_at"]) == (
        "07:00", 1, Decimal("2.6"), et(D, 7, 0))
    assert (aaa["last_slot"], aaa["last_rank"], aaa["last_price"], aaa["last_price_at"], aaa["last_active"]) == (
        "07:30", 2, Decimal("2.8"), et(D, 7, 30), 5)
    assert float(aaa["first_move"]) == pytest.approx(0.3) and float(aaa["last_move"]) == pytest.approx(0.4)
    assert aaa["slots"] == ["07:00", "07:30"]
    assert (bbb["first_slot"], bbb["first_price"], bbb["last_slot"], bbb["last_price"], bbb["slots"]) == (
        "07:00", Decimal("2.4"), "08:00", Decimal("2.5"), ["07:00", "08:00"])  # dropped off and came back
    assert (ccc["first_slot"], ccc["first_rank"], ccc["slots"]) == ("07:30", 1, ["07:30"])


def test_the_open_rows_are_measured_from_the_first_price_and_a_day_closes_once_none_is_open(db):
    with db.transaction():
        store.insert_build(db, build("07:00"), [stock("AAA", 1, 2.6), stock("BBB", 2, 2.4)])
        store.insert_build(db, build("07:30", listed=1), [stock("AAA", 1, 2.8)])
    assert store.days_to_settle(db, J) == [] and store.open_rows(db, J) == []
    assert store.days_to_settle(db, D) == [D]
    rows = store.open_rows(db, D)
    assert [(r["symbol"], r["result_day"], r["base_day"], r["price"]) for r in rows] == [
        ("AAA", D, J, Decimal("2.6")), ("BBB", D, J, Decimal("2.4"))]
    store.settle_row(db, rows[0]["id"], status="settled", r_high=3.9, high_change=0.5, up30=True, up50=True)
    assert store.close_day(db, D) is False  # BBB is still open
    store.settle_row(db, rows[1]["id"], status="no_price")
    assert store.close_day(db, D) is True
    assert all(b["settled_at"] is not None for b in builds(db))  # both builds of the day
    assert store.close_day(db, D) is False and store.days_to_settle(db, D) == []
    with pytest.raises(ValueError, match="unknown premarket_movers columns: first_price"):
        store.settle_row(db, rows[0]["id"], first_price=1.0)


def test_a_day_whose_builds_listed_nothing_closes_without_rows(db):
    with db.transaction():
        assert store.insert_build(db, build("07:00", matched=0, listed=0), []) == 0
    assert store.open_rows(db, D) == [] and store.close_day(db, D) is True
```

`tests/integration/test_schema.py`, after the extended tables' two tests:

```python
MOVER_BUILD = (
    "insert into premarket_mover_builds (day, slot, base_day, cutoff, universe, answered, matched, listed, first_time)"
    " values ('2026-12-08', '07:00', '2026-12-07', '2026-12-08 12:01+00', 5600, 5400, 6, 6, 6)"
)
MOVER_ROW = (
    "insert into premarket_movers (day, symbol, base_close, first_slot, first_rank, first_price, first_price_at,"
    " first_move, last_slot, last_rank, last_price, last_price_at, last_move, last_active, slots)"
    " values ('2026-12-08', %(symbol)s, 0.3124, %(slot)s, %(rank)s, 0.7751, '2026-12-08 12:30+00', 1.48,"
    " %(slot)s, %(rank)s, 0.7751, '2026-12-08 12:30+00', 1.48, 6, array[%(slot)s::text])"
)


def test_a_mover_is_one_row_per_stock_per_day_and_goes_with_its_first_build(db):
    db.execute(MOVER_BUILD)
    db.execute(MOVER_ROW, {"symbol": "AAA", "slot": "07:00", "rank": 1})  # status defaults to 'open'
    for symbol, slot, rank, error in [
        ("AAA", "07:00", 2, psycopg.errors.UniqueViolation),  # one row per stock per day
        ("BBB", "07:00", 31, psycopg.errors.CheckViolation),
        ("BBB", "07:00", 0, psycopg.errors.CheckViolation),
        ("BBB", "07:30", 1, psycopg.errors.ForeignKeyViolation),  # no 7:30 build that day
    ]:
        with pytest.raises(error):
            db.execute(MOVER_ROW, {"symbol": symbol, "slot": slot, "rank": rank})
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute("update premarket_movers set status = 'late'")
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(MOVER_BUILD.replace("'07:00'", "'07:15'"))
    with pytest.raises(psycopg.errors.UniqueViolation):
        db.execute(MOVER_BUILD)  # one build per day and slot
    db.execute("delete from premarket_mover_builds")
    assert db.execute("select count(*) as n from premarket_movers").fetchone()["n"] == 0
```

and `test_premarket_mover_tables_are_owner_read_pipeline_write(owned_db)`: the body of
`test_extended_tables_are_owner_read_pipeline_write` with `MOVER_BUILD`, `MOVER_ROW` (`AAA`, `07:00`, rank 1), the
tables `premarket_mover_builds` and `premarket_movers`, and the owner's refused insert
`MOVER_BUILD.replace("'07:00'", "'07:30'")`.

- [ ] **Step 2: Run them to see them fail**

Run: `... uv run pytest -q tests/integration/test_movers_store.py` and
`... uv run pytest -q tests/integration/test_schema.py -k mover` — Expected: FAIL (`No module named
'advisor.movers'`; `relation "premarket_mover_builds" does not exist`).

- [ ] **Step 3: Write the migration** `supabase/migrations/0030_premarket_movers.sql`

A header comment in 0026's style (what the page is, the five builds, one row per build and one per stock per day,
"Nothing here places an order", the spec's path, the units line: `first_move`, `last_move`, `high_change` and
`close_change` are fractions, `base_dollar` is US dollars). Then the two `create table` statements exactly as the
spec's section 14 gives them, comments included. Then RLS as 0026's last seven lines with the new names:
`enable row level security` on both; `owner_read` for `select to authenticated using ((select public.is_owner()))`
on both; `pipeline_write` `for all to pipeline_rw using (true) with check (true)` on both;
`grant select, insert, update, delete on premarket_mover_builds, premarket_movers to pipeline_rw`.

- [ ] **Step 4: Implement the store** as the Interfaces block says. Module docstring: every SQL statement of the
  Pre-market movers job, tables and migration named, SQL names only from the column tuples. `insert_build`:
  1. insert the build row (`BUILD_COLUMNS`, with `first_time` 0 for now: the column has no default) with
     `on conflict (day, slot) do nothing`; `rowcount != 1` returns `None`;
  2. for each row (checked against `ROW_COLUMNS`), with the build's slot as `slot`:

```sql
insert into premarket_movers (day, symbol, name, base_close, base_dollar,
    first_slot, first_rank, first_price, first_price_at, first_move,
    last_slot, last_rank, last_price, last_price_at, last_move, last_active, slots)
values (%(day)s, %(symbol)s, %(name)s, %(base_close)s, %(base_dollar)s,
    %(slot)s, %(rank)s, %(price)s, %(price_at)s, %(move)s,
    %(slot)s, %(rank)s, %(price)s, %(price_at)s, %(move)s, %(active)s, array[%(slot)s::text])
on conflict (day, symbol) do update set
    last_slot = excluded.last_slot, last_rank = excluded.last_rank, last_price = excluded.last_price,
    last_price_at = excluded.last_price_at, last_move = excluded.last_move, last_active = excluded.last_active,
    slots = premarket_movers.slots || excluded.last_slot
returning first_slot
```

  3. the rows whose returned `first_slot` is this build's slot are the first-time ones (a slot is stored once, so an
     older row never has it); `update premarket_mover_builds set first_time = … where day = … and slot = …`; return
     the count.

  `close_day` follows `advisor.extended.store.close_list`, over the day instead of one list.

- [ ] **Step 5: Run the gate**

Run: `... uv run pytest -q tests/integration/test_movers_store.py tests/integration/test_schema.py` (about 8
minutes: foreground, long timeout) and `uv run ruff check .` — Expected: PASS and clean, except the
`*_owner_read_pipeline_write` tests (the new one included), which fail locally on `set role` and run in CI.

- [ ] **Step 6: Commit** (`feat(movers): migration 0030 and the pre-market movers store`).

---

### Task 2: The reading and the rule

**Files:**
- Create: `pipeline/src/advisor/movers/rule.py`, `pipeline/tests/movers_data.py`,
  `pipeline/tests/unit/test_movers_rule.py`
- Create if Task 1 has not run yet: `pipeline/src/advisor/movers/__init__.py`
- Modify: `pipeline/src/advisor/extended/scan.py` (`reading`, new `traded_reading`, the module docstring)

**Interfaces:**
- Consumes: `advisor.extended.scan`: `Reading`, `Window`, `pre_window(day, cutoff)`, `BAR`; `advisor.extended.rule`:
  `move(r)`, `confirmed(r)`, `dollar_volume(r)`, `MOVE_MIN`; `advisor.spikes.rule`: `PRICE_MIN`, `PRICE_MAX`,
  `TOLERANCE`.
- Produces:
  - `advisor.extended.scan.traded_reading(resp: Mapping[str, Any], base_day: date, window: Window)
    -> tuple[Reading, tuple[datetime, ...]] | None`: what `reading` returns, with the starts (New York time,
    ascending) of the window's traded bars complete at the cutoff; `()` with none (and when the closes are not lined
    up with their times). `reading(resp, base_day, window)` now returns its first part, or `None`.
  - `advisor.movers.rule`: `RECENT_BARS = 6`, `ACTIVE_MIN = 5`;
    `Candidate(reading: Reading, last_active: int)` (frozen dataclass: `last_active` is how many of the last
    `RECENT_BARS` bars had a trade);
    `bar_starts(cutoff: datetime, n: int = RECENT_BARS) -> tuple[datetime, ...]`: the starts, ascending, of the `n`
    five-minute bars most recently complete at `cutoff`;
    `last_active(starts: Collection[datetime], cutoff: datetime) -> int`;
    `candidate(resp, base_day: date, window: Window) -> Candidate | None` (`None` without a base on `base_day`);
    `matched(c: Candidate) -> bool`; `ranked(found: Mapping[str, Candidate]) -> list[str]` (every matched symbol, the
    biggest move first, moves equal to 10 decimals tie, ties by symbol A to Z).
  - `tests/movers_data.py`: `J = date(2026, 12, 7)`, `D = date(2026, 12, 8)`;
    `et(day, hh, mm, ss=0) -> datetime` (New York time);
    `answer(base: float, bars: Sequence[tuple[int, int, float]], *, volume: float | None = 200_000.0,
    day: date = D, base_day: date = J) -> dict`: one symbol's spark response (the shape `premarket` builds in
    `tests/integration/test_extended_job_db.py`: `meta`, `timestamp`, `indicators.quote[0].close`) whose
    `regularMarketPrice` is `base`
    at 4:00 PM New York on `base_day`, with `previousClose` `base`, `shortName` "Synthetic",
    `regularMarketVolume` `volume` (left out when `None`), and one bar per `(hh, mm, close)` on `day`;
    `every5(start: tuple[int, int], end: tuple[int, int], close: float) -> list[tuple[int, int, float]]`: a bar
    every five minutes from `start` to `end`, both included.

- [ ] **Step 1: Write the failing tests** (`tests/unit/test_movers_rule.py`; `W = pre_window(D, et(D, 7, 31))`, an
  on-time 7:30 build)

```python
CNEY = answer(0.3124, [(6, 55, 0.3733), (7, 0, 0.45), (7, 5, 0.52), (7, 10, 0.60), (7, 15, 0.66), (7, 20, 0.72),
                       (7, 25, 0.7751), (7, 30, 0.80)], volume=201_000.0)  # the spec's stock, as a made-up answer


def test_the_constants_are_the_specs():
    assert (rule.RECENT_BARS, rule.ACTIVE_MIN) == (6, 5)
    assert (old.MOVE_MIN, old.CONFIRM, old.CONFIRM_OF, old.MOVE_CHECK, old.TOP) == (0.10, 2, 3, 3.0, 30)
    assert (old.PARTIAL_BELOW, old.FAILED_BELOW, old.UP30_X, old.UP50_X) == (0.80, 0.20, 1.30, 1.50)
    assert (PRICE_MIN, PRICE_MAX) == (0.20, 20.0)  # `old` is advisor.extended.rule


def test_traded_reading_is_readings_reading_with_the_traded_bars_starts():
    got, starts = traded_reading(CNEY, J, W)
    assert got == reading(CNEY, J, W)
    assert starts == (et(D, 6, 55), *(et(D, 7, m) for m in range(0, 30, 5)))  # the 7:30 bar is still forming
    quiet = answer(2.00, [])
    assert traded_reading(quiet, J, W) == (reading(quiet, J, W), ())
    assert traded_reading({"meta": {}}, J, W) is None


def test_the_last_six_bars_are_the_ones_most_recently_complete_at_the_cutoff():
    on_time = tuple(et(D, 7, m) for m in (0, 5, 10, 15, 20, 25))
    assert bar_starts(et(D, 7, 31)) == bar_starts(et(D, 7, 30)) == bar_starts(et(D, 7, 34, 59)) == on_time
    assert bar_starts(et(D, 7, 44)) == tuple(et(D, 7, m) for m in (10, 15, 20, 25, 30, 35))  # a late build
    assert bar_starts(et(D, 7, 1))[0] == et(D, 6, 30)


def test_the_stock_that_started_it_is_not_listed_at_7_00_and_is_at_7_30():
    at_7 = candidate(CNEY, J, pre_window(D, et(D, 7, 1)))
    assert (at_7.reading.price, at_7.reading.active, at_7.last_active) == (0.3733, 1, 1)
    assert move(at_7.reading) == pytest.approx(0.195, abs=0.001) and not matched(at_7)  # one bar, up 19.5%
    at_730 = candidate(CNEY, J, W)
    assert (at_730.reading.price, at_730.reading.price_at, at_730.reading.active, at_730.last_active) == (
        0.7751, et(D, 7, 30), 7, 6)
    assert move(at_730.reading) == pytest.approx(1.481, abs=0.001) and matched(at_730)
    assert dollar_volume(at_730.reading) == pytest.approx(62_792.4)  # under $250,000 the day before: no floor


@pytest.mark.parametrize(("empty", "active", "listed"), [((), 6, True), ((10,), 5, True), ((10, 20), 4, False)])
def test_a_trade_in_five_of_the_last_six_bars_is_enough(empty, active, listed):
    bars = [(7, m, 2.40) for m in range(0, 30, 5) if m not in empty]
    got = candidate(answer(2.00, bars), J, W)
    assert got.last_active == active and matched(got) is listed


def test_at_a_late_cutoff_the_six_bars_move_with_it():
    late = pre_window(D, et(D, 7, 44))
    early = every5((7, 0), (7, 25), 2.40)  # traded from 7:00 to 7:25, then went quiet
    got = candidate(answer(2.00, early), J, late)
    assert got.last_active == 4 and not matched(got)  # of 7:10 to 7:35, the 7:30 and 7:35 bars are empty
    got = candidate(answer(2.00, [*early, (7, 30, 2.40), (7, 35, 2.40), (7, 40, 9.99)]), J, late)
    assert (got.last_active, got.reading.price, got.reading.price_at) == (6, 2.40, et(D, 7, 40)) and matched(got)


def test_the_forming_bar_and_the_live_tick_count_for_nothing():
    resp = answer(2.00, [(7, 0, 2.40), (7, 5, 2.40), (7, 10, 2.40), (7, 15, 2.40), (7, 30, 2.60)])
    resp["timestamp"].append(int(et(D, 7, 31, 12).timestamp()))  # Yahoo's live tick, off the 5-minute grid
    resp["indicators"]["quote"][0]["close"].append(2.60)
    got = candidate(resp, J, pre_window(D, et(D, 7, 31, 30)))
    assert (got.last_active, got.reading.price) == (4, 2.40) and not matched(got)


@pytest.mark.parametrize(("base", "price", "listed"), [
    (0.20, 0.22, True), (0.19, 0.25, False), (20.0, 22.0, True), (20.01, 30.0, False),  # the band is yesterday's close
    (2.00, 2.20, True), (2.00, 2.19, False),  # exactly +10% is in
])
def test_the_price_band_and_the_ten_percent_move(base, price, listed):
    assert matched(candidate(answer(base, every5((7, 0), (7, 25), price)), J, W)) is listed


def test_one_stray_print_cannot_list_a_stock_and_there_is_no_dollar_floor():
    stray = [*every5((7, 0), (7, 20), 2.02), (7, 25, 2.60)]  # 1 of the last 3 traded bars is 10% up
    assert not matched(candidate(answer(2.00, stray), J, W))
    for volume in (100.0, None):  # US$200 traded yesterday, or no volume from Yahoo at all
        got = candidate(answer(2.00, every5((7, 0), (7, 25), 2.40), volume=volume), J, W)
        assert matched(got) and dollar_volume(got.reading) == (None if volume is None else 200.0)


def test_no_close_on_the_session_before_is_no_candidate():
    stale = answer(2.00, every5((7, 0), (7, 25), 2.40), base_day=date(2026, 12, 4))  # last traded on Friday
    assert candidate(stale, J, W) is None


def test_ranked_is_by_move_then_symbol_and_only_the_matched():
    def c(base: float, price: float) -> Candidate:
        return candidate(answer(base, every5((7, 0), (7, 25), price)), J, W)

    found = {"BBB": c(2.00, 2.60), "AAA": c(1.00, 1.30), "CCC": c(1.00, 1.50), "FLAT": c(2.00, 2.05)}
    assert ranked(found) == ["CCC", "AAA", "BBB"]
```

- [ ] **Step 2: Run them to see them fail**

Run: `... uv run pytest -q tests/unit/test_movers_rule.py` — Expected: FAIL (`No module named 'advisor.movers.rule'`,
or `cannot import name 'traded_reading'`).

- [ ] **Step 3: Implement `traded_reading`** in `scan.py`: move `reading`'s body into it, returning the Reading and
  the sorted starts (`(found, ())` on each path where `reading` returned the base alone); `reading` becomes a
  two-line wrapper. Nothing else in the file changes; the docstring gains one sentence on the starts.

- [ ] **Step 4: Implement `advisor.movers.rule`.** Module docstring: the rule in the spec's words (calls 1 and 2),
  that the old lists' `ACTIVE_MIN` and dollar floor are not used here, display only, the spec's path.
  `bar_starts` floors the cutoff to the five-minute grid in New York time and steps back `n` bars. `matched` is:
  `PRICE_MIN <= base_close <= PRICE_MAX`, a price, `move >= MOVE_MIN - TOLERANCE`, `last_active >= ACTIVE_MIN` and
  `confirmed(reading)`.

- [ ] **Step 5: Run the gate** (all unit tests, no database): the Step 2 command plus every existing test that reads
  through `scan.reading`, none of them edited:
  `... uv run pytest -q tests/unit/test_movers_rule.py tests/unit/test_extended_scan.py tests/unit/test_extended_rule.py
  tests/unit/test_extended_job.py tests/unit/test_extended_forecast_job.py tests/unit/test_afterhours_job.py
  tests/unit/test_afterhours_parity.py` and `uv run ruff check .` — Expected: PASS and clean; `git diff --stat` shows
  no existing test file.

- [ ] **Step 6: Commit** (`feat(movers): the 5-of-6 activity rule and the reading it needs`).

---

### Task 3: The job: the open slot, the build, the settle

**Files:**
- Create: `pipeline/src/advisor/movers/job.py`, `pipeline/tests/unit/test_movers_job.py`,
  `pipeline/tests/integration/test_movers_job_db.py`

**Interfaces:**
- Consumes: Task 1's store; Task 2's `candidate`, `ranked`, `Candidate` and `tests/movers_data.py`;
  `advisor.extended.job`: the types `Scanner`, `Clock`, `BarFetch`; `advisor.runners.live.Splits`;
  `advisor.daytrade.scan.Listing(symbol, market, name=None)`;
  `advisor.extended.scan`: `Scan`, `pre_window`, `yahoo_scan`; `advisor.extended.rule`: `move`, `dollar_volume`,
  `split_between`, `MOVE_CHECK`, `TOP`, `PARTIAL_BELOW`, `FAILED_BELOW`, `TOLERANCE`;
  `advisor.extended.job.row_result(row, bars, events, gave_up) -> dict` (the settle maths: `{}` leaves a row open);
  `advisor.spikes.evening.evening_j`, `advisor.spikes.live.GIVE_UP` (5);
  `advisor.schedule`: `market_close_et`, `previous_sessions`, `sessions_after`; `repo.daytrade_listings`;
  `runner_splits(training_download, today)`; `YFinanceBars().fetch`; `advisor.daytrade.bars`: `OPEN`, `YahooClient`.
- Produces:
  - `SLOTS = ("07:00", "07:30", "08:00", "08:30", "09:00")`, `LAST_START = time(9, 15)`,
    `MISSING = "tables missing: apply migration 0030"`.
  - `Due(day: date, slot: str, base_day: date, cutoff: datetime)` (frozen dataclass) with `label` =
    `"2026-12-08 07:30"`.
  - `due_build(now_utc: datetime) -> Due | None`: on a US session day, from 7:00 to before 9:15 AM New York time, the
    slot whose half hour `now_utc` is in (the 9:00 slot ends at 9:15), based on the session before, with
    `cutoff = now_utc`; otherwise `None`.
  - `list_rows(due: Due, found: Mapping[str, Candidate], names: Mapping[str, str | None],
    events: Mapping[str, SplitEvents] | None) -> tuple[dict, list[dict]]`: the counts
    `{"matched", "dropped_split", "listed"}` and the store's rows (`ROW_COLUMNS` keys), nothing written.
  - `build(conn, due: Due, universe: Sequence[Listing], scanner: Scanner, splits: Splits, now: Clock) -> dict`
  - `settle(conn, now_utc: datetime, fetch_bars: BarFetch, splits: Splits) -> dict`
  - `run_job(conn, now_utc, *, scanner=None, fetch_bars=None, splits=None, now=None, clock=time.monotonic) -> dict`
  - `main() -> int`: `python -m advisor.movers.job` with `DATABASE_URL`; prints one JSON line.
  - **The summary.** Always: `settled`, `void`, `no_price`, `open`, `days_settled`, `built`, `seconds`. `built` is
    the label stored, else `None` with one of `skipped` (`"nothing due"`, or `"<label> is stored"`) or `failed`
    (`"no active US stocks in symbols"`, `"the scan ran past the 9:30 open"`,
    `"Yahoo answered for only X of U stocks"`). After a scan: `universe`, `answered`, `partial`; after a rule pass:
    `matched`, `dropped_split`, `listed`, `first_time`. When they happen: `failed_requests`, `scan_stopped`,
    `split_error`, `split_unchecked`, `settle_error`, `settle_split_error`, `settle_unchecked` (the old job's keys
    and meanings).
  - **Exit codes.** 1 when the summary has `failed`, else 0. `psycopg.errors.UndefinedTable` prints
    `{"skipped": MISSING}` and exits 0. Any other error is raised.

- [ ] **Step 1: Write the failing unit tests** (`tests/unit/test_movers_job.py`)

```python
@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # Tuesdays: New York on EST, then on EDT
@pytest.mark.parametrize(("hh", "mm", "slot"), [
    (6, 59, None), (7, 0, "07:00"), (7, 29, "07:00"), (7, 30, "07:30"), (7, 59, "07:30"), (8, 0, "08:00"),
    (8, 30, "08:30"), (9, 0, "09:00"), (9, 14, "09:00"), (9, 15, None), (9, 30, None), (16, 35, None),
])
def test_the_slot_open_at_each_edge_in_both_dst_offsets(day, hh, mm, slot):
    now = et(day, hh, mm).astimezone(UTC)
    got = due_build(now)
    assert (got and got.slot) == slot
    assert got is None or (got.day, got.cutoff, got.label) == (day, now, f"{day.isoformat()} {slot}")


@pytest.mark.parametrize(("now", "slot"), [
    (datetime(2026, 12, 8, 11, 1, tzinfo=UTC), None),  # 6:01 AM EST: summer's 7:01 start, in winter
    (datetime(2026, 12, 8, 12, 1, tzinfo=UTC), "07:00"),
    (datetime(2026, 12, 8, 14, 1, tzinfo=UTC), "09:00"),
    (datetime(2026, 7, 7, 11, 1, tzinfo=UTC), "07:00"),
    (datetime(2026, 7, 7, 13, 31, tzinfo=UTC), None),  # 9:31 AM EDT
    (datetime(2026, 7, 7, 14, 1, tzinfo=UTC), None),  # 10:01 AM EDT: winter's 9:01 start, in summer
])
def test_a_start_in_the_other_offsets_hour_is_judged_on_new_york_time(now, slot):
    got = due_build(now)
    assert (got and got.slot) == slot


@pytest.mark.parametrize(("day", "base"), [
    (date(2026, 12, 7), date(2026, 12, 4)),  # Monday: from Friday's close
    (date(2026, 11, 27), date(2026, 11, 25)),  # the day after Thanksgiving, a 1:00 PM close: from Wednesday's
    (date(2026, 7, 6), date(2026, 7, 2)),  # after the Friday July 3 holiday
])
def test_the_base_day_is_the_session_before(day, base):
    now = et(day, 8, 1).astimezone(UTC)
    assert due_build(now) == Due(day, "08:00", base, now)


@pytest.mark.parametrize("day", [date(2026, 11, 26), date(2026, 12, 5), date(2026, 12, 6)])  # Thanksgiving, Sat, Sun
def test_nothing_is_built_on_a_day_without_a_session(day):
    assert due_build(et(day, 8, 1).astimezone(UTC)) is None


DUE = Due(D, "07:30", J, et(D, 7, 31))


def cand(base: float, price: float, *, active: int = 6, volume: float | None = 30_000.0,
         name: str | None = "Yahoo Name") -> Candidate:
    return Candidate(Reading(base, et(J, 16, 0), base, volume, name, price, et(D, 7, 30), 7, (price,) * 3), active)


def test_a_builds_rows_are_the_matched_stocks_ranked_by_move():
    found = {"BBB": cand(2.0, 2.6), "AAA": cand(1.0, 1.5, name=None, volume=None), "BIG": cand(30.0, 40.0),
             "FLAT": cand(2.0, 2.05), "QUIET": cand(2.0, 2.6, active=4)}
    counts, rows = list_rows(DUE, found, {"AAA": "Aaa Inc.", "BBB": "Bbb Inc."}, {})
    assert counts == {"matched": 2, "dropped_split": 0, "listed": 2}
    assert rows[0] == {"day": D, "symbol": "AAA", "name": "Aaa Inc.", "base_close": 1.0, "base_dollar": None,
                       "rank": 1, "price": 1.5, "price_at": et(D, 7, 30), "move": pytest.approx(0.5), "active": 6}
    assert (rows[1]["symbol"], rows[1]["rank"], rows[1]["name"], rows[1]["base_dollar"]) == (
        "BBB", 2, "Yahoo Name", 60_000.0)


def test_only_the_top_thirty_are_kept_and_a_split_is_dropped_before_the_cut():
    found = {f"S{k:02d}": cand(1.0, 1.2 + k / 100) for k in range(32)}
    events = {"S31": [(D, 0.1)], "S30": [(J, 0.1)]}  # dated today: dropped; dated on the base day: kept
    counts, rows = list_rows(DUE, found, {}, events)
    assert counts == {"matched": 32, "dropped_split": 1, "listed": 30}
    assert [r["rank"] for r in rows] == list(range(1, 31))
    assert (rows[0]["symbol"], rows[-1]["symbol"]) == ("S30", "S01")


def test_without_a_split_check_only_a_move_of_300_percent_or_more_is_dropped():
    found = {"AAA": cand(1.0, 1.5), "HUGE": cand(0.5, 12.5), "EDGE": cand(1.0, 4.0), "BIG": cand(1.0, 3.9)}
    counts, rows = list_rows(DUE, found, {}, None)  # the split check failed
    assert [r["symbol"] for r in rows] == ["BIG", "AAA"] and counts["dropped_split"] == 2
    counts, rows = list_rows(DUE, found, {}, {"HUGE": []})  # it answered for HUGE alone: EDGE (+300%) is unchecked
    assert [r["symbol"] for r in rows] == ["HUGE", "BIG", "AAA"] and counts["dropped_split"] == 1


def test_a_scan_that_ends_at_the_open_writes_nothing_and_fails():
    def splits(symbols):
        raise AssertionError("not asked after a scan past the open")

    answers = {"AAA": answer(2.00, every5((8, 30), (8, 55), 2.40))}
    got = build(None, Due(D, "09:00", J, et(D, 9, 14)), [Listing("AAA", Market.US, "Aaa Inc.")],
                lambda symbols: Scan(answers), splits, lambda: et(D, 9, 30))  # conn None: any write would fail
    assert got == {"built": None, "universe": 1, "answered": 1, "partial": False,
                   "failed": "the scan ran past the 9:30 open"}
```

and `main`'s three tests, as `tests/unit/test_extended_job.py` has them for the old job (`monkeypatch` `job.connect`
and `job.run_job`): one JSON line and exit 0 for `{"built": None, "skipped": "nothing due"}` and
`{"built": "2026-12-08 07:30", "listed": 8}`, exit 1 for
`{"built": None, "failed": "Yahoo answered for only 10 of 5600 stocks"}`; `UndefinedTable` prints
`{"skipped": "tables missing: apply migration 0030"}` and exits 0; a `RuntimeError` is raised.

- [ ] **Step 2: Write the failing database tests** (`tests/integration/test_movers_job_db.py`)

Helpers as `tests/integration/test_extended_job_db.py` has them, copied and renamed: the `Calls` fakes class
(`scanner`, `split_fetch`, `fetch_bars`, each recording what it was asked; `events`, `bars`, `split_error`),
`universe(db, symbols)`, `bar(symbol, day, high, close)`, and
`run(db, now, calls, scan_ends=None)` = `job.run_job(db, now.astimezone(UTC), scanner=…, fetch_bars=…, splits=…,
now=lambda: scan_ends or now, clock=lambda: 50.0)`; `builds(db)` and `movers(db)` as in Task 1's test file.

```python
ANSWERS = {
    # up 20% from 6:30, under +10% from 8:00, up 30% again from 8:30
    "ZUP": answer(2.00, [*every5((6, 30), (7, 55), 2.40), *every5((8, 0), (8, 25), 2.10),
                         *every5((8, 30), (8, 55), 2.60)], volume=3_000_000.0),
    # the spec's stock: one trade at 6:55, then every bar
    "ZCN": answer(0.3124, [(6, 55, 0.3733), (7, 0, 0.45), (7, 5, 0.52), (7, 10, 0.60), (7, 15, 0.66), (7, 20, 0.72),
                           (7, 25, 0.7751), *every5((7, 30), (8, 55), 0.80)], volume=201_000.0),
    "ZFLAT": answer(3.00, every5((6, 30), (8, 55), 3.00)),
    "ZBIG": answer(30.00, every5((6, 30), (8, 55), 40.00)),  # above the band
}
SETTLE_KEYS = ("settled", "void", "no_price", "open", "days_settled")


def test_a_morning_of_builds_keeps_each_first_appearance_and_settles_from_it(db):
    universe(db, ANSWERS)
    calls = Calls(ANSWERS)

    got = run(db, et(D, 7, 1), calls)  # the 7:00 list: ZCN has one traded bar and is not on it
    assert got == {"settled": 0, "void": 0, "no_price": 0, "open": 0, "days_settled": 0,
                   "built": "2026-12-08 07:00", "universe": 4, "answered": 4, "partial": False, "matched": 1,
                   "dropped_split": 0, "listed": 1, "first_time": 1, "seconds": 0.0}
    assert calls.splits == [["ZUP"]]

    again = run(db, et(D, 7, 10), calls)  # an extra start in the same slot
    assert (again["built"], again["skipped"]) == (None, "2026-12-08 07:00 is stored") and len(calls.scans) == 1

    run(db, et(D, 7, 44), calls)  # late in the 7:30 slot: built, with its real time
    # no start between 8:00 and 8:30: that list is missed and never built
    run(db, et(D, 8, 31), calls)  # ZUP is under +10%: off the list
    got = run(db, et(D, 9, 1), calls)  # ... and back on it
    assert (got["built"], got["listed"], got["first_time"]) == ("2026-12-08 09:00", 2, 0)
    assert run(db, et(D, 9, 15), calls)["skipped"] == "nothing due" and len(calls.scans) == 4

    assert [(b["slot"], b["listed"], b["first_time"]) for b in builds(db)] == [
        ("07:00", 1, 1), ("07:30", 2, 1), ("08:30", 1, 0), ("09:00", 2, 0)]
    assert (builds(db)[1]["cutoff"], builds(db)[1]["base_day"]) == (et(D, 7, 44), J)
    zup, zcn = movers(db)["ZUP"], movers(db)["ZCN"]
    assert (zup["first_slot"], zup["first_rank"], zup["first_price"], zup["first_price_at"]) == (
        "07:00", 1, Decimal("2.4"), et(D, 7, 0))
    assert (zup["last_slot"], zup["last_rank"], zup["last_price"], zup["last_price_at"]) == (
        "09:00", 2, Decimal("2.6"), et(D, 9, 0))
    assert zup["slots"] == ["07:00", "07:30", "09:00"] and float(zup["base_dollar"]) == 6_000_000.0
    assert (zcn["first_slot"], zcn["first_rank"], zcn["first_price"], zcn["first_price_at"], zcn["last_active"]) == (
        "07:30", 1, Decimal("0.8"), et(D, 7, 40), 6)
    assert float(zcn["first_move"]) == pytest.approx(0.80 / 0.3124 - 1)
    assert zcn["slots"] == ["07:30", "08:30", "09:00"] and float(zcn["base_dollar"]) == pytest.approx(62_792.4)
    assert zcn["name"] == "Synthetic"

    # 4:29 PM: the close was 29 minutes ago; 4:35 PM: each stock is measured from its first-listed price
    assert run(db, et(D, 16, 29), calls)["settled"] == 0 and calls.fetches == []
    calls.bars = [bar("ZUP", D, 3.60, 2.50), bar("ZCN", D, 1.00, 0.70)]
    got = run(db, et(D, 16, 35), calls)
    assert {k: got[k] for k in SETTLE_KEYS} == {"settled": 2, "void": 0, "no_price": 0, "open": 0, "days_settled": 1}
    assert (got["built"], got["skipped"]) == (None, "nothing due")
    zup, zcn = movers(db)["ZUP"], movers(db)["ZCN"]
    assert (zup["status"], zup["up30"], zup["up50"]) == ("settled", True, True)  # 3.60 is 1.5 x 2.40, 1.38 x 2.60
    assert float(zup["high_change"]) == pytest.approx(0.5)
    assert float(zup["close_change"]) == pytest.approx(2.5 / 2.4 - 1)
    assert (zcn["up30"], zcn["up50"]) == (False, False) and float(zcn["close_change"]) == pytest.approx(-0.125)
    assert all(b["settled_at"] is not None for b in builds(db))


def test_a_morning_run_settles_the_day_before_first_and_then_builds(db):
    universe(db, ["ZUP"])
    calls = Calls({"ZUP": ANSWERS["ZUP"]})
    assert run(db, et(D, 7, 1), calls)["listed"] == 1  # Tuesday's list; no evening run follows
    nxt = date(2026, 12, 9)
    calls.answers = {"ZUP": answer(2.00, every5((6, 30), (6, 55), 2.40), day=nxt, base_day=D)}
    calls.bars = [bar("ZUP", D, 3.00, 2.50)]
    got = run(db, et(nxt, 7, 1), calls)  # Wednesday 7:01 AM
    assert (got["settled"], got["days_settled"], got["built"]) == (1, 1, "2026-12-09 07:00")
    assert [(r["day"], r["status"]) for r in db.execute("select day, status from premarket_movers order by day")] == [
        (D, "settled"), (nxt, "open")]  # one row per stock per day


WED, BLACK_FRI, MON = date(2026, 11, 25), date(2026, 11, 27), date(2026, 11, 30)


def test_each_settle_status_and_a_one_pm_close(db):
    answers = {s: answer(2.00, every5((7, 30), (7, 55), 2.40), day=BLACK_FRI, base_day=WED)
               for s in ("ZOK", "ZSPLIT", "ZGONE", "ZWAIT")}
    universe(db, answers)
    calls = Calls(answers)
    assert run(db, et(BLACK_FRI, 8, 1), calls)["listed"] == 4 and builds(db)[0]["base_day"] == WED
    # the split shows in Yahoo's events only after the listing
    calls.events = {"ZSPLIT": [(BLACK_FRI, 0.1)]}
    calls.bars = [bar("ZOK", BLACK_FRI, 2.88, 2.30), bar("ZSPLIT", BLACK_FRI, 30.0, 28.0)]
    assert run(db, et(BLACK_FRI, 13, 29), calls)["open"] == 0 and calls.fetches == []  # 29 minutes after the close
    got = run(db, et(BLACK_FRI, 13, 30), calls)
    assert {k: got[k] for k in SETTLE_KEYS} == {"settled": 1, "void": 1, "no_price": 0, "open": 2, "days_settled": 0}
    zok, zsplit = movers(db)["ZOK"], movers(db)["ZSPLIT"]
    assert (zok["status"], zok["up30"]) == ("settled", False) and float(zok["high_change"]) == pytest.approx(0.2)
    assert (zsplit["status"], zsplit["r_high"]) == ("void", None)
    # Monday: ZGONE traded, but not on Friday: no price. ZWAIT has no bar at all and waits
    calls.bars.append(bar("ZGONE", MON, 2.0, 1.9))
    got = run(db, et(MON, 16, 35), calls)
    assert (got["no_price"], got["open"], got["days_settled"]) == (1, 1, 0)
    # ... until five sessions have passed (Fri Dec 4): no price, and the morning is settled
    assert run(db, et(date(2026, 12, 3), 16, 35), calls)["open"] == 1
    got = run(db, et(date(2026, 12, 4), 16, 35), calls)
    assert (got["no_price"], got["open"], got["days_settled"]) == (1, 0, 1)
    assert [movers(db)[s]["status"] for s in ("ZGONE", "ZWAIT")] == ["no_price", "no_price"]


def test_too_few_answers_fail_the_build_and_a_later_start_in_the_slot_builds_it_as_partial(db):
    answers = {f"Z{k:02d}": answer(2.00, every5((6, 30), (6, 55), 2.40)) for k in range(10)}
    universe(db, [*answers, *(f"NONE{k:02d}" for k in range(41))])  # 10 of 51 answered
    got = run(db, et(D, 7, 1), Calls(answers))
    assert (got["built"], got["failed"]) == (None, "Yahoo answered for only 10 of 51 stocks") and builds(db) == []
    db.execute("delete from symbols where symbol between 'NONE05' and 'NONE40'")  # 10 of 15
    got = run(db, et(D, 7, 2), Calls(answers))  # nothing marks the failed attempt: the open slot is built as usual
    assert (got["built"], got["universe"], got["answered"], got["partial"], got["listed"]) == (
        "2026-12-08 07:00", 15, 10, True, 10)
    assert builds(db)[0]["partial"] is True


def test_a_scan_that_runs_past_the_open_stores_nothing(db):
    universe(db, ANSWERS)
    calls = Calls(ANSWERS)
    got = run(db, et(D, 9, 14), calls, scan_ends=et(D, 9, 30))
    assert got["failed"] == "the scan ran past the 9:30 open" and builds(db) == [] and calls.splits == []
    assert run(db, et(D, 9, 14), calls, scan_ends=et(D, 9, 29))["built"] == "2026-12-08 09:00"


def test_a_build_that_lists_nothing_is_stored_and_its_morning_settles_without_asking_yahoo(db):
    quiet = {s: ANSWERS[s] for s in ("ZFLAT", "ZBIG")}
    universe(db, quiet)
    calls = Calls(quiet)
    got = run(db, et(D, 7, 1), calls)
    assert (got["built"], got["matched"], got["listed"], got["first_time"]) == ("2026-12-08 07:00", 0, 0, 0)
    assert calls.splits == []  # nothing matched: nothing to check
    assert run(db, et(D, 16, 35), calls)["days_settled"] == 1 and calls.fetches == []
    assert builds(db)[0]["settled_at"] is not None


def test_a_failed_split_check_drops_nothing_at_the_build_and_waits_at_the_settle(db):
    universe(db, ANSWERS)
    calls = Calls(ANSWERS, split_error=RuntimeError("Yahoo down"))
    got = run(db, et(D, 7, 44), calls)
    assert (got["split_error"], got["listed"], got["dropped_split"]) == ("RuntimeError: Yahoo down", 2, 0)
    calls.bars = [bar("ZUP", D, 3.60, 2.50), bar("ZCN", D, 1.00, 0.70)]
    got = run(db, et(D, 16, 35), calls)
    assert (got["settled"], got["open"], got["settle_split_error"]) == (0, 2, "RuntimeError: Yahoo down")


def test_without_the_tables_the_job_raises_undefined_table_before_any_fetch(db):
    universe(db, ANSWERS)
    db.execute("drop table premarket_movers, premarket_mover_builds")
    calls = Calls(ANSWERS)
    with pytest.raises(psycopg.errors.UndefinedTable):
        run(db, et(D, 7, 1), calls)
    assert calls.scans == [] and calls.fetches == []
```

- [ ] **Step 3: Run them to see them fail**

Run: `... uv run pytest -q tests/unit/test_movers_job.py tests/integration/test_movers_job_db.py` — Expected: FAIL
(`No module named 'advisor.movers.job'`).

- [ ] **Step 4: Implement `due_build`, `list_rows` and `build`.** Module docstring in the old job's style: the five
  slots and their windows, late and missed builds, stored once, the two failures, the settle, the summary and exit
  codes, display only, the spec's path. `build` is `advisor.extended.job.build` for one list, with these
  differences and nothing else:
  - each answer is read with `candidate(resp, due.base_day, pre_window(due.day, due.cutoff))`, behind the same
    per-symbol `try` (a shape not foreseen is logged and skipped); `answered` is the candidates;
  - the order of the checks is the old one: scan, count, `now() >= 9:30 AM New York on due.day` fails, under
    `FAILED_BELOW` fails, then the split check for `ranked(found)` (an error leaves `events = None` and is named);
  - `list_rows` drops as the old one does (a split dated after `due.base_day` and on or before `due.day`; an
    unchecked stock only at `MOVE_CHECK` or more) and keeps the first `TOP`; `base_dollar` is
    `dollar_volume(reading)` (None without a volume); the name is Yahoo's, else the universe's;
  - one transaction: `store.insert_build(conn, {...BUILD_COLUMNS...}, rows)`. `None` (another run stored the slot
    first) gives `built: None, skipped: "<label> is stored"`; otherwise `built` is the label and `first_time` the
    returned count.

- [ ] **Step 5: Implement `settle`, `run_job` and `main`.** `settle` follows `advisor.extended.job.settle` step for
  step with this store's functions: `through = evening_j(now_utc)`; `store.days_to_settle` (read first, so missing
  tables raise before any fetch) and `store.open_rows`; one `fetch_bars` call (`PartialFetch` uses the bars it got;
  any other error is `settle_error` and every row waits); one `splits` call for the stocks with a bar on their day;
  `row_result(row, bars, events.get(symbol), gave_up)` with
  `gave_up = sessions_after(Market.US, row["result_day"], GIVE_UP) <= through`; then one transaction of
  `store.settle_row` and `store.close_day` per day (`days_settled` counts the days closed). `run_job`: settle; then
  `due_build(now_utc)`: `None` is `skipped: "nothing due"`; a stored slot is `skipped: "<label> is stored"` with no
  scan; otherwise `build` over the US listings of `repo.daytrade_listings`. `main` as the old job's.

- [ ] **Step 6: Run the gate**

Run: `... uv run pytest -q tests/unit/test_movers_job.py tests/unit/test_movers_rule.py
tests/integration/test_movers_job_db.py tests/integration/test_movers_store.py` and `uv run ruff check .` —
Expected: PASS and clean.

- [ ] **Step 7: Commit** (`feat(movers): the job that builds each open slot and settles the morning`).

---

### Task 4: The workflow, the pg_cron file, the README line

**Files:**
- Create: `.github/workflows/movers.yml`, `supabase/manual/movers_dispatch_cron.sql`,
  `pipeline/tests/unit/test_movers_workflow.py`
- Modify: `README.md` (the `.github/workflows/` list)

**Interfaces:**
- Consumes: `python -m advisor.movers.job` (Task 3); `due_build` and `evening_j` (the test ties the cron lines to
  them).
- Produces: workflow `movers` (file `movers.yml`); SQL function `public.dispatch_movers_workflow()`; pg_cron jobs
  `movers-dispatch-build` (`1,31 11-13 * * 1-5`), `movers-dispatch-build-last` (`1 14 * * 1-5`) and
  `movers-dispatch-settle` (`35 20,21,22 * * 1-5`).

Why these lines (pg_cron runs in UTC; the job judges every start on New York time): 11:01, 11:31, 12:01, 12:31 and
13:01 UTC are 7:01 to 9:01 AM EDT; 12:01, 12:31, 13:01, 13:31 and 14:01 UTC are 7:01 to 9:01 AM EST. The starts an
hour off land before 7:00 or after 9:15 and build nothing. 20:35 UTC is 4:35 PM EDT and 21:35 UTC is 4:35 PM EST;
the hour after each is the retry (5:35 PM), and 20:35 UTC in winter is 3:35 PM, when nothing is due.

- [ ] **Step 1: Write the failing tests** (`tests/unit/test_movers_workflow.py`; `WORKFLOW`, `SQL` and `EXTENDED`
  read as `tests/unit/test_extended_workflow.py` reads its files)

```python
CALL = "'select public.dispatch_movers_workflow()'"
STARTS = [(h, m) for h in (11, 12, 13) for m in (1, 31)] + [(14, 1)]  # the two build lines, in UTC


def test_it_starts_only_by_dispatch():
    assert "workflow_dispatch:" in WORKFLOW
    assert "schedule:" not in WORKFLOW and "cron:" not in WORKFLOW and "workflow_run" not in WORKFLOW


def test_it_has_its_own_queue_and_only_the_database_secret():
    assert "group: movers" in WORKFLOW and "cancel-in-progress: false" in WORKFLOW
    assert WORKFLOW.count("secrets.") == WORKFLOW.count("DATABASE_URL: ${{ secrets.DATABASE_URL }}") == 1


def test_the_command_its_limits_and_no_cache():
    assert "run: uv run python -m advisor.movers.job" in WORKFLOW
    assert "timeout-minutes: 20" in WORKFLOW and "uv sync --locked --no-dev" in WORKFLOW
    assert "contents: read" in WORKFLOW
    assert "actions/cache" not in WORKFLOW and "enable-cache: false" in WORKFLOW


def test_the_extended_workflow_does_not_run_it():
    assert "advisor.movers" not in EXTENDED


def test_the_sql_dispatches_movers_yml_on_main_and_is_locked_down():
    assert "create or replace function public.dispatch_movers_workflow() returns bigint" in SQL
    assert "/actions/workflows/movers.yml/dispatches" in SQL
    assert """body := '{"ref": "main"}'::jsonb""" in SQL
    assert "security definer set search_path = ''" in SQL and "where name = 'github_dispatch_token'" in SQL
    assert "revoke all on function public.dispatch_movers_workflow() from public, anon, authenticated" in SQL


def test_the_sql_schedules_the_builds_and_the_settle_in_both_offsets():
    assert f"cron.schedule('movers-dispatch-build', '1,31 11-13 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('movers-dispatch-build-last', '1 14 * * 1-5', {CALL})" in SQL
    assert f"cron.schedule('movers-dispatch-settle', '35 20,21,22 * * 1-5', {CALL})" in SQL
    assert SQL.count("cron.schedule(") == 3


@pytest.mark.parametrize("day", [date(2026, 12, 8), date(2026, 7, 7)])  # EST, EDT
def test_the_scheduled_starts_build_the_five_lists_and_nothing_else(day):
    due = [due_build(datetime(day.year, day.month, day.day, h, m, tzinfo=UTC)) for h, m in STARTS]
    assert [d.slot for d in due if d] == ["07:00", "07:30", "08:00", "08:30", "09:00"]


@pytest.mark.parametrize(("day", "hours"), [(date(2026, 12, 8), [21, 22]), (date(2026, 7, 7), [20, 21, 22])])
def test_the_settle_starts_are_4_35_pm_new_york_and_an_hour_later(day, hours):
    settles = [h for h in (20, 21, 22) if evening_j(datetime(day.year, day.month, day.day, h, 35, tzinfo=UTC)) == day]
    assert settles == hours


def test_the_sql_names_its_migration_and_says_how_to_check_and_remove_it():
    assert "0030" in SQL.split("create extension")[0]
    assert "net._http_response" in SQL and "cron.job_run_details" in SQL
    for name in ("movers-dispatch-build", "movers-dispatch-build-last", "movers-dispatch-settle"):
        assert f"cron.unschedule('{name}')" in SQL
```

- [ ] **Step 2: Run them to see them fail** — `... uv run pytest -q tests/unit/test_movers_workflow.py`: FAIL
  (`FileNotFoundError`).

- [ ] **Step 3: Write `movers.yml`.** `name: movers`; `on: workflow_dispatch:` alone; `permissions: contents: read`;
  `concurrency: group: movers`, `cancel-in-progress: false`; one job `movers` on `ubuntu-latest`,
  `timeout-minutes: 20`, working directory `pipeline`, the checkout, setup-uv (the pinned commit `extended.yml` uses,
  `enable-cache: false`) and `uv sync --locked --no-dev` steps of `extended.yml`, then one step "Settle, then build
  the list that is due" with `DATABASE_URL: ${{ secrets.DATABASE_URL }}` running
  `uv run python -m advisor.movers.job`. Header comment: what the job does; started only by
  `supabase/manual/movers_dispatch_cron.sql` because GitHub's own schedules arrive hours late here; the job works out
  what is due on New York time, so a start an hour off, on a holiday or outside 7:00 to 9:15 builds nothing and
  exits 0; GitHub keeps only one pending run, so a newer pending start can replace an older one, and correctness
  rests on the job's own check, not on the workflow.

- [ ] **Step 4: Write `movers_dispatch_cron.sql`.** `extended_dispatch_cron.sql`'s shape: a header (why pg_cron;
  apply `supabase/migrations/0030_premarket_movers.sql` first, until then the job exits 0 with "skipped"; the same
  Vault token as `run_dispatch_cron.sql`, never in the repo), the two `create extension if not exists` lines, the
  function `public.dispatch_movers_workflow()` (that file's function with `movers.yml` in the URL and nothing else
  changed), its `revoke`, a comment giving the paragraph "Why these lines" above, the three `cron.schedule` lines of
  the Interfaces block, and the check and `cron.unschedule` lines.

- [ ] **Step 5: README.** In the `.github/workflows/` list, after the `extended.yml` entry: `movers.yml`
  (Pre-market movers: the lists at 7:00, 7:30, 8:00, 8:30 and 9:00 AM ET and the settle at 4:35 PM ET; started only
  by `supabase/manual/movers_dispatch_cron.sql`).

- [ ] **Step 6: Run the gate** — `... uv run pytest -q tests/unit/test_movers_workflow.py
  tests/unit/test_extended_workflow.py` and `uv run ruff check .`: PASS and clean.

- [ ] **Step 7: Commit** (`ci(movers): a dispatch-only workflow and its on-time pg_cron starts`).

---

### Task 5: Web: the library and the loader

**Files:**
- Create: `web/lib/movers.ts`, `web/lib/movers.test.ts`, `web/lib/data/movers.ts`, `web/lib/data/movers.test.ts`

**Interfaces:**
- Consumes: `fmtPct`, `fmtPrice`, `fmtUsdShort` (`lib/format`), `shortDay` (`lib/dates`), `etClock`, `nyTime`
  (`lib/daytrade`), `NowQuote` (`lib/spikes-now`), `fetchAll` (`lib/data/fetch`), `Supabase`. `lib/movers.ts`
  imports nothing from `components/`.
- Produces (`lib/movers.ts`):
  - `SLOTS = ['07:00', '07:30', '08:00', '08:30', '09:00'] as const`; `type MoverSlot`;
    `type MoverStatus = 'open' | 'settled' | 'void' | 'no_price'`.
  - `MoverBuild { day, slot, baseDay, cutoff, universe, answered, matched, droppedSplit, listed, firstTime, partial,
    settledAt: string | null }`.
  - `MoverRow { day, symbol, name: string | null, baseClose, baseDollar: number | null, firstSlot, firstRank,
    firstPrice, firstPriceAt, firstMove, lastSlot, lastRank, lastPrice, lastPriceAt, lastMove, lastActive,
    slots: MoverSlot[], rOpen, rHigh, rLow, rClose, highChange, closeChange: number | null,
    up30, up50: boolean | null, status }` (the four `r*` and two changes are `number | null`; moves and changes are
    fractions).
  - `MoverMorning { day: string; builds: MoverBuild[]; rows: MoverRow[] }` (at least one build, in slot order);
    `MoversData { mornings: MoverMorning[] }` (newest first, every morning stored).
  - Copy: `HEAD_LABEL = 'Under $20 · up 10% or more before the open'`; `TITLE = 'Pre-market movers'`;
    `PAGE_LINE` = the spec's head line, word for word ("US stocks trading 10% or more above yesterday's close before
    the open, whatever they traded yesterday. Listed at 7:00, 7:30, 8:00, 8:30 and 9:00 AM New York time. Rule
    matches, not picks; nothing is ordered.");
    `EMPTY_LINE = 'The first list comes at 7:00 AM New York time on the next trading day.'`;
    `NOT_SET_UP_LINE = 'The lists are not set up yet.'`; `NONE_LISTED_LINE = 'No stock matched on this list.'`;
    `PARTIAL_LINE = 'Yahoo answered for fewer than 80% of the stocks: this list is partial.'`;
    `RECORD_LINE` = the spec's line under the record, word for word ("Counted from each stock's price when it first
    made the list to that day's regular-session high and close. A stock counts once a morning.");
    `THIN_BELOW = 250_000`; `EARLIER = 6`; `NOTES` (six, below).
  - `morningsOf(builds: MoverBuild[], rows: MoverRow[]): MoverMorning[]`
  - `newestBuild(m): MoverBuild`; `listedRows(m): MoverRow[]` (rows whose `lastSlot` is the newest build's, by
    `lastRank`); `goneRows(m): MoverRow[]` (the rest: newest `lastSlot` first, then `lastRank`).
  - `slotClock(slot): string` ("7:30"); `slotList(slot): string` ("7:30 AM list").
  - `cardTitle(m): string`; `headLabel(m, now: string): string`; `buildsLine(m, now): string`;
    `missedSlots(m, now): MoverSlot[]`; `footLine(m, now): string`.
  - `stockSub(row): string`; `firstListed(row): { list: string; sub: string }`;
    `moveSub(row, listed: boolean): string`.
  - `resultCell(row)`: `{ kind: 'text'; text: 'Not settled yet' | 'No price' | 'Void: split' }`
    | `{ kind: 'up'; word: 'Up 50%' | 'Up 30%'; close: string; closeChange: number }`
    | `{ kind: 'close'; close: string; closeChange: number; high: string | null }`.
  - `moverNow(row, quote: NowQuote | undefined, asked: boolean)`: `{ kind: 'blank' | 'none' | 'stale' }`
    | `{ kind: 'price'; price: number; since: number }`.
  - `type RecordGroup = 'all' | 'thin' | 'liquid' | 'top'`; `RECORD_ROWS: { group, label, testId }[]` in the spec's
    order with labels "All listed stocks", "Traded under US$250,000 the day before", "Traded US$250,000 or more the
    day before", "Top stock" and test ids `mv-record-all`, `-thin`, `-liquid`, `-top`;
    `MoverTally { mornings, stocks, up30, up50, medianClose: number | null, closedUp }`;
    `recordOf(mornings: MoverMorning[], group: RecordGroup): MoverTally`; `sinceLabel(mornings): string | null`;
    `isSettled(m): boolean`; `morningSummary(m): { stocks: number; settled: boolean; up30: number; up50: number;
    medianClose: number | null }`.
  - `isMissingMovers(error: unknown): boolean` (code `42P01` or `PGRST205` and a message naming `premarket_mover`).
- Produces (`lib/data/movers.ts`): `loadMovers(supabase: Supabase): Promise<MoversData | null>`: `null` when the
  tables are missing (migration 0030 not applied); any other error throws.

**The rules behind the labels:**
- A slot is **missed** at `now` when it has no build and a later slot has one, or New York's time at `now` is at or
  past the slot's end on that day (the next slot's time; 9:15 for 9:00), or on a later day. A morning is **over** from
  9:15 AM New York time on its day.
- `headLabel`: `"<newest build's listed> listed · as of <etClock(newest cutoff)> · <stored> of 5 lists"`, with
  " so far" appended until the morning is over.
- `buildsLine`: one part per slot that is built or missed, joined by ", ": built `"7:30 · 8 (2 new)"`, where
  "(n new)" is left out on the morning's first stored build and when `firstTime` is 0; missed `"8:00 · not built"`.
  Slots still to come are left out.
- `footLine`: `"Yahoo answered for <answered> of <universe> stocks"` (the newest build's, `en-US` grouping), then
  `"<n> dropped for a split"` when the newest build dropped any, then `"the 8:00 list was not built"` (`"the 8:00
  and 9:00 lists were not built"`, `"the 7:00, 8:00 and 9:00 lists …"`) for the missed slots; joined by " · ", ending
  in a full stop.
- `stockSub`: `"Close <price> · <fmtUsdShort> traded yesterday · <lastActive> of the last 6 bars traded"`; the middle
  part is left out when `baseDollar` is null.
- `firstListed`: `list` is `slotList(firstSlot)`, `sub` `"<first price> · <first move>"`. `moveSub`: listed
  `"<last price> · <etClock(lastPriceAt)>"`; no longer listed `"<last price> · last on the <slotClock> list"`.
- `resultCell`: open, void and no-price are the three texts (a settled row without a close is "No price"); settled
  with `up50` or `up30` is `up` with `close` `"close +4.2%"`; otherwise `close` with `high` `"high +25.0%"`.
- `moverNow`: not asked is `blank`; no quote `none` ("No live price"); a quote whose `at` is more than five minutes
  before the row's `lastPriceAt` is `stale` ("No trade since listed": Yahoo's `at` is a bar's start, `lastPriceAt`
  its end); otherwise the price and `since = quote.price / firstPrice - 1`.
- The record counts settled stocks of settled mornings (`isSettled`: every build has `settledAt`). `mornings` is the
  settled mornings, the same in every row. `thin` is `baseDollar !== null && baseDollar < THIN_BELOW`; `liquid` is
  `baseDollar !== null && baseDollar >= THIN_BELOW`; `top` is, each morning, the stock with `firstRank` 1 on the
  earliest `firstSlot` among that morning's stocks. `closedUp` counts closes above 0. `sinceLabel` is
  `"since <shortDay(the earliest morning)>"`, null with none.
- `morningSummary.stocks` is every stock listed that morning; its counts and median are over the settled ones.

**The notes** (`NOTES`, in this order):
1. "Listed: US stocks that closed between US$0.20 and US$20 the session before and now trade 10% or more above that
   close, with a trade in at least 5 of the last 6 five-minute bars and 2 of the last 3 traded bars 10% or more
   above it. Each list keeps the 30 biggest moves. Lists are built at 7:00, 7:30, 8:00, 8:30 and 9:00 AM New York
   time and arrive a few minutes later; a list not built in its half hour is never built afterwards."
2. "The price is Yahoo's last trade in a finished five-minute bar when the list was built. Yahoo can be a little
   late."
3. "Yahoo gives no pre-market volume, so the five-minute bars with a trade stand in for it."
4. "There is no dollar floor, so some of these stocks are very thin: the price shown may be hard to get, and spreads
   can be wide."
5. "Results run from the price when a stock first made a list to that day's regular-session high and close. A stock
   that split in between is void."
6. "Display only. A list of moves already happening, not a forecast. Nothing is ordered."

- [ ] **Step 1: Write the failing tests** (`lib/movers.test.ts`). Builders: `build(over)` defaults to
  `{ day: '2026-12-10', slot: '07:00', baseDay: '2026-12-09', cutoff: '2026-12-10T12:01:00Z', universe: 5588,
  answered: 5412, matched: 6, droppedSplit: 0, listed: 6, firstTime: 6, partial: false, settledAt: null }`;
  `row(over)` to `{ day: '2026-12-10', symbol: 'ZCN', name: 'Zcn Holdings', baseClose: 0.3124, baseDollar: 62792.4,
  firstSlot: '07:30', firstRank: 1, firstPrice: 0.7751, firstPriceAt: '2026-12-10T12:30:00Z', firstMove: 1.4811,
  lastSlot: '08:30', lastRank: 1, lastPrice: 0.95, lastPriceAt: '2026-12-10T13:30:00Z', lastMove: 2.041,
  lastActive: 6, slots: ['07:30', '08:30'], status: 'open' }` with every result field null.

```ts
const M = morningsOf(
  [
    build({ slot: '08:30', cutoff: '2026-12-10T13:31:00Z', listed: 12, firstTime: 5, droppedSplit: 1 }),
    build(),
    build({ slot: '07:30', cutoff: '2026-12-10T12:31:00Z', listed: 8, firstTime: 2 }),
  ],
  [
    row({ symbol: 'ZNW', firstSlot: '08:30', firstRank: 2, lastRank: 2, slots: ['08:30'] }),
    row({ symbol: 'ZUP', firstSlot: '07:00', lastSlot: '07:30', lastRank: 2, slots: ['07:00', '07:30'] }),
    row(),
  ],
)[0]
const AT_840 = '2026-12-10T13:40:00Z' // 8:40 AM in New York
const AT_915 = '2026-12-10T14:15:00Z'

it('groups a morning: builds in slot order, the newest list, and the stocks no longer on it', () => {
  expect(M.builds.map((b) => b.slot)).toEqual(['07:00', '07:30', '08:30'])
  expect(newestBuild(M).slot).toBe('08:30')
  expect(listedRows(M).map((r) => r.symbol)).toEqual(['ZCN', 'ZNW'])
  expect(goneRows(M).map((r) => r.symbol)).toEqual(['ZUP'])
  const two = morningsOf([build({ day: '2026-12-09' }), build()], [row()])
  expect(two.map((m) => [m.day, m.rows.length])).toEqual([['2026-12-10', 1], ['2026-12-09', 0]])
})

it('says which lists ran', () => {
  expect(cardTitle(M)).toBe('Thursday, Dec 10 · 8:30 AM list')
  expect(headLabel(M, AT_840)).toBe('12 listed · as of 8:31 AM · 3 of 5 lists so far')
  expect(headLabel(M, AT_915)).toBe('12 listed · as of 8:31 AM · 3 of 5 lists')
  expect(buildsLine(M, AT_840)).toBe('7:00 · 6, 7:30 · 8 (2 new), 8:00 · not built, 8:30 · 12 (5 new)')
  expect(buildsLine(M, AT_915)).toBe('7:00 · 6, 7:30 · 8 (2 new), 8:00 · not built, 8:30 · 12 (5 new), 9:00 · not built')
  expect(missedSlots(M, AT_840)).toEqual(['08:00'])
  const early = morningsOf([build(), build({ slot: '07:30', firstTime: 0 })], [])[0]
  expect(missedSlots(early, '2026-12-10T13:29:00Z')).toEqual([]) // 8:29 AM: the 8:00 slot is still open
  expect(missedSlots(early, '2026-12-10T13:30:00Z')).toEqual(['08:00'])
  expect(missedSlots(early, '2026-12-11T05:00:00Z')).toEqual(['08:00', '08:30', '09:00'])
  expect(buildsLine(early, '2026-12-10T13:29:00Z')).toBe('7:00 · 6, 7:30 · 6') // nothing new at 7:30
  const late = morningsOf([build({ slot: '07:30' })], [])[0]
  expect(buildsLine(late, '2026-12-10T12:40:00Z')).toBe('7:00 · not built, 7:30 · 6') // the first stored build
})

it('writes the foot line', () => {
  expect(footLine(M, AT_840)).toBe('Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 list was not built.')
  expect(footLine(M, AT_915)).toBe('Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 and 9:00 lists were not built.')
  const full = morningsOf(SLOTS.map((slot) => build({ slot })), [])[0]
  expect(footLine(full, AT_915)).toBe('Yahoo answered for 5,412 of 5,588 stocks.')
})

it('writes a stock’s cells', () => {
  expect(stockSub(row())).toBe('Close US$0.3124 · US$63K traded yesterday · 6 of the last 6 bars traded')
  expect(stockSub(row({ baseDollar: null, lastActive: 5 }))).toBe('Close US$0.3124 · 5 of the last 6 bars traded')
  expect(firstListed(row())).toEqual({ list: '7:30 AM list', sub: 'US$0.7751 · +148.1%' })
  expect(moveSub(row(), true)).toBe('US$0.9500 · 8:30 AM')
  expect(moveSub(row({ lastSlot: '07:30' }), false)).toBe('US$0.9500 · last on the 7:30 list')
})

it('writes each result', () => {
  expect(resultCell(row())).toEqual({ kind: 'text', text: 'Not settled yet' })
  expect(resultCell(row({ status: 'void' }))).toEqual({ kind: 'text', text: 'Void: split' })
  expect(resultCell(row({ status: 'no_price' }))).toEqual({ kind: 'text', text: 'No price' })
  const settled = { status: 'settled' as const, highChange: 0.5, closeChange: 0.0417, up30: true, up50: true }
  expect(resultCell(row(settled))).toEqual({ kind: 'up', word: 'Up 50%', close: 'close +4.2%', closeChange: 0.0417 })
  expect(resultCell(row({ ...settled, highChange: 0.31, up50: false }))).toMatchObject({ kind: 'up', word: 'Up 30%' })
  expect(resultCell(row({ ...settled, highChange: 0.25, closeChange: -0.125, up30: false, up50: false }))).toEqual({
    kind: 'close', close: 'close −12.5%', closeChange: -0.125, high: 'high +25.0%',
  })
  expect(resultCell(row({ status: 'settled' }))).toEqual({ kind: 'text', text: 'No price' })
})

it('prices a stock now from its first-listed price, and not from a quote older than its listing', () => {
  const quote = (at: string, price = 0.95) => ({ price, dayHigh: null, open: null, at })
  expect(moverNow(row(), undefined, false)).toEqual({ kind: 'blank' })
  expect(moverNow(row(), undefined, true)).toEqual({ kind: 'none' })
  expect(moverNow(row(), quote('2026-12-09T20:55:00Z'), true)).toEqual({ kind: 'stale' }) // yesterday's close
  expect(moverNow(row(), quote('2026-12-10T13:25:00Z'), true)).toMatchObject({ kind: 'price', price: 0.95 }) // the listing's own bar
  const now = moverNow(row(), quote('2026-12-10T14:40:00Z', 1.2), true)
  expect(now).toMatchObject({ kind: 'price', price: 1.2 })
  expect(now.kind === 'price' && now.since).toBeCloseTo(1.2 / 0.7751 - 1)
})

/** Mon Dec 7 and Tue Dec 8 are settled, Wed Dec 9 is not. Tuesday's 7:00 list had no stock. */
const done = { settledAt: '2026-12-08T21:40:00Z' }
const s = (symbol: string, over: Partial<MoverRow>) => row({ symbol, status: 'settled', up30: false, up50: false, ...over })
const RECORD = morningsOf(
  [
    build({ day: '2026-12-07', settledAt: done.settledAt }),
    build({ day: '2026-12-07', slot: '07:30', settledAt: done.settledAt }),
    build({ day: '2026-12-08', listed: 0, firstTime: 0, settledAt: done.settledAt }),
    build({ day: '2026-12-08', slot: '08:00', settledAt: done.settledAt }),
    build({ day: '2026-12-09' }),
  ],
  [
    s('ZA', { day: '2026-12-07', firstSlot: '07:00', baseDollar: 60_000, up30: true, up50: true, closeChange: 0.2 }),
    s('ZB', { day: '2026-12-07', firstSlot: '07:00', firstRank: 2, baseDollar: 900_000, closeChange: -0.1 }),
    s('ZC', { day: '2026-12-07', firstSlot: '07:30', baseDollar: null, up30: true, closeChange: 0.05 }),
    row({ symbol: 'ZV', day: '2026-12-07', firstSlot: '07:30', firstRank: 2, baseDollar: 50_000, status: 'void' }),
    s('ZD', { day: '2026-12-08', firstSlot: '08:00', baseDollar: 100_000, closeChange: -0.3 }),
    s('ZE', { day: '2026-12-08', firstSlot: '08:00', firstRank: 2, baseDollar: 2_000_000, closeChange: -0.02 }),
    row({ symbol: 'ZF', day: '2026-12-09', firstSlot: '07:00' }),
  ],
)

it('counts the record from settled stocks of settled mornings', () => {
  expect(recordOf(RECORD, 'all')).toMatchObject({ mornings: 2, stocks: 5, up30: 2, up50: 1, closedUp: 2 })
  expect(recordOf(RECORD, 'all').medianClose).toBeCloseTo(-0.02)
  expect(recordOf(RECORD, 'thin')).toMatchObject({ mornings: 2, stocks: 2, up30: 1, up50: 1, closedUp: 1 }) // ZA, ZD
  expect(recordOf(RECORD, 'thin').medianClose).toBeCloseTo(-0.05)
  expect(recordOf(RECORD, 'liquid')).toMatchObject({ mornings: 2, stocks: 2, up30: 0, up50: 0, closedUp: 0 }) // ZB, ZE
  expect(recordOf(RECORD, 'liquid').medianClose).toBeCloseTo(-0.06)
  // the top stock is rank 1 on each morning's first list that has a stock: ZA at 7:00, ZD at 8:00
  expect(recordOf(RECORD, 'top')).toMatchObject({ mornings: 2, stocks: 2, up30: 1, up50: 1, closedUp: 1 })
  expect(sinceLabel(RECORD)).toBe('since Dec 7')
  expect(recordOf([], 'all')).toEqual({ mornings: 0, stocks: 0, up30: 0, up50: 0, medianClose: null, closedUp: 0 })
  expect(sinceLabel([])).toBeNull()
})

it('sums up an earlier morning, and one with no stock', () => {
  expect(RECORD.map((m) => [m.day, isSettled(m)])).toEqual([['2026-12-09', false], ['2026-12-08', true], ['2026-12-07', true]])
  expect(morningSummary(RECORD[2])).toEqual({ stocks: 4, settled: true, up30: 2, up50: 1, medianClose: 0.05 })
  expect(morningSummary(RECORD[0])).toMatchObject({ stocks: 1, settled: false })
  const none = morningsOf([build({ listed: 0, firstTime: 0, settledAt: done.settledAt })], [])
  expect(morningSummary(none[0])).toEqual({ stocks: 0, settled: true, up30: 0, up50: 0, medianClose: null })
  expect(recordOf(none, 'all')).toMatchObject({ mornings: 1, stocks: 0 })
  expect(listedRows(none[0])).toEqual([])
})

it('knows a missing table from any other error, and has six notes', () => {
  expect(isMissingMovers({ code: 'PGRST205', message: "Could not find the table 'public.premarket_mover_builds' in the schema cache" })).toBe(true)
  expect(isMissingMovers({ code: '42P01', message: 'relation "premarket_movers" does not exist' })).toBe(true)
  expect(isMissingMovers({ code: '42501', message: 'permission denied for table premarket_mover_builds' })).toBe(false)
  expect(isMissingMovers(null)).toBe(false)
  expect(NOTES).toHaveLength(6)
})
```

`lib/data/movers.test.ts` (the `fakeClient` of `lib/data/extended-forecast.test.ts`, copied): a missing table on the
first query gives `null` and no query on `premarket_movers`; any other error on it throws its message; with one
build row and one stock row in the database's shape (snake case, numerics as strings such as `"0.3124"`,
`base_dollar: null`, `slots: ['07:30', '08:30']`), `loadMovers` gives one morning whose build and row equal the
camel-case objects with numbers (`baseClose: 0.3124`, `baseDollar: null`, `closeChange: null`); no rows at all gives
`{ mornings: [] }`.

- [ ] **Step 2: Run them to see them fail** — `npx vitest run lib/movers.test.ts lib/data/movers.test.ts`: FAIL
  (the modules do not exist).

- [ ] **Step 3: Implement `lib/movers.ts`** as the Interfaces block and the rules say. Module doc comment: what the
  page is, display only, the spec's path.

- [ ] **Step 4: Implement `lib/data/movers.ts`** (`import 'server-only'`): one first query on
  `premarket_mover_builds` (`select('day').limit(1)`) whose error is checked with `isMissingMovers` (null) or
  thrown; then `fetchAll` of every build (`order('day', { ascending: false }).order('slot')`) and of every stock
  (`order('day', { ascending: false }).order('symbol')`), each with an explicit column list; numerics through the
  local `num` helper `lib/data/extended-forecast.ts` has; `morningsOf` builds the answer.

- [ ] **Step 5: Run the gate** — `npx vitest run lib/movers.test.ts lib/data/movers.test.ts`, `npm run typecheck`,
  `npm run lint`: PASS and clean.

- [ ] **Step 6: Commit** (`feat(movers): the page's library and loader`).

---

### Task 6: Web: the page, its live prices, the nav entry

**Files:**
- Create: `web/components/movers/MoversList.tsx`, `web/components/movers/MoversRecord.tsx`,
  `web/components/movers/MoversList.test.tsx`, `web/components/movers/MoversRecord.test.tsx`,
  `web/app/(app)/movers/page.tsx`, `web/app/(app)/movers/actions.ts`, `web/e2e/movers.spec.ts`
- Modify: `web/components/shell/nav.ts`, `web/e2e/db.ts`, `web/e2e/navigation.spec.ts`, `web/e2e/picks.spec.ts`,
  `web/e2e/runners.spec.ts` (in the last three, only the list of nav labels)

**Interfaces:**
- Consumes: everything Task 5 produces; `useLiveNow`, `RefreshNow`, `K`, `toneOf`, `dayTitle`, `CloseLine`,
  `nowStatus`, `tickerHref(symbol, 'stock')` (`lib/ticker`); `fetchExtendedNow`, `extendedMessage`, `extendedSchedule` (`lib/extended-now`),
  `askedSymbols`, `isListDay`, `NowResult` (`lib/spikes-now`), `serverNow`, `ownerClient`.
- Produces: `MoversList({ morning, now, refresh }: { morning: MoverMorning; now: string; refresh?: RefreshNow })`;
  `MoversFold({ morning, now })`; `MoversRecord({ mornings })`;
  `refreshMoversNow(symbols: string[], day: string): Promise<NowResult>`; the route `/movers`; e2e seeds
  `seedMoverBuild(over?: Partial<MoverBuild>)` and `seedMover(over?: Partial<MoverRow>)`.

**The markup to adapt.** The old lists' components were deleted in commit 37a6dad; read them with
`git show 37a6dad^:web/components/extended/ExtendedList.tsx` and `…/ExtendedRecord.tsx`. The new components are
those, with the cells below; the old action is `git show 37a6dad^:"web/app/(app)/extended/actions.ts"`
(`refreshExtendedNow`). The page is laid out as `web/app/(app)/spikes/page.tsx`: the head, then separate cards.

**What the page is** (test ids and element ids prefixed `mv-`):
- Head: the label `HEAD_LABEL`, `<h1>` `TITLE`, the line `PAGE_LINE`.
- A load error: the banner `mv-error`, "Pre-market movers could not load: …" (the message cut to 200 characters),
  and no card. Tables missing (`loadMovers` gave null): one card `mv-not-set-up` with `NOT_SET_UP_LINE`. No morning
  stored: one card `mv-empty` with `EMPTY_LINE`. Otherwise the four cards below, with `now = await serverNow()`.
- `MoversList` (`mv-list`), the newest morning: `<h2>` `cardTitle`; on the right `mv-listed` = `headLabel` and,
  while live, the Refresh button; `mv-builds` = `"Lists: " + buildsLine`; `mv-now-status` = `nowStatus(result)`.
  A table of `listedRows` with columns `#`, `Stock`, `First listed`, `Move`, `Price now` (only while live), `Result`;
  rows `mv-row`. `#` is `lastRank`. Stock: the symbol link, the name, and `stockSub` muted (`mv-sub`). First listed
  (`mv-first`): `firstListed.list` over its `sub`. Move (`mv-move`): `fmtPct(lastMove * 100)` toned, over
  `moveSub(row, true)`. Price now (`mv-now`) by `moverNow` kind: nothing; "No live price"; "No trade since listed";
  or the price, `CloseLine` (`mv-now-close`) and `mv-now-since` "+12.0% since first listed" (titled "Since the
  first-listed price", toned). Result (`mv-result`) by `resultCell` kind: the text muted; "Up 50%" as a gain over the
  toned close; or the toned close over the high. With no listed row: `mv-none` = `NONE_LISTED_LINE` and no table.
- Under it, when `goneRows` has any: `<h3>` "No longer listed" and a second table (`mv-gone`, rows `mv-gone-row`)
  with the same columns; its `#` is a muted dash (screen readers hear "No longer listed") and its Move sub is
  `moveSub(row, false)`.
- Then `mv-foot` = `footLine`, and `mv-partial` = `PARTIAL_LINE` when the newest build is partial.
- Price now is live while any stock of the morning is open: `useLiveNow(open ? refresh : undefined, symbols, day)`
  with the listed stocks' symbols, then the gone ones' (the action asks at most 60). `refreshMoversNow` is the old
  `refreshExtendedNow` under the new name with `day` the morning's day: `extendedSchedule(day, serverNow)` asks
  every minute from 4:00 AM to 8:00 PM New York time that day and never after it. Messages: "Only the owner can
  refresh prices.", "No list day to price.", "No listed stocks to price.".
- `MoversRecord` (`mv-record`): `<h2>` "Record", the label `sinceLabel` (left out when null), one row per
  `RECORD_ROWS` entry with columns Mornings, Stocks, Up 30%+ (the count and its share of the stocks), Up 50%+,
  Median close, Closed up ("3 of 5"); a row with no settled morning reads "Nothing settled yet", one with no stocks
  "No stocks on 2 mornings" ("1 morning"); under the table `mv-record-line` = `RECORD_LINE`.
- "Earlier mornings" (a card, `<h2>`): the `EARLIER` mornings before the newest, each a `MoversFold`
  (`mv-earlier`): `dayTitle(day)`; then "4 stocks · 2 up 30%+ · 1 up 50%+" ("1 stock"; "No stocks" with none), or
  "4 stocks · Not settled yet"; then "median close +5.0%" when settled with a median. Open: `mv-builds`, the two
  tables without Price now, the foot.
- Notes (a card, `mv-notes`, folded): `NOTES`, "6 notes".
- Classes: the tables are `data-table ch-table sw-table xf-table` (plus `ch-live` with Price now), the cells
  `ch-rk`, `ch-stock`, `xf-start` (First listed), `ch-pre` (Move), `ch-now`, `ch-result`, so the phone layout is the
  forecast cards'; the record is `ch-rec sw-rec`; folds are `ch-fold`. No new colours. Add CSS only if the widths
  test needs it: layout rules alone, under a `.mv-` class, in `app/styles/pages.css`.
- Nav: `{ href: '/movers', label: 'Pre-market movers', icon: Sunrise, tab: false, group: 'more' }` right after the
  Pre & after hours entry; its doc comment gains a clause. Nothing on Pre & after hours links to it.

- [ ] **Step 1: Write the failing component tests** (`renderToStaticMarkup`, as
  `components/extended/ForecastCard.test.tsx`; builders as Task 5's test, `now` 8:40 AM on the morning's day).
  `MoversList.test.tsx`: the title, `mv-listed` and `mv-builds` texts of Task 5's morning `M`; the listed rows in
  rank order with `mv-sub`, `mv-first` and `mv-move` texts; the "No longer listed" table with ZUP and "last on the
  7:30 list"; no Price now column without `refresh`, and none when every stock is settled; each of the five result
  renderings; a newest list with no stock shows `NONE_LISTED_LINE`, its `mv-builds` line and no table; `mv-partial`
  only on a partial build; `MoversFold`'s three summaries ("4 stocks · 2 up 30%+ · 1 up 50%+" with "median close
  +5.0%"; "1 stock · Not settled yet"; "No stocks"). `MoversRecord.test.tsx`: the four row labels in order and the
  cells of Task 5's `RECORD` ("2", "5", "2 (40.0%)", "1", "−2.0%", "2 of 5" for All listed stocks); "since Dec 7";
  "Nothing settled yet" in every row with no settled morning; "No stocks on 1 morning" for a settled morning with
  none; `RECORD_LINE`.

- [ ] **Step 2: Write the e2e seeds and the failing spec.**
  - `e2e/db.ts`: add `premarket_movers, premarket_mover_builds` to `resetData`'s truncate. `seedMoverBuild`
    defaults: day `2026-11-23` (a Monday; the Yahoo stub's bars are that day's), slot `07:00`, base day
    `2026-11-20`, cutoff one minute after the slot in New York time (`nyAt`), universe 5588, answered 5412,
    matched and listed 1, first time 1, nothing dropped, not partial, not settled. `seedMover` defaults: `ZM1`,
    "Zm One Corp", close 80, US$60,000 traded, first and last on `07:00` at rank 1, US$100 at 7:00 AM (+25%),
    6 bars, `slots` the first slot alone, open, no result. A stock's first build must be seeded before it.
  - `e2e/movers.spec.ts` (`test.beforeEach(resetData)`; the clock pinned with `E2E_NOW_COOKIE` as
    `e2e/extended-forecast.spec.ts` does):
    1. "the menu opens Pre-market movers, right after Pre & after hours": the sidebar's link after
       "Pre & after hours" is "Pre-market movers"; it opens `/movers` with `aria-current="page"`; the `<h1>`,
       `HEAD_LABEL` and `PAGE_LINE` show; with nothing stored `mv-empty` is `EMPTY_LINE` and there is no `mv-list`.
    2. "the newest list shows when each stock first appeared, the lists that ran and a live Price now" (clock
       8:40 AM on 2026-11-23): builds 07:00 (1 listed), 07:30 (3 listed, 2 new) and 08:30 (2 listed, 1 new); `ZM1`
       first on 07:30 at rank 1 (US$100, +25%), last on 08:30 at rank 1 (US$104, +30%, price time 8:30 AM); `ZM2`
       first on 08:30 at rank 2; `NOPE` first and last on 07:30 at rank 2; `ZM3` first on 07:00, last on 07:30 at
       rank 3. Expect: the heading "Monday, Nov 23 · 8:30 AM list"; `mv-listed` "2 listed · as of 8:31 AM · 3 of 5
       lists so far"; `mv-builds` "Lists: 7:00 · 1, 7:30 · 3 (2 new), 8:00 · not built, 8:30 · 2 (1 new)"; the column heads
       `#`, `Stock`, `First listed`, `Move`, `Price now`, `Result`; the listed symbols `ZM1`, `ZM2`; ZM1's
       `mv-first` holds "7:30 AM list" and "US$100.00 · +25.0%", its `mv-move` "+30.0%" and "US$104.00 · 8:30 AM",
       its `mv-sub` "Close US$80.00 · US$60K traded yesterday · 6 of the last 6 bars traded", its `mv-now`
       "US$112.00", `mv-now-close` "+12.0% today" and `mv-now-since` "+12.0% since first listed", its `mv-result`
       "Not settled yet"; the "No longer listed" table lists `NOPE` then `ZM3` with "last on the 7:30 list", and
       NOPE's `mv-now` is "No live price"; `mv-foot` "Yahoo answered for 5,412 of 5,588 stocks · the 8:00 list was
       not built."; `mv-now-status` starts "Live prices for 3 of 4, pre- and after-hours included." and ends
       "Updates every minute.".
    3. "a settled morning shows its results, the record counts from the first-listed price, and earlier mornings
       fold": the newest morning 2026-11-23 settled (its one 07:00 build has `settledAt`), four stocks first
       listed at US$100: `ZS1` (rank 1, US$60,000 traded; high +50%, close +4.5%, up 30 and 50), `ZS2` (rank 2,
       US$900,000; high +25%, close −12.5%), `ZS3` (void) and `ZS4` (no price); an earlier settled morning
       2026-11-20 with one 07:30 build and `ZE1` (rank 1, US$60,000; up 30, close +10.5%) and `ZE2` (rank 2, no
       volume; close −20.5%). Expect the four `mv-result` texts ("Up 50%" with "close +4.5%"; "close −12.5%" with
       "high +25.0%"; "Void: split"; "No price"), no `mv-now` cell and no Refresh button; the record's All listed
       stocks row "2", "4", "2 (50.0%)", "1", "−4.0%", "2 of 4", its under-US$250,000 and Top stock rows both "2",
       "2", "2 (100.0%)", "1", "+7.5%", "2 of 2", its US$250,000-or-more row "2", "1", "0 (0.0%)", "0", "−12.5%",
       "0 of 1", and "since Nov 20"; `mv-record-line`; one `mv-earlier` fold reading "Friday, Nov 20", "2 stocks ·
       1 up 30%+ · 0 up 50%+" and "median close −5.0%", which opens to its table; `mv-notes` says "6 notes".
    4. "when the lists cannot be read the page says so" (`revoke select on premarket_mover_builds from
       authenticated`, restored in `finally`): `mv-error` starts "Pre-market movers could not load: permission
       denied for table premarket_mover_builds"; no `mv-list`; the head still shows.
    5. "nothing scrolls sideways at any width, and on a phone each stock is a block": test 2's seeds with long
       names; the widths loop of the forecast spec's last test over the document and every `.dt-scroll`; at 390 px
       each row is a block and the cells' labels (`.ch-k`) are visible.
  - The nav labels: add `'Pre-market movers'` after `'Pre & after hours'` in `e2e/navigation.spec.ts` (the More
    sheet's list), `e2e/picks.spec.ts` ("the nav links to Picks") and `e2e/runners.spec.ts` (`SIDEBAR`).

- [ ] **Step 3: Apply 0030 to the LOCAL stack and see the tests fail** — PowerShell in `WT\web`, with the local
  stack running (`npm run db:status`; `npm run db:start` if it is not): `npx supabase migration up --workdir ..`
  (the local stack only: never `--linked`, never `db push`; it adds two tables and changes nothing the other
  branch's tests read). Then `npx vitest run components/movers`: FAIL (no components). Then, after the e2e gate of
  the Global Constraints, `npx playwright test e2e/movers.spec.ts`: FAIL (no page).

- [ ] **Step 4: Implement** the components, the action, the page and the nav entry. Read the Next.js guides for
  pages and server actions under `web/node_modules/next/dist/docs/` first.

- [ ] **Step 5: Run the gate** — `npx vitest run components/movers lib/movers.test.ts lib/data/movers.test.ts`,
  `npm run typecheck`, `npm run lint`; then check the e2e gate again and run
  `npx playwright test e2e/movers.spec.ts e2e/navigation.spec.ts e2e/picks.spec.ts e2e/runners.spec.ts`
  in the foreground with a long timeout: PASS. If `resetData` fails on a missing `premarket_movers` table, another
  worktree rebuilt the local database: run Step 3's `migration up` again. Stop a server only if this task started
  it.

- [ ] **Step 6: Commit** (`feat(movers): the Pre-market movers page`).

---

## After the tasks (the controller and the owner; not an implementer)

- **The whole branch, once, before the final review:** the full pipeline suite
  (`... uv run pytest -q`, about 45 minutes, the known Windows-only reds aside) and `uv run ruff check .`; in
  `WT\web`: `npx vitest run`, `npm run typecheck`, `npm run lint` and, after the e2e gate, `npx playwright test`.
  `git diff main --stat` names only files this plan lists; the diff holds no secret, no account detail and no
  absolute path of this machine.
- **The owner's one-time steps, in this order:** merge and push; apply
  `supabase/migrations/0030_premarket_movers.sql` to production; paste `supabase/manual/movers_dispatch_cron.sql`
  into the Supabase SQL editor. Until 0030 is applied the job prints `tables missing: apply migration 0030` and
  exits 0, and the page says the lists are not set up yet.
- **The live check on the first morning** (spec, last section; before anyone says it works): read the job's summary
  line of each of the five runs; compare a few stored rows (`first_price`, `first_price_at`, `last_active`,
  `base_close`) with Yahoo's 5-minute bars and previous close for those stocks, read-only; confirm the base is the
  session before (the pre-market quote's base has not been checked live for this job) and that `answered` is near
  the universe. That evening, check the settle against Yahoo's daily bars.
