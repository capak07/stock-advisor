import { expect, test, type Page } from '@playwright/test'
import { EIGHT_PM_LINE, FLAGS_EMPTY_LINE, FLAG_WIDE_RANGE_LINE, PRE_OPEN_LINE, PULLED_BACK_LINE } from '../lib/afterhours-flags'
import { AH_PAGE_LINE } from '../lib/afterhours-forecast'
import { E2E_NOW_COOKIE } from '../lib/clock'
import { addDays } from '../lib/dates'
import { nyAt, resetData, seedFlag, seedFlagNight, sql } from './db'

const card = (page: Page) => page.getByTestId('fl-card')
const rows = (page: Page) => card(page).getByTestId('fl-row')
/** The newest night's rows (the earlier nights' folds hold rows too). */
const newestRows = (page: Page) => card(page).locator('table.fl-table').first().getByTestId('fl-row')
const folds = (page: Page) => card(page).getByTestId('fl-earlier')
/** A record row's values as shown (the phone labels are hidden at this width). */
const recordCells = (page: Page, id: string) => card(page).getByTestId('fl-record').getByTestId(id).getByRole('cell').allInnerTexts()
/** Pins the server's clock to `at` (honoured only under these tests: lib/clock.ts). */
const pinServerClock = (page: Page, at: Date) =>
  page.context().addCookies([{ name: E2E_NOW_COOKIE, value: at.toISOString(), url: 'http://127.0.0.1:3100' }])
/** Pins the server's clock and the browser's to the same moment: the card's re-read (components/extended/FlagsReread)
 * follows the browser's clock, the page's rendering and the price action the server's. */
async function pinClocks(page: Page, at: Date) {
  await pinServerClock(page, at)
  await page.clock.install({ time: at })
}
const STATUS_TIME = String.raw`\d{1,2}:\d{2} [AP]M New York time\.`
/** Counts the page's server-action calls from now on (with no forecast night seeded, only the flags'
 * `refreshFlagsNow`; the re-read's `router.refresh` is not one). */
function countAsks(page: Page): () => number {
  let asks = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.headers()['next-action'] !== undefined) asks += 1
  })
  return () => asks
}

/**
 * Mon 2026-11-23's night, live (the Yahoo stub, e2e/yahoo-stub.mjs, trades a symbol starting AH from 4:00 to 5:00 PM
 * that day, 100 rising to 112; any other symbol only that morning; NOPE fails): AH03 flagged at 4:51 PM (+10.9% at
 * the flag) with its dollars not read yet, ZH02 at 4:41 PM (+12.5%) thin (US$42,000 traded), AH01 at 4:36 PM (the
 * default, +10.5%) and NOPE at 4:31 PM (+40.0%). In the order flagged: NOPE, AH01, ZH02, AH03. `name` names AH01.
 */
async function seedLiveMonday(name = 'Ah One Corp') {
  await seedFlagNight({ flagged: 4 })
  await seedFlag({ symbol: 'AH03', name: 'Ah Three Corp', base: 96, listedAt: '2026-11-23T21:51:20Z', listedPrice: 106.5, listedMove: 0.1094, dollarsByFlag: null })
  await seedFlag({ symbol: 'ZH02', name: 'Zh Two Inc', base: 4, listedAt: '2026-11-23T21:41:20Z', listedPrice: 4.5, listedMove: 0.125, dollarsByFlag: 42_000 })
  await seedFlag({ name })
  await seedFlag({ symbol: 'NOPE', name: 'Nope Corp', base: 2, listedAt: '2026-11-23T21:31:20Z', listedPrice: 2.8, listedMove: 0.4 })
}

/** Neither the page nor any of its `tables` scrolls sideways, at each width from a desktop's to a phone's. */
async function expectNoSidewaysScroll(page: Page, tables: number) {
  for (const width of [1440, 1200, 1120, 1080, 1024, 800, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const sideways = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('.dt-scroll')].map((el) => el.scrollWidth - el.clientWidth),
    )
    expect(sideways, `at ${width}px`).toHaveLength(tables + 1)
    expect(sideways.filter((px) => px > 0), `at ${width}px`).toEqual([])
  }
}

test.beforeEach(resetData)

test('the flags card is first, above both forecasts, under the page\'s new line', async ({ page }) => {
  await page.goto('/extended')
  await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()
  const line = (await page.getByText(AH_PAGE_LINE).boundingBox())!
  const flags = (await card(page).boundingBox())!
  const afterhours = (await page.getByTestId('ah-card').boundingBox())!
  const premarket = (await page.getByTestId('xf-card').boundingBox())!
  expect(line.y + line.height).toBeLessThanOrEqual(flags.y)
  expect(flags.y + flags.height).toBeLessThanOrEqual(afterhours.y)
  expect(afterhours.y + afterhours.height).toBeLessThanOrEqual(premarket.y)
})

