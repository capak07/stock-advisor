import { expect, test, type Page } from '@playwright/test'
import { E2E_NOW_COOKIE } from '../lib/clock'
import { EMPTY_DAY_LINE, EMPTY_LINE, NOTES, PARTIAL_LINE, RANK_NOTE, RESEARCH_LINE, SPIKES_LINE, UNRANKED_NOTE } from '../lib/spikes'
import { daysAgo, lastWeekday, nyAt, resetData, seedRun, seedSpikeDay, seedSpikeRow, sql, today } from './db'

const lists = (page: Page) => page.getByTestId('spike-list')
/** Pins the server's clock to `at` (honoured only under these tests: lib/clock.ts): the live prices update every
 * minute only during the list day's session, at the server's time. */
const pinServerClock = (page: Page, at: Date) =>
  page.context().addCookies([{ name: E2E_NOW_COOKIE, value: at.toISOString(), url: 'http://127.0.0.1:3100' }])
const STATUS_TIME = String.raw`\d{1,2}:\d{2} [AP]M New York time\.`
/** Counts the page's server-action calls from now on (on this page, only the live prices' `refreshSpikeNow`). */
function countAsks(page: Page): () => number {
  let asks = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.headers()['next-action'] !== undefined) asks += 1
  })
  return () => asks
}

test.beforeEach(resetData)

