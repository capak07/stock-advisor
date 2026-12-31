# Stock splits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (the owner said to build it in this session) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Count stock splits in the holdings, the trade checks and the price alerts, show each one, and let the owner correct it.

**Architecture:** Trades and alert levels stay as they were typed. The pipeline stores Yahoo's split events in `stock_splits`, in the same transaction as the closes they moved; the owner's corrections live in `split_counts`. One small pure function, written in Python and in TypeScript and held together by one shared case file, turns typed trades into today's shares when they are read. Everything after it (average cost, value, returns) keeps its maths, because quantity times price does not change.

**Tech Stack:** Python 3.12 (psycopg, pandas), Postgres/Supabase with row-level security, Next.js 16, React 19, TypeScript, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-31-stock-splits-design.md`

## Global Constraints

- The repo is public: no real trades, holdings, account details, broker names or machine paths. Tests use made-up stocks.
- Symbols of held or alerted stocks never go into anything a run prints: Actions logs are public. The database record may name them.
- Migration number `0050`. It is applied to the local stack and throwaway databases only; production needs the owner's word.
- No new packages. LF line endings. `ruff check` clean; no reformatting of untouched code.
- A split counts for trades and alerts dated **before** its day (New York day). Below 1: counted. Above 1: counted when plain, smaller number 10 or less. Any other: shown, not counted.
- The owner's count beats Yahoo's, and no run changes it. Alerts follow Yahoo's ratio only.
- Coins are never touched.
- Ratio convention everywhere: **new shares per old share**; 1-for-20 is `0.05`.
- `web/AGENTS.md`: read the guide in `web/node_modules/next/dist/docs/` before using a Next API not already used in the file being changed.

## Review Focus

1. **Refresh when the stored closes are already on the new shares** (a stock on the shortlist, bought on the split's day): the live price must not be multiplied. Task 6.
2. **Selling everything after an odd ratio** (37 shares, 1-for-7, shown as 5.28571429): the position closes, no dust left. Task 5.
3. **Yahoo moves a split's date after the owner corrected its count:** the correction moves with it. Tasks 1 and 3.
4. **A holdings report exported before a split, imported after it:** no invented buy or sell. Task 5.
5. **The refetch of closes fails in the run that finds the split:** either both change or neither does. Task 3.

## File structure

| File | Does |
|---|---|
| `supabase/migrations/0050_stock_splits.sql` | the two tables and who may write them |
| `testdata/stock_splits.json` | cases both languages must pass |
| `pipeline/src/advisor/portfolio/splits.py` | types, `count_trades`, `held_assets`, `oversold`, `counts_by_itself`, `move_level`, `changes` |
| `pipeline/src/advisor/history.py` | finds and stores splits together with the closes |
| `web/lib/portfolio/splits.ts` | the same function, plus the events the pages show and their words |
| `web/lib/data/portfolio.ts` | `loadBook`: the only way pages get trades |
| `web/lib/split-form.ts`, `web/app/(app)/splits.ts` | checking and saving a corrected count |
| `web/components/portfolio/SplitNote.tsx` | the note and the "Correct the count" drawer |

---

### Task 1: Migration 0050

**Files:** Create `supabase/migrations/0050_stock_splits.sql`. Test `pipeline/tests/integration/test_schema.py`.

**Interfaces — Produces:** tables `stock_splits(symbol, day, ratio, counted, found_at)` key `(symbol, day)`; `split_counts(symbol, day, account, qty, updated_at)` key `(symbol, day, account)`, foreign key to `stock_splits` with `on update cascade on delete cascade`.

- [ ] **Step 1: Failing tests** (using the file's `acting_as` helper)
  - `test_only_the_pipeline_writes_splits_and_only_the_owner_counts`: as `pipeline_rw` insert `('XYZ', '2026-01-12', 0.05, true)` works and insert into `split_counts` raises `InsufficientPrivilege`; as the owner, insert `('XYZ', '2026-01-12', 'tfsa', 6)` works and insert into `stock_splits` is refused; a stranger and `anon` read 0 rows from both; the pipeline reads the owner's row.
  - `test_moving_a_splits_day_moves_the_owners_count`: `update stock_splits set day = '2026-01-14'` as the pipeline, then `split_counts.day == 2026-01-14` and `qty == 6`.
  - `test_split_tables_refuse_nonsense`: ratio `1`, `0`, `-2`, `'NaN'`, `'Infinity'`; qty `0`; account `'crypto'`: each raises `CheckViolation`.
- [ ] **Step 2:** Run them: FAIL, relation "stock_splits" does not exist.
- [ ] **Step 3: Write the migration.** Columns as above; `ratio double precision check (ratio > 0 and ratio <> 1 and ratio < 'Infinity')` (NaN fails `< 'Infinity'`), `account text check (account in ('tfsa','rrsp','fhsa','non_registered'))`, `qty numeric check (qty > 0)`. Policies: `owner_read` on both with `(select public.is_owner())`; `owner_insert`, `owner_update` (using and with check), `owner_delete` on `split_counts` as on `price_alerts` in `0012`; `pipeline_write` for all on `stock_splits`; `pipeline_read` on `split_counts` and `revoke insert, update, delete … from pipeline_rw`.
- [ ] **Step 4:** Run `test_schema.py` whole: PASS.
- [ ] **Step 5: Commit** `feat: tables for stock splits and the owner's corrected counts`