test('with nothing stored the card says when the list starts', async ({ page }) => {
  await page.goto('/extended')
  await expect(card(page).getByRole('heading', { name: 'After-hours flags', level: 2 })).toBeVisible()
  await expect(card(page).getByTestId('fl-empty')).toHaveText(FLAGS_EMPTY_LINE)
  await expect(rows(page)).toHaveCount(0)
  await expect(card(page).getByTestId('fl-record')).toHaveCount(0)
})

test('a live night lists the flags in the order flagged, under the test year\'s box, with a Price now from the flag price', async ({ page }) => {
  await pinClocks(page, nyAt('2026-11-23', '17:02'))
  await seedLiveMonday()
  const asks = countAsks(page)
  await page.goto('/extended')

  // in the order flagged, the newest last (4:31, 4:36, 4:41, 4:51 PM), whatever the move at the flag
  expect(await rows(page).locator('a.sym').allTextContents()).toEqual(['NOPE', 'AH01', 'ZH02', 'AH03'])
  expect(await rows(page).locator('[data-testid="fl-up"] .num').allTextContents()).toEqual(['+40.0%', '+10.5%', '+12.5%', '+10.9%'])
  // what the test year showed: its own box, above the list
  const study = card(page).getByTestId('fl-study')
  await expect(study.getByRole('heading', { name: 'What the test year showed', level: 3 })).toBeVisible()
  await expect(study).toContainText('By flag time: flagged 4:05 to 5 PM, 31% reached +20% above the flag price')
  expect((await study.boundingBox())!.y).toBeLessThan((await rows(page).first().boundingBox())!.y)
  await expect(card(page).getByTestId('fl-head')).toHaveText('Night of Monday, Nov 23 · last check 5:01 PM · 4 flags')
  expect(await rows(page).locator('[data-testid="fl-at"] .num').allTextContents()).toEqual(['4:31 PM', '4:36 PM', '4:41 PM', '4:51 PM'])
  expect(await rows(page).locator('[data-testid="fl-traded"] .num').allTextContents()).toEqual(['US$310K', 'US$310K', 'thin · US$42K', 'checking'])
  // the thin row alone is dimmed, never hidden
  await expect(card(page).locator('tr.fl-thin')).toHaveCount(1)
  await expect(rows(page).nth(2)).toHaveClass('fl-thin')

  const ah01 = rows(page).nth(1)
  await expect(ah01.getByTestId('fl-flag')).toHaveText(/US\$105\.00$/)
  await expect(ah01.getByTestId('fl-flag')).not.toContainText('vs close')
  // the latest after-hours trade (US$112) against the flag price (US$105)
  await expect(ah01.getByTestId('fl-now')).toContainText('US$112.00')
  await expect(ah01.getByTestId('fl-now')).toContainText('+6.7%')
  // ZH02 traded only that morning, before its flag; NOPE has no quote
  await expect(rows(page).nth(2).getByTestId('fl-now')).toHaveText(/No trade since the flag$/)
  await expect(rows(page).nth(0).getByTestId('fl-now')).toHaveText(/No live price$/)
  const status = card(page).getByTestId('fl-now-status')
  await expect(status).toHaveText(new RegExp(`^Live prices for 3 of 4, pre- and after-hours included\\. ${STATUS_TIME} Updates every minute\\.$`))
  await expect(card(page).getByRole('button', { name: 'Refresh live prices' })).toBeEnabled()
  expect(asks()).toBe(1)
  await page.clock.runFor(61_000)
  await expect.poll(asks).toBe(2)
})

test('a new flag appears without a reload, at the bottom', async ({ page }) => {
  await pinClocks(page, nyAt('2026-11-23', '17:02'))
  await seedFlagNight()
  await seedFlag()
  await page.goto('/extended')
  await expect(rows(page)).toHaveCount(1)
  await expect(card(page).getByTestId('fl-head')).toHaveText('Night of Monday, Nov 23 · last check 5:01 PM · 1 flag')

  // flagged later than AH01: it lands at the bottom
  await seedFlag({ symbol: 'AH02', name: 'Ah Two Corp', listedAt: '2026-11-23T22:01:20Z', listedPrice: 104, listedMove: 0.0947 })
  await page.clock.runFor(61_000)
  await expect(rows(page)).toHaveCount(2)
  expect(await rows(page).locator('a.sym').allTextContents()).toEqual(['AH01', 'AH02'])
  expect(await rows(page).locator('[data-testid="fl-up"] .num').allTextContents()).toEqual(['+10.5%', '+9.5%'])
  await expect(card(page).getByTestId('fl-head')).toHaveText('Night of Monday, Nov 23 · last check 5:01 PM · 2 flags')
})

