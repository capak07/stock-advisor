import { expect, test, type Page } from '@playwright/test'
import { AH_EMPTY_LINE, AH_LINE, AH_NOTES, AH_PAGE_LINE, AH_RECORD_LINE } from '../lib/afterhours-forecast'
import { E2E_NOW_COOKIE } from '../lib/clock'
import {
  nyAt,
  passMinutes,
  resetData,
  seedAhNight,
  seedAhRow,
  seedExtendedDay,
  seedExtendedRow,
  seedForecastNight,
  seedForecastRow,
  sql,
} from './db'

const card = (page: Page) => page.getByTestId('ah-card')
const rows = (page: Page) => card(page).getByTestId('ah-row')
const folds = (page: Page) => card(page).getByTestId('ah-earlier')
/** A record row's values as shown (the phone labels are hidden at this width), once the row is in view: right after
 * `goto` the page can still be behind its loading screen, where a cell has no role to find. */
const recordCells = async (page: Page, id: string) => {
  const row = card(page).getByTestId('ah-record').getByTestId(id)
  await row.waitFor()
  return row.getByRole('cell').allInnerTexts()
}
/** Pins the server's clock to `at` (honoured only under these tests: lib/clock.ts): Price now runs from the 4:10 PM
 * build to 8:00 PM New York time on the night's day. */
const pinServerClock = (page: Page, at: Date) =>
  page.context().addCookies([{ name: E2E_NOW_COOKIE, value: at.toISOString(), url: 'http://127.0.0.1:3100' }])
const STATUS_TIME = String.raw`\d{1,2}:\d{2} [AP]M New York time\.`
/** Counts the page's server-action calls from now on (with no pre-market night seeded, only the after-hours forecast's
 * `refreshAfterhoursNow`). */
function countAsks(page: Page): () => number {
  let asks = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.headers()['next-action'] !== undefined) asks += 1
  })
  return () => asks
}

/** The chances of chance ranks 1 to 10 (isotonic steps: several stocks share one). */
const CHANCES = [0.4, 0.364, 0.319, 0.273, 0.273, 0.225, 0.225, 0.225, 0.2, 0.18]

/**
 * Mon 2026-11-23's night (the Yahoo stub, e2e/yahoo-stub.mjs, trades a symbol starting AH from 4:00 to 5:00 PM that
 * day, 100 rising to 112 after a close of 100; any other symbol only that morning; NOPE fails): AH01 to AH08, ZH09 (no
 * trade since 4:10 PM), NOPE (no live price), and a mover outside the 30. The stock at `thinAt` (0-based), if any, traded
 * US$62K the session before, 0.3× usual: it is in on the day's volume.
 */
const MON = { day: '2026-11-23' }
async function seedMonday(name: string | null = 'Zh One Corp', thinAt: number | null = null) {
  await seedAhNight({ ...MON, cutoff: '2026-11-23T21:10:00Z', builtAt: '2026-11-23T21:19:00Z' })
  const symbols = ['AH01', 'AH02', 'AH03', 'AH04', 'AH05', 'AH06', 'AH07', 'AH08', 'ZH09', 'NOPE']
  for (const [i, symbol] of symbols.entries()) {
    const thin = i === thinAt ? { dollarVolume: 62_000, dollarMultiple: 0.3 } : {}
    await seedAhRow({ ...MON, symbol, name, chanceRank: i + 1, chance: CHANCES[i], rawChance: CHANCES[i] + 0.1, p0: i === 0 ? 101 : 100, p0At: '2026-11-23T21:10:00Z', tClose: 100, ...thin })
  }
  await seedAhRow({ ...MON, symbol: 'ZHM', name: 'Zh Mover Inc', chanceRank: null, moveRank: 1, chance: 0.01 })
}

test.beforeEach(resetData)

