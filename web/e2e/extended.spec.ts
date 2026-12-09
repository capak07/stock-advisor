import { expect, test, type Page } from '@playwright/test'
import { AH_PAGE_LINE } from '../lib/afterhours-forecast'
import { E2E_NOW_COOKIE } from '../lib/clock'
import { EMPTY_LINE, EMPTY_LIST_LINE, EXTENDED_LINE, NOTES, PARTIAL_LINE } from '../lib/extended'
import { nyAt, resetData, seedExtendedDay, seedExtendedRow, sql } from './db'

const lists = (page: Page) => page.getByTestId('ext-list')
const folds = (page: Page) => page.getByTestId('ext-earlier')
/** Opens the folded Notes. */
const openNotes = (page: Page) => page.getByTestId('ext-notes').locator('summary').click()
/** A record row's values as shown (the phone labels are hidden at this width). */
const recordCells = (page: Page, id: string) => page.getByTestId('ext-record').getByTestId(id).getByRole('cell').allInnerTexts()
/** Pins the server's clock to `at` (honoured only under these tests: lib/clock.ts): the live prices update every
 * minute only from 4:00 AM to 8:00 PM New York time on weekdays, up to the list's result day. */
const pinServerClock = (page: Page, at: Date) =>
  page.context().addCookies([{ name: E2E_NOW_COOKIE, value: at.toISOString(), url: 'http://127.0.0.1:3100' }])
const STATUS_TIME = String.raw`\d{1,2}:\d{2} [AP]M New York time\.`
/** Counts the page's server-action calls from now on (on this page, only the live prices' `refreshExtendedNow`). */
function countAsks(page: Page): () => number {
  let asks = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.headers()['next-action'] !== undefined) asks += 1
  })
  return () => asks
}

/** A settled row of a list (defaults as seedExtendedRow). */
const settled = { status: 'settled' as const, rOpen: 2.4, rLow: 2.2 }

test.beforeEach(resetData)