test('the next night takes the card over at its first build, without a reload', async ({ page }) => {
  await pinClocks(page, nyAt('2026-11-23', '16:07'))
  // Friday's night, settled at Monday's 9:51 AM
  const fri = { night: '2026-11-20' }
  await seedFlagNight({ ...fri, resultDay: '2026-11-23', closeAt: '2026-11-20T21:00:00Z', firstCutoff: '2026-11-20T21:06:20Z', lastCutoff: '2026-11-21T11:56:20Z', settledAt: '2026-11-23T14:51:00Z' })
  await seedFlag({ ...fri, symbol: 'ZH01', name: 'Zh One Inc', listedAt: '2026-11-20T21:36:20Z', status: 'settled', highChange: 0.12, endChange: -0.05 })
  await page.goto('/extended')
  await expect(card(page).getByTestId('fl-head')).toHaveText('Night of Friday, Nov 20 · last check 6:56 AM · 1 flag')
  await expect(folds(page)).toHaveCount(0)

  // Monday's first build, at 4:06 PM
  await seedFlagNight({ builds: 1, lastCutoff: '2026-11-23T21:06:20Z' })
  await seedFlag({ listedAt: '2026-11-23T21:06:20Z' })
  await page.clock.runFor(61_000)
  await expect(card(page).getByTestId('fl-head')).toHaveText('Night of Monday, Nov 23 · last check 4:06 PM · 1 flag')
  expect(await newestRows(page).locator('a.sym').allTextContents()).toEqual(['AH01'])
  await expect(folds(page).first().locator('summary')).toContainText('Friday, Nov 20')
})

test('from 8 PM the cells show overnight trades, about 15 minutes late', async ({ page }) => {
  await pinClocks(page, nyAt('2026-11-23', '20:30'))
  await seedLiveMonday()
  const asks = countAsks(page)
  await page.goto('/extended')

  const status = card(page).getByTestId('fl-now-status')
  await expect(status).toHaveText(
    new RegExp(`^Live prices for 3 of 4: 2 from overnight trading, about 15 minutes late; 1 not traded since 8:00 PM\\. ${STATUS_TIME} Updates every minute\\.$`),
  )
  // AH01's overnight trade (US$120 at 8:10 PM) against the flag price (US$105), its time in the tooltip
  const ah01 = rows(page).nth(1).getByTestId('fl-now')
  await expect(ah01).toContainText('US$120.00')
  await expect(ah01).toContainText('+14.3%')
  await expect(ah01.locator('span.num')).toHaveAttribute('title', 'An overnight trade at 8:10 PM, about 15 minutes late')
  await expect(rows(page).nth(3).getByTestId('fl-now')).toContainText('US$99.00')
  // ZH02's overnight trade is a week old: it keeps its last trade, from before its flag; NOPE has none
  await expect(rows(page).nth(2).getByTestId('fl-now')).toHaveText(/No trade since the flag$/)
  await expect(rows(page).nth(0).getByTestId('fl-now')).toHaveText(/No live price$/)
  expect(asks()).toBe(1)
  await page.clock.runFor(61_000)
  await expect.poll(asks).toBe(2)
})

test('over a weekend the cells wait for Sunday 8 PM, and nothing is asked every minute', async ({ page }) => {
  await pinClocks(page, nyAt('2026-11-21', '12:00'))
  const fri = { night: '2026-11-20' }
  await seedFlagNight({ ...fri, resultDay: '2026-11-23', closeAt: '2026-11-20T21:00:00Z', firstCutoff: '2026-11-20T21:06:20Z', lastCutoff: '2026-11-21T01:01:20Z' })
  await seedFlag({ ...fri, listedAt: '2026-11-20T21:36:20Z' })
  const asks = countAsks(page)
  await page.goto('/extended')

  await expect(card(page).getByTestId('fl-now-status')).toHaveText('No live prices until 8:00 PM New York time on Sunday, Nov 22.')
  await expect(card(page).getByTestId('fl-now')).toHaveText(/From Sun 8:00 PM$/)
  await expect.poll(asks).toBe(1)
  await page.clock.runFor(120_000)
  await page.waitForTimeout(500) // a request the clock run started lands before the count is read
  expect(asks()).toBe(1)
})