### Task 2: The converter, in Python

**Files:** Create `testdata/stock_splits.json`, `pipeline/src/advisor/portfolio/splits.py`. Test `pipeline/tests/unit/test_portfolio_splits.py`.

**Interfaces — Produces:**
```python
@dataclass(frozen=True)
class Split: symbol: str; day: date; ratio: float; counted: bool
@dataclass(frozen=True)
class SplitCount: symbol: str; day: date; account: str; qty: float
@dataclass(frozen=True)
class StockSplits: splits: tuple[Split, ...] = (); counts: tuple[SplitCount, ...] = ()
def counts_by_itself(ratio: float) -> bool
def count_trades(trades: Sequence[Trade], found: StockSplits) -> list[Trade]        # same order as given
def held_assets(trades: Sequence[Trade]) -> set[AssetRef]                            # counted trades, per account
def oversold(trades: Sequence[Trade]) -> set[str]                                    # stocks with a sell of more than was held
def move_level(level: float, day: date, splits: Iterable[Split]) -> float
def changes(stored: Sequence[Split], found: Sequence[tuple[date, float]], symbol: str) -> list[SplitChange]
@dataclass(frozen=True)
class SplitChange: split: Split; was: date | None    # `was`: the stored day it replaces, None for a new one
```

The rule `count_trades` follows, per account and stock, split by split in day order: `held` is what the ledger holds just before the day (buys add, a sell takes at most what is held, 1e-9 or less is nothing), in shares already counted for earlier splits. The factor is `count.qty / held` when the owner gave a count and something is held, else the ratio when counted, else 1. Every trade before the day has its quantity multiplied and its price divided by it.

- [ ] **Step 1: The case file.** Shape: `{"ratios": [[ratio, counts]], "levels": [{level, day, splits, moved}], "books": [{name, splits, counts, trades, counted, held, events}]}`. A trade is `[side, account, symbol, assetType, day, qty, price]`, `counted` is `[qty, price]` per trade in the same order, `held` maps `account:assetType:symbol` to a quantity, an event is `{account, symbol, day, before, after, yahoo, corrected}`. Books: a 1-for-20 (110 at 0.50 becomes 5.5 at 10); a 10-for-1; two in a row (1-for-10, then 2-for-1); a sell before and one after; a trade on the day; a corrected count (110, 1-for-20, count 6) with a later sell; two accounts, one corrected; a spin-off (1.281, not counted); the same spin-off with a count; a stock sold in full before the split; bought again after it; a coin of the same symbol; a sell of more than was held before the split. Ratios: `0.05, 0.43763, 2, 1.5, 1.1, 10, 1.3333` count; `1.281, 1.324, 1.253, 1.04, 1.196, 1, 0, -2` do not.
- [ ] **Step 2: Failing tests:** parametrized over the file for `count_trades`, `held_assets`, `counts_by_itself`, `move_level`; plus
  - `test_the_same_split_with_a_new_day_moves_it`: stored Jan 5 at 0.05, found Jan 12 at 0.05 → one change with `was == Jan 5`.
  - `test_a_second_split_of_the_same_ratio_a_month_later_is_new`.
  - `test_an_answer_without_a_stored_split_changes_nothing` → `[]`.
  - `test_a_corrected_ratio_on_the_same_day_replaces_it`.
  - `test_one_answer_listing_a_split_twice_counts_it_once`: Jan 5 and Jan 12 at 0.05 → one split, on Jan 12.