test('the menu opens Pre & after hours after Spike watch and the page shows the newest list by move', async ({ page }) => {
  await seedExtendedDay({ matched: 12 })
  // stored ranked by move; the page keeps that order
  await seedExtendedRow({ rank: 2, symbol: 'ZX2', name: 'Zx Two Inc', price: 2.3, move: 0.15, active: 4, baseChange: null })
  await seedExtendedRow({ rank: 1, symbol: 'ZX1' })

  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Main' })
  const names = await sidebar.getByRole('link').allTextContents()
  expect(names[names.indexOf('Spike watch') + 1]).toBe('Pre & after hours')
  await sidebar.getByRole('link', { name: 'Pre & after hours' }).click()
  await expect(page).toHaveURL(/\/extended$/)
  await expect(page.getByRole('heading', { name: 'Pre & after hours', level: 1 })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Pre & after hours' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('Under $20 · moving before the open and after the close')).toBeVisible()
  // with the forecast's tables (migration 0027) the line says the forecast comes first; without them, as before
  await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()
  await expect(page.getByText(EXTENDED_LINE)).toHaveCount(0)

  await expect(lists(page)).toHaveCount(1)
  const newest = lists(page).first()
  await expect(newest.getByRole('heading', { name: 'Monday, Dec 7 · After hours' })).toBeVisible()
  await expect(newest.getByTestId('ext-listed')).toHaveText('2 of 12 listed · as of 7:30 PM')
  const rows = newest.getByTestId('ext-row')
  expect(await rows.locator('a.sym').allTextContents()).toEqual(['ZX1', 'ZX2'])
  expect(await rows.locator('td.ch-rk').allTextContents()).toEqual(['1', '2'])
  const why = rows.nth(0).getByTestId('ext-why')
  await expect(why).toContainText('After hours · 18 five-minute bars traded')
  await expect(why).toContainText('Close US$2.00 · day +31.2% · US$55.4M traded')
  await expect(rows.nth(1).getByTestId('ext-why')).toContainText('Close US$2.00 · US$55.4M traded')
  await expect(rows.nth(0).getByTestId('ext-move')).toContainText('+25.0%')
  await expect(rows.nth(0).getByTestId('ext-move')).toContainText('US$2.50 · 7:25 PM')
  await expect(rows.nth(0).getByTestId('ext-result')).toContainText('Not settled yet')
  await expect(newest.getByTestId('ext-foot')).toHaveText('10 more stocks matched · Yahoo answered for 5,412 of 5,588 stocks.')
  await expect(newest.getByTestId('ext-partial')).toHaveCount(0)
  // nothing settled yet: the record says so; no earlier lists
  await expect(page.getByTestId('ext-record').getByTestId('ext-record-both')).toContainText('Nothing settled yet')
  await expect(folds(page)).toHaveCount(0)
  await openNotes(page)
  for (const note of NOTES) await expect(page.getByText(note)).toBeVisible()
})

test('Price now shows the latest trade, its change from the close as a broker shows it and since listed, and updates every minute in extended hours', async ({ page }) => {
  // the Yahoo stub (e2e/yahoo-stub.mjs) prices every stock at US$112 from its 5-minute bars of Mon 2026-11-23, 9:30 to
  // 10:30 AM New York, and fails NOPE; so the list is that morning's pre-market list, and the server's clock is 8:30 AM
  await pinServerClock(page, nyAt('2026-11-23', '08:30'))
  await page.clock.install()
  const pre = { sessionDay: '2026-11-23', session: 'pre' as const }
  await seedExtendedDay({ ...pre, baseDay: '2026-11-20', resultDay: '2026-11-23', cutoff: '2026-11-23T13:20:00Z', matched: 3 })
  await seedExtendedRow({ ...pre, symbol: 'ZX1', baseClose: 80, price: 100, move: 0.25, priceAt: '2026-11-23T13:15:00Z' })
  // listed after the stub's last bar: its quote is older than the listing price, so no change is shown
  await seedExtendedRow({ ...pre, rank: 2, symbol: 'ZX2', priceAt: '2026-11-23T22:00:00Z' })
  await seedExtendedRow({ ...pre, rank: 3, symbol: 'NOPE', name: null, priceAt: '2026-11-23T13:15:00Z' })
  const asks = countAsks(page)
  await page.goto('/extended')
  const newest = lists(page).first()
  await expect(newest.getByRole('heading', { name: 'Monday, Nov 23 · Pre-market' })).toBeVisible()
  const now = newest.getByTestId('ext-now')
  await expect(now.first()).toContainText('US$112.00')
  // the stub's last bar is 10:30 AM, in the regular session: from its previous close, US$100, as a broker shows it
  await expect(now.first().getByTestId('ext-now-close')).toHaveText('+12.0% today')
  await expect(now.first().getByTestId('ext-now-close')).toHaveClass(/\bgain\b/)
  await expect(now.first().getByTestId('ext-now-close')).toHaveAttribute('title', 'From the previous close')
  await expect(now.first().getByTestId('ext-now-since')).toHaveText('+12.0% since listed')
  await expect(now.first().getByTestId('ext-now-since')).toHaveClass(/\bgain\b/)
  await expect(now.nth(1)).toHaveText(/No trade since listed/)
  await expect(now.nth(2)).toHaveText(/No live price/)
  const status = newest.getByTestId('ext-now-status')
  await expect(status).toHaveText(
    new RegExp(`^Live prices for 2 of 3, pre- and after-hours included\\. ${STATUS_TIME} Updates every minute\\.$`),
  )
  expect(asks()).toBe(1)
  await expect(newest.getByRole('button', { name: 'Refresh live prices' })).toBeEnabled()
  await page.clock.runFor(61_000)
  await expect.poll(asks).toBe(2)
})

test("after the close, Price now's change is from the day's close, as a broker shows it after hours", async ({ page }) => {
  // the stub trades a symbol starting AH from 4:00 to 5:00 PM on Mon 2026-11-23, up to US$112 from a close of 100
  await pinServerClock(page, nyAt('2026-11-23', '17:30'))
  const pre = { sessionDay: '2026-11-23', session: 'pre' as const }
  await seedExtendedDay({ ...pre, baseDay: '2026-11-20', resultDay: '2026-11-23', cutoff: '2026-11-23T13:20:00Z', matched: 1 })
  await seedExtendedRow({ ...pre, symbol: 'AHX', baseClose: 80, price: 100, move: 0.25, priceAt: '2026-11-23T13:15:00Z' })
  await page.goto('/extended')
  const now = lists(page).first().getByTestId('ext-now')
  await expect(now).toContainText('US$112.00')
  await expect(now.getByTestId('ext-now-close')).toHaveText('+12.0% after hours')
  await expect(now.getByTestId('ext-now-close')).toHaveAttribute('title', "From the day's close")
  await expect(now.getByTestId('ext-now-since')).toHaveText('+12.0% since listed')
})

test('after 8:00 PM the Price now column asks once and on Refresh only', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-12-07', '20:30'))
  await page.clock.install()
  await seedExtendedDay()
  await seedExtendedRow({ price: 100 })
  const asks = countAsks(page)
  await page.goto('/extended')
  const newest = lists(page).first()
  const status = newest.getByTestId('ext-now-status')
  await expect(status).toHaveText(new RegExp(`^Live prices for 1 of 1, pre- and after-hours included\\. ${STATUS_TIME}$`))
  expect(asks()).toBe(1)
  const button = newest.getByRole('button', { name: 'Refresh live prices' })
  await button.click()
  await expect.poll(asks).toBe(2)
  await expect(button).toBeEnabled()
  await page.clock.runFor(61_000)
  await page.waitForTimeout(500)
  expect(asks()).toBe(2)
})