test('a settled night shows each result from the flag price, and the record', async ({ page }) => {
  // Monday's night, first checked at 4:06 PM and settled: it counts toward the check
  await seedFlagNight({ flagged: 3, settledAt: '2026-11-24T14:51:00Z' })
  await seedFlag({ status: 'settled', highChange: 0.312, endChange: -0.08 })
  await seedFlag({ symbol: 'AH02', name: 'Ah Two Corp', listedAt: '2026-11-23T21:31:20Z', status: 'void' })
  await seedFlag({ symbol: 'AH03', name: 'Ah Three Corp', listedAt: '2026-11-23T21:26:20Z', status: 'no_price' })
  // Friday's night, first checked at 6:00 PM: shown and in the record, never in the check
  const fri = { night: '2026-11-20' }
  await seedFlagNight({ ...fri, resultDay: '2026-11-23', closeAt: '2026-11-20T21:00:00Z', firstCutoff: '2026-11-20T23:00:20Z', lastCutoff: '2026-11-21T11:56:20Z', settledAt: '2026-11-23T14:51:00Z' })
  await seedFlag({ ...fri, symbol: 'ZH05', name: 'Zh Five Inc', listedAt: '2026-11-20T23:00:20Z', dollarsByFlag: 42_000, status: 'settled', highChange: 0.05, endChange: -0.1 })
  await page.goto('/extended')

  await expect(card(page).getByTestId('fl-head')).toHaveText('Night of Monday, Nov 23 · last check 5:01 PM · 3 flags')
  const results = newestRows(page).getByTestId('fl-result')
  await expect(results).toHaveCount(3)
  // in the order flagged: AH03 (4:26 PM), AH02 (4:31 PM), AH01 (4:36 PM)
  await expect(results.nth(0)).toHaveText(/No price$/)
  await expect(results.nth(1)).toHaveText(/split, not counted$/)
  await expect(results.nth(2).locator('.xf-start-sub')).toHaveText('High +31.2% at 9:25 AM · 9:25 −8.0%')
  await expect(results.nth(2).locator('div.sub')).toHaveText(['from US$105.00 at 4:36 PM', '9:25 AM +1.7% from the close'])
  await expect(card(page).getByTestId('fl-now')).toHaveCount(0)
  await expect(card(page).getByTestId('fl-now-status')).toHaveCount(0)
  await expect(card(page).getByRole('button', { name: 'Refresh live prices' })).toHaveCount(0)

  // the record: AH01 (not thin, +31.2%, 9:25 −8.0%) and ZH05 (thin, +5.0%, 9:25 −10.0%); the void and no-price rows
  // are not counted
  await expect.poll(() => recordCells(page, 'fl-record-all')).toEqual(['2', '1 of 2', '0 of 2', '+18.1%', '−9.0%'])
  expect(await recordCells(page, 'fl-record-notthin')).toEqual(['1', '1 of 1', '0 of 1', '+31.2%', '−8.0%'])
  expect(await recordCells(page, 'fl-record-thin')).toEqual(['1', '0 of 1', '0 of 1', '+5.0%', '−10.0%'])
  await expect(card(page).getByTestId('fl-record-label')).toHaveText('since Nov 20 · 2 nights')
  // no settled flag has a pullback or range reading yet
  await expect(card(page).getByTestId('fl-pulled-back-record')).toHaveText('Pulled back: none settled yet')
  await expect(card(page).getByTestId('fl-wide-range-record')).toHaveText('Wide range: none settled yet')
  await expect(card(page).getByTestId('fl-eight-pm-record')).toHaveText('8 PM: none settled yet')
  await expect(card(page).getByTestId('fl-pre-open-record')).toHaveText('Pre-market +30%: no day result stored yet.')
  // Friday's night was first checked after 4:35 PM: Monday's alone counts
  await expect(card(page).getByTestId('fl-check')).toHaveText('Check after 20 nights: 1 of 20 so far')

  await expect(folds(page)).toHaveCount(1)
  await expect(folds(page).first().locator('summary')).toContainText('Friday, Nov 20')
  await expect(folds(page).first().locator('summary')).toContainText('1 flag · 0 reached +20%')
  await folds(page).first().locator('summary').click()
  expect(await folds(page).first().locator('a.sym').allTextContents()).toEqual(['ZH05'])
  await expect(folds(page).first().getByTestId('fl-now')).toHaveCount(0)
})