- [ ] **Step 3:** Run: FAIL, no module `advisor.portfolio.splits`.
- [ ] **Step 4: Implement.** `counts_by_itself`: below 1 true; above 1 when for some k in 1..10 `ratio * k` is within 0.1% of a whole number above k.
- [ ] **Step 5:** Run: PASS. `ruff check`.
- [ ] **Step 6: Commit** `feat: count splits in the trades, with cases both languages share`

### Task 3: The run finds splits and stores them with the closes

**Files:** Modify `pipeline/src/advisor/store/repo.py` (`load_held_symbols`, new functions), `pipeline/src/advisor/history.py`, `pipeline/src/advisor/run.py` (`runner_splits`, `record_history`, the printed line), `pipeline/src/advisor/portfolio/stage.py:489`. Test `tests/unit/test_history.py`, `tests/integration/test_repo.py`, `tests/integration/test_run.py`, `tests/integration/test_history_splits.py` (new).

**Interfaces**
- Consumes: Task 2.
- Produces:
```python
repo.load_splits(conn) -> StockSplits
repo.write_splits(conn, changes: Sequence[SplitChange], now: datetime) -> None
repo.load_counted_trades(conn) -> list[Trade]
history.SplitSource = Callable[[Sequence[str], date], dict[str, list[tuple[date, float]]]]   # a symbol without a key was not checked
history.store_closes(conn, closes) -> dict[str, float]                                         # rescaled symbol -> factor (was a list)
history.record(..., splits: SplitSource | None, alerted: Iterable[AssetRef]) -> dict
run.split_events(download: Downloader | None) -> SplitSource | None                            # runner_splits uses it with SPLIT_REACH
```
Summary keys, present only when there is something to say: `splits` (symbols stored this run), `splits_held_back`, `splits_waiting`, `splits_error` (the exception's type only).

- [ ] **Step 1: Failing tests**
  - `test_repo`: held symbols after a 1-for-20 and a sell of the 5.5 left → not held; 10 bought, 10-for-1, 50 sold → held; sold in full in one account and held in another → held.
  - `test_history_splits` with a lot of 110 XYZ on Jan 5 at 0.50, stored closes 0.50 to Jan 9, and a split source answering `[(Jan 12, 0.05)]`:
    - `test_a_split_and_its_closes_are_stored_together`: `stock_splits` has the row, the Jan 9 close is 10, an open pick's stop is 20 times what it was, summary `splits == ["XYZ"]`.
    - `test_a_split_whose_closes_cannot_be_fetched_is_held_back`: download raises and the run's own closes start after the stored ones end → no split row, stored closes unchanged, `splits_held_back == ["XYZ"]`; the next run, with a download, stores both.
    - `test_the_runs_own_closes_do_when_they_overlap`: download raises, own closes cover Jan 5 to Jan 12 → both stored.
    - `test_a_failed_or_empty_answer_removes_nothing`.
    - `test_a_moved_day_keeps_the_owners_count`: Review Focus 3.
    - `test_a_past_split_already_in_the_closes_is_not_rescaled_twice`.
    - `test_an_unlisted_move_waits`: closes rescale by 20 with no split in the last 10 days → `splits_waiting == ["XYZ"]`; a 3% dividend move does not wait; a move explained by a split stored a run earlier does not wait.
    - `test_which_stocks_are_asked`: ever bought and in this run's stocks, with an alert, and oversold ones; not a watched-only stock, not a coin; asked from the earlier of a year ago and the first buy.
    - `test_a_split_dated_after_today_waits_for_its_day`.
  - `test_run`: `test_nothing_the_run_prints_names_a_split_stock`: `main`'s line (through the new `log_line(outcome)`) has `"splits": 1` and not `XYZ`, while `runs.summary` has the name.
- [ ] **Step 2:** Run: FAIL as named.
- [ ] **Step 3: Implement.** In `record`, before the ordinary `store_closes`: ask, work out `changes`, download those stocks again from the earliest of a year ago, the first buy and the first stored close, then one transaction per stock with `write_splits` and `store_closes`; leave those stocks out of the ordinary write. `log_line` replaces every list under `history` by its length, since that part of the summary now carries split names.
- [ ] **Step 4:** Run the four files and `tests/unit/test_portfolio_stage.py`: PASS.
- [ ] **Step 5: Commit** `feat: store splits together with the closes they move`

### Task 4: Alerts follow the split

**Files:** Modify `monitor/rows.py` (`PriceAlert.day: date`), `repo.active_price_alerts`, `monitor/stage.py`, `run.py` (passes the waiting stocks). Test `tests/unit/test_monitor_rows.py`, `tests/integration/test_monitor_stage.py`.

**Interfaces — Produces:** `monitor_stage(conn, results, now_utc, waiting: Collection[str] = ()) -> dict`.

- [ ] **Step 1: Failing tests** in `test_monitor_stage`: alert "above 1.00" set Jan 5, split 1-for-20 on Jan 12, latest close 10 → not hit; close 21 → hit, `hit_price == 21`, `level` still 1.00. Set at 11 PM New York on Jan 11 (Jan 12 in UTC) → moved; set on Jan 12 → not moved. A spin-off moves nothing. A corrected count changes nothing. A waiting stock's alert is not hit this run, and another stock's is.
- [ ] **Step 2:** FAIL (hit at 10). **Step 3:** Implement: day set is `(created_at at time zone 'America/New_York')::date`. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: price alerts follow a split`

### Task 5: The web counts splits everywhere trades are read

**Files:** Create `web/lib/portfolio/splits.ts`, `web/lib/portfolio/splits.test.ts`. Modify `types.ts`, `ledger.ts`, `returns.ts`, `results.ts`, `warnings.ts`, `trade-list.ts`, `view.ts`, `lib/trade-form.ts`, `lib/import/holdings.ts`, `lib/data/{portfolio,invest,monitor,ticker}.ts`, `app/(app)/{trades,import,quotes,intraday}.ts`, the pages calling `portfolioView`, `stockResults` and `tradeList`, `components/portfolio/TradeForms.tsx`, and their tests.

**Interfaces — Produces:**
```ts
// types.ts
export type CountedTrade<T extends Trade = Trade> = T & { /** Today's shares per share typed. */ factor: number }
// splits.ts
export interface Split { symbol: string; day: string; ratio: number; counted: boolean }
export interface SplitCount { symbol: string; day: string; account: Account; qty: number }
export interface StockSplits { splits: readonly Split[]; counts: readonly SplitCount[] }
export const NO_SPLITS: StockSplits
export interface SplitEvent extends Split { account: Account; before: number; after: number; yahoo: number; corrected: boolean; factor: number }
export function countTrades<T extends Trade>(trades: readonly T[], found: StockSplits): { trades: CountedTrade<T>[]; events: SplitEvent[] }
export const countsByItself: (ratio: number) => boolean
export const factorAfter: (events: readonly SplitEvent[], day: string) => number
export const splitName: (ratio: number) => string          // "1-for-20", "3-for-2", "1-for-2.285", "1,281-for-1,000"
// lib/data/portfolio.ts (loadTrades is no longer exported)
export interface Book { typed: RecordedTrade[]; trades: CountedTrade<RecordedTrade>[]; splits: StockSplits; events: SplitEvent[] }
export async function loadBook(supabase: Supabase, only?: AssetRef): Promise<Book>
```
- `buildLedger`, `growth`, `stockResults`, `superficialLossWarnings`, `PortfolioInputs.trades` take `CountedTrade`. `PortfolioData` gains `typed`, `splits`, `events`.
- `replaceTrade(typed, next, splits, fx)`, `problemsOfAdding(typed, added, splits, fx)`, `tradeList(typed, splits, fx)` count before and after themselves, since removing a buy changes the factor of a corrected count. `TradeLine.countsAs: { qty: number; price: number } | null`.
- `Held`, `SellOption` and `HeldPosition` gain `splits: SplitEvent[]` (that position's), `HoldingRow.splits` those after it opened.

- [ ] **Step 1: Failing tests.** `splits.test.ts` runs every book, ratio and event of `testdata/stock_splits.json`, and `splitName` for the four names above. Then
  - `results.test.ts`: 110 bought at 0.50, all sold at 0.60, split later → line still says 110, 0.50 and 0.60; sold in full after a mid-hold split → in the shares of the last sell's day.
  - `trade-list.test.ts`: `countsAs` `{qty: 5.5, price: 10}` before the split, null after; editing a buy so a later sell of the new shares no longer fits is refused; the same edit with a corrected count is not.
  - `trade-form.test.ts` `parseSell`: held 5.5 after 1-for-20: 5.5 today passes, 110 dated before the split passes, 110 today is refused with "You hold 5.5 in your TFSA. If the split was counted wrong, correct the count on My Portfolio."; 37 at 1-for-7, typed `5.28571429` → stored quantity closes the position (Review Focus 2).
  - `holdings.test.ts`: a report of Jan 9 with 110, a split on Jan 12, held 5.5 → "No change since it was recorded." (Review Focus 4); a position gone from that report → a sell of 110 at the last close put back on the old shares.
  - `ledger.test.ts` and the rest: wrap plain trades with `countTrades(…, NO_SPLITS).trades`; a `// @ts-expect-error` line proves a plain trade does not compile.
- [ ] **Step 2:** Run Vitest and `tsc`: FAIL.
- [ ] **Step 3: Implement**, letting `tsc` list the callers. `existing` for the import stays `typed` (it compares files with what was typed): that one compiles either way, so check it by hand. Quantities in ledger problems go through `fmtQty`.
- [ ] **Step 4: Forms.** Under the date in Buy, Sell and Edit, when a counted split of that stock is after the typed day: "Type this trade as it was on that day. The 1-for-20 split on Jan 12 is counted for you." The sell form's gain uses the quantity in today's shares.
- [ ] **Step 5:** Vitest, `tsc`, `eslint`: PASS.
- [ ] **Step 6: Commit** `feat: count splits wherever the web reads trades`

### Task 6: Live prices on a split's day

**Files:** Modify `web/lib/quotes.ts`, `lib/data/{portfolio,invest,ticker}.ts`. Test `web/lib/quotes.test.ts`.

**Interfaces — Produces:** `LiveQuote.split?: { day: string; ratio: number }`; `withQuotes(book, live, splits: readonly Split[], keep?: 'book' | 'market')`; `withLiveClose(closes, quote, usdCad, splits)`. `yahooUrl` asks `range=5d&interval=1d&events=split`.

Rules for one quote: dated before the day of a stored split, or before the day of its own split → dropped. Its own split not stored yet (none with the same ratio within 10 days) and it counts by itself → if the last stored close before the split's day is closer, as a ratio, to `price × ratio` than to `price`, the closes are still on the old shares and the price is put back on them; else it stays. `'market'` (the Invest page, which counts shares to buy) only drops.

- [ ] **Step 1: Failing tests:** Yahoo's answer with a split parses to `{day: '2026-12-29', ratio: 0.05}`; the cookie carries it and an old `v2` cookie still reads; 50 assets, 3 with splits, stay under 4,096 bytes; closes at 0.50 and a price of 10.20 on the split's day → 0.51; closes already at 10 → 10.20 (Review Focus 1); no closes → 10.20; the split stored → 10.20; a quote from the evening before → the stored close; a spin-off → unchanged; `'market'` → 10.20.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: Refresh reads a split the runs have not stored yet`

### Task 7: The notes, "Correct the count", History and the alert cards

**Files:** Create `web/lib/split-form.ts` + test, `web/app/(app)/splits.ts`, `web/components/portfolio/SplitNote.tsx` + test. Modify `Cards.tsx`, `TradeList.tsx`, `trade-list.ts` (`historyLines`), `history/page.tsx`, `lib/alert-form.ts`, `lib/data/monitor.ts`, `components/ticker/AlertsCard.tsx`.

**Interfaces — Produces:**
```ts
export const splitNote: (e: SplitEvent) => string
export function historyLines(lines: readonly TradeLine[], events: readonly SplitEvent[]): (TradeLine | SplitEvent)[]
export function parseCount(form: Record<string, string>, events: readonly SplitEvent[]): { input: SplitCount } | { errors: FieldErrors }
export async function correctCount(_: FormState, form: FormData): Promise<FormState>
export async function useYahoosCount(symbol: string, day: string, account: Account): Promise<FormState>
export function alertLevel(a: { level: number; direction: AlertDirection; createdAt: string; hitAt: string | null; hitPrice: number | null }, splits: readonly Split[]): { level: number; after: string | null }
```
Copy, exact:
- counted: `1-for-20 split on Jan 12: 110 shares became 5.5.`; corrected: `1-for-20 split on Jan 12: 110 shares became 6, your count.`; not counted: `Yahoo lists 1,281-for-1,000 on Jan 4, usually a spin-off. Your count was not changed.`; the button: `Correct the count`.
- drawer: title `Correct the count`, field `Shares you hold after it`, hint `Right after the split, before any later trade.`, buttons `Save` and, when corrected, `Use Yahoo's`. Zero: `Enter a count above 0. If it was all paid out in cash, add a sell instead.`
- History: trade small print `counts as 5.5 @ US$10.00`; split rows under that day's trades.
- alerts: `Above $1.00 USD, now $20.00 after the 1-for-20 split on Jan 12`; with several, `after 2 splits`. A hit alert shows the moved level only if its hit price is on that level's far side, and only splits up to the day it hit.

- [ ] **Step 1: Failing tests** for each line of copy, `historyLines` order, `parseCount` (unknown split, 0, text, 6), `alertLevel` (moved, not moved, a false alert from before this change keeps its typed level), and `SplitNote` rendering the note and the button.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; both actions load the book, refuse when the ledger's problems grow, upsert or delete the row, and revalidate `/`, `/portfolio`, `/history` and the stock's page.
- [ ] **Step 4:** Vitest, `tsc`, `eslint`: PASS.
- [ ] **Step 5: Commit** `feat: show each split, with a box to correct the count`

### Task 8: Page tests

**Files:** Create `web/e2e/splits.spec.ts`. Modify `web/e2e/db.ts` (truncate `stock_splits, split_counts`; `seedSplit`).

- [ ] **Step 1:** Apply `0050` to the local stack only.
- [ ] **Step 2: Tests:** My Portfolio shows 5.5 shares and the note; correcting to 6 changes shares and value and not what was paid, and "Use Yahoo's" puts it back; History shows both the typed trade and its small print, and the split row; selling 5.5 closes the holding; the alert sheet shows the moved level; a refresh cookie on the split's day before a run gives the right value.
- [ ] **Step 3:** Run this file and the `portfolio`, `trades`, `trade-list`, `import`, `live-prices`, `alerts`, `ticker` and `invest` specs: PASS at phone and desktop widths.
- [ ] **Step 4: Commit** `test: the split pages in the browser`

### Task 9: Whole-branch checks

- [ ] Pipeline parts a to e on a throwaway Postgres, `ruff check .`; Vitest, `tsc`, `eslint`, all page tests.
- [ ] One fresh reviewer over the branch with the Review Focus list; one fix pass.
- [ ] Report, and ask before applying `0050` to production and before merging and pushing. **Migration first, then the push:** the new code reads both tables.