test('the record counts settled lists by session, and earlier lists fold to one line', async ({ page }) => {
  // newest: Monday's after hours, open; earlier: Monday's pre-market and Friday's after hours, both settled on Monday
  await seedExtendedDay()
  await seedExtendedRow()
  const done = new Date('2026-12-07T21:30:00Z').toISOString()
  await seedExtendedDay({ sessionDay: '2026-12-07', session: 'pre', baseDay: '2026-12-04', resultDay: '2026-12-07', cutoff: '2026-12-07T13:20:00Z', settledAt: done })
  const pre = { sessionDay: '2026-12-07', session: 'pre' as const, priceAt: '2026-12-07T13:15:00Z', ...settled }
  await seedExtendedRow({ ...pre, symbol: 'ZP1', rHigh: 4, rClose: 3, highChange: 0.6, closeChange: 0.2, up30: true, up50: true })
  await seedExtendedRow({ ...pre, rank: 2, symbol: 'ZP2', rHigh: 2.6, rClose: 2.3, highChange: 0.04, closeChange: -0.08, up30: false, up50: false })
  await seedExtendedDay({ sessionDay: '2026-12-04', session: 'post', baseDay: '2026-12-04', resultDay: '2026-12-07', cutoff: '2026-12-05T00:30:00Z', matched: 1, settledAt: done })
  await seedExtendedRow({ sessionDay: '2026-12-04', symbol: 'ZQ1', priceAt: '2026-12-05T00:20:00Z', ...settled, rHigh: 3.3, rClose: 2.6, highChange: 0.32, closeChange: 0.04, up30: true, up50: false })

  await page.goto('/extended')
  await expect(lists(page)).toHaveCount(1)
  expect(await recordCells(page, 'ext-record-pre')).toEqual(['1', '2', '1 (50.0%)', '1', '+6.0%', '1 of 2'])
  expect(await recordCells(page, 'ext-record-post')).toEqual(['1', '1', '1 (100.0%)', '0', '+4.0%', '1 of 1'])
  expect(await recordCells(page, 'ext-record-both')).toEqual(['2', '3', '2 (66.7%)', '1', '+4.0%', '2 of 3'])

  await expect(folds(page)).toHaveCount(2)
  await expect(folds(page).nth(0).locator('summary')).toHaveText('Monday, Dec 7 · Pre-market1 up 30%+ · 1 up 50%+median close +6.0%')
  await expect(folds(page).nth(1).locator('summary')).toHaveText('Friday, Dec 4 · After hours1 up 30%+ · 0 up 50%+median close +4.0%')
  await folds(page).nth(0).locator('summary').click()
  const results = folds(page).nth(0).getByTestId('ext-result')
  await expect(results.nth(0)).toContainText('Up 50%')
  await expect(results.nth(0)).toContainText('close +20.0%')
  await expect(results.nth(1)).toContainText('−8.0%')
  await expect(results.nth(1)).toContainText('high +4.0%')
  await expect(folds(page).nth(0).getByTestId('ext-now')).toHaveCount(0)
})

