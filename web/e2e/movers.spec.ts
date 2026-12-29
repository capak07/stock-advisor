import { expect, test, type Page } from '@playwright/test'
import { E2E_NOW_COOKIE } from '../lib/clock'
import { EMPTY_LINE, HEAD_LABEL, MOVER_BEST_LINE, MOVER_STRONG_LINE, NOTES, PAGE_LINE, RECORD_LINE, TOP_MOVE_LINE } from '../lib/movers'
import { nyAt, resetData, seedMover, seedMoverBuild, seedPlus5Pick, sql } from './db'

const list = (page: Page) => page.getByTestId('mv-list')
const rows = (page: Page) => list(page).getByTestId('mv-row')
const goneRows = (page: Page) => list(page).getByTestId('mv-gone-row')
const folds = (page: Page) => page.getByTestId('mv-earlier')
/** A record row's values as shown (the phone labels are hidden at this width). */
const recordCells = (page: Page, id: string) => page.getByTestId('mv-record').getByTestId(id).getByRole('cell').allInnerTexts()
/** Pins the server's clock to `at` (honoured only under these tests: lib/clock.ts). */
const pinServerClock = (page: Page, at: Date) =>
  page.context().addCookies([{ name: E2E_NOW_COOKIE, value: at.toISOString(), url: 'http://127.0.0.1:3100' }])
const STATUS_TIME = String.raw`\d{1,2}:\d{2} [AP]M New York time\.`

test.beforeEach(resetData)

/**
 * Mon 2026-11-23 (the Yahoo stub's day): lists at 7:00 (1 listed), 7:30 (3 listed, 2 new) and 8:30 (2 listed, 1 new),
 * the 8:00 list not built. ZM1 first on 7:30 at rank 1 and last on 8:30 at rank 1; ZM2 first on 8:30 at rank 2; NOPE
 * (which the stub fails) first and last on 7:30 at rank 2; ZM3 first on 7:00 and last on 7:30 at rank 3.
 */
async function seedMorning(name?: string) {
  await seedMoverBuild({ slot: '07:00', listed: 1, matched: 1, firstTime: 1 })
  await seedMoverBuild({ slot: '07:30', listed: 3, matched: 3, firstTime: 2 })
  await seedMoverBuild({ slot: '08:30', listed: 2, matched: 2, firstTime: 1 })
  const named = name === undefined ? {} : { name }
  await seedMover({
    symbol: 'ZM1',
    ...named,
    firstSlot: '07:30',
    lastSlot: '08:30',
    lastRank: 1,
    lastPrice: 104,
    lastMove: 0.3,
    slots: ['07:30', '08:30'],
    newsTitle: 'Zm One wins a contract',
    newsUrl: 'https://finance.yahoo.com/news/zm1.html',
    newsAt: nyAt('2026-11-23', '08:20').toISOString(),
    newsCheckedAt: nyAt('2026-11-23', '08:31').toISOString(),
  })
  await seedMover({
    symbol: 'ZM2',
    name: name ?? 'Zm Two Inc',
    firstSlot: '08:30',
    firstRank: 2,
    slots: ['08:30'],
    newsCheckedAt: nyAt('2026-11-23', '08:31').toISOString(),
  })
  await seedMover({ symbol: 'NOPE', name: name ?? 'Nope Corp', firstSlot: '07:30', firstRank: 2, slots: ['07:30'] })
  await seedMover({ symbol: 'ZM3', name: name ?? 'Zm Three Ltd', firstSlot: '07:00', lastSlot: '07:30', lastRank: 3, slots: ['07:00', '07:30'] })
}

/**
 * That morning's +5% Chance list, ranked by the pre-market move: ZM1 its #1 and the model's #2 (Best), ZM3 the model's
 * #8 (Strong), ZM2 up 22% but outside the model's top 10 (no pill).
 */
