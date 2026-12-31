import { expect, test, type Page } from '@playwright/test'
import { AH_PAGE_LINE } from '../lib/afterhours-forecast'
import { E2E_NOW_COOKIE } from '../lib/clock'
import { EMPTY_LINE, FORECAST_LINE, NONE_SCORED_LINE, NOTES, PARTIAL_LINE, RECORD_LINE } from '../lib/extended-forecast'
import { nyAt, passMinutes, resetData, seedAhNight, seedAhRow, seedExtendedDay, seedExtendedRow, seedForecastNight, seedForecastRow, sql } from './db'

const card = (page: Page) => page.getByTestId('xf-card')
const rows = (page: Page) => card(page).getByTestId('xf-row')
const folds = (page: Page) => card(page).getByTestId('xf-earlier')
/** A record row's values as shown (the phone labels are hidden at this width), once the row is in view: right after
 * `goto` the page can still be behind its loading screen, where a cell has no role to find. */
const recordCells = async (page: Page, id: string) => {
  const row = card(page).getByTestId('xf-record').getByTestId(id)
  await row.waitFor()
  return row.getByRole('cell').allInnerTexts()
}
/** Pins the server's clock to `at` (honoured only under these tests: lib/clock.ts): Price now starts at 4:00 AM New
 * York time on the forecast's result day. */
const pinServerClock = (page: Page, at: Date) =>
  page.context().addCookies([{ name: E2E_NOW_COOKIE, value: at.toISOString(), url: 'http://127.0.0.1:3100' }])
const STATUS_TIME = String.raw`\d{1,2}:\d{2} [AP]M New York time\.`
/** Counts the page's server-action calls from now on (with no after-hours night seeded, only the forecast's
 * `refreshForecastNow`). */
function countAsks(page: Page): () => number {
  let asks = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.headers()['next-action'] !== undefined) asks += 1
  })
  return () => asks
}

/** The chances of chance ranks 1 to 12 (isotonic steps: several stocks share one). */
const CHANCES = [0.4, 0.364, 0.319, 0.273, 0.273, 0.225, 0.225, 0.225, 0.2, 0.18, 0.15, 0.12]