test('nothing scrolls sideways at any width, and on a phone each stock is a block', async ({ page }) => {
  await seedExtendedDay({ matched: 12 })
  for (let i = 0; i < 12; i += 1) {
    await seedExtendedRow({ rank: i + 1, symbol: `ZW${String(i).padStart(2, '0')}`, name: 'A Rather Long Company Name Holdings Inc', move: 0.9 - i / 20 })
  }
  const done = new Date('2026-12-07T21:30:00Z').toISOString()
  await seedExtendedDay({ sessionDay: '2026-12-07', session: 'pre', baseDay: '2026-12-04', resultDay: '2026-12-07', cutoff: '2026-12-07T13:20:00Z', matched: 1, settledAt: done })
  await seedExtendedRow({ sessionDay: '2026-12-07', session: 'pre', symbol: 'ZE1', priceAt: '2026-12-07T13:15:00Z', ...settled, rHigh: 2.6, rClose: 2.1, highChange: 0.04, closeChange: -0.16, up30: false, up50: false })
  await page.goto('/extended')
  await folds(page).first().locator('summary').click()
  await expect(folds(page).first().getByTestId('ext-row').first()).toBeVisible()

  const overflows = () =>
    page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('.dt-scroll')].map((el) => el.scrollWidth - el.clientWidth),
    )
  for (const width of [1440, 1200, 1120, 1080, 1024, 800, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const sideways = await overflows()
    expect(sideways, `at ${width}px`).toHaveLength(3)
    expect(sideways.filter((px) => px > 0), `at ${width}px`).toEqual([])
  }

  // on a phone each stock is a block: the stock beside its move, Price now and the result under them, why listed
  // across the bottom; the values are labelled
  await page.setViewportSize({ width: 390, height: 844 })
  const first = lists(page).getByTestId('ext-row').first()
  const stock = (await first.locator('td.ch-stock').boundingBox())!
  const move = (await first.locator('td.ch-pre').boundingBox())!
  const now = (await first.locator('td.ch-now').boundingBox())!
  const why = (await first.locator('td.sw-why').boundingBox())!
  expect(move.x).toBeGreaterThanOrEqual(stock.x + stock.width - 1)
  expect(Math.abs(move.y - stock.y)).toBeLessThan(2)
  expect(now.y).toBeGreaterThanOrEqual(stock.y + stock.height - 1)
  expect(why.y).toBeGreaterThanOrEqual(now.y + now.height - 1)
  await expect(first.locator('td.ch-pre .ch-k')).toHaveText('Move')
  await expect(first.locator('td.ch-now .ch-k')).toBeVisible()
})

test('a list where nothing matched says so, and a partial list says it is partial', async ({ page }) => {
  await seedExtendedDay({ matched: 0, partial: true, answered: 3900 })
  await page.goto('/extended')
  const newest = lists(page).first()
  await expect(newest.getByTestId('ext-empty-list')).toHaveText(EMPTY_LIST_LINE)
  await expect(newest.getByTestId('ext-partial')).toHaveText(PARTIAL_LINE)
  await expect(newest.getByTestId('ext-listed')).toHaveText('as of 7:30 PM')
  await expect(newest.getByTestId('ext-foot')).toHaveText('Yahoo answered for 3,900 of 5,588 stocks.')
  await expect(newest.locator('table')).toHaveCount(0)
  await expect(newest.getByRole('button', { name: 'Refresh live prices' })).toHaveCount(0)
})

test('before the first list the page says when it comes', async ({ page }) => {
  await page.goto('/extended')
  await expect(page.getByText(EMPTY_LINE)).toBeVisible()
  await expect(lists(page)).toHaveCount(0)
  await expect(page.getByTestId('ext-record')).toHaveCount(0)
  await expect(page.getByTestId('ext-notes')).toBeVisible()
})

test('when the tables cannot be read the page shows the error instead of crashing', async ({ page }) => {
  await sql`revoke select on extended_days from authenticated`
  try {
    await page.goto('/extended')
    await expect(page.getByRole('heading', { name: 'Pre & after hours', level: 1 })).toBeVisible()
    await expect(page.getByTestId('ext-error')).toHaveText(/^Pre & after hours could not load: permission denied for table extended_days/)
    await expect(lists(page)).toHaveCount(0)
    await openNotes(page)
    await expect(page.getByText(NOTES[0])).toBeVisible()
  } finally {
    await sql`grant select on extended_days to authenticated`
  }
})