async function seedChanceList() {
  const pick = { day: '2026-11-23', premarketStatus: 'priced' as const, premarketPrice: 104 }
  await seedPlus5Pick({ ...pick, symbol: 'ZM1', rank: 1, modelRank: 2, premarketMove: 0.3 })
  await seedPlus5Pick({ ...pick, symbol: 'ZM3', rank: 2, modelRank: 8, premarketMove: 0.25 })
  await seedPlus5Pick({ ...pick, symbol: 'ZM2', rank: 3, modelRank: 20, premarketMove: 0.22 })
}

test('the menu opens Pre-market movers, right after After-hours flags', async ({ page }) => {
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Main' })
  const names = await sidebar.getByRole('link').allTextContents()
  expect(names[names.indexOf('After-hours flags') + 1]).toBe('Pre-market movers')
  await sidebar.getByRole('link', { name: 'Pre-market movers' }).click()
  await expect(page).toHaveURL(/\/movers$/)
  await expect(sidebar.getByRole('link', { name: 'Pre-market movers' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'Pre-market movers', level: 1 })).toBeVisible()
  await expect(page.getByText(HEAD_LABEL)).toBeVisible()
  await expect(page.getByText(PAGE_LINE)).toBeVisible()
  // nothing stored yet
  await expect(page.getByTestId('mv-empty')).toHaveText(EMPTY_LINE)
  await expect(list(page)).toHaveCount(0)
})

test('the newest list shows when each stock first appeared, the lists that ran and a live Price now', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-11-23', '08:40'))
  await seedMorning()
  await page.goto('/movers')

  await expect(list(page).getByRole('heading', { name: 'Monday, Nov 23 · 8:30 AM list', level: 2 })).toBeVisible()
  await expect(list(page).getByTestId('mv-listed')).toHaveText('2 listed · as of 8:31 AM · 3 of 5 lists so far')
  await expect(list(page).getByTestId('mv-builds')).toHaveText('Lists: 7:00 · 1, 7:30 · 3 (2 new), 8:00 · not built, 8:30 · 2 (1 new)')
  await expect(list(page).locator('table').first().getByRole('columnheader')).toHaveText([
    '#',
    'Stock',
    'First listed',
    'Move',
    'Price now',
    'Result',
  ])
  expect(await rows(page).locator('a.sym').allTextContents()).toEqual(['ZM1', 'ZM2'])

  const zm1 = rows(page).first()
  await expect(zm1.getByTestId('mv-first')).toContainText('7:30 AM list')
  await expect(zm1.getByTestId('mv-first')).toContainText('US$100.00 · +25.0%')
  await expect(zm1.getByTestId('mv-move')).toContainText('+30.0%')
  await expect(zm1.getByTestId('mv-move')).toContainText('US$104.00 · 8:30 AM')
  await expect(zm1.getByTestId('mv-sub')).toHaveText('Close US$80.00 · US$60K traded yesterday · 6 of the last 6 bars traded')
  // the newest headline since the close, linked out; none for ZM2; no line for a stock never checked (NOPE)
  await expect(zm1.getByTestId('mv-news')).toHaveText('News 8:20 AM · Zm One wins a contract')
  await expect(zm1.getByTestId('mv-news').getByRole('link', { name: 'Zm One wins a contract' })).toHaveAttribute(
    'href',
    'https://finance.yahoo.com/news/zm1.html',
  )
  await expect(rows(page).nth(1).getByTestId('mv-news')).toHaveText('No headline since the close')
  await expect(goneRows(page).nth(1).getByTestId('mv-news')).toHaveCount(0)
  // the stub prices every stock at US$112 after a close of 100
  await expect(zm1.getByTestId('mv-now')).toContainText('US$112.00')
  await expect(zm1.getByTestId('mv-now-close')).toHaveText('+12.0% today')
  await expect(zm1.getByTestId('mv-now-since')).toHaveText('+12.0% since first listed')
  await expect(zm1.getByTestId('mv-now-since')).toHaveAttribute('title', 'Since the first-listed price')
  await expect(zm1.getByTestId('mv-now-since')).toHaveClass(/\bgain\b/)
  await expect(zm1.getByTestId('mv-result')).toContainText('Not settled yet')

  // the stocks no longer on the 8:30 list, in the order they were first listed (ZM3 at 7:00, NOPE at 7:30)
  await expect(list(page).getByRole('heading', { name: 'No longer listed', level: 3 })).toBeVisible()
  expect(await goneRows(page).locator('a.sym').allTextContents()).toEqual(['ZM3', 'NOPE'])
  await expect(goneRows(page).nth(0).getByTestId('mv-move')).toContainText('last on the 7:30 list')
  await expect(goneRows(page).nth(1).getByTestId('mv-move')).toContainText('last on the 7:30 list')
  await expect(goneRows(page).nth(1).getByTestId('mv-now')).toHaveText(/No live price/)

  await expect(list(page).getByTestId('mv-foot')).toHaveText('Yahoo answered for 5,412 of 5,588 stocks · the 8:00 list was not built.')
  await expect(list(page).getByTestId('mv-partial')).toHaveCount(0)
  await expect(list(page).getByTestId('mv-now-status')).toHaveText(
    new RegExp(`^Live prices for 3 of 4, pre- and after-hours included\\. ${STATUS_TIME} Updates every minute\\.$`),
  )
  await expect(list(page).getByRole('button', { name: 'Refresh live prices' })).toBeEnabled()
})