test('Pulled back and Wide range mark their flags, thin ones too, and each has a record line', async ({ page }) => {
  // Monday's night, settled: ZP01 (thin) pulled back to 0.85 of its high with a 40% range, reached +25%; ZP02 at 0.95
  // and 20%, reached +10%; ZP03 with no reading, reached +50%; a split and a no-price flag with readings over both
  // lines, never counted
  await seedFlagNight({ flagged: 5, settledAt: '2026-11-24T14:51:00Z' })
  await seedFlag({ symbol: 'ZP01', name: 'Zp One Inc', dollarsByFlag: 42_000, status: 'settled', highChange: 0.25, endChange: -0.05, pullback: 0.85, ahRange: 0.4 })
  await seedFlag({ symbol: 'ZP02', name: 'Zp Two Inc', status: 'settled', highChange: 0.1, endChange: -0.1, pullback: 0.95, ahRange: 0.2 })
  await seedFlag({ symbol: 'ZP03', name: 'Zp Three Inc', status: 'settled', highChange: 0.5, endChange: 0.1 })
  await seedFlag({ symbol: 'ZP04', name: 'Zp Four Inc', status: 'void', pullback: 0.8, ahRange: 0.5 })
  await seedFlag({ symbol: 'ZP05', name: 'Zp Five Inc', status: 'no_price', pullback: 0.8, ahRange: 0.5 })
  await page.goto('/extended')

  const flag = (symbol: string) => newestRows(page).filter({ has: page.locator('a.sym', { hasText: symbol }) })
  const zp01 = flag('ZP01')
  await expect(zp01).toHaveClass('fl-thin')
  await expect(zp01.getByTestId('fl-pulled-back')).toHaveText('Pulled back')
  await expect(zp01.getByTestId('fl-pulled-back')).toHaveAttribute('title', PULLED_BACK_LINE)
  await expect(zp01.getByTestId('fl-wide-range')).toHaveText('Wide range')
  await expect(zp01.getByTestId('fl-wide-range')).toHaveAttribute('title', FLAG_WIDE_RANGE_LINE)
  expect(await zp01.locator('[data-testid^="fl-"][title]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))).toEqual([
    'fl-pulled-back',
    'fl-wide-range',
  ])
  for (const symbol of ['ZP02', 'ZP03']) {
    await expect(flag(symbol).getByTestId('fl-pulled-back')).toHaveCount(0)
    await expect(flag(symbol).getByTestId('fl-wide-range')).toHaveCount(0)
  }

  const record = card(page).getByTestId('fl-record')
  await expect(record.getByTestId('fl-pulled-back-record')).toHaveText('Pulled back: 1 of 1 reached +20%; others: 0 of 1')
  await expect(record.getByTestId('fl-wide-range-record')).toHaveText('Wide range: 1 of 1 reached +20%; others: 0 of 1')
  await expect(record.getByTestId('fl-pulled-back-line')).toHaveText(PULLED_BACK_LINE)
  await expect(record.getByTestId('fl-wide-range-line')).toHaveText(FLAG_WIDE_RANGE_LINE)
})

test('8 PM marks its flags, with the 8:00 PM price under the name, and has a record line', async ({ page }) => {
  // Monday's night, settled, each flag closed at US$95: ZE01 US$190 at 8:00 PM (+100%) with 1.2 million shares, then
  // US$247 (+30%); ZE02 the same with a reverse split and no share count, then US$209 (+10%); ZE03 up as much with 40
  // million shares, then US$190; ZE04 flagged at 7:51 PM (met at 7:50 PM), too late for the rule
  const at8 = { status: 'settled' as const, highChange: 1.3, endChange: 0.5, price8pm: 190, rsplit60: false }
  await seedFlagNight({ flagged: 4, settledAt: '2026-11-24T14:51:00Z' })
  await seedFlag({ ...at8, symbol: 'ZE01', name: 'Ze One Inc', sharesOut: 1_200_000, high8pm: 247, ahRange: 0.4 })
  await seedFlag({ ...at8, symbol: 'ZE02', name: 'Ze Two Inc', rsplit60: true, high8pm: 209 })
  await seedFlag({ ...at8, symbol: 'ZE03', name: 'Ze Three Inc', sharesOut: 40_000_000, high8pm: 190 })
  await seedFlag({ ...at8, symbol: 'ZE04', name: 'Ze Four Inc', listedAt: '2026-11-24T00:51:20Z', sharesOut: 1_200_000, high8pm: 247 })
  await page.goto('/extended')

  const flag = (symbol: string) => newestRows(page).filter({ has: page.locator('a.sym', { hasText: symbol }) })
  await expect(flag('ZE01').getByTestId('fl-eight-pm')).toHaveText('8 PM')
  await expect(flag('ZE01').getByTestId('fl-eight-pm')).toHaveAttribute('title', EIGHT_PM_LINE)
  await expect(flag('ZE01').getByTestId('fl-eight-line')).toHaveText('8:00 PM: US$190.00, +100.0% over the close · high after it +30.0%')
  await expect(flag('ZE02').getByTestId('fl-eight-line')).toHaveText('8:00 PM: US$190.00, +100.0% over the close · high after it +10.0%')
  for (const symbol of ['ZE03', 'ZE04']) {
    await expect(flag(symbol)).toHaveCount(1)
    await expect(flag(symbol).getByTestId('fl-eight-pm')).toHaveCount(0)
    await expect(flag(symbol).getByTestId('fl-eight-line')).toHaveCount(0)
  }

  const record = card(page).getByTestId('fl-record')
  await expect(record.getByTestId('fl-eight-pm-record')).toHaveText('8 PM: 1 of 2 reached +20% above the 8:00 PM price; others up 40%: 0 of 1')
  await expect(record.getByTestId('fl-eight-pm-line')).toHaveText(EIGHT_PM_LINE)
})

