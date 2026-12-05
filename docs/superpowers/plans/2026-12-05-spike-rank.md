# Spike Watch Ranking and Top 10 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each Spike watch list is ranked by its stored pre-market move and shows only its top 10. The record counts
only the top 10 each morning showed.

**Architecture:** This is a web-only change. Pure functions in `web/lib/spikes.ts` rank a list (`rankRows`) and cut it
to its top 10 (`TOP`). `SpikeList` shows the top 10. `SpikeRecord` tallies each settled morning's top 10, which it
finds by ranking that morning's whole list, so the loader now returns every row instead of the settled rows only.

**Tech Stack:** Next.js (this repo's version differs from older ones: read `web/AGENTS.md`), React server and client
components, TypeScript, Vitest (`renderToStaticMarkup`), Playwright against the local Supabase stack.

**Spec:** `docs/superpowers/specs/2026-12-05-spike-rank-design.md` amends `docs/superpowers/specs/2026-12-04-spike-watch-design.md`.

## Global Constraints

- **Scope:** web only. No pipeline, migration or schema change, and no other page changes.
- **Display only:** no orders, alerts or sizing. No "best pick", "buy", "will rise", "will spike" or "recommend" wording.
- **Ranking rule:**
  - Stocks with a pre-market move come first, biggest move first. A move means `premarketStatus === 'priced'` and
    `premarketMove !== null`. A move of 0 counts.
  - Every other stock follows in the old order (`orderRows`: both lists first, then the smallest float value, no float
    last, then by symbol).
  - Ties in the move use the old order.
- **Top 10:** `TOP = 10`. Each list shows its first 10 rows by `rankRows`.
- **Record:**
  - A morning's top 10 comes from ranking all that morning's rows, whatever their later status, because that is what
    the page showed.
  - Its tallies count only those rows.
- **Exact copy.** Use these strings verbatim; the tests pin them:
  - `SPIKES_LINE`: `Cheap US stocks whose tradable shares just shrank (a recent reverse split, or a float under 1 million shares) and that showed heat yesterday: the 10 with the biggest pre-market moves. Much of the rise often comes before the open, and from the open the typical one falls. A watch list, not picks: nothing is ordered.`
  - `RANK_NOTE`: `Ranked by the pre-market move, biggest first. Stocks without a pre-market price come after: both lists first, then the smallest float.`
  - `UNRANKED_NOTE`: `No pre-market prices for this list, so it keeps the usual order: both lists first, then the smallest float.`
  - `moreLine(n)`: `1 more stock matched the rules.` and `38 more stocks matched the rules.`
  - `RESEARCH_LINE` (Task 2): `In the research, about 2 to 3 in 100 of all the stocks matching the rules doubled the next day, and the typical one fell about 3%.`
  - Misses line (Task 2): `Across all cheap stocks, 5 doubled on 2 mornings; on a list the night before: 1; in that morning's top 10: 1.`
  - +50% line (Task 2): `Listed stocks that rose 50% or more the next day: 48; in that morning's top 10: 38.`
  - Record label (Task 2): `top 10 each morning, since the first list`
- **Test commands:** web tests run from PowerShell, never Bash, from `web/`:
  - `npx vitest run <files>` and the full `npx vitest run`;
  - `npm run typecheck` and `npm run lint`;
  - `npx playwright test e2e/spikes.spec.ts`. The local Supabase stack is already running.
- **Files that are off limits:**
  - Never open, stage or commit `web/.local/`. Stage files by name, never with `git add -A` or `git add .`.
  - Never read `pipeline/.env.local`, and never connect to the production database.
- **Git:**
  - Commit on branch `spike-rank`. Never push or merge, and never use `--no-verify`.
  - Run `git commit` as its own command: a hook blocks any command that contains a `-n` flag.
  - End commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Test data:** tests use made-up symbols starting with Z, as the existing tests do.

## Review Focus

1. **No pre-market move on a list at all** (the fetch failed, or a list stored before the reading existed). Expected:
   the old order, and a note saying so, on today's list and on earlier ones. Pinned in Task 1 (the `rankRows`
   fallback test and the SpikeList note tests).