test('Refresh loads a list stored after the page opened', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-11-23', '07:10'))
  await seedMoverBuild()
  await seedMover({ symbol: 'ZM3', name: 'Zm Three Ltd' })
  await page.goto('/movers')
  await expect(list(page).getByRole('heading', { name: 'Monday, Nov 23 · 7:00 AM list', level: 2 })).toBeVisible()
  expect(await rows(page).locator('a.sym').allTextContents()).toEqual(['ZM3'])
  await expect(list(page).getByTestId('mv-now-status')).toBeVisible() // the first live prices are in

  // the 7:30 list is stored while the page is open: ZM1 is new on it, ZM3 is no longer listed
  await pinServerClock(page, nyAt('2026-11-23', '07:40'))
  await seedMoverBuild({ slot: '07:30', listed: 1, matched: 1, firstTime: 1 })
  await seedMover({ symbol: 'ZM1', firstSlot: '07:30' })
  await list(page).getByRole('button', { name: 'Refresh live prices' }).click()

  await expect(list(page).getByRole('heading', { name: 'Monday, Nov 23 · 7:30 AM list', level: 2 })).toBeVisible()
  expect(await rows(page).locator('a.sym').allTextContents()).toEqual(['ZM1'])
  expect(await goneRows(page).locator('a.sym').allTextContents()).toEqual(['ZM3'])
  await expect(list(page).getByTestId('mv-listed')).toHaveText('1 listed · as of 7:31 AM · 2 of 5 lists so far')
  // the new list's stocks are priced at once
  await expect(rows(page).first().getByTestId('mv-now')).toContainText('US$112.00')
})