test('Pre-market +30% marks its flags, with the day from the open under the result, and has a record line', async ({ page }) => {
  // Monday's night, settled, each flag closed at US$95: ZO01 US$133 at 9:25 AM (+40%), then from a US$130 open to US$169
  // (+30%) in the 10:10 AM bar and a US$117 close (−10%); ZO02 US$104.50 (+10%), its day not stored yet; ZO03 the same,
  // from US$100 to US$110 (+10%)
  const settled = { status: 'settled' as const, highChange: 0.4, endChange: 0.1 }
  const day = { dayHighAt: nyAt('2026-11-24', '10:15').toISOString() }
  await seedFlagNight({ flagged: 3, settledAt: '2026-11-24T14:51:00Z' })
  await seedFlag({ ...settled, ...day, symbol: 'ZO01', name: 'Zo One Inc', end925: 133, dayOpen: 130, dayHigh: 169, dayClose: 117 })
  await seedFlag({ ...settled, symbol: 'ZO02', name: 'Zo Two Inc', end925: 104.5 })
  await seedFlag({ ...settled, ...day, symbol: 'ZO03', name: 'Zo Three Inc', end925: 104.5, dayOpen: 100, dayHigh: 110, dayClose: 100 })
  await page.goto('/extended')

  const flag = (symbol: string) => newestRows(page).filter({ has: page.locator('a.sym', { hasText: symbol }) })
  await expect(flag('ZO01').getByTestId('fl-pre-open')).toHaveText('Pre-market +30%')
  await expect(flag('ZO01').getByTestId('fl-pre-open')).toHaveAttribute('title', PRE_OPEN_LINE)
  await expect(flag('ZO01').getByTestId('fl-pre-open-line')).toHaveText('9:25 AM +40.0% from the close')
  await expect(flag('ZO01').getByTestId('fl-day-line')).toHaveText('From the open: high +30.0% at 10:10 AM · close −10.0%')
  for (const symbol of ['ZO02', 'ZO03']) await expect(flag(symbol).getByTestId('fl-pre-open')).toHaveCount(0)
  await expect(flag('ZO02').getByTestId('fl-pre-open-line')).toHaveText('9:25 AM +10.0% from the close')
  await expect(flag('ZO02').getByTestId('fl-day-line')).toHaveCount(0)
  await expect(card(page).getByTestId('fl-pre-open-record')).toHaveText(
    'Pre-market +30%: 1 of 1 reached +20% above the open that day; the others, 0 of 1.',
  )
  await expect(card(page).getByTestId('fl-pre-open-about')).toHaveText(PRE_OPEN_LINE)
})