2. **A priced reading with no move, and a flat move of exactly 0.** Expected: the first goes unranked (the page shows
   "Pre-market price unavailable"); the second ranks as a move. Pinned in Task 1 (the `hasPremarketMove` test).
3. **Lists of exactly 10 and of 11.** Expected: no "more" line at 10, and "1 more stock matched the rules." at 11.
   Pinned in Task 1 (SpikeList test).
4. **A top-10 stock voided later by a split, or left with no price.** Expected: it keeps its place in that morning's
   top 10, and the 11th is not promoted into the record. Pinned in Task 2 (the `topOfEachDay` test).
5. **A listed doubler or +50% stock outside the top 10.** Expected: it counts as listed but not as in the top 10.
   Pinned in Task 2 (the `missesLine`/`up50Line` test, the SpikeRecord test and the e2e test).

**Controller-only, not a task:** the production backfill of the replayed rows' pre-market readings (design point 6).
No subagent touches production.

---

### Task 1: The list, ranked by the pre-market move, top 10 shown

**Files:**
- Modify: `web/lib/spikes.ts`
  - the header comment;
  - `SPIKES_LINE` and `NOTES`;
  - remove `ORDER_NOTE`;
  - add `RANK_NOTE`, `UNRANKED_NOTE`, `TOP`, `hasPremarketMove`, `rankRows` and `moreLine`.
- Modify: `web/components/spikes/SpikeList.tsx`
- Test: `web/lib/spikes.test.ts`, `web/components/spikes/SpikeList.test.tsx`, `web/e2e/spikes.spec.ts`

**Interfaces:**
- Consumes: the existing `orderRows(rows: SpikeRow[]): SpikeRow[]`, which stays exported and unchanged.
- Produces (Task 2 uses `TOP` and `rankRows`):
  - `export const TOP = 10`
  - `export const hasPremarketMove = (row: SpikeRow): boolean`
  - `export function rankRows(rows: SpikeRow[]): SpikeRow[]`, which returns a new array
  - `export const moreLine = (n: number): string`
  - `export const RANK_NOTE: string` and `export const UNRANKED_NOTE: string`

- [ ] **Step 1: Write the failing lib tests in `web/lib/spikes.test.ts`**

  Change the imports: drop `ORDER_NOTE`, and add `RANK_NOTE`, `UNRANKED_NOTE`, `TOP`, `hasPremarketMove`, `moreLine`
  and `rankRows`. Then make these edits to the copy test:
  - assert `SPIKES_LINE`, `RANK_NOTE` and `UNRANKED_NOTE` as given in Global Constraints;
  - drop the `ORDER_NOTE` line;
  - keep the `RESEARCH_LINE` line as it is; Task 2 changes it;
  - assert `NOTES` as these 7 lines, in order:

```ts
    expect(NOTES).toEqual([
      "Float is Yahoo's figure and can lag a split. When Yahoo refuses, a saved reading up to 30 days old stands in; each row says where its float came from.",
      'New listings join after 25 sessions of history.',
      'Prices are daily bars adjusted for splits; results are settled the next morning.',
      "The ranking was tested on one month only (Nov 4 to Dec 4, 2026), with pre-market prices rebuilt from Yahoo's 5-minute bars; that month's lists are ranked the same way here.",
      'Much of the rise often comes before the open. In that month, 7 in 100 of the top 10 rose 50% or more above their opening price (3 in 100 of the rest), and the typical one closed 2% below its open.',
      'The research had no delisted stocks, which flatters it.',
      'The Day trade scan skips stocks under $1 and thinly traded ones, so it rarely covers these; this page does not use it.',
    ])
```

  New tests:

```ts
describe('hasPremarketMove', () => {
  it('needs a priced reading with a move; a flat move of 0 counts (Review Focus 2)', () => {
    expect(hasPremarketMove(row({ premarketStatus: 'priced', premarketMove: 0 }))).toBe(true)
    expect(hasPremarketMove(row({ premarketStatus: 'priced', premarketMove: null }))).toBe(false)
    expect(hasPremarketMove(row({ premarketStatus: 'no_trades' }))).toBe(false)
    expect(hasPremarketMove(row({ premarketStatus: 'failed' }))).toBe(false)
    expect(hasPremarketMove(row())).toBe(false)
  })
})

describe('rankRows', () => {
  it('puts stocks with a pre-market move first, biggest first, then the rest in the old order', () => {
    const rows = [
      row({ symbol: 'ZNOT', premarketStatus: 'no_trades' }),
      row({ symbol: 'ZDWN', premarketStatus: 'priced', premarketMove: -0.05 }),
      row({ symbol: 'ZBTH', onF: true, floatValue: 900_000, premarketStatus: 'failed' }),
      row({ symbol: 'ZUP1', premarketStatus: 'priced', premarketMove: 0.12 }),
      row({ symbol: 'ZNUL' }),
      row({ symbol: 'ZUP2', premarketStatus: 'priced', premarketMove: 0.83 }),
      row({ symbol: 'ZPNM', premarketStatus: 'priced', premarketMove: null }),
    ]
    expect(rankRows(rows).map((r) => r.symbol)).toEqual(['ZUP2', 'ZUP1', 'ZDWN', 'ZBTH', 'ZNOT', 'ZNUL', 'ZPNM'])
  })

  it('breaks a tie in the move by the old order', () => {
    const rows = [
      row({ symbol: 'ZTB', premarketStatus: 'priced', premarketMove: 0.2, floatValue: 2_000_000 }),
      row({ symbol: 'ZTA', premarketStatus: 'priced', premarketMove: 0.2, floatValue: 1_000_000 }),
      row({ symbol: 'ZTC', onF: true, premarketStatus: 'priced', premarketMove: 0.2, floatValue: 3_000_000 }),
    ]
    expect(rankRows(rows).map((r) => r.symbol)).toEqual(['ZTC', 'ZTA', 'ZTB'])
  })

  it('keeps the old order when no stock has a pre-market move (Review Focus 1)', () => {
    const rows = [
      row({ symbol: 'ZB', floatValue: 2_000_000, premarketStatus: 'failed' }),
      row({ symbol: 'ZA', floatValue: 1_000_000, premarketStatus: 'no_trades' }),
      row({ symbol: 'ZC', floatValue: 500_000 }),
    ]
    expect(rankRows(rows).map((r) => r.symbol)).toEqual(['ZC', 'ZA', 'ZB'])
  })

  it('leaves the given array alone', () => {
    const rows = [row({ symbol: 'ZB' }), row({ symbol: 'ZA', premarketStatus: 'priced', premarketMove: 0.1 })]
    rankRows(rows)
    expect(rows.map((r) => r.symbol)).toEqual(['ZB', 'ZA'])
  })
})

describe('moreLine', () => {
  it('counts the stocks past the top 10', () => {
    expect(TOP).toBe(10)
    expect(moreLine(1)).toBe('1 more stock matched the rules.')
    expect(moreLine(38)).toBe('38 more stocks matched the rules.')
  })
})
```

- [ ] **Step 2: Run them to see them fail**

  Run in PowerShell, from `web/`: `npx vitest run lib/spikes.test.ts`
  Expected: FAIL. The new exports are missing, and the copy asserts differ.

- [ ] **Step 3: Implement in `web/lib/spikes.ts`**

  - Add `TOP`, `hasPremarketMove`, `rankRows`, `moreLine`, `RANK_NOTE` and `UNRANKED_NOTE` per the Interfaces block
    and Global Constraints.
  - Update `SPIKES_LINE` and `NOTES`, and remove `ORDER_NOTE`.
  - `rankRows` sorts a copy. Rows with a move come before rows without one, and a larger move comes first. Otherwise
    use `orderRows`' comparison: extract it into one named comparator that both functions use, so the tiebreak and the
    fallback are the old order exactly. Never test a move for truthiness, because 0 is a move.
  - Rewrite the header comment's "nothing here ... ranks a stock" to say each list is ranked by the pre-market move
    and shows its top 10 (owner 2026-12-05), and that nothing is ordered or sized.