test('a settled morning shows its results, the record counts from the first-listed price, and earlier mornings fold', async ({ page }) => {
  const settledAt = '2026-11-23T21:40:00Z'
  await seedMoverBuild({ slot: '07:00', listed: 4, matched: 4, firstTime: 4, settledAt })
  const settled = { status: 'settled' as const, up30: false, up50: false }
  // ZS1's high from the listing came in the pre-market: its one-minute bar ended 8:06 AM
  await seedMover({
    symbol: 'ZS1', ...settled, highChange: 0.2, closeChange: 0.045, up30: true, up50: true,
    listedHigh: 150, listedHighChange: 0.5, listedHighAt: nyAt('2026-11-23', '08:06').toISOString(),
    preHigh: 150, preHighChange: 0.5, preHighAt: nyAt('2026-11-23', '08:06').toISOString(),
  })
  await seedMover({ symbol: 'ZS2', firstRank: 2, baseDollar: 900_000, ...settled, highChange: 0.25, closeChange: -0.125, rOpen: 110, rHigh: 125, rLow: 85, rClose: 87.5 })
  await seedMover({ symbol: 'ZS3', firstRank: 3, status: 'void' })
  await seedMover({ symbol: 'ZS4', firstRank: 4, status: 'no_price' })
  const fri = { day: '2026-11-20' }
  await seedMoverBuild({ ...fri, slot: '07:30', baseDay: '2026-11-19', listed: 2, matched: 2, firstTime: 2, settledAt: '2026-11-20T21:40:00Z' })
  await seedMover({ ...fri, symbol: 'ZE1', firstSlot: '07:30', ...settled, highChange: 0.35, closeChange: 0.105, up30: true })
  await seedMover({ ...fri, symbol: 'ZE2', firstSlot: '07:30', firstRank: 2, baseDollar: null, ...settled, highChange: 0.05, closeChange: -0.205 })
  await page.goto('/movers')

  const results = rows(page).locator('[data-testid="mv-result"]')
  await expect(results).toHaveCount(4)
  await expect(results.nth(0).getByTestId('mv-listing')).toHaveText('from the listing: high +50.0% at 8:05 AM, close +4.5%')
  // settled without one-minute bars: the regular-session high, with no time
  await expect(results.nth(1).getByTestId('mv-listing')).toHaveText('from the listing: high +25.0%, close −12.5%')
  await expect(page.getByText('Up 50%', { exact: true })).toHaveCount(0)
  await expect(results.nth(1).getByTestId('mv-open')).toHaveText('from the open: high +13.6%, close −20.5%')
  await expect(results.nth(0).getByTestId('mv-open')).toHaveCount(0)
  // the high from the listing to the 9:30 AM open; none for a stock settled without one-minute bars
  await expect(results.nth(0).getByTestId('mv-pre')).toHaveText('listing to the open: high +50.0% at 8:05 AM')
  await expect(results.nth(1).getByTestId('mv-pre')).toHaveCount(0)
  await expect(results.nth(2)).toContainText('Void: split')
  await expect(results.nth(3)).toContainText('No price')
  // every stock settled: no Price now and no Refresh
  await expect(page.getByTestId('mv-now')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Refresh live prices' })).toHaveCount(0)

  // ZS1, ZS2, ZE1 and ZE2 (void and no price left out); ZE2 has no volume, so it is in neither dollar row
  expect(await recordCells(page, 'mv-record-all')).toEqual(['2', '4', '2 (50.0%)', '1', '−4.0%', '2 of 4'])
  expect(await recordCells(page, 'mv-record-thin')).toEqual(['2', '2', '2 (100.0%)', '1', '+7.5%', '2 of 2'])
  expect(await recordCells(page, 'mv-record-liquid')).toEqual(['2', '1', '0 (0.0%)', '0', '−12.5%', '0 of 1'])
  // the top stock: rank 1 on each morning's first list, ZS1 and ZE1
  expect(await recordCells(page, 'mv-record-top')).toEqual(['2', '2', '2 (100.0%)', '1', '+7.5%', '2 of 2'])
  await expect(page.getByTestId('mv-record')).toContainText('since Nov 20')
  await expect(page.getByTestId('mv-record-line')).toHaveText(RECORD_LINE)

  await expect(folds(page)).toHaveCount(1)
  const fold = folds(page).first()
  await expect(fold.locator('summary')).toContainText('Friday, Nov 20')
  await expect(fold.locator('summary')).toContainText('2 stocks · 1 up 30%+ · 0 up 50%+')
  await expect(fold.locator('summary')).toContainText('median close −5.0%')
  await expect(fold.getByTestId('mv-row').first()).toBeHidden()
  await fold.locator('summary').click()
  expect(await fold.getByTestId('mv-row').locator('a.sym').allTextContents()).toEqual(['ZE1', 'ZE2'])
  await expect(fold.getByTestId('mv-result').nth(0).getByTestId('mv-listing')).toHaveText('from the listing: high +35.0%, close +10.5%')
  await expect(fold.getByTestId('mv-now')).toHaveCount(0)

  // the notes, folded
  const notes = page.getByTestId('mv-notes')
  await expect(notes.locator('summary')).toHaveText(`Notes${NOTES.length} notes`)
  await expect(notes.locator('summary')).toContainText('10 notes')
  await expect(notes.getByText(NOTES[0])).toBeHidden()
  await notes.locator('summary').click()
  for (const note of NOTES) await expect(notes.getByText(note)).toBeVisible()
})

test("a stock carries its Best or Strong pill from the morning's +5% Chance list (owner 2026-12-28)", async ({ page }) => {
  await seedMorning()
  await page.goto('/movers')
  // +5% Chance is not built yet: no pill
  await expect(rows(page)).toHaveCount(2)
  await expect(list(page).locator('.chip')).toHaveCount(0)

  await seedChanceList()
  await page.reload()
  const row = (symbol: string) => list(page).getByRole('row').filter({ has: page.getByRole('link', { name: symbol, exact: true }) })
  await expect(row('ZM1').getByTestId('mv-best')).toHaveText('Best')
  await expect(row('ZM1').getByTestId('mv-best')).toHaveAttribute('title', MOVER_BEST_LINE)
  // ZM3 is no longer on the newest list: its pill stays
  await expect(row('ZM3').getByTestId('mv-strong')).toHaveText('Strong')
  await expect(row('ZM3').getByTestId('mv-strong')).toHaveAttribute('title', MOVER_STRONG_LINE)
  await expect(row('ZM2').locator('.chip')).toHaveCount(0)
  await expect(list(page).locator('.chip')).toHaveCount(2)
})

test('the three biggest moves on the newest list carry the Top 3 move mark (owner 2026-12-28)', async ({ page }) => {
  // one list of five stocks, first listed in the order ZT1..ZT5; the biggest moves are ZT4, ZT2 and ZT5
  await seedMoverBuild({ slot: '07:00', listed: 5, matched: 5, firstTime: 5 })
  const moves = [0.2, 0.9, 0.15, 1.4, 0.5]
  for (const [i, move] of moves.entries()) {
    await seedMover({ symbol: `ZT${i + 1}`, name: `Zt ${i + 1} Corp`, firstRank: i + 1, firstMove: move, firstPrice: 80 * (1 + move) })
  }
  await page.goto('/movers')
  await expect(rows(page)).toHaveCount(5)
  // the page keeps the first-listed order; the mark says where the biggest moves are
  expect(await rows(page).locator('a.sym').allTextContents()).toEqual(['ZT1', 'ZT2', 'ZT3', 'ZT4', 'ZT5'])
  const row = (symbol: string) => list(page).getByRole('row').filter({ has: page.getByRole('link', { name: symbol, exact: true }) })
  for (const symbol of ['ZT2', 'ZT4', 'ZT5']) {
    await expect(row(symbol).getByTestId('mv-top-move')).toHaveText('Top 3 move')
    await expect(row(symbol).getByTestId('mv-top-move')).toHaveAttribute('title', TOP_MOVE_LINE)
  }
  await expect(list(page).getByTestId('mv-top-move')).toHaveCount(3)
})

test('when the lists cannot be read the page says so', async ({ page }) => {
  await seedMoverBuild()
  await seedMover()
  await sql`revoke select on premarket_mover_builds from authenticated`
  try {
    await page.goto('/movers')
    await expect(page.getByTestId('mv-error')).toHaveText(/^Pre-market movers could not load: permission denied for table premarket_mover_builds/)
    await expect(list(page)).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Pre-market movers', level: 1 })).toBeVisible()
    await expect(page.getByText(PAGE_LINE)).toBeVisible()
  } finally {
    await sql`grant select on premarket_mover_builds to authenticated`
  }
})

test('a settled morning with its results from the open never scrolls sideways', async ({ page }) => {
  await seedMoverBuild({ slot: '07:00', listed: 2, matched: 2, firstTime: 2, settledAt: '2026-11-23T21:40:00Z' })
  const settled = { status: 'settled' as const, rLow: 85 }
  await seedMover({
    symbol: 'ZS1', name: 'A Rather Long Company Name Holdings Inc', ...settled, highChange: 1.234, closeChange: -0.456, up30: true, up50: true,
    rOpen: 101.25, rHigh: 223.4, rClose: 54.4, listedHigh: 230, listedHighChange: 1.3, listedHighAt: nyAt('2026-11-23', '10:46').toISOString(),
    preHigh: 212.5, preHighChange: 1.125, preHighAt: nyAt('2026-11-23', '09:13').toISOString(),
  })
  await seedMover({ symbol: 'ZS2', firstRank: 2, ...settled, highChange: 0.25, closeChange: -0.125, up30: false, up50: false, rOpen: 110, rHigh: 125, rClose: 87.5 })
  await page.goto('/movers')
  await expect(rows(page).first().getByTestId('mv-open')).toHaveText('from the open: high +120.6%, close −46.3%')
  await expect(rows(page).first().getByTestId('mv-listing')).toHaveText('from the listing: high +130.0% at 10:45 AM, close −45.6%')
  await expect(rows(page).first().getByTestId('mv-pre')).toHaveText('listing to the open: high +112.5% at 9:12 AM')

  for (const width of [1440, 1200, 1120, 1080, 1024, 800, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 })
    const sideways = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('.dt-scroll')].map((el) => el.scrollWidth - el.clientWidth),
    )
    expect(sideways.filter((px) => px > 0), `at ${width}px`).toEqual([])
  }
})