/** No trace of the movers lists the owner removed on 2026-12-09: no list, record, earlier lists or their notes. */
async function expectNoMoversLists(page: Page) {
  await expect(page.getByTestId('ext-list')).toHaveCount(0)
  await expect(page.getByTestId('ext-record')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Earlier lists' })).toHaveCount(0)
  await expect(page.getByTestId('ext-notes')).toHaveCount(0)
  await expect(page.getByTestId('ext-error')).toHaveCount(0)
}

test('the menu opens After-hours flags: the two forecasts only, the after-hours one first, and no movers list', async ({ page }) => {
  // a movers list still in the tables (past rows stay): the page no longer shows it
  await seedExtendedDay()
  await seedExtendedRow()
  await seedForecastNight({ settledAt: '2026-12-09T00:35:00Z' })
  await seedForecastRow({ status: 'settled', spiked: false, rPrice: 2.6, rAt: '2026-12-08T09:05:00Z', endChange: -0.006 })
  await seedAhNight({ settledAt: '2026-12-08T01:35:00Z' })
  await seedAhRow({ status: 'settled', spiked: false, endChange: -0.006 })

  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Main' })
  const names = await sidebar.getByRole('link').allTextContents()
  expect(names[names.indexOf('Spike watch') + 1]).toBe('After-hours flags')
  await sidebar.getByRole('link', { name: 'After-hours flags' }).click()
  await expect(page).toHaveURL(/\/extended$/)
  await expect(page.getByRole('heading', { name: 'After-hours flags', level: 1 })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'After-hours flags' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('Under $20 · moving before the open and after the close')).toBeVisible()
  await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()

  const afterhours = (await card(page).boundingBox())!
  const premarket = (await page.getByTestId('xf-card').boundingBox())!
  expect(afterhours.y + afterhours.height).toBeLessThanOrEqual(premarket.y)
  await expectNoMoversLists(page)
})

test('with nothing stored the page shows both empty cards and its line', async ({ page }) => {
  await page.goto('/extended')
  await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()
  await expect(card(page).getByTestId('ah-empty')).toHaveText(AH_EMPTY_LINE)
  await expect(page.getByTestId('xf-card')).toBeVisible()
  await expectNoMoversLists(page)
})

test('the newest night shows its 10 highest chances with a live Price now', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-11-23', '17:02'))
  await page.clock.install()
  await seedMonday('Zh One Corp', 1)
  const asks = countAsks(page)
  await page.goto('/extended')

  await expect(card(page).getByText('After-hours forecast', { exact: true })).toBeVisible()
  await expect(card(page).getByRole('heading', { name: 'Monday, Nov 23 · after hours, 4:10 to 8 PM', level: 2 })).toBeVisible()
  await expect(card(page).getByTestId('ah-scored')).toHaveText('10 of 812 scored · as of 4:10 PM')
  await expect(card(page).getByTestId('ah-line')).toHaveText(AH_LINE)
  expect(await rows(page).locator('a.sym').allTextContents()).toEqual(['AH01', 'AH02', 'AH03', 'AH04', 'AH05', 'AH06', 'AH07', 'AH08', 'ZH09', 'NOPE'])
  expect(await rows(page).locator('td.ch-rk').allTextContents()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
  expect(await rows(page).locator('[data-testid="ah-chance"] .num').allTextContents()).toEqual(
    ['40.0%', '36.4%', '31.9%', '27.3%', '27.3%', '22.5%', '22.5%', '22.5%', '20.0%', '18.0%'],
  )
  const why = rows(page).first().getByTestId('ah-why')
  await expect(why).toContainText('Day +31.2% at 3:30 · after hours +3.1% by 4:10')
  await expect(why).toContainText('US$101.00 at 4:10 · prior session US$55.4M traded, 4.2× usual')
  await expect(why).not.toContainText("in on the day's volume")
  // the second stock traded US$62K the session before: it is in on the day's volume
  await expect(rows(page).nth(1).getByTestId('ah-why')).toHaveText(/prior session US\$62K traded, 0\.3× usual · in on the day's volume$/)
  // the likely high from the 4:00 PM close (101 x 1.049 over 100); not settled, so nothing under it
  await expect(rows(page).first().getByTestId('ah-high')).toHaveText('Likely high+5.9%')
  // the 4:10 PM price is known from the build, so an open row shows it (101 over the 100 close)
  await expect(rows(page).first().getByTestId('ah-p0')).toHaveText('4:10 PM priceUS$101.004:10 PM · +1.0% from close')
  await expect(rows(page).first().getByTestId('ah-result')).toHaveText(/Not settled yet/)
  await expect(card(page).getByTestId('ah-foot')).toHaveText(
    'Built at 4:19 PM · 18 dropped for a recent split or a close that did not match · Yahoo answered for 5,412 of 5,588 stocks.',
  )

  // Price now: the latest after-hours trade and its change from the close as a broker shows it (no line for the change
  // from the 4:10 PM price: the owner removed it, 2026-12-09)
  const now = card(page).getByTestId('ah-now')
  await expect(now.nth(0)).toHaveText('Price nowUS$112.00+12.0% after hours')
  await expect(now.nth(0).getByTestId('ah-now-close')).toHaveText('+12.0% after hours')
  await expect(card(page).getByTestId('ah-now-since')).toHaveCount(0)
  await expect(now.nth(8)).toHaveText(/No trade since 4:10 PM/)
  await expect(now.nth(9)).toHaveText(/No live price/)
  await expect(card(page).getByTestId('ah-now-status')).toHaveText(
    new RegExp(`^Live prices for 9 of 10, pre- and after-hours included\\. ${STATUS_TIME} Updates every minute\\.$`),
  )
  await expect(card(page).getByRole('button', { name: 'Refresh live prices' })).toBeEnabled()
  expect(asks()).toBe(1)
  await page.clock.runFor(61_000)
  await expect.poll(asks).toBe(2)
})

test('after 8 PM it says after hours is over and asks nothing of Yahoo', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-11-23', '20:30'))
  await page.clock.install()
  await seedMonday()
  const asks = countAsks(page)
  await page.goto('/extended')

  await expect(card(page).getByTestId('ah-now-status')).toHaveText('After hours over.')
  const now = card(page).getByTestId('ah-now')
  await expect(now).toHaveCount(10)
  for (const text of await now.allInnerTexts()) expect(text).toMatch(/After hours over$/)
  for (const text of await rows(page).getByTestId('ah-result').allInnerTexts()) expect(text).toMatch(/Not settled yet$/)
  await expect(card(page).getByRole('button', { name: 'Refresh live prices' })).toHaveCount(0)
  expect(asks()).toBe(1)
  await passMinutes(page, 61)
  expect(asks()).toBe(1)
  await expect(card(page).getByTestId('ah-now-status')).toHaveText('After hours over.') // still the page, not the error page
})

test('a settled night shows its results and no Price now', async ({ page }) => {
  await seedAhNight({ settledAt: '2026-12-08T01:35:00Z' })
  await seedAhRow({ symbol: 'ZA1', status: 'settled', spiked: true, p0: 1.23, tClose: 1.1, endChange: 0.123, highChange: 0.25 })
  await seedAhRow({ symbol: 'ZA2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.006 })
  await seedAhRow({ symbol: 'ZA3', chanceRank: 3, status: 'no_trade', spiked: false })
  await seedAhRow({ symbol: 'ZA4', chanceRank: 4, status: 'void' })
  // built before the likely high was stored
  await seedAhRow({ symbol: 'ZA5', chanceRank: 5, status: 'no_price', likelyHigh: null })
  await page.goto('/extended')

  await expect(card(page).locator('table.ch-table').first().getByRole('columnheader')).toHaveText([
    '#',
    'Stock',
    'Why',
    'Chance',
    'Likely high',
    '4:10 PM price',
    'From the 4 PM close',
  ])
  // the likely high from the 4:00 PM close (1.23 x 1.049 over 1.10, then 2.30 x 1.049 over 2.23), and whether the high
  // reached it once there is one (ZA1's +25.0% over the 4:10 PM price)
  await expect(rows(page).getByTestId('ah-high')).toHaveText([
    'Likely high+17.3%Reached it',
    'Likely high+8.2%',
    'Likely high+8.2%',
    'Likely high+8.2%',
    'Likely high—',
  ])
  // the 4:10 PM price, its time and its change from the 4:00 PM close (each cell's text starts with its phone label,
  // hidden at this width), on every row whatever its result
  const p0 = rows(page).getByTestId('ah-p0')
  await expect(p0.nth(0)).toHaveText('4:10 PM priceUS$1.234:10 PM · +11.8% from close')
  await expect(p0.nth(1)).toHaveText('4:10 PM priceUS$2.304:10 PM · +3.1% from close')
  await expect(p0.nth(4)).toHaveText('4:10 PM priceUS$2.304:10 PM · +3.1% from close')
  const results = rows(page).getByTestId('ah-result')
  // the high and 7:55 from the 4:00 PM close (1.23 x 1.25 and 1.23 x 1.123 over 1.10): no word, no tooltip
  await expect(results.nth(0)).toHaveText('From the 4 PM closehigh +39.8%7:55 +25.6%')
  await expect(results.nth(0).getByTestId('ah-result-high')).not.toHaveAttribute('title')
  await expect(results.nth(0).locator('.gain')).toHaveText(['7:55 +25.6%'])
  // no high stored: no high line (2.30 x 0.994 over 2.23)
  await expect(results.nth(1)).toHaveText('From the 4 PM close7:55 +2.5%')
  await expect(results.nth(1).getByTestId('ah-result-high')).toHaveCount(0)
  await expect(results.nth(2)).toContainText('No after-hours trade')
  await expect(results.nth(3)).toContainText('Void: split')
  await expect(results.nth(4)).toContainText('No price')
  await expect(card(page).getByTestId('ah-now')).toHaveCount(0)
  await expect(card(page).getByRole('button', { name: 'Refresh live prices' })).toHaveCount(0)
})

test('the record counts settled nights against the 3:30 movers, with the 20-night check', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-12-07', '21:00'))
  await seedAhNight()
  await seedAhRow({ moveRank: 1 })
  const fri = { day: '2026-12-04' }
  await seedAhNight({ ...fri, cutoff: '2026-12-04T21:10:00Z', builtAt: '2026-12-04T21:19:00Z', settledAt: '2026-12-05T01:35:00Z' })
  await seedAhRow({ ...fri, symbol: 'ZA1', moveRank: 2, status: 'settled', spiked: true, endChange: 0.041, highChange: 0.1 })
  await seedAhRow({ ...fri, symbol: 'ZA2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.121, highChange: 0.02 })
  await seedAhRow({ ...fri, symbol: 'ZA3', chanceRank: 3, status: 'no_trade', spiked: false })
  // a mover outside the 30
  await seedAhRow({ ...fri, symbol: 'ZM1', chanceRank: null, moveRank: 1, status: 'settled', spiked: true, endChange: 0.359, highChange: 0.5 })

  await page.goto('/extended')
  // model: ZA1 to ZA3, 1 spiked, median 7:55 and median high over ZA1 and ZA2 from the 2.23 close (P0 2.30: 7:55
  // +7.4% and −9.3%, highs +13.5% and +5.2%); ZA1's high reached its likely high (+4.9% over P0), ZA2's did not
  expect(await recordCells(page, 'ah-record-model')).toEqual(['1', '3', '1 (33.3%)', '−1.0%', '+9.3%', '1 of 2'])
  // movers: ZA1 and ZM1 (+40.2%, high +54.7%), both reaching it; the open night's mover is not counted
  expect(await recordCells(page, 'ah-record-movers')).toEqual(['1', '2', '2 (100.0%)', '+23.8%', '+34.1%', '2 of 2'])
  await expect(card(page).getByTestId('ah-record').getByRole('rowheader')).toHaveText(['Model top 10', 'Biggest movers at 3:30'])
  const heads = card(page).getByTestId('ah-record').getByRole('columnheader')
  await expect(heads).toHaveText(['List', 'Nights', 'Names', 'Spiked', 'Median at 7:55', 'Median high', 'Reached likely high'])
  await expect(card(page).getByTestId('ah-record-line')).toHaveText(AH_RECORD_LINE)
  await expect(card(page).getByTestId('ah-check')).toHaveText('Check after 20 nights: 1 of 20 so far')

  await expect(folds(page)).toHaveCount(1)
  await expect(folds(page).nth(0).locator('summary')).toHaveText('Friday, Dec 4 · after hours, 4:10 to 8 PM1 of 3 spiked · movers 2 of 2')
  await folds(page).nth(0).locator('summary').click()
  expect(await folds(page).nth(0).locator('a.sym').allTextContents()).toEqual(['ZA1', 'ZA2', 'ZA3'])
  await expect(folds(page).nth(0).getByTestId('ah-row').nth(1).getByTestId('ah-high')).toHaveText('Likely high+8.2%Below it')
  await expect(folds(page).nth(0).getByTestId('ah-now')).toHaveCount(0)

  // the notes, folded
  const notes = card(page).getByTestId('ah-notes')
  await expect(notes.locator('summary')).toHaveText(`Notes${AH_NOTES.length} notes`)
  await expect(notes.getByText(AH_NOTES[0])).toBeHidden()
  await notes.locator('summary').click()
  for (const note of AH_NOTES) await expect(notes.getByText(note)).toBeVisible()
})

test('nights of an earlier model are left out of the record and the check', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-12-07', '21:00'))
  // Thursday's night, built by an earlier model: settled, its top pick spiked
  const thu = { day: '2026-12-03' }
  await seedAhNight({ ...thu, cutoff: '2026-12-03T21:10:00Z', builtAt: '2026-12-03T21:19:00Z', settledAt: '2026-12-04T01:35:00Z', modelVersion: 'm410-old' })
  await seedAhRow({ ...thu, symbol: 'ZO1', moveRank: 1, status: 'settled', spiked: true, endChange: 0.2, highChange: 0.3 })
  // Friday's night, by the live model: settled, no spike
  const fri = { day: '2026-12-04' }
  await seedAhNight({ ...fri, cutoff: '2026-12-04T21:10:00Z', builtAt: '2026-12-04T21:19:00Z', settledAt: '2026-12-05T01:35:00Z' })
  await seedAhRow({ ...fri, symbol: 'ZA1', status: 'settled', spiked: false, endChange: -0.01, highChange: 0.02 })
  // Monday's night, open
  await seedAhNight()
  await seedAhRow()

  await page.goto('/extended')
  // Friday only: Thursday's spike is not counted
  expect((await recordCells(page, 'ah-record-model')).slice(0, 3)).toEqual(['1', '1', '0 (0.0%)'])
  await expect(card(page).getByTestId('ah-check')).toHaveText('Check after 20 nights: 1 of 20 so far')
  await expect(card(page).getByTestId('ah-counted')).toHaveText("Counted from Dec 4, when the list's rules last changed: 1 earlier night is left out.")
  await expect(card(page).getByTestId('ah-record').locator('.section-head .label')).toHaveText('since Dec 4')
  // still listed under the earlier forecasts
  await expect(folds(page)).toHaveCount(2)
  await expect(folds(page).nth(0).locator('summary')).toContainText('Friday, Dec 4')
  await expect(folds(page).nth(1).locator('summary')).toContainText('Thursday, Dec 3')
})

test('after 20 complete nights the check says passed or failed', async ({ page }) => {
  // 20 settled nights, each with one spike in both top 10s (chance rank 1 and move rank 1), and one more for the model
  for (let i = 0; i < 20; i += 1) {
    const day = `2026-11-${String(i + 1).padStart(2, '0')}`
    await seedAhNight({ day, cutoff: `${day}T21:10:00Z`, builtAt: `${day}T21:19:00Z`, settledAt: `${day}T23:59:00Z` })
    await seedAhRow({ day, symbol: `ZS${String(i).padStart(2, '0')}`, moveRank: 1, status: 'settled', spiked: true, endChange: 0.2 })
  }
  await seedAhRow({ day: '2026-11-01', symbol: 'ZX', chanceRank: 2, status: 'settled', spiked: true, endChange: 0.15 })
  await page.goto('/extended')
  await expect(card(page).getByTestId('ah-check')).toHaveText('Passed: model 21 vs movers 20 spikes')

  // one model spike fewer: a tie fails
  await sql`update afterhours_forecast set spiked = false where symbol = 'ZX'`
  await page.reload()
  await expect(card(page).getByTestId('ah-check')).toHaveText('Failed: model 20 vs movers 20 spikes')
})

test('a missed night never shows', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-12-08', '21:00'))
  await seedAhNight()
  await seedAhRow()
  // Tuesday's marker: not built by 4:45 PM, marked settled (were it read, it would count as a night in the record)
  const missed = { day: '2026-12-08', cutoff: '2026-12-08T21:10:00Z', builtAt: '2026-12-08T21:46:00Z', settledAt: '2026-12-09T01:35:00Z', missed: true }
  await seedAhNight(missed)
  await page.goto('/extended')
  await expect(card(page).getByRole('heading', { name: 'Monday, Dec 7 · after hours, 4:10 to 8 PM', level: 2 })).toBeVisible()
  await expect(card(page).getByText('Tuesday, Dec 8', { exact: false })).toHaveCount(0)
  await expect(folds(page)).toHaveCount(0)
  expect(await recordCells(page, 'ah-record-model')).toEqual(['Nothing settled yet'])
  await expect(card(page).getByTestId('ah-check')).toHaveText('Check after 20 nights: 0 of 20 so far')

  // with only a marker, the card says when the first forecast comes
  await resetData()
  await seedAhNight(missed)
  await page.reload()
  await expect(card(page).getByRole('heading', { name: 'After-hours forecast', level: 2 })).toBeVisible()
  await expect(card(page).getByTestId('ah-empty')).toHaveText(AH_EMPTY_LINE)
  await expect(rows(page)).toHaveCount(0)
  await expect(card(page).getByTestId('ah-notes')).toHaveCount(0)
})

test('when the after-hours forecast cannot be read the page says so and still shows the pre-market forecast', async ({ page }) => {
  await seedExtendedDay({ settledAt: '2026-12-09T00:30:00Z' })
  await seedExtendedRow({ status: 'settled', rOpen: 2.4, rLow: 2.2, rHigh: 2.6, rClose: 2.5, highChange: 0.04, closeChange: 0, up30: false, up50: false })
  await seedForecastNight({ settledAt: '2026-12-09T00:35:00Z' })
  await seedForecastRow({ status: 'settled', spiked: false, rPrice: 2.6, rAt: '2026-12-08T09:05:00Z', endChange: -0.006 })
  await sql`revoke select on afterhours_forecast_days from authenticated`
  try {
    await page.goto('/extended')
    await expect(page.getByTestId('ah-error')).toHaveText(
      /^The after-hours forecast could not load: permission denied for table afterhours_forecast_days/,
    )
    await expect(card(page)).toHaveCount(0)
    await expect(page.getByTestId('xf-card')).toBeVisible()
    await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()
    await expectNoMoversLists(page)
  } finally {
    await sql`grant select on afterhours_forecast_days to authenticated`
  }
})

test('nothing scrolls sideways at any width, and on a phone each stock is a block', async ({ page }) => {
  // live (Price now shown): Monday's night at 5:02 PM, as in the Price now test
  await pinServerClock(page, nyAt('2026-11-23', '17:02'))
  // the first live row and the settled row in on the day's volume: the longest Why line
  await seedMonday('A Rather Long Company Name Holdings Inc', 0)
  const fri = { day: '2026-11-20' }
  await seedAhNight({ ...fri, cutoff: '2026-11-20T21:10:00Z', builtAt: '2026-11-20T21:19:00Z', settledAt: '2026-11-21T01:35:00Z' })
  // the longest 4:10 PM price and result: the price, its time and change from the close; the high and 7:55 from the
  // close; its likely high +12.3% over the 4:10 PM price, which the high (+20.6%) reached
  await seedAhRow({ ...fri, symbol: 'ZE1', p0: 0.5421, p0At: '2026-11-20T21:05:00Z', tClose: 0.399, likelyHigh: 0.123, status: 'settled', spiked: true, endChange: -0.123, highChange: 0.2062, dollarVolume: 62_000, dollarMultiple: 0.3 })
  await page.goto('/extended')
  await folds(page).first().locator('summary').click()
  await expect(folds(page).first().getByTestId('ah-row').first()).toBeVisible()
  await expect(rows(page).first().getByTestId('ah-now')).toContainText('US$112.00')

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

  // on a phone each stock is a block: the stock beside its chance, the 4:10 PM price beside the result from it under
  // them, then Price now beside the likely high, why across the bottom; the values are labelled
  await page.setViewportSize({ width: 390, height: 844 })
  const first = rows(page).first()
  const stock = (await first.locator('td.ch-stock').boundingBox())!
  const chance = (await first.getByTestId('ah-chance').boundingBox())!
  const start = (await first.getByTestId('ah-p0').boundingBox())!
  const result = (await first.getByTestId('ah-result').boundingBox())!
  const now = (await first.getByTestId('ah-now').boundingBox())!
  const high = (await first.getByTestId('ah-high').boundingBox())!
  const why = (await first.getByTestId('ah-why').boundingBox())!
  expect(chance.x).toBeGreaterThanOrEqual(stock.x + stock.width - 1)
  expect(Math.abs(chance.y - stock.y)).toBeLessThan(2)
  expect(start.y).toBeGreaterThanOrEqual(stock.y + stock.height - 1)
  expect(result.x).toBeGreaterThanOrEqual(start.x + start.width - 1)
  expect(Math.abs(result.y - start.y)).toBeLessThan(2)
  expect(now.y).toBeGreaterThanOrEqual(start.y + start.height - 1)
  expect(Math.abs(high.y - now.y)).toBeLessThan(2)
  expect(high.x).toBeGreaterThanOrEqual(now.x + now.width - 1)
  expect(why.y).toBeGreaterThanOrEqual(now.y + now.height - 1)
  await expect(first.locator('[data-testid="ah-chance"] .ch-k')).toHaveText('Chance')
  await expect(first.locator('[data-testid="ah-p0"] .ch-k')).toBeVisible()
  await expect(first.locator('[data-testid="ah-p0"] .ch-k')).toHaveText('4:10 PM price')
  await expect(first.locator('[data-testid="ah-result"] .ch-k')).toHaveText('From the 4 PM close')
  await expect(first.locator('td.ch-now .ch-k')).toBeVisible()
  await expect(first.locator('[data-testid="ah-high"] .ch-k')).toBeVisible()
  await expect(first.locator('[data-testid="ah-high"] .ch-k')).toHaveText('Likely high')
  // the settled stock in the opened fold: its 4:10 PM price and its result, each under its label, and its likely high
  // under the result
  const settled = folds(page).first().getByTestId('ah-row').first()
  await expect(settled.getByTestId('ah-p0')).toHaveText('4:10 PM priceUS$0.54214:05 PM · +35.9% from close')
  // 0.5421 x 1.2062 and 0.5421 x 0.877 over the 0.399 close
  await expect(settled.getByTestId('ah-result')).toHaveText('From the 4 PM closehigh +63.9%7:55 +19.2%')
  const settledStart = (await settled.getByTestId('ah-p0').boundingBox())!
  const settledResult = (await settled.getByTestId('ah-result').boundingBox())!
  expect(Math.abs(settledResult.y - settledStart.y)).toBeLessThan(2)
  await expect(settled.getByTestId('ah-high')).toHaveText('Likely high+52.6%Reached it')
  const settledHigh = (await settled.getByTestId('ah-high').boundingBox())!
  expect(settledHigh.y).toBeGreaterThanOrEqual(settledResult.y + settledResult.height - 1)
  await expect(card(page).getByTestId('ah-record').locator('.ch-k').first()).toBeVisible()
})