- [ ] **Step 4: Run the lib tests to see them pass**

  Run: `npx vitest run lib/spikes.test.ts`
  Expected: PASS.

- [ ] **Step 5: Write the failing component tests in `web/components/spikes/SpikeList.test.tsx`**

  Change the import: replace `ORDER_NOTE` with `RANK_NOTE` and `UNRANKED_NOTE`. Then update these existing tests:
  - **The first test:** rename it to `puts a stock with a pre-market move first, then both lists, then the smallest
    float, with each row its mark, reasons and pre-market line`. It expects `['ZS4', 'ZS2', 'ZS3', 'ZS1']`:
    - `shown[0]` contains `Pre-market +12.3% at 8:20 AM`;
    - `shown[1]` contains `Both lists`;
    - `shown[2]` contains `List F`;
    - `shown[3]` contains `List A`, `reasonsLine(rows[0])`, `Zs One Corp` and `href="/ticker/ZS1"`.
  - **`says no stock matched on a morning that listed none`:** replace `not.toContain(ORDER_NOTE)` with
    `not.toContain('data-testid="spike-order-note"')`.
  - **`says the order is not a ranking only when asked`:** replace it with the note tests below.

  New tests:

```tsx
const ranked = (n: number): SpikeRow[] =>
  Array.from({ length: n }, (_, i) =>
    row({ id: i + 1, symbol: `ZR${String(i).padStart(2, '0')}`, premarketStatus: 'priced', premarketMove: i / 100 }))

it('ranks by the pre-market move and shows only the top 10, with how many more matched', () => {
  const html = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={ranked(12)} />)
  expect(symbols(html)).toEqual(['ZR11', 'ZR10', 'ZR09', 'ZR08', 'ZR07', 'ZR06', 'ZR05', 'ZR04', 'ZR03', 'ZR02'])
  expect(html).toContain('data-testid="spike-more"')
  expect(html).toContain('2 more stocks matched the rules.')
})

it('shows a list of 10 whole with no more line, and says 1 more for 11 (Review Focus 3)', () => {
  const ten = renderToStaticMarkup(<SpikeList day={day({ listed: 10 })} rows={ranked(10)} />)
  expect(symbols(ten)).toHaveLength(10)
  expect(ten).not.toContain('data-testid="spike-more"')
  const eleven = renderToStaticMarkup(<SpikeList day={day({ listed: 11 })} rows={ranked(11)} />)
  expect(symbols(eleven)).toHaveLength(10)
  expect(eleven).toContain('1 more stock matched the rules.')
})

it("says today's list is ranked, or that it keeps the usual order with no pre-market prices (Review Focus 1)", () => {
  const priced = [row({ symbol: 'ZP1', premarketStatus: 'priced', premarketMove: 0.3 }), row({ id: 2, symbol: 'ZP2', premarketStatus: 'no_trades' })]
  expect(renderToStaticMarkup(<SpikeList day={day()} rows={priced} note />)).toContain(RANK_NOTE)
  const none = [row({ symbol: 'ZP1', premarketStatus: 'failed' }), row({ id: 2, symbol: 'ZP2' })]
  const html = renderToStaticMarkup(<SpikeList day={day()} rows={none} note />)
  expect(html).toContain(UNRANKED_NOTE)
  expect(html).not.toContain(RANK_NOTE)
})

it('notes an earlier list only when it kept the usual order', () => {
  const priced = renderToStaticMarkup(<SpikeList day={day()} rows={[row({ premarketStatus: 'priced', premarketMove: 0.3 })]} />)
  expect(priced).not.toContain('data-testid="spike-order-note"')
  const none = renderToStaticMarkup(<SpikeList day={day()} rows={[row({ premarketStatus: 'no_trades' })]} />)
  expect(none).toContain(UNRANKED_NOTE)
})

it('has a Now cell for each of the 10 shown only', () => {
  const html = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={ranked(12)} refresh={refresh} />)
  expect([...html.matchAll(/data-testid="spike-now"/g)]).toHaveLength(10)
})
```