test('after 20 counted nights the check says passed or failed', async ({ page }) => {
  // 20 nights from Mon Nov 2 (New York is on standard time: 21:06 UTC is 4:06 PM), each first checked at 4:06 PM and
  // settled, each with one flag that is not thin (the first 5 reaching +20%) and one thin flag (the first reaching it);
  // every flag has a consolidated price, the first night's thin one 3% from its flag price
  for (let i = 0; i < 20; i += 1) {
    const night = `2026-11-${String(i + 2).padStart(2, '0')}`
    const resultDay = addDays(night, 1)
    await seedFlagNight({
      night,
      resultDay,
      closeAt: `${night}T21:00:00Z`,
      firstCutoff: `${night}T21:06:20Z`,
      lastCutoff: `${resultDay}T11:56:20Z`,
      flagged: 2,
      settledAt: `${resultDay}T14:51:00Z`,
    })
    await seedFlag({ night, listedAt: `${night}T21:36:20Z`, sipListedPrice: 105, status: 'settled', highChange: i < 5 ? 0.25 : 0.1, endChange: -0.05 })
    await seedFlag({
      night,
      symbol: 'ZH01',
      name: 'Zh One Inc',
      listedAt: `${night}T21:31:20Z`,
      listedPrice: 2,
      sipListedPrice: i === 0 ? 2.06 : 2,
      dollarsByFlag: 42_000,
      status: 'settled',
      highChange: i < 1 ? 0.3 : 0.05,
      endChange: -0.1,
    })
  }
  await page.goto('/extended')
  await expect(card(page).getByTestId('fl-check')).toHaveText(
    'Passed after 20 nights: 25.0% of the flags that were not thin reached +20% from the flag price (5 of 20; the bar was 20%), thin 5.0% (1 of 20). Flag price and consolidated price were more than 2% apart on 1 of 40. Past days, not a forecast.',
  )

  // two fewer: 15% of the not-thin flags is under the bar
  await sql`update afterhours_flags set high_change = 0.1 where symbol = 'AH01' and night in ('2026-11-02', '2026-11-03')`
  await page.reload()
  await expect(card(page).getByTestId('fl-check')).toHaveText(
    'Failed after 20 nights: 15.0% of the flags that were not thin reached +20% from the flag price (3 of 20; the bar was 20%), thin 5.0% (1 of 20). Flag price and consolidated price were more than 2% apart on 1 of 40. The list is under review. Past days, not a forecast.',
  )
})

test('when the flags cannot be read the page says so and still shows both forecasts', async ({ page }) => {
  await sql`revoke select on afterhours_flag_nights from authenticated`
  try {
    await page.goto('/extended')
    await expect(page.getByTestId('fl-error')).toHaveText(/^The after-hours flags could not load: permission denied/)
    await expect(card(page)).toHaveCount(0)
    await expect(page.getByTestId('ah-card')).toBeVisible()
    await expect(page.getByTestId('xf-card')).toBeVisible()
    await expect(page.getByText(AH_PAGE_LINE)).toBeVisible()
  } finally {
    await sql`grant select on afterhours_flag_nights to authenticated`
  }
})