test('nothing scrolls sideways at any width, and on a phone each stock is a block', async ({ page }) => {
  // live (Price now shown), as in the newest-list test, with long names
  await pinServerClock(page, nyAt('2026-11-23', '08:40'))
  await seedMorning('A Rather Long Company Name Holdings Inc')
  // the first listed row carries the Best pill, the first no-longer-listed row the Strong pill
  await seedChanceList()
  await page.goto('/movers')
  await expect(rows(page).first().getByTestId('mv-now')).toContainText('US$112.00')
  await expect(rows(page).first().getByTestId('mv-best')).toBeVisible()
  await expect(goneRows(page).first().getByTestId('mv-strong')).toBeVisible()

  const overflows = () =>
    page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('.dt-scroll')].map((el) => el.scrollWidth - el.clientWidth),
    )
  for (const width of [1440, 1200, 1120, 1080, 1024, 800, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const sideways = await overflows()
    // the document, the listed table and the no-longer-listed table
    expect(sideways, `at ${width}px`).toHaveLength(3)
    expect(sideways.filter((px) => px > 0), `at ${width}px`).toEqual([])
  }

  // on a phone each stock is a block: the stock beside its move, first listed under them beside the result, then
  // Price now; the values are labelled
  await page.setViewportSize({ width: 390, height: 844 })
  for (const row of [rows(page).first(), goneRows(page).first()]) {
    const stock = (await row.locator('td.ch-stock').boundingBox())!
    const move = (await row.getByTestId('mv-move').boundingBox())!
    const first = (await row.getByTestId('mv-first').boundingBox())!
    const result = (await row.getByTestId('mv-result').boundingBox())!
    const now = (await row.getByTestId('mv-now').boundingBox())!
    expect(move.x).toBeGreaterThanOrEqual(stock.x + stock.width - 1)
    expect(Math.abs(move.y - stock.y)).toBeLessThan(2)
    expect(first.y).toBeGreaterThanOrEqual(stock.y + stock.height - 1)
    expect(result.x).toBeGreaterThanOrEqual(first.x + first.width - 1)
    expect(Math.abs(result.y - first.y)).toBeLessThan(2)
    expect(now.y).toBeGreaterThanOrEqual(first.y + first.height - 1)
    await expect(row.locator('[data-testid="mv-move"] .ch-k')).toHaveText('Move')
    await expect(row.locator('[data-testid="mv-first"] .ch-k')).toBeVisible()
    await expect(row.locator('[data-testid="mv-first"] .ch-k')).toHaveText('First listed')
    await expect(row.locator('[data-testid="mv-result"] .ch-k')).toHaveText('Result')
    await expect(row.locator('[data-testid="mv-now"] .ch-k')).toBeVisible()
  }
})