- [ ] **Step 6: Run them to see them fail**

  Run: `npx vitest run components/spikes/SpikeList.test.tsx`
  Expected: FAIL. The order, the count of rows, and the missing notes and more line all differ.

- [ ] **Step 7: Implement in `web/components/spikes/SpikeList.tsx`**

  - **Rows:** rank the rows with `rankRows` and show the first `TOP`.
  - **More line:** right under the table, `<p className="sub" data-testid="spike-more">` holds `moreLine(more)` when
    more than `TOP` matched.
  - **Order note** (`data-testid="spike-order-note"`, under a list that has rows):
    - with `note` (today's list): `RANK_NOTE` when any row `hasPremarketMove`, else `UNRANKED_NOTE`;
    - without `note`: `UNRANKED_NOTE` only when no row has a move.
  - **Refresh:** send only the shown symbols (`refresh(shown.map(...), day.day)`). The asked set is `askedSymbols` of
    the shown symbols.
  - **Doc comment:** update it from "display order ... not a ranking" to the ranked top 10.

- [ ] **Step 8: Run the component and lib tests to see them pass**

  Run: `npx vitest run components/spikes/SpikeList.test.tsx lib/spikes.test.ts`
  Expected: PASS.

- [ ] **Step 9: Update `web/e2e/spikes.spec.ts`**

  Change the import: replace `ORDER_NOTE` with `RANK_NOTE` and `UNRANKED_NOTE`. Then update these tests:
  - **The first test** (the menu, and today's list in order):
    - rename it to end `...shows today's list ranked`;
    - seed ZS1 with `premarketStatus: 'priced', premarketMove: 0.3`, and leave ZS2 (both lists) with no reading;
    - expect the symbols `['ZS1', 'ZS2']`;
    - `rows.nth(0)` contains `List A` and `Pre-market +30.0%`, and `rows.nth(1)` contains `Both lists`;
    - move the reasons-line assertion to `rows.nth(0)`;
    - expect `RANK_NOTE` in place of `ORDER_NOTE`, and `newest.getByTestId('spike-more')` to have count 0;
    - update the comment that explains the order.
  - **`Refresh fills the Now column...`:**
    - seed 12 rows (`ZS00` to `ZS11`, `floatValue: i + 1`, `jClose: 1`) on `lastWeekday()`;
    - the Now cells number 10;
    - `now.first()` contains `US$1.45`, `+45.0%` and `high US$1.50`;
    - the status matches `/^Live prices for 10 of 10\. \d{1,2}:\d{2} [AP]M New York time\.$/`, which shows that only
      the 10 shown were asked.
  - **`before the open Refresh says no trades yet today, and asks only the first 60 stocks`:**
    - rename it `...asks only the 10 shown`;
    - seed 12 rows today with `floatValue: i + 1`;
    - expect 10 rows, and `spike-more` with the text `2 more stocks matched the rules.`;
    - after Refresh, the status matches
      `/^No trades yet today: live prices start at the 9:30 AM open\. \d{1,2}:\d{2} [AP]M New York time\.$/`;
    - the Now cells read `No trades yet today` ×10.
  - **`the record counts a settled double...`:** replace the last line with
    `await expect(page.getByText(UNRANKED_NOTE)).toHaveCount(2)`, because neither list has pre-market prices. Update
    its comment.

- [ ] **Step 10: Run the e2e file, the full unit suite, typecheck and lint**

  Run in PowerShell, from `web/`:
  - `npx playwright test e2e/spikes.spec.ts`
  - `npx vitest run`
  - `npm run typecheck`
  - `npm run lint`

  Expected: all pass.

- [ ] **Step 11: Commit**

```bash
git add web/lib/spikes.ts web/lib/spikes.test.ts web/components/spikes/SpikeList.tsx web/components/spikes/SpikeList.test.tsx web/e2e/spikes.spec.ts
git commit -m "feat: spike watch: rank each list by the pre-market move and show its top 10"
```

  The commit message also ends with the Co-Authored-By line.

---

### Task 2: The record over each morning's top 10

**Files:**
- Modify: `web/lib/spikes.ts`
  - add `topOfEachDay` and `up50Line`;
  - change `missesLine` to `missesLine(days, rows)`;
  - update `RESEARCH_LINE`.
- Modify: `web/lib/data/spikes.ts`: `SpikesData.settled` becomes `history`, which holds every row.
- Modify: `web/components/spikes/SpikeRecord.tsx`: the prop `settled` becomes `rows`.
- Modify: `web/app/(app)/spikes/page.tsx`
- Test: `web/lib/spikes.test.ts`, `web/components/spikes/SpikeRecord.test.tsx`, `web/e2e/spikes.spec.ts`

**Interfaces:**
- Consumes (Task 1): `TOP` and `rankRows(rows: SpikeRow[]): SpikeRow[]`.
- Produces:
  - `export function topOfEachDay(rows: SpikeRow[]): SpikeRow[]`: each day's rows ranked by `rankRows` and cut to
    the first `TOP`, days in the order they first appear in `rows`.
  - `export function missesLine(days: SpikeDay[], rows: SpikeRow[]): string`: `rows` is every row of those days,
    of any status.
  - `export function up50Line(days: SpikeDay[], rows: SpikeRow[]): string`: settled rows on settled days with
    `up50 === true`, and how many of them are in their morning's top 10.
  - `SpikesData.history: SpikeRow[]`: every `spike_watch` row, of any status, newest first (by day, then symbol).
  - `SpikeRecord({ rows, days }: { rows: SpikeRow[]; days: SpikeDay[] })`

- [ ] **Step 1: Write the failing lib tests in `web/lib/spikes.test.ts`**

  - **Imports:** add `topOfEachDay` and `up50Line`.
  - **Copy test:** assert the new `RESEARCH_LINE`.
  - **The three `missesLine` tests:** call `missesLine(days, rows)`, and end each expected string with
    `; in that morning's top 10: K.`:
    - the first passes `[settled({ day: '2026-12-02', symbol: 'ZD1', doubled: true, up50: true })]` and expects
      `...on a list the night before: 1; in that morning's top 10: 1.`;
    - the other two pass `[]` and expect `...: 2; in that morning's top 10: 0.` and
      `...: 0; in that morning's top 10: 0.`.

  New tests:

```ts
describe('topOfEachDay', () => {
  it("keeps each morning's first 10 by rank, a top stock voided later keeping its place (Review Focus 4)", () => {
    const first = Array.from({ length: 11 }, (_, i) =>
      settled({ day: '2026-12-01', symbol: `ZT${String(i).padStart(2, '0')}`, premarketStatus: 'priced', premarketMove: (20 - i) / 100 }))
    first[0] = { ...first[0], status: 'void' }
    const top = topOfEachDay([...first, settled({ day: '2026-12-02', symbol: 'ZOTH' })])
    expect(top.filter((r) => r.day === '2026-12-01').map((r) => r.symbol)).toEqual(
      ['ZT00', 'ZT01', 'ZT02', 'ZT03', 'ZT04', 'ZT05', 'ZT06', 'ZT07', 'ZT08', 'ZT09'])
    expect(top.filter((r) => r.day === '2026-12-02').map((r) => r.symbol)).toEqual(['ZOTH'])
  })
})

describe('up50Line', () => {
  it('counts the listed stocks that rose 50% or more on settled days, and those in the top 10', () => {
    const days = [day({ day: '2026-12-03' }), day({ day: '2026-12-04', settledAt: null })]
    const rows = [
      settled({ day: '2026-12-03', symbol: 'ZU1', up50: true }),
      settled({ day: '2026-12-03', symbol: 'ZU2', up50: true, doubled: true }),
      settled({ day: '2026-12-03', symbol: 'ZU3' }),
      row({ day: '2026-12-03', symbol: 'ZU4', status: 'void', up50: true }),
      settled({ day: '2026-12-04', symbol: 'ZU5', up50: true }),
    ]
    expect(up50Line(days, rows)).toBe("Listed stocks that rose 50% or more the next day: 2; in that morning's top 10: 2.")
  })

  it("counts a listed stock outside that morning's top 10 as listed, not in the top 10 (Review Focus 5)", () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, i) => settled({ day: '2026-12-04', symbol: `ZT${i}`, premarketStatus: 'priced', premarketMove: 0.1 })),
      settled({ day: '2026-12-04', symbol: 'ZLATE', doubled: true, up50: true }),
    ]
    const days = [day({ doubled: [{ symbol: 'ZLATE', high: 1.5, close: 0.4, on: 'A' }] })]
    expect(up50Line(days, rows)).toBe("Listed stocks that rose 50% or more the next day: 1; in that morning's top 10: 0.")
    expect(missesLine(days, rows)).toBe(
      "Across all cheap stocks, 1 doubled on 1 morning; on a list the night before: 1; in that morning's top 10: 0.",
    )
  })
})
```

- [ ] **Step 2: Run them to see them fail**

  Run: `npx vitest run lib/spikes.test.ts`
  Expected: FAIL. The new functions are missing, and `missesLine` has the old shape.

- [ ] **Step 3: Implement in `web/lib/spikes.ts`**

  - Add `topOfEachDay`, `missesLine(days, rows)` and `up50Line(days, rows)` per the Interfaces block and the Global
    Constraints copy.
  - The misses line counts, among the listed doublers (on `A+F`, `A` or `F`), those whose symbol is in their day's
    top 10.
  - Update `RESEARCH_LINE`, and the doc comments of `tallyOf` and `missesLine` (the record passes
    `topOfEachDay(rows)` to `tallyOf`).

- [ ] **Step 4: Run the lib tests to see them pass**

  Run: `npx vitest run lib/spikes.test.ts`
  Expected: PASS.

- [ ] **Step 5: Write the failing component tests in `web/components/spikes/SpikeRecord.test.tsx`**

  - **Props:** render `<SpikeRecord rows={...} days={...} />` everywhere.
  - **`line()` helper:** it decodes `&#x27;` to `'` for every line, and the research assert drops its own
    `replaceAll`.
  - **Expected strings:**
    - misses: `Across all cheap stocks, 4 doubled on 2 mornings; on a list the night before: 2; in that morning's top 10: 2.`
    - new `spike-up50`: `Listed stocks that rose 50% or more the next day: 3; in that morning's top 10: 3.`
    - in the empty record, misses: `...0 doubled on 0 mornings; on a list the night before: 0; in that morning's top 10: 0.`
    - in the empty record, `spike-up50`: `Listed stocks that rose 50% or more the next day: 0; in that morning's top 10: 0.`
  - **Label:** the markup contains `top 10 each morning, since the first list`.

  New test:

```tsx
it('counts only the top 10 each morning showed (Review Focus 5)', () => {
  const many = [
    ...Array.from({ length: 10 }, (_, i) => ({ ...settled('2026-12-02', `ZT${i}`, 'A', 0.1), premarketStatus: 'priced' as const, premarketMove: 0.3 - i / 100 })),
    settled('2026-12-02', 'ZLATE', 'A', 0.6, true),
  ]
  const html = renderToStaticMarkup(<SpikeRecord rows={many} days={[day('2026-12-02', { doubled: [doubler('ZLATE', 'A')] })]} />)
  expect(line(html, 'spike-record-a')).toBe(
    'List A: 10 names on 1 morning · 0 doubled the next day (0.0%) · 0 up 50% or more · median next close +10.0% · 10 of 10 closed up',
  )
  expect(line(html, 'spike-up50')).toBe("Listed stocks that rose 50% or more the next day: 1; in that morning's top 10: 0.")
  expect(line(html, 'spike-misses')).toBe(
    "Across all cheap stocks, 1 doubled on 1 morning; on a list the night before: 1; in that morning's top 10: 0.",
  )
})
```

- [ ] **Step 6: Run them to see them fail**

  Run: `npx vitest run components/spikes/SpikeRecord.test.tsx`
  Expected: FAIL.

- [ ] **Step 7: Implement the record, the loader and the page**

  - **`SpikeRecord.tsx`:**
    - takes `rows` (every row, of any status);
    - tallies `topOfEachDay(rows)`;
    - shows the label above;
    - after the partial line, shows `<p data-testid="spike-up50">` with `up50Line(days, rows)`, then the misses line
      `missesLine(days, rows)` and the research line;
    - update its doc comment.
  - **`lib/data/spikes.ts`:**
    - `settled` becomes `history`;
    - the second query drops `.eq('status', 'settled')` and keeps its ordering and paging;
    - update the doc comments.
  - **`page.tsx`:**
    - render `<SpikeRecord rows={data.history} days={data.days} />`;
    - in the doc comment, change "nothing here places an order or ranks a stock" to say the lists are ranked by the
      pre-market move and show their top 10, and that nothing is ordered.

- [ ] **Step 8: Run the component and lib tests to see them pass**

  Run: `npx vitest run components/spikes/SpikeRecord.test.tsx lib/spikes.test.ts`
  Expected: PASS.

- [ ] **Step 9: Update `web/e2e/spikes.spec.ts`**

  - **`the record counts a settled double...`:**
    - the misses line expects
      `Across all cheap stocks, 2 doubled on 1 morning; on a list the night before: 1; in that morning's top 10: 1.`;
    - add `record.getByTestId('spike-up50')`, expecting
      `Listed stocks that rose 50% or more the next day: 1; in that morning's top 10: 1.`;
    - the record contains `top 10 each morning, since the first list`.
  - **New test `the record counts only the top 10 each morning showed`:**
    - seed a settled day `daysAgo(1)` (`jDay: daysAgo(2)`, `listed: 11`, `settledAt` now, `pricedD: 4900`,
      `up50Count: 1`, `doubled: [{ symbol: 'ZT10', high: 1.2, close: 0.6, on: 'A' }]`);
    - seed ten settled rows `ZT00` to `ZT09`:
      - `premarketStatus: 'priced'`, `premarketMove: 0.2 - i / 100`;
      - `dOpen: 2`, `dHigh: 2.2`, `dLow: 1.9`, `dClose: 2.2`, `dDollar: 900_000`;
      - `highChange: 0.1`, `closeChange: 0.1`, `doubled: false`, `up50: false`;
    - seed `ZT10`: settled with no reading, `dHigh: 4.4`, `dClose: 3.2`, `highChange: 1.2`, `closeChange: 0.6`,
      `doubled: true`, `up50: true`;
    - expect:
      - `spike-record-a` contains `List A: 10 names on 1 morning · 0 doubled the next day (0.0%)`;
      - `spike-up50` reads `Listed stocks that rose 50% or more the next day: 1; in that morning's top 10: 0.`;
      - `spike-misses` reads
        `Across all cheap stocks, 1 doubled on 1 morning; on a list the night before: 1; in that morning's top 10: 0.`;
      - the list shows 10 rows without `ZT10`, and `spike-more` reads `1 more stock matched the rules.`.

- [ ] **Step 10: Run the e2e file, the full unit suite, typecheck and lint**

  Run in PowerShell, from `web/`:
  - `npx playwright test e2e/spikes.spec.ts`
  - `npx vitest run`
  - `npm run typecheck`
  - `npm run lint`

  Expected: all pass.

- [ ] **Step 11: Commit**

```bash
git add web/lib/spikes.ts web/lib/spikes.test.ts web/lib/data/spikes.ts web/components/spikes/SpikeRecord.tsx web/components/spikes/SpikeRecord.test.tsx "web/app/(app)/spikes/page.tsx" web/e2e/spikes.spec.ts
git commit -m "feat: spike watch: the record counts each morning's top 10"
```

  The commit message also ends with the Co-Authored-By line.