test('the menu opens Spike watch after Model top 10 and the page shows today\'s list ranked', async ({ page }) => {
  await seedSpikeDay()
  // ZS1, on List A only, moved +30% before the open; ZS2 is on both lists but has no pre-market reading, so ZS1 comes first
  await seedSpikeRow({ symbol: 'ZS1', name: 'Zs One Corp', floatValue: 500_000, premarketStatus: 'priced', premarketMove: 0.3 })
  await seedSpikeRow({ symbol: 'ZS2', name: 'Zs Two Inc', onF: true, floatShares: 450_000, floatValue: 900_000 })

  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Main' })
  const names = await sidebar.getByRole('link').allTextContents()
  expect(names[names.indexOf('Model top 10') + 1]).toBe('Spike watch')
  await sidebar.getByRole('link', { name: 'Spike watch' }).click()
  await expect(page).toHaveURL(/\/spikes$/)
  await expect(page.getByRole('heading', { name: 'Spike watch', level: 1 })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Spike watch' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('Under $20 · listed before the open')).toBeVisible()
  await expect(page.getByText(SPIKES_LINE)).toBeVisible()
  await expect(page.getByTestId('spike-notice')).toHaveCount(0) // the newest list is today's

  await expect(lists(page)).toHaveCount(1)
  const newest = lists(page).first()
  const rows = newest.getByTestId('spike-row')
  await expect(rows).toHaveCount(2)
  expect(await rows.locator('a.sym').allTextContents()).toEqual(['ZS1', 'ZS2'])
  await expect(rows.nth(0)).toContainText('List A')
  await expect(rows.nth(0)).toContainText('Pre-market +30.0%')
  await expect(rows.nth(0)).toContainText('yesterday +32.3% · 5 sessions +81.0% · volume 12.4× · split 1-for-24, 15 sessions ago')
  await expect(rows.nth(1)).toContainText('Both lists')
  await expect(newest).toContainText('Float known for 36 of 40 stocks with heat (Yahoo 30, saved 6).')
  await expect(newest).toContainText(RANK_NOTE)
  await expect(newest.getByTestId('spike-more')).toHaveCount(0)
  await expect(newest).not.toContainText(PARTIAL_LINE)
  // live prices fill in on their own (the stub's quote is from before today's list), and a Refresh button asks again
  await expect(newest.getByRole('button', { name: 'Refresh live prices' })).toBeVisible()
  await expect(newest.getByTestId('spike-now')).toHaveText(['No trades yet today', 'No trades yet today'])

  await expect(page.getByTestId('spike-record')).toBeVisible()
  await expect(page.getByText(RESEARCH_LINE)).toBeVisible()
  for (const note of NOTES) await expect(page.getByText(note)).toBeVisible()
  // display only: nothing here places an order
  await expect(page.getByRole('button', { name: /buy|order|place/i })).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(/\bbuy\b|will rise|will spike|recommend/i)
})

test("the Now column fills on its own with the live price, its change from the open and from J's close, and the day's high", async ({ page }) => {
  // the Yahoo stub (e2e/yahoo-stub.mjs) prices every stock at US$1.45 with a day high of US$1.50 and an open of US$1.40,
  // timed on the latest weekday before today: so the list is that day's, and its quote is from the list's day
  const day = lastWeekday()
  await seedSpikeDay({ day, jDay: daysAgo(8), listed: 12 })
  for (let i = 0; i < 12; i += 1) {
    await seedSpikeRow({ day, jDay: daysAgo(8), symbol: `ZS${String(i).padStart(2, '0')}`, floatValue: i + 1, jClose: 1 })
  }
  await page.clock.install()
  const asks = countAsks(page)
  await page.goto('/spikes')
  const newest = lists(page).first()
  const now = newest.getByTestId('spike-now')
  await expect(now.first()).toContainText('US$1.45')
  await expect(now.first()).toContainText('open +3.6%')
  await expect(now.first()).toContainText('close +45.0%')
  await expect(now.first()).toContainText('high US$1.50')
  // only the 10 shown were asked; Refresh asks again; an earlier day's list does not update itself
  const status = newest.getByTestId('spike-now-status')
  await expect(status).toHaveText(new RegExp(`^Live prices for 10 of 10\\. ${STATUS_TIME}$`))
  expect(asks()).toBe(1)
  const button = newest.getByRole('button', { name: 'Refresh live prices' })
  await button.click()
  await expect.poll(asks).toBe(2)
  await expect(button).toBeEnabled()
  await expect(status).toHaveText(new RegExp(`^Live prices for 10 of 10\\. ${STATUS_TIME}$`))
  await page.clock.runFor(61_000)
  await page.waitForTimeout(500)
  expect(asks()).toBe(2)
})

test("during the list day's session the Now column says it updates every minute, and does", async ({ page }) => {
  // the list day is the stub's day (the latest weekday before today), and the server's clock is 11:00 AM on it
  const day = lastWeekday()
  await pinServerClock(page, nyAt(day, '11:00'))
  await page.clock.install()
  await seedSpikeDay({ day, jDay: daysAgo(8) })
  await seedSpikeRow({ day, jDay: daysAgo(8), symbol: 'ZU1', floatValue: 1, jClose: 1 })
  const asks = countAsks(page)
  await page.goto('/spikes')
  const newest = lists(page).first()
  const status = newest.getByTestId('spike-now-status')
  await expect(status).toHaveText(new RegExp(`^Live prices for 1 of 1\\. ${STATUS_TIME} Updates every minute\\.$`))
  expect(asks()).toBe(1)
  await expect(newest.getByRole('button', { name: 'Refresh live prices' })).toBeEnabled() // the answer is in: the minute starts
  await page.clock.runFor(61_000)
  await expect.poll(asks).toBe(2)
  await expect(status).toHaveText(/ Updates every minute\.$/)
})

test('opened before the open, the Now column starts updating itself at 9:30 AM', async ({ page }) => {
  // the list day is the stub's day (the latest weekday before today), and the server's clock is 8:00 AM on it
  const day = lastWeekday()
  await pinServerClock(page, nyAt(day, '08:00'))
  await page.clock.install()
  await seedSpikeDay({ day, jDay: daysAgo(8) })
  await seedSpikeRow({ day, jDay: daysAgo(8), symbol: 'ZU1', floatValue: 1, jClose: 1 })
  const asks = countAsks(page)
  await page.goto('/spikes')
  const newest = lists(page).first()
  await expect(newest.getByTestId('spike-now-status')).toHaveText(/ Updates every minute from the 9:30 AM open\.$/)
  expect(asks()).toBe(1)
  await expect(newest.getByRole('button', { name: 'Refresh live prices' })).toBeEnabled()
  await page.clock.runFor(61_000) // not every minute before the open
  await page.waitForTimeout(500)
  expect(asks()).toBe(1)
  await page.clock.runFor(90 * 60_000) // 9:30 AM and 5 seconds
  await expect.poll(asks).toBe(2)
})

test('before the open the Now column says no trades yet today, and asks only the 10 shown', async ({ page }) => {
  // today's list at 8:00 AM; the stub's quote is from the latest weekday before today, as Yahoo's chart is until the
  // 9:30 AM open
  await pinServerClock(page, nyAt(today(), '08:00'))
  await seedSpikeDay({ listed: 12 })
  for (let i = 0; i < 12; i += 1) await seedSpikeRow({ symbol: `ZT${String(i).padStart(2, '0')}`, floatValue: i + 1 })
  await page.goto('/spikes')
  const newest = lists(page).first()
  await expect(newest.getByTestId('spike-row')).toHaveCount(10)
  await expect(newest.getByTestId('spike-more')).toHaveText('2 more stocks matched the rules.')
  // (on a weekend no update is due, so the line may end at the time)
  await expect(newest.getByTestId('spike-now-status')).toHaveText(
    new RegExp(`^No trades yet today: live prices start at the 9:30 AM open\\. ${STATUS_TIME}(?: Updates every minute from the 9:30 AM open\\.)?$`),
  )
  const now = newest.getByTestId('spike-now')
  await expect(now).toHaveText(Array<string>(10).fill('No trades yet today'))
  await expect(newest).not.toContainText('US$1.45')
})

test('the record counts a settled double, and the earlier list shows each result', async ({ page }) => {
  await seedSpikeDay()
  await seedSpikeRow({ symbol: 'ZS1' })
  const settledAt = new Date().toISOString()
  await seedSpikeDay({
    day: daysAgo(1),
    jDay: daysAgo(2),
    listed: 3,
    settledAt,
    pricedD: 4900,
    up50Count: 2,
    doubled: [
      { symbol: 'ZS3', high: 1.2, close: 0.6, on: 'A' },
      { symbol: 'ZQX', high: 1.1, close: 0.2, on: 'none' },
    ],
  })
  const settled = { day: daysAgo(1), jDay: daysAgo(2), status: 'settled' as const, dOpen: 2.1, dLow: 1.9, dDollar: 900_000 }
  await seedSpikeRow({ ...settled, symbol: 'ZS3', floatValue: 1, dHigh: 4.4, dClose: 3.2, highChange: 1.2, closeChange: 0.6, doubled: true, up50: true })
  await seedSpikeRow({ ...settled, symbol: 'ZS4', floatValue: 2, dHigh: 2.2, dClose: 1.94, highChange: 0.1, closeChange: -0.03, doubled: false, up50: false })
  await seedSpikeRow({ day: daysAgo(1), jDay: daysAgo(2), symbol: 'ZS5', floatValue: 3, status: 'void' })
  await page.goto('/spikes')

  const record = page.getByTestId('spike-record')
  await expect(record.getByTestId('spike-record-a')).toHaveText(
    'List A: 2 names on 1 morning · 1 doubled the next day (50.0%) · 1 up 50% or more · median next close +28.5% · 1 of 2 closed up',
  )
  await expect(record.getByTestId('spike-up50')).toHaveText("Listed stocks that rose 50% or more the next day: 1; in that morning's top 10: 1.")
  await expect(record.getByTestId('spike-misses')).toHaveText(
    "Across all cheap stocks, 2 doubled on 1 morning; on a list the night before: 1; in that morning's top 10: 1.",
  )
  await expect(record).toContainText('top 10 each morning, since the first list')

  await expect(lists(page)).toHaveCount(2)
  const earlier = lists(page).last()
  const rows = earlier.getByTestId('spike-row')
  expect(await rows.locator('a.sym').allTextContents()).toEqual(['ZS3', 'ZS4', 'ZS5'])
  await expect(rows.nth(0)).toContainText('Doubled')
  await expect(rows.nth(1)).toContainText('−3.0%')
  await expect(rows.nth(2)).toContainText('Void: split')
  // only today's list has live prices; neither list has pre-market prices, so each says it keeps the usual order
  await expect(earlier.getByTestId('spike-now')).toHaveCount(0)
  await expect(earlier.getByRole('button', { name: 'Refresh live prices' })).toHaveCount(0)
  await expect(page.getByText(UNRANKED_NOTE)).toHaveCount(2)
})

test('the record counts only the top 10 each morning showed', async ({ page }) => {
  await seedSpikeDay({
    day: daysAgo(1),
    jDay: daysAgo(2),
    listed: 11,
    settledAt: new Date().toISOString(),
    pricedD: 4900,
    up50Count: 1,
    doubled: [{ symbol: 'ZT10', high: 1.2, close: 0.6, on: 'A' }],
  })
  const settled = { day: daysAgo(1), jDay: daysAgo(2), status: 'settled' as const, dOpen: 2, dLow: 1.9, dDollar: 900_000 }
  for (let i = 0; i < 10; i += 1) {
    await seedSpikeRow({
      ...settled,
      symbol: `ZT${String(i).padStart(2, '0')}`,
      premarketStatus: 'priced',
      premarketMove: 0.2 - i / 100,
      dHigh: 2.2,
      dClose: 2.2,
      highChange: 0.1,
      closeChange: 0.1,
      doubled: false,
      up50: false,
    })
  }
  // the 11th: no pre-market reading, so it ranks last and stays out of the top 10, though it doubled
  await seedSpikeRow({ ...settled, symbol: 'ZT10', dHigh: 4.4, dClose: 3.2, highChange: 1.2, closeChange: 0.6, doubled: true, up50: true })
  await page.goto('/spikes')

  const record = page.getByTestId('spike-record')
  await expect(record.getByTestId('spike-record-a')).toContainText('List A: 10 names on 1 morning · 0 doubled the next day (0.0%)')
  await expect(record.getByTestId('spike-up50')).toHaveText("Listed stocks that rose 50% or more the next day: 1; in that morning's top 10: 0.")
  await expect(record.getByTestId('spike-misses')).toHaveText(
    "Across all cheap stocks, 1 doubled on 1 morning; on a list the night before: 1; in that morning's top 10: 0.",
  )

  const list = lists(page).first()
  const rows = list.getByTestId('spike-row')
  await expect(rows).toHaveCount(10)
  expect(await rows.locator('a.sym').allTextContents()).not.toContain('ZT10')
  await expect(list.getByTestId('spike-more')).toHaveText('1 more stock matched the rules.')
})

test("when the newest list is not today's the page says why", async ({ page }) => {
  await seedSpikeDay({ day: daysAgo(1), jDay: daysAgo(2) })
  await seedSpikeRow({ day: daysAgo(1), jDay: daysAgo(2), symbol: 'ZS1' })
  await page.goto('/spikes')
  await expect(page.getByTestId('spike-notice')).toHaveText(/^This morning's list isn't stored yet\. The newest list is from \w+day, /)
  await expect(lists(page).first()).toContainText('ZS1') // the last list still shows

  await seedRun({ kind: 'pre_open', status: 'success', published: true, finished: new Date().toISOString(), summary: { spikes_error: 'RuntimeError: boom' } })
  await page.reload()
  await expect(page.getByTestId('spike-notice')).toHaveText("This morning's spike check failed: RuntimeError: boom")
})

test('a morning where nothing matched says so and still counts (Review Focus 5)', async ({ page }) => {
  await seedSpikeDay({ listed: 0, onA: 0, onF: 0 })
  await page.goto('/spikes')
  const newest = lists(page).first()
  await expect(newest).toContainText(EMPTY_DAY_LINE)
  await expect(newest.getByTestId('spike-row')).toHaveCount(0)
  await expect(newest).toContainText('Float known for 36 of 40 stocks with heat (Yahoo 30, saved 6).')
  await expect(page.getByTestId('spike-notice')).toHaveCount(0)
})

test('a partial morning says List F is partial, not that nothing matched', async ({ page }) => {
  await seedSpikeDay({ day: today(), listed: 0, onA: 0, onF: 0, floatYahoo: 0, floatSaved: 0, floatUnknown: 40, floatNone: 0, floatPartial: true })
  await page.goto('/spikes')
  const newest = lists(page).first()
  await expect(newest).toContainText(PARTIAL_LINE)
  await expect(newest).not.toContainText(EMPTY_DAY_LINE)
})

test('before the first list the page says when it comes', async ({ page }) => {
  await page.goto('/spikes')
  await expect(page.getByRole('heading', { name: 'Spike watch', level: 1 })).toBeVisible()
  await expect(page.getByText(EMPTY_LINE)).toBeVisible()
  await expect(page.getByText(SPIKES_LINE)).toHaveCount(0)
  await expect(lists(page)).toHaveCount(0)
  await expect(page.getByTestId('spike-record')).toHaveCount(0)
  await expect(page.getByText(NOTES[0])).toBeVisible()
})

test('when the tables cannot be read the page shows the error instead of crashing (Ruling R8)', async ({ page }) => {
  await seedSpikeDay()
  await sql`revoke select on spike_days from authenticated`
  try {
    await page.goto('/spikes')
    await expect(page.getByRole('heading', { name: 'Spike watch', level: 1 })).toBeVisible()
    await expect(page.getByTestId('spike-error')).toHaveText(/^Spike watch could not load: permission denied for table spike_days/)
    await expect(lists(page)).toHaveCount(0)
    await expect(page.getByText(NOTES[0])).toBeVisible()
  } finally {
    await sql`grant select on spike_days to authenticated`
  }
})