test('nothing scrolls sideways at any width, and on a phone each flag is a block', async ({ page }) => {
  // live (Price now shown): Monday's night at 5:02 PM, as in the Price now test, with a long name and a thin row
  await pinServerClock(page, nyAt('2026-11-23', '17:02'))
  await seedLiveMonday('A Rather Long Company Name Holdings Inc')
  // Friday's night, settled, with the longest result: a high under the flag price and the 9:25 AM price
  const fri = { night: '2026-11-20' }
  await seedFlagNight({ ...fri, resultDay: '2026-11-23', closeAt: '2026-11-20T21:00:00Z', firstCutoff: '2026-11-20T21:06:20Z', lastCutoff: '2026-11-21T11:56:20Z', settledAt: '2026-11-23T14:51:00Z' })
  await seedFlag({ ...fri, symbol: 'ZH05', name: 'A Rather Long Company Name Holdings Inc', listedAt: '2026-11-20T21:36:20Z', base: 0.399, listedPrice: 0.5421, listedMove: 0.3586, dollarsByFlag: 42_000, status: 'settled', highChange: -0.0123, endChange: -0.1234 })
  // every flag carries the three pills beside its symbol and the longest 8:00 PM line under its name, the widest stock
  // cell
  await sql`update afterhours_flags set pullback = 0.85, ah_range = 0.4, price_8pm = base * 2.182, shares_out = 1200000, rsplit_60 = false, high_8pm = base * 2.865`
  // the settled one is marked before the open too, with the longest day line
  await sql`update afterhours_flags set end_925 = base * 2.341, day_open = 1, day_high = 2.412, day_high_at = '2026-11-23T17:15:00Z', day_close = 0.877 where status = 'settled'`
  await page.goto('/extended')
  await expect(newestRows(page).getByTestId('fl-wide-range')).toHaveCount(4)
  await expect(newestRows(page).getByTestId('fl-eight-pm')).toHaveCount(4)
  await folds(page).first().locator('summary').click()
  await expect(folds(page).first().getByTestId('fl-row').first()).toBeVisible()
  await expect(newestRows(page).nth(1).getByTestId('fl-now')).toContainText('US$112.00')

  await expectNoSidewaysScroll(page, 2)

  // on a phone each flag is a block: the stock beside how far it was up at the flag, when flagged beside the flag
  // price under them, then the dollars traded beside Price now, and the result last; the values are labelled
  await page.setViewportSize({ width: 390, height: 844 })
  const first = newestRows(page).nth(1)
  const stock = (await first.locator('td.ch-stock').boundingBox())!
  const up = (await first.getByTestId('fl-up').boundingBox())!
  const flag = (await first.getByTestId('fl-flag').boundingBox())!
  const at = (await first.getByTestId('fl-at').boundingBox())!
  const traded = (await first.getByTestId('fl-traded').boundingBox())!
  const now = (await first.getByTestId('fl-now').boundingBox())!
  const result = (await first.getByTestId('fl-result').boundingBox())!
  expect(up.x).toBeGreaterThanOrEqual(stock.x + stock.width - 1)
  expect(Math.abs(up.y - stock.y)).toBeLessThan(2)
  expect(at.y).toBeGreaterThanOrEqual(stock.y + stock.height - 1)
  expect(flag.x).toBeGreaterThanOrEqual(at.x + at.width - 1)
  expect(Math.abs(flag.y - at.y)).toBeLessThan(2)
  expect(traded.y).toBeGreaterThanOrEqual(at.y + at.height - 1)
  expect(now.x).toBeGreaterThanOrEqual(traded.x + traded.width - 1)
  expect(Math.abs(now.y - traded.y)).toBeLessThan(2)
  expect(result.y).toBeGreaterThanOrEqual(Math.max(traded.y + traded.height, now.y + now.height) - 1)
  await expect(first.locator('[data-testid="fl-up"] .ch-k')).toHaveText('Up at flag')
  await expect(first.locator('[data-testid="fl-up"] .ch-k')).toBeVisible()
  await expect(first.locator('[data-testid="fl-flag"] .ch-k')).toHaveText('Flag price')
  await expect(first.locator('[data-testid="fl-flag"] .ch-k')).toBeVisible()
  await expect(first.locator('[data-testid="fl-at"] .ch-k')).toHaveText('Flagged')
  await expect(first.locator('[data-testid="fl-traded"] .ch-k')).toHaveText('Traded by flag')
  await expect(first.locator('[data-testid="fl-now"] .ch-k')).toHaveText('Price now')
  await expect(first.locator('[data-testid="fl-result"] .ch-k')).toHaveText('Result (after 9:30 AM)')
  await expect(first.locator('[data-testid="fl-result"] .ch-k')).toBeVisible()
  // the settled flag in the opened fold: its result under its label, the high (under the flag price) with its sign
  const settled = folds(page).first().getByTestId('fl-row').first()
  await expect(settled.getByTestId('fl-result').locator('.num.xf-start-sub')).toHaveText('High −1.2% at 9:25 AM · 9:25 −12.3%')
  await expect(settled.getByTestId('fl-day-line')).toHaveText('From the open: high +141.2% at 12:10 PM · close −12.3%')
  await expect(settled.getByTestId('fl-result').locator('.ch-k')).toBeVisible()
  await expect(card(page).getByTestId('fl-record').locator('.ch-k').first()).toBeVisible()
})

test('before the open a live flag says how far it is from the close, and nothing scrolls sideways', async ({ page }) => {
  // Monday's night at 9:10 AM on Tuesday, its result day: AH01, closed at US$48 and flagged at US$105, last traded at
  // US$112 (+133.3% from the close); AH03, closed at US$96, at US$112 too (+16.7%), under the pill's line
  await pinServerClock(page, nyAt('2026-11-24', '09:10'))
  await seedFlagNight({ flagged: 2 })
  await seedFlag({ name: 'A Rather Long Company Name Holdings Inc', base: 48, listedMove: 105 / 48 - 1 })
  await seedFlag({ symbol: 'AH03', name: 'Ah Three Corp', base: 96, listedAt: '2026-11-23T21:51:20Z', listedPrice: 106.5, listedMove: 106.5 / 96 - 1 })
  await sql`update afterhours_flags set pullback = 0.85, ah_range = 0.4, price_8pm = base * 2.182, shares_out = 1200000, rsplit_60 = false`
  await page.goto('/extended')

  const [ah01, ah03] = [newestRows(page).nth(0), newestRows(page).nth(1)]
  await expect(ah01.getByTestId('fl-now-close')).toHaveText('+133.3% from the close')
  await expect(ah01.getByTestId('fl-pre-open')).toHaveText('Pre-market +30%')
  await expect(ah03.getByTestId('fl-now-close')).toHaveText('+16.7% from the close')
  await expect(ah03.getByTestId('fl-pre-open')).toHaveCount(0)
  await expectNoSidewaysScroll(page, 1)
  await expect(ah01.getByTestId('fl-now-close')).toBeVisible() // on the phone's width, the last one
})