/** Mon 2026-12-07's night (the default): 12 stocks by chance and one mover outside the 30. */
async function seedTwelve() {
  await seedForecastNight()
  for (const [i, chance] of CHANCES.entries()) {
    await seedForecastRow({ symbol: `ZF${String(i + 1).padStart(2, '0')}`, chanceRank: i + 1, chance, rawChance: chance + 0.1, ahBars: 12 - i })
  }
  await seedForecastRow({ symbol: 'ZMV', name: 'Zm Mover Inc', chanceRank: null, moveRank: 1, chance: 0.01, ahMove: 0.9 })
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

test("the forecast sits under the after-hours forecast, the page's line names both, and no movers list shows", async ({ page }) => {
  // a movers list still in the tables (past rows stay): the page no longer shows it
  await seedExtendedDay()
  await seedExtendedRow()
  await seedForecastNight({ settledAt: '2026-12-09T00:35:00Z' })
  // the first trade at the 8 PM price: the 9:25 change reads as stored
  await seedForecastRow({ status: 'settled', spiked: false, rPrice: 2.6381, rAt: '2026-12-08T09:05:00Z', endChange: -0.006 })
  await page.goto('/extended')
  await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()
  const afterhours = (await page.getByTestId('ah-card').boundingBox())!
  const forecast = (await card(page).boundingBox())!
  expect(afterhours.y + afterhours.height).toBeLessThanOrEqual(forecast.y)
  await expectNoMoversLists(page)
  // settled: the result carries the 9:25 change from 8 PM, with no spike word and no Price now
  await expect(rows(page).first().getByTestId('xf-result')).toContainText('9:25 −0.6%')
  await expect(rows(page).first().getByTestId('xf-result')).not.toContainText('No spike')
  await expect(card(page).getByTestId('xf-now')).toHaveCount(0)
})

test('a settled stock shows its 8 PM price in its own column, and the high and 9:25 from it', async ({ page }) => {
  // real settled rows' numbers (the night of Tue 2026-12-08, made-up symbols)
  const tue = { day: '2026-12-08' }
  await seedForecastNight({ ...tue, resultDay: '2026-12-09', cutoff: '2026-12-09T01:00:00Z', settledAt: '2026-12-09T15:00:00Z' })
  // no after-hours trade: its 8 PM price is the close
  await seedForecastRow({
    ...tue,
    symbol: 'ZAU',
    tClose: 0.399,
    ahMove: null,
    ahBars: 0,
    ahPrice: null,
    ahAt: null,
    rPrice: 0.5421,
    rAt: '2026-12-09T09:05:00Z',
    endChange: 0.00184467810367095,
    highChange: 0.206235011990408,
    spiked: true,
    status: 'settled',
  })
  await seedForecastRow({
    ...tue,
    symbol: 'ZFC',
    chanceRank: 2,
    tClose: 0.871,
    ahPrice: 0.88,
    ahAt: '2026-12-09T00:55:00Z',
    rPrice: 0.8536,
    rAt: '2026-12-09T09:15:00Z',
    endChange: -0.033,
    highChange: 0.008,
    spiked: false,
    status: 'settled',
  })
  await page.goto('/extended')
  await expect(card(page).locator('table.ch-table').first().getByRole('columnheader')).toHaveText([
    '#',
    'Stock',
    'Why',
    'Chance',
    '8 PM price',
    'From 8 PM',
  ])

  // the 8 PM price: the close, said so (each cell's text starts with its phone label, hidden at this width)
  const first = rows(page).nth(0)
  await expect(first.getByTestId('xf-first').locator('.ch-k')).toBeHidden()
  await expect(first.getByTestId('xf-first')).toHaveText('8 PM priceUS$0.3990close · no after-hours trade')
  // the high and 9:25 from 8 PM (0.5421 x 1.2062 and 0.5421 x 1.0018, over 0.399): no word, no tooltip
  const result = first.getByTestId('xf-result')
  await expect(result).toHaveText('From 8 PMhigh +63.9%9:25 +36.1%')
  await expect(result.getByTestId('xf-result-high')).toHaveText('high +63.9%')
  await expect(result.getByTestId('xf-result-high')).not.toHaveAttribute('title')
  await expect(result.locator('.gain')).toHaveText(['9:25 +36.1%'])

  // an after-hours trade at 7:55 PM above the first pre-market trade: 0.8536 x 1.008 and 0.8536 x 0.967, over 0.88
  const second = rows(page).nth(1)
  await expect(second.getByTestId('xf-first')).toHaveText('8 PM priceUS$0.88007:55 PM · +1.0% from close')
  await expect(second.getByTestId('xf-result')).toHaveText('From 8 PMhigh −2.2%9:25 −6.2%')
  await expect(second.getByTestId('xf-result').locator('.gain')).toHaveCount(0)
  await expect(second.getByTestId('xf-result').locator('.loss')).toHaveText(['9:25 −6.2%'])
})

test('an overnight high above the pre-market one shows as the high from 8 PM, with the time of its bar', async ({ page }) => {
  // TOPP's numbers (a made-up symbol): 8 PM US$0.7923, the first pre-market trade US$0.869 never passed, and Blue
  // Ocean's highest five-minute close US$0.9541 in the bar ending 8:35 PM
  await seedForecastNight({ day: '2026-12-09', resultDay: '2026-12-10', cutoff: '2026-12-10T01:00:00Z', settledAt: '2026-12-10T15:00:00Z' })
  await seedForecastRow({
    day: '2026-12-09',
    symbol: 'ZTP',
    tClose: 0.429,
    ahMove: 0.8468531468531468,
    ahBars: 36,
    ahPrice: 0.7923,
    ahAt: '2026-12-09T23:55:00Z',
    rPrice: 0.869,
    rAt: '2026-12-10T09:05:00Z',
    endChange: -0.200690448791715,
    highChange: 0,
    overnightHigh: 0.9541,
    overnightHighAt: '2026-12-10T01:35:00Z',
    spiked: false,
    status: 'settled',
  })
  await page.goto('/extended')
  const result = rows(page).first().getByTestId('xf-result')
  await expect(result).toHaveText('From 8 PMhigh +20.4% · 8:35 PM9:25 −12.3%')
  await expect(result.getByTestId('xf-result-high')).toHaveText('high +20.4% · 8:35 PM')
  // the record's median high counts it: (0.9541 / 0.7923 - 1), the only name
  expect(await recordCells(page, 'xf-record-model')).toEqual(['1', '1', '0 (0.0%)', '−12.3%', '+20.4%'])
})

test("the newest night shows its 10 highest chances, and before 4:00 AM on the result day Price now waits", async ({ page }) => {
  await pinServerClock(page, nyAt('2026-12-07', '21:00'))
  await page.clock.install()
  await seedTwelve()
  const asks = countAsks(page)
  await page.goto('/extended')

  await expect(card(page).getByText('Pre-market forecast', { exact: true })).toBeVisible()
  await expect(card(page).getByRole('heading', { name: "Monday, Dec 7 · for Tuesday's pre-market", level: 2 })).toBeVisible()
  await expect(card(page).getByTestId('xf-scored')).toHaveText('10 of 812 scored · as of 8:00 PM')
  await expect(card(page).getByTestId('xf-line')).toHaveText(FORECAST_LINE)
  expect(await rows(page).locator('a.sym').allTextContents()).toEqual(['ZF01', 'ZF02', 'ZF03', 'ZF04', 'ZF05', 'ZF06', 'ZF07', 'ZF08', 'ZF09', 'ZF10'])
  expect(await rows(page).locator('td.ch-rk').allTextContents()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
  expect(await rows(page).locator('[data-testid="xf-chance"] .num').allTextContents()).toEqual(
    ['40.0%', '36.4%', '31.9%', '27.3%', '27.3%', '22.5%', '22.5%', '22.5%', '20.0%', '18.0%'],
  )
  const why = rows(page).first().getByTestId('xf-why')
  await expect(why).toContainText('After hours · +18.3% · 12 five-minute bars traded')
  await expect(why).toContainText('Close US$2.23 · day +31.2% · US$55.4M traded, 4.2× usual')
  // the 8 PM price is known from the build, so an open row shows it
  await expect(rows(page).first().getByTestId('xf-first')).toHaveText('8 PM priceUS$2.647:55 PM · +18.3% from close')
  await expect(rows(page).first().getByTestId('xf-result')).toHaveText(/Not settled yet/)
  await expect(card(page).getByTestId('xf-foot')).toHaveText('18 dropped for a recent split or a close that did not match · Yahoo answered for 5,412 of 5,588 stocks.')

  // Price now: nothing live before 4:00 AM on Tuesday, and Yahoo is not asked; the page asks the server again within the hour
  await expect(card(page).getByTestId('xf-now-status')).toHaveText('Price now starts at 4:00 AM New York time on Tuesday.')
  await expect(rows(page).first().getByTestId('xf-now')).toContainText('—')
  await expect(card(page).getByRole('button', { name: 'Refresh live prices' })).toHaveCount(0)
  expect(asks()).toBe(1)
  await passMinutes(page, 61)
  await expect.poll(asks).toBe(2)
})

test("while the flags card re-reads the page every minute, the forecast's Price now still asks again within the hour", async ({ page }) => {
  // the browser's clock at 5:00 PM on a weekday, inside the flags card's re-read window (FlagsReread: router.refresh
  // once a minute), whatever time the suite runs; the server's at 9:00 PM, before the forecast's Price now starts
  await pinServerClock(page, nyAt('2026-12-07', '21:00'))
  await page.clock.install({ time: nyAt('2026-12-07', '17:00') })
  await seedTwelve()
  const asks = countAsks(page)
  let rereads = 0
  page.on('request', (r) => {
    if (r.method() === 'GET' && r.headers()['rsc'] !== undefined && new URL(r.url()).pathname === '/extended') rereads += 1
  })
  await page.goto('/extended')
  await expect(card(page).getByTestId('xf-now-status')).toHaveText('Price now starts at 4:00 AM New York time on Tuesday.')
  await expect.poll(asks).toBe(1)
  await passMinutes(page, 61)
  await expect.poll(asks).toBe(2)
  expect(rereads).toBeGreaterThanOrEqual(60)
  await expect(card(page).getByTestId('xf-now-status')).toHaveText('Price now starts at 4:00 AM New York time on Tuesday.')
})

test('Price now from 4:00 AM on the result day: the latest trade, and its change from the 8 PM price', async ({ page }) => {
  // the Yahoo stub (e2e/yahoo-stub.mjs) prices every stock at US$112 from its 5-minute bars of Mon 2026-11-23, 9:30 to
  // 10:30 AM New York (no pre-market bar), and fails NOPE; so the night is Friday's, for Monday's pre-market
  await pinServerClock(page, nyAt('2026-11-23', '08:30'))
  await page.clock.install()
  const fri = { day: '2026-11-20' }
  await seedForecastNight({ ...fri, resultDay: '2026-11-23', cutoff: '2026-11-21T01:00:00Z', scored: 3, inBand: 3 })
  // no after-hours trade: 8 PM is the 100 close
  await seedForecastRow({ ...fri, symbol: 'ZF1', tClose: 100, ahMove: null, ahBars: 0, ahPrice: null, ahAt: null })
  // settled already (its R stored) while the others wait: its change runs from its 8 PM price, 105
  await seedForecastRow({
    ...fri,
    symbol: 'ZF2',
    chanceRank: 2,
    tClose: 100,
    ahMove: 0.05,
    ahPrice: 105,
    ahAt: '2026-11-21T00:55:00Z',
    status: 'settled',
    spiked: false,
    rPrice: 100,
    rAt: '2026-11-23T09:05:00Z',
    endChange: 0.02,
  })
  await seedForecastRow({ ...fri, symbol: 'NOPE', name: null, chanceRank: 3 })
  const asks = countAsks(page)
  await page.goto('/extended')

  await expect(card(page).getByRole('heading', { name: "Friday, Nov 20 · for Monday's pre-market" })).toBeVisible()
  const now = card(page).getByTestId('xf-now')
  await expect(now.nth(0)).toContainText('US$112.00')
  await expect(now.nth(0).getByTestId('xf-now-since')).toHaveText('+12.0% since 8 PM')
  await expect(now.nth(1)).toContainText('US$112.00')
  await expect(now.nth(1).getByTestId('xf-now-close')).toHaveText('+12.0% today')
  await expect(now.nth(1).getByTestId('xf-now-since')).toHaveText('+6.7% since 8 PM')
  await expect(now.nth(1).getByTestId('xf-now-since')).toHaveClass(/\bgain\b/)
  await expect(now.nth(2)).toHaveText(/No live price/)
  await expect(card(page).getByTestId('xf-now-status')).toHaveText(
    new RegExp(`^Live prices for 2 of 3, pre- and after-hours included\\. ${STATUS_TIME} Updates every minute\\.$`),
  )
  expect(asks()).toBe(1)
  await expect(card(page).getByRole('button', { name: 'Refresh live prices' })).toBeEnabled()
  await page.clock.runFor(61_000)
  await expect.poll(asks).toBe(2)
})

test('Price now says when a stock has no pre-market trade yet', async ({ page }) => {
  // the stub's latest trade is Monday morning's; on Tuesday at 5:00 AM that is no pre-market trade yet
  await pinServerClock(page, nyAt('2026-11-24', '05:00'))
  await seedForecastNight({ day: '2026-11-23', resultDay: '2026-11-24', cutoff: '2026-11-24T01:00:00Z', scored: 1, inBand: 1 })
  await seedForecastRow({ day: '2026-11-23' })
  await page.goto('/extended')
  await expect(card(page).getByTestId('xf-now')).toHaveText(/No pre-market trade yet/)
})

test('from 9:30 AM on the result day, a stock with no pre-market trade has none', async ({ page }) => {
  // the stub's latest trade is Monday morning's; on Tuesday at 9:45 AM the pre-market is over without a trade
  await pinServerClock(page, nyAt('2026-11-24', '09:45'))
  await seedForecastNight({ day: '2026-11-23', resultDay: '2026-11-24', cutoff: '2026-11-24T01:00:00Z', scored: 1, inBand: 1 })
  await seedForecastRow({ day: '2026-11-23' })
  await page.goto('/extended')
  await expect(card(page).getByTestId('xf-now')).toHaveText(/No pre-market trade$/)
})

test('the record counts settled nights, the movers by move rank, and earlier nights fold to one line', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-12-07', '21:00'))
  await seedForecastNight()
  await seedForecastRow({ moveRank: 1 })
  // Friday's first trades at their 8 PM prices, so their changes read as stored; Thursday's ZB1 from its 8 PM price, 4
  const fri = { day: '2026-12-04' }
  await seedForecastNight({ ...fri, resultDay: '2026-12-07', cutoff: '2026-12-05T01:00:00Z', settledAt: '2026-12-08T00:35:00Z' })
  await seedForecastRow({ ...fri, symbol: 'ZA1', moveRank: 2, status: 'settled', spiked: true, ahPrice: 2, rPrice: 2, endChange: 0.041, highChange: 0.12 })
  await seedForecastRow({ ...fri, symbol: 'ZA2', chanceRank: 2, status: 'settled', spiked: false, ahPrice: 2, rPrice: 2, endChange: -0.12, highChange: 0.01 })
  await seedForecastRow({ ...fri, symbol: 'ZA3', chanceRank: 3, status: 'no_trade', spiked: false })
  await seedForecastRow({ ...fri, symbol: 'ZA4', chanceRank: 4, status: 'void' })
  await seedForecastRow({ ...fri, symbol: 'ZA5', chanceRank: 5, status: 'no_price' })
  // movers outside the shown 10: one not in the 30, one ranked 25th
  await seedForecastRow({ ...fri, symbol: 'ZM1', chanceRank: null, moveRank: 1, status: 'settled', spiked: true, ahPrice: 1, rPrice: 1, endChange: 0.35, highChange: 0.5 })
  await seedForecastRow({ ...fri, symbol: 'ZM3', chanceRank: 25, moveRank: 3, status: 'settled', spiked: false, ahPrice: 1, rPrice: 1, endChange: 0.06, highChange: 0.2 })
  const thu = { day: '2026-12-03' }
  await seedForecastNight({ ...thu, resultDay: '2026-12-04', cutoff: '2026-12-04T01:00:00Z', settledAt: '2026-12-05T00:35:00Z' })
  await seedForecastRow({ ...thu, symbol: 'ZB1', status: 'settled', spiked: true, ahPrice: 4, rPrice: 3, endChange: 0.2, highChange: 0.3 })

  await page.goto('/extended')
  // model: ZA1-ZA3 and ZB1 (void and no price out), 2 spiked (as stored), median 9:25 and median high over ZA1, ZA2 and
  // ZB1 from 8 PM: ZB1's 3 x 1.2 and 3 x 1.3 over 4 are −10.0% and −2.5%
  expect(await recordCells(page, 'xf-record-model')).toEqual(['2', '4', '2 (50.0%)', '−10.0%', '+1.0%'])
  // movers: ZA1, ZM1 and ZM3, whatever their chance rank; the open night's mover is not counted
  expect(await recordCells(page, 'xf-record-movers')).toEqual(['2', '3', '2 (66.7%)', '+6.0%', '+20.0%'])
  await expect(card(page).getByTestId('xf-record').getByRole('columnheader').last()).toHaveText('Median high')
  await expect(card(page).getByTestId('xf-record-line')).toHaveText(RECORD_LINE)

  await expect(folds(page)).toHaveCount(2)
  await expect(folds(page).nth(0).locator('summary')).toHaveText("Friday, Dec 4 · for Monday's pre-market1 of 3 spiked · movers 2 of 3")
  await expect(folds(page).nth(1).locator('summary')).toHaveText("Thursday, Dec 3 · for Friday's pre-market1 of 1 spiked")
  await folds(page).nth(0).locator('summary').click()
  const results = folds(page).nth(0).getByTestId('xf-result')
  expect(await folds(page).nth(0).locator('a.sym').allTextContents()).toEqual(['ZA1', 'ZA2', 'ZA3', 'ZA4', 'ZA5'])
  await expect(results.nth(0)).toHaveText('From 8 PMhigh +12.0%9:25 +4.1%')
  await expect(results.nth(1)).toHaveText('From 8 PMhigh +1.0%9:25 −12.0%')
  await expect(results.nth(2)).toContainText('No pre-market trade')
  await expect(results.nth(3)).toContainText('Void: split')
  await expect(results.nth(4)).toContainText('No price')
  await expect(folds(page).nth(0).getByTestId('xf-now')).toHaveCount(0)

  // the notes, folded
  const notes = card(page).getByTestId('xf-notes')
  await expect(notes.locator('summary')).toHaveText(`Notes${NOTES.length} notes`)
  await expect(notes.getByText(NOTES[0])).toBeHidden()
  await notes.locator('summary').click()
  for (const note of NOTES) await expect(notes.getByText(note)).toBeVisible()
})

test('a night enters the record once its top 10 and movers are settled, though its 27th still waits', async ({ page }) => {
  await pinServerClock(page, nyAt('2026-12-07', '21:00'))
  await seedForecastNight()
  await seedForecastRow({ moveRank: 1 })
  // Friday's night is not marked settled: its 27th (not shown, not a mover) waits for a price
  const fri = { day: '2026-12-04' }
  await seedForecastNight({ ...fri, resultDay: '2026-12-07', cutoff: '2026-12-05T01:00:00Z' })
  await seedForecastRow({ ...fri, symbol: 'ZA1', moveRank: 1, status: 'settled', spiked: true, ahPrice: 2, rPrice: 2, endChange: 0.041 })
  await seedForecastRow({ ...fri, symbol: 'ZA2', chanceRank: 2, status: 'no_trade', spiked: false })
  await seedForecastRow({ ...fri, symbol: 'Z27', chanceRank: 27 })

  await page.goto('/extended')
  expect(await recordCells(page, 'xf-record-model')).toEqual(['1', '2', '1 (50.0%)', '+4.1%', '—'])
  expect(await recordCells(page, 'xf-record-movers')).toEqual(['1', '1', '1 (100.0%)', '+4.1%', '—'])
  await expect(folds(page).nth(0).locator('summary')).toHaveText("Friday, Dec 4 · for Monday's pre-market1 of 2 spiked · movers 1 of 1")
})

test('a partial night says so, and a night that scored nothing says that', async ({ page }) => {
  await seedForecastNight({ partial: true, answered: 3900, scored: 0, inBand: 0 })
  await page.goto('/extended')
  await expect(card(page).getByTestId('xf-partial')).toHaveText(PARTIAL_LINE)
  await expect(card(page).getByTestId('xf-none-scored')).toHaveText(NONE_SCORED_LINE)
  await expect(card(page).getByTestId('xf-scored')).toHaveText('as of 8:00 PM')
  await expect(card(page).getByTestId('xf-foot')).toHaveText('Yahoo answered for 3,900 of 5,588 stocks.')
  await expect(card(page).locator('table.ch-table')).toHaveCount(0)
  await expect(card(page).getByRole('button', { name: 'Refresh live prices' })).toHaveCount(0)
})

test('before the first forecast the card says when it comes', async ({ page }) => {
  await page.goto('/extended')
  await expect(card(page).getByRole('heading', { name: 'Pre-market forecast', level: 2 })).toBeVisible()
  await expect(card(page).getByTestId('xf-empty')).toHaveText(EMPTY_LINE)
  await expect(rows(page)).toHaveCount(0)
  await expect(card(page).getByTestId('xf-notes')).toHaveCount(0)
  // the page's one line, whatever is stored
  await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()
})

test('when the forecast cannot be read the page says so and still shows the after-hours forecast', async ({ page }) => {
  await seedExtendedDay({ settledAt: '2026-12-09T00:30:00Z' })
  await seedExtendedRow({ status: 'settled', rOpen: 2.4, rLow: 2.2, rHigh: 2.6, rClose: 2.5, highChange: 0.04, closeChange: 0, up30: false, up50: false })
  await seedAhNight({ settledAt: '2026-12-08T01:35:00Z' })
  await seedAhRow({ status: 'settled', spiked: false, endChange: -0.006 })
  await sql`revoke select on extended_forecast_days from authenticated`
  try {
    await page.goto('/extended')
    await expect(page.getByTestId('xf-error')).toHaveText(/^The pre-market forecast could not load: permission denied for table extended_forecast_days/)
    await expect(card(page)).toHaveCount(0)
    await expect(page.getByTestId('ah-card')).toBeVisible()
    await expect(page.getByTestId('ah-row')).toHaveCount(1)
    await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()
    await expectNoMoversLists(page)
  } finally {
    await sql`grant select on extended_forecast_days to authenticated`
  }
})

test('nothing scrolls sideways at any width, and on a phone each forecast stock is a block', async ({ page }) => {
  // live (Price now shown): Friday's night on Monday morning, as in the Price now test
  await pinServerClock(page, nyAt('2026-11-23', '08:30'))
  // each 8 PM price US$101.50 (the 7:55 PM bar), so Price now shows its change since 8 PM too
  const fri = { day: '2026-11-20', tClose: 100, ahPrice: 101.5, ahAt: '2026-11-21T00:55:00Z' }
  await seedForecastNight({ day: fri.day, resultDay: '2026-11-23', cutoff: '2026-11-21T01:00:00Z' })
  for (let i = 0; i < 10; i += 1) {
    await seedForecastRow({ ...fri, symbol: `ZW${String(i).padStart(2, '0')}`, name: 'A Rather Long Company Name Holdings Inc', chanceRank: i + 1, chance: CHANCES[i] })
  }
  const thu = { day: '2026-11-19' }
  await seedForecastNight({ ...thu, resultDay: '2026-11-20', cutoff: '2026-11-20T01:00:00Z', settledAt: '2026-11-21T00:35:00Z' })
  // the longest 8 PM price and result: the close with no after-hours trade; the high, overnight at 8:35 PM, and 9:25
  // from it
  await seedForecastRow({
    ...thu,
    symbol: 'ZE1',
    tClose: 0.399,
    ahMove: null,
    ahBars: 0,
    ahPrice: null,
    ahAt: null,
    status: 'settled',
    spiked: true,
    rPrice: 0.5421,
    rAt: '2026-11-20T09:05:00Z',
    endChange: -0.123,
    highChange: 0.2062,
    overnightHigh: 0.9,
    overnightHighAt: '2026-11-20T01:35:00Z',
  })
  await page.goto('/extended')
  await folds(page).first().locator('summary').click()
  await expect(folds(page).first().getByTestId('xf-row').first()).toBeVisible()
  await expect(rows(page).first().getByTestId('xf-now')).toContainText('US$112.00')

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

  // on a phone each stock is a block: the stock beside its chance, the 8 PM price beside the result from it under
  // them, then Price now, why across the bottom; the values are labelled
  await page.setViewportSize({ width: 390, height: 844 })
  const first = rows(page).first()
  const stock = (await first.locator('td.ch-stock').boundingBox())!
  const chance = (await first.getByTestId('xf-chance').boundingBox())!
  const start = (await first.getByTestId('xf-first').boundingBox())!
  const result = (await first.getByTestId('xf-result').boundingBox())!
  const now = (await first.getByTestId('xf-now').boundingBox())!
  const why = (await first.getByTestId('xf-why').boundingBox())!
  expect(chance.x).toBeGreaterThanOrEqual(stock.x + stock.width - 1)
  expect(Math.abs(chance.y - stock.y)).toBeLessThan(2)
  expect(start.y).toBeGreaterThanOrEqual(stock.y + stock.height - 1)
  expect(result.x).toBeGreaterThanOrEqual(start.x + start.width - 1)
  expect(Math.abs(result.y - start.y)).toBeLessThan(2)
  expect(now.y).toBeGreaterThanOrEqual(start.y + start.height - 1)
  expect(why.y).toBeGreaterThanOrEqual(now.y + now.height - 1)
  await expect(first.locator('[data-testid="xf-chance"] .ch-k')).toHaveText('Chance')
  await expect(first.locator('[data-testid="xf-first"] .ch-k')).toBeVisible()
  await expect(first.locator('[data-testid="xf-first"] .ch-k')).toHaveText('8 PM price')
  await expect(first.locator('[data-testid="xf-result"] .ch-k')).toHaveText('From 8 PM')
  await expect(first.locator('td.ch-now .ch-k')).toBeVisible()
  // the settled stock in the opened fold: its 8 PM price and its result, each under its label (the overnight high 0.9
  // and 0.5421 x 0.877, over the 0.399 close)
  const settled = folds(page).first().getByTestId('xf-row').first()
  await expect(settled.getByTestId('xf-first')).toHaveText('8 PM priceUS$0.3990close · no after-hours trade')
  await expect(settled.getByTestId('xf-result')).toHaveText('From 8 PMhigh +125.6% · 8:35 PM9:25 +19.2%')
  const settledStart = (await settled.getByTestId('xf-first').boundingBox())!
  const settledResult = (await settled.getByTestId('xf-result').boundingBox())!
  expect(Math.abs(settledResult.y - settledStart.y)).toBeLessThan(2)
  await expect(card(page).getByTestId('xf-record').locator('.ch-k').first()).toBeVisible()
})
