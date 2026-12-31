import { expect, test, type Page } from '@playwright/test'
import {
  CHANCE_LINE,
  CHANCE_STUDY,
  EMPTY_LINE,
  FALLBACK_LINE,
  LIKELY_HIGH_925_NOTE,
  LIKELY_HIGH_NOTE,
  MODEL_ORDER_LINE,
  MODEL_PAGE_LINE,
  MODEL_TOP_LINE,
  ORDERED_LINE,
  REPLAYED_LINE,
  HEAVY_VOLUME_LINE,
  PREMARKET_ORDER_LINE,
  SHORT_SURGE_LINE,
  STUDY_LINE,
  WIDE_RANGE_LINE,
  type ChanceStatus,
} from '../lib/chance'
import { E2E_NOW_COOKIE } from '../lib/clock'
import { longDay } from '../lib/dates'
import type { PremarketStatus } from '../lib/premarket'
import { daysAgo, lastWeekday, nyAt, resetData, seedPlus5Model, seedPlus5OrderModel, seedPlus5Pick, seedRun, sql, today } from './db'

const lists = (page: Page) => page.getByTestId('chance-list')
const folds = (page: Page) => page.getByTestId('chance-earlier')
/** A record row's cell (0 is its label); its text starts with the label the phone layout shows. */
const cell = (page: Page, testId: string, n: number) => page.getByTestId(testId).locator('td').nth(n)

/**
 * A morning of 30 made-up picks (ZQ1-ZQ30 by rank). Ranked by the pre-market move: rank r is the model's
 * `modelOf(r)`th (by default the (31 - r)th), all priced at 8:25 AM (+12.3% on ZQ1, a point less each rank) but
 * ZQ2 (no trades). A fallback morning: rank = model rank, all but the first 3 failed. `status` gives each rank's
 * settled outcome; `moveOf` each priced rank's move (a fraction); `shortDevOf` each rank's short-sale share above its
 * 20-session average (a fraction; none by default); `pmOf` each rank's pre-market volume ratio and range (none by
 * default); `orderOf` each rank's place in the 9:25 order, at US$1.80 (+32.4%) at 9:25 AM, the first with a score of
 * 29.5 and half a point less each place down, each with a likely high of +17.1% and +70.3% as the level 1 in 10 go past
 * (no order by default).
 */
async function seedMorning(
  day: string,
  {
    fallback = false,
    status,
    modelOf = (rank) => 31 - rank,
    moveOf = (rank) => 0.133 - rank / 100,
    shortDevOf = () => null,
    pmOf = () => ({ volRatio: null, pmRange: null }),
    orderOf = () => null,
    orderReplayed = false,
  }: {
    fallback?: boolean
    status?: (rank: number) => ChanceStatus
    modelOf?: (rank: number) => number
    moveOf?: (rank: number) => number
    shortDevOf?: (rank: number) => number | null
    pmOf?: (rank: number) => { volRatio: number | null; pmRange: number | null }
    orderOf?: (rank: number) => number | null
    orderReplayed?: boolean
  } = {},
) {
  for (let rank = 1; rank <= 30; rank++) {
    const premarketStatus: PremarketStatus = fallback ? (rank <= 3 ? 'priced' : 'failed') : rank === 2 ? 'no_trades' : 'priced'
    const priced = premarketStatus === 'priced'
    const shortDev = shortDevOf(rank)
    const { volRatio, pmRange } = pmOf(rank)
    const orderRank = orderOf(rank)
    await seedPlus5Pick({
      day,
      rank,
      modelRank: fallback ? rank : modelOf(rank),
      symbol: `ZQ${rank}`,
      name: null,
      chance: 0.9 - rank / 100,
      status: status?.(rank) ?? 'open',
      premarketStatus,
      premarketPrice: priced ? 1.5 : null,
      premarketMove: priced ? moveOf(rank) : null,
      premarketAt: priced ? nyAt(day, '08:25').toISOString() : null,
      shortRatio: shortDev === null ? null : 0.4 + shortDev,
      shortDev,
      pmDollars: volRatio === null ? null : 250000,
      volRatio,
      pmRange,
      orderRank,
      orderPrice: orderRank === null ? null : 1.8,
      orderMove: orderRank === null ? null : 0.324,
      orderAt: orderRank === null ? null : nyAt(day, '09:25').toISOString(),
      orderReplayed,
      orderScore: orderRank === null ? null : 30 - orderRank / 2,
      orderHighMidPct: orderRank === null ? null : 17.1,
      orderHighTenthPct: orderRank === null ? null : 70.3,
    })
  }
}

test.beforeEach(resetData)

test('the menu opens +5% Chance after Runners and the page shows the list and its record', async ({ page }) => {
  await seedPlus5Model()
  await seedPlus5Pick({ day: today(), rank: 1, symbol: 'AKAN', chance: 0.71 })
  await seedPlus5Pick({ day: daysAgo(1), rank: 1, symbol: 'JAGX', name: 'Jaguar Health', status: 'hit', resultPct: 5 })

  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Main' })
  const names = await sidebar.getByRole('link').allTextContents()
  expect(names[names.indexOf('Runners') + 1]).toBe('+5% Chance')
  await sidebar.getByRole('link', { name: '+5% Chance' }).click()
  await expect(page).toHaveURL(/\/chance$/)
  await expect(page.getByRole('heading', { name: '+5% Chance', level: 1 })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: '+5% Chance' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText(CHANCE_LINE)).toBeVisible()
  await expect(page.getByTestId('chance-notice')).toHaveCount(0) // the newest list is today's

  // the newest list first, then the record, then the earlier morning, folded
  await expect(lists(page)).toHaveCount(1)
  const newest = lists(page)
  await expect(newest).toContainText('AKAN')
  await expect(newest).toContainText('71%')
  await expect(newest).toContainText('+9.2%')
  await expect(newest).toContainText('Not settled yet')
  await expect(newest).toContainText(LIKELY_HIGH_NOTE)
  await expect(page.getByText(LIKELY_HIGH_NOTE)).toHaveCount(1) // once, under the newest list only
  // what past mornings showed for the first stock: its own box above the newest list (owner 2026-12-28)
  const study = newest.getByTestId('chance-study')
  await expect(page.getByTestId('chance-study')).toHaveCount(1)
  await expect(study.getByRole('heading', { name: 'What past mornings showed', level: 3 })).toBeVisible()
  await expect(study).toContainText(CHANCE_STUDY.listed.label)
  await expect(study.getByRole('listitem')).toHaveText([...CHANCE_STUDY.listed.lines])
  expect((await study.boundingBox())!.y).toBeLessThan((await newest.getByTestId('chance-pick').first().boundingBox())!.y)
  const earlier = folds(page)
  await expect(earlier).toHaveCount(1)
  await expect(earlier.locator('summary')).toContainText('Top 3: 1 of 1 reached +5%')
  await expect(earlier.getByTestId('chance-pick')).toBeHidden() // closed
  await earlier.locator('summary').click()
  await expect(earlier.getByTestId('chance-pick')).toBeVisible()
  await expect(earlier).toContainText('JAGX')
  await expect(earlier).toContainText('Reached +5%')
  await expect(earlier).toContainText('+US$5.00')
  await expect(earlier).toContainText('Reached it')

  const record = page.getByRole('region', { name: 'Record' })
  await expect(cell(page, 'chance-record-1', 0)).toHaveText('Top stock') // the first row: each morning's #1
  await expect(cell(page, 'chance-record-1', 1)).toContainText('1 of 1')
  await expect(cell(page, 'chance-record-3', 0)).toHaveText('Top 3')
  await expect(cell(page, 'chance-record-3', 1)).toContainText('1 of 1') // reached +5%
  await expect(cell(page, 'chance-record-3', 2)).toContainText('1 of 1') // reached the likely high
  await expect(record.getByTestId('chance-test-line')).toHaveText(
    "The model's order, in testing since 2021 on stocks still listed today: the top 3 reached +5% on 62% of picks; average after costs −0.4% a pick",
  )
  await expect(record.getByTestId('chance-study-line')).toHaveText(STUDY_LINE)
  await expect(record.getByTestId('chance-model-line')).toHaveText(/^Model trained .+, on data to .+\.$/)
  // display only: nothing here places an order
  await expect(page.getByRole('button', { name: /buy|order|place/i })).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(/\bbuy\b|will rise|recommend/i)
})

test("when the newest list is not today's the page says why", async ({ page }) => {
  await seedPlus5Model()
  await seedPlus5Pick({ day: daysAgo(1), rank: 1, symbol: 'JAGX' })
  await page.goto('/chance')
  await expect(page.getByTestId('chance-notice')).toHaveText(/^This morning's list isn't stored yet\. The newest list is from \w+day, /)

  const summary = { plus5_error: 'RuntimeError: boom' }
  await seedRun({ kind: 'pre_open', status: 'success', published: true, finished: new Date().toISOString(), summary })
  await page.reload()
  await expect(page.getByTestId('chance-notice')).toHaveText("This morning's +5% check failed: RuntimeError: boom")
  await expect(lists(page).first()).toContainText('JAGX') // the last list still shows
})

test('with no model and no lists the page shows the empty state', async ({ page }) => {
  await page.goto('/chance')
  await expect(page.getByRole('heading', { name: '+5% Chance', level: 1 })).toBeVisible()
  await expect(page.getByText(EMPTY_LINE)).toBeVisible()
  await expect(page.getByText(CHANCE_LINE)).toHaveCount(0)
  await expect(lists(page)).toHaveCount(0)
  await expect(folds(page)).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Record' })).toHaveCount(0)
})

test('a morning ranked by the pre-market move shows its top 10 in rank order with its move and model rank', async ({ page }) => {
  await seedPlus5Model()
  await seedMorning(today())
  await page.goto('/chance')
  const newest = lists(page)
  const rows = newest.getByTestId('chance-pick')
  await expect(rows).toHaveCount(10)
  expect(await rows.locator('a.sym').allTextContents()).toEqual(Array.from({ length: 10 }, (_, i) => `ZQ${i + 1}`))
  await expect(rows.nth(0).getByTestId('chance-premarket')).toContainText('+12.3%')
  await expect(rows.nth(0).getByTestId('chance-premarket')).toContainText('US$1.50 · 8:25 AM')
  await expect(rows.nth(0).getByTestId('chance-model-rank')).toHaveText('Model #30 of 30')
  await expect(rows.nth(1).getByTestId('chance-premarket')).toContainText('No trades')
  await expect(rows.nth(1).getByTestId('chance-model-rank')).toHaveText('Model #29 of 30')
  await expect(rows.nth(9).getByTestId('chance-model-rank')).toHaveText('Model #21 of 30')
  // the first stock's likely high counts its pre-market move (the model's +9.2%, 12.3% up before the open)
  await expect(rows.nth(0).locator('td.ch-high')).toContainText('+10.8%')
  await expect(rows.nth(2).locator('td.ch-high')).toContainText('+9.2%')
  await expect(newest.getByTestId('chance-order-line')).toHaveText(PREMARKET_ORDER_LINE)
  await expect(newest.locator('tr.ch-cut')).toHaveText(['Top 3', 'Top 5'])
})

test('one list a morning, stacked into blocks on a phone, with nothing scrolling sideways', async ({ page }) => {
  await seedPlus5Model()
  // the model's #2 is ZQ25, listed #25: only the top 10 as listed shows, and no list of the model's beside it
  await seedMorning(today(), { modelOf: (rank) => (rank === 25 ? 2 : rank === 29 ? 6 : 31 - rank) })
  await seedMorning(daysAgo(1), { status: (rank) => (rank <= 3 ? 'hit' : 'miss') })
  await page.goto('/chance')
  await expect(page.getByTestId('chance-notice')).toHaveCount(0) // the newest list is today's

  const newest = lists(page)
  await expect(lists(page)).toHaveCount(1)
  await expect(page.getByTestId('chance-model-list')).toHaveCount(0)
  await expect(page.getByText('Listed #')).toHaveCount(0)
  await expect(newest.getByTestId('chance-pick')).toHaveCount(10)
  await expect(newest).not.toContainText('ZQ25')
  await expect(page.getByText(LIKELY_HIGH_NOTE)).toHaveCount(1)

  // the earlier morning is folded to its top 3, and opens to its list
  const fold = folds(page)
  await expect(fold.locator('summary')).toContainText('Top 3: 3 of 3 reached +5%')
  await fold.locator('summary').click()
  await expect(fold.getByTestId('chance-pick')).toHaveCount(10)
  await expect(fold.getByTestId('chance-pick').first()).toBeVisible()

  // nothing scrolls sideways, not the page and not a table inside its card (today's and the opened, settled fold's),
  // at the widths where the layout is tightest: just above the phone layout and where the sidebar appears
  const overflows = () =>
    page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('.dt-scroll')].map((el) => el.scrollWidth - el.clientWidth),
    )
  for (const width of [1440, 1080, 1024, 800, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const sideways = await overflows()
    expect(sideways, `at ${width}px`).toHaveLength(3)
    expect(sideways.filter((px) => px > 0), `at ${width}px`).toEqual([])
  }

  // on a phone each pick is a block: the stock beside its pre-market move, the chance under them, each value labelled
  await page.setViewportSize({ width: 390, height: 844 })
  const first = newest.getByTestId('chance-pick').first()
  const stock = (await first.locator('td.ch-stock').boundingBox())!
  const pre = (await first.locator('td.ch-pre').boundingBox())!
  const chance = (await first.locator('td.ch-chance').boundingBox())!
  expect(pre.x).toBeGreaterThanOrEqual(stock.x + stock.width - 1)
  expect(Math.abs(pre.y - stock.y)).toBeLessThan(2)
  expect(chance.y).toBeGreaterThanOrEqual(stock.y + stock.height - 1)
  await expect(first.locator('td.ch-chance .ch-k')).toBeVisible()
})

test('the newest list prices each stock live with its change since the open, and each settled pick shows how high it went', async ({ page }) => {
  // the Yahoo stub (e2e/yahoo-stub.mjs) prices every stock at US$1.45 with an open of US$1.40, timed on the latest
  // weekday before today: the newest list is that day's, so its quotes are from the list's day
  await seedPlus5Model()
  await seedMorning(lastWeekday())
  await seedMorning(daysAgo(10), { status: (rank) => (rank === 1 ? 'hit' : 'miss') })
  await page.goto('/chance')
  const newest = lists(page)
  await expect(newest.getByRole('columnheader', { name: 'Price now' })).toBeVisible()
  const now = newest.getByTestId('chance-now')
  await expect(now).toHaveCount(10)
  await expect(now.first()).toContainText('US$1.45')
  await expect(now.first()).toContainText('+3.6% since open')
  await expect(newest.getByTestId('chance-now-status')).toHaveText(/^Live prices for 10 of 10\. \d{1,2}:\d{2} [AP]M New York time\.$/)
  await expect(newest.getByRole('button', { name: 'Refresh live prices' })).toBeEnabled()

  // an earlier morning has no live column; each pick shows the day's high above the open: the hit's (2.00 to 2.20)
  // and the misses' (2.00 to 2.06) too
  const fold = folds(page)
  await fold.locator('summary').click()
  await expect(fold.getByTestId('chance-pick')).toHaveCount(10)
  await expect(fold.getByTestId('chance-now')).toHaveCount(0)
  await expect(fold.getByTestId('chance-day-high')).toHaveText(['high +10.0%', ...Array(9).fill('high +3.0%')])
  await expect(fold.getByTestId('chance-pick').first().getByTestId('chance-day-high')).toBeVisible()
})

test("the menu opens Model top 10 after +5% Chance: the same picks in the model's own order, with its own record", async ({ page }) => {
  await seedPlus5Model()
  // rank r is the model's (31 - r)th: the model's top 3 are listed #30, #29 and #28. On the earlier morning those
  // reached +5% and the rest missed, so +5% Chance's top 3 has none and the model's has all three.
  await seedMorning(lastWeekday())
  await seedMorning(daysAgo(10), { status: (rank) => (rank >= 28 ? 'hit' : 'miss') })
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Main' })
  const names = await sidebar.getByRole('link').allTextContents()
  expect(names[names.indexOf('+5% Chance') + 1]).toBe('Model top 10')
  await sidebar.getByRole('link', { name: 'Model top 10' }).click()
  await expect(page).toHaveURL(/\/chance-model$/)
  await expect(page.getByRole('heading', { name: 'Model top 10', level: 1 })).toBeVisible()
  await expect(page.getByText(MODEL_PAGE_LINE)).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Model top 10' })).toHaveAttribute('aria-current', 'page')
  await expect(sidebar.getByRole('link', { name: '+5% Chance' })).not.toHaveAttribute('aria-current', 'page')
  // the Model top 10 page's own "what past mornings showed" box
  await expect(page.getByTestId('chance-study')).toContainText(CHANCE_STUDY.model.label)
  await expect(page.getByTestId('chance-study').getByRole('listitem')).toHaveText([...CHANCE_STUDY.model.lines])

  const newest = lists(page)
  await expect(newest).toHaveCount(1)
  const rows = newest.getByTestId('chance-pick')
  await expect(rows).toHaveCount(10)
  await expect(rows.first().locator('.sym')).toHaveText('ZQ30')
  await expect(rows.first().getByTestId('chance-listed-rank')).toHaveText('Listed #30 of 30')
  await expect(rows.nth(9).locator('.sym')).toHaveText('ZQ21')
  await expect(newest.getByTestId('chance-model-rank')).toHaveCount(0)
  await expect(newest.getByTestId('chance-order-line')).toHaveText(MODEL_TOP_LINE)
  await expect(newest.getByTestId('chance-now').first()).toContainText('+3.6% since open')

  await expect(cell(page, 'chance-record-1', 0)).toHaveText('Top stock') // the first row: the model's own #1, ZQ30
  await expect(cell(page, 'chance-record-1', 1)).toContainText('1 of 1')
  await expect(cell(page, 'chance-record-3', 1)).toContainText('3 of 3')
  await expect(page.locator('details.ch-compare > summary')).toContainText('Against the pre-market order')
  await expect(folds(page).locator('summary')).toContainText('Top 3: 3 of 3 reached +5%')
  await folds(page).locator('summary').click()
  await expect(folds(page).getByTestId('chance-pick').first().locator('.sym')).toHaveText('ZQ30')

  // +5% Chance itself is unchanged: its top 3 on that morning reached +5% on none
  await page.goto('/chance')
  await expect(cell(page, 'chance-record-1', 1)).toContainText('0 of 1') // its listed #1, ZQ1, missed
  await expect(folds(page).locator('summary')).toContainText('Top 3: 0 of 3 reached +5%')
  await expect(page.getByRole('button', { name: /buy|order|place/i })).toHaveCount(0)
})

test("a morning whose pre-market prices did not load, or that has no reading, says the list is in the model's order", async ({ page }) => {
  await seedPlus5Model()
  await seedMorning(today(), { fallback: true })
  await seedPlus5Pick({ day: daysAgo(1), rank: 1, symbol: 'ZQOLD' }) // before the pre-market reading
  await page.goto('/chance')
  const newest = lists(page)
  await expect(newest.getByTestId('chance-order-line')).toHaveText(FALLBACK_LINE)
  const rows = newest.getByTestId('chance-pick')
  await expect(rows).toHaveCount(10)
  await expect(rows.nth(0).getByTestId('chance-model-rank')).toHaveText('Model #1 of 30')
  await expect(rows.nth(3).getByTestId('chance-premarket')).toContainText('Unavailable')
  const old = folds(page)
  await old.locator('summary').click()
  await expect(old).toContainText('ZQOLD')
  await expect(old.getByTestId('chance-order-line')).toHaveText(MODEL_ORDER_LINE) // no reading at all
  await expect(old.getByTestId('chance-premarket')).toContainText('—')
  await expect(old.getByTestId('chance-model-rank')).toHaveCount(0)
})

test('the record compares the two orders on the mornings ranked by the pre-market move', async ({ page }) => {
  await seedPlus5Model()
  // ranked by the move: the listed top 3 reached +5%, the model's top picks (ranks 30, 29, ...) did not
  await seedMorning(daysAgo(1), { status: (rank) => (rank <= 3 ? 'hit' : 'miss') })
  // a fallback morning and a morning from before the reading: as listed only, and neither is the day the order changed
  await seedMorning(daysAgo(2), { fallback: true, status: () => 'hit' })
  await seedPlus5Pick({ day: daysAgo(3), rank: 1, symbol: 'ZQOLD', status: 'hit' })
  await page.goto('/chance')

  const record = page.getByRole('region', { name: 'Record' })
  await expect(cell(page, 'chance-record-3', 1)).toContainText('7 of 7')
  await expect(record.getByTestId('chance-order-changed')).toHaveText(
    `The order changed on ${longDay(daysAgo(1))}: earlier mornings, and mornings whose pre-market prices did not load, are in the model's order.`,
  )
  const compare = record.locator('details.ch-compare')
  await expect(record.getByTestId('chance-compare-mornings')).toHaveText(
    "The pre-market order against the model's own · the same 1 morning ranked by the pre-market move",
  )
  await expect(compare.locator('table')).toBeHidden() // folded
  await compare.locator('summary').click()
  await expect(compare.locator('table')).toBeVisible()
  await expect(cell(page, 'chance-compare-listed-3', 0)).toHaveText('Pre-market top 3')
  await expect(cell(page, 'chance-compare-listed-3', 1)).toContainText('3 of 3')
  await expect(cell(page, 'chance-compare-model-3', 0)).toHaveText("Model's top 3")
  await expect(cell(page, 'chance-compare-model-3', 1)).toContainText('0 of 3')
  await expect(cell(page, 'chance-compare-listed-5', 1)).toContainText('3 of 5')
  await expect(cell(page, 'chance-compare-model-5', 1)).toContainText('0 of 5')
})

test('a morning put in the 9:25 order afterwards says so above its list and in the record', async ({ page }) => {
  await seedPlus5Model()
  await seedMorning(lastWeekday(), { orderOf: (rank) => 31 - rank, orderReplayed: true, modelOf: (rank) => rank, status: () => 'hit' })
  await page.goto('/chance')

  await expect(lists(page).getByTestId('chance-order-line')).toHaveText(REPLAYED_LINE)
  await expect(lists(page).getByTestId('chance-pick').first().locator('a.sym')).toHaveText('ZQ30')
  await expect(page.getByTestId('chance-orders-mornings')).toHaveText(
    'The 9:25 order against the two others · the same 1 morning, all ranked afterwards',
  )
  await expect(page.getByTestId('chance-order-changed')).toContainText(
    `The morning of ${longDay(lastWeekday())} was put in the 9:25 order afterwards, by a model trained only on earlier mornings.`,
  )
})

test('a morning in its 9:25 order shows that order, its prices and its study, and the record sets the three orders side by side', async ({ page }) => {
  await seedPlus5Model()
  await seedPlus5OrderModel()
  // the 9:25 order turns both mornings round: ZQ30 first, ZQ1 last. Yesterday ZQ28 to ZQ30 reached +5%, the rest did not
  const turned = { orderOf: (rank: number) => 31 - rank, modelOf: (rank: number) => rank }
  await seedMorning(today(), turned)
  await seedMorning(lastWeekday(), { ...turned, status: (rank) => (rank >= 28 ? 'hit' : 'miss') })
  await page.goto('/chance')

  const newest = lists(page)
  await expect(newest.getByTestId('chance-order-line')).toHaveText(ORDERED_LINE)
  await expect(newest.getByTestId('chance-study').getByRole('listitem')).toHaveText([...CHANCE_STUDY.ordered.lines])
  await expect(newest.getByTestId('chance-score-line')).toHaveText(
    "The first stock's 9:25 score is 29.5. On 129 past mornings (2022 to Oct 2026) with a score of 25 or more, the first stock's high reached +5% above the open on 88%, +10% on 78% and +20% on 53%. Past days, not a forecast.",
  )
  const rows = newest.getByTestId('chance-pick')
  expect(await rows.locator('a.sym').allTextContents()).toEqual(Array.from({ length: 10 }, (_, i) => `ZQ${30 - i}`))
  await expect(rows.first().getByTestId('chance-premarket')).toContainText('+32.4%')
  await expect(rows.first().getByTestId('chance-premarket')).toContainText('US$1.80 · 9:25 AM')
  // the first two are half a point apart; the likely high is the one made at 9:25, with the level 1 in 10 go past
  await expect(newest.getByTestId('chance-lead-line')).toHaveText(
    'ZQ30 leads ZQ29 by 0.5 points: nearly tied. On 571 past mornings this close, the #1 went higher on 49%.',
  )
  await expect(rows.first().locator('td.ch-high')).toContainText('+17.1%')
  await expect(newest.getByTestId('chance-high-tenth')).toHaveText(Array(10).fill('1 in 10 go past +70%'))
  await expect(newest.getByTestId('chance-note')).toHaveText(LIKELY_HIGH_925_NOTE)
  await expect(folds(page).locator('summary')).toContainText('Top 3: 3 of 3 reached +5%')
  await expect(cell(page, 'chance-record-1', 1)).toContainText('1 of 1')

  const orders = page.locator('details.ch-compare').first()
  await expect(orders.getByTestId('chance-orders-mornings')).toHaveText('The 9:25 order against the two others · the same 1 morning')
  await expect(orders.locator('table')).toBeHidden() // folded
  await orders.locator('summary').click()
  await expect(cell(page, 'chance-orders-ordered-3', 0)).toHaveText('9:25 top 3')
  await expect(cell(page, 'chance-orders-ordered-3', 1)).toContainText('3 of 3')
  await expect(cell(page, 'chance-orders-premarket-3', 1)).toContainText('0 of 3')
  await expect(cell(page, 'chance-orders-model-3', 1)).toContainText('0 of 3')
  for (const width of [1080, 390]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `at ${width}px`).toBe(0)
  }

  // the Model top 10 page keeps its order and the 8:25 reading, names the rank shown on +5% Chance and shows the same
  // likely high for the same stock
  await page.goto('/chance-model')
  await expect(rows.first().locator('.sym')).toHaveText('ZQ1')
  await expect(rows.first().getByTestId('chance-listed-rank')).toHaveText('Listed #30 of 30')
  await expect(rows.first().getByTestId('chance-premarket')).toContainText('8:25 AM')
  await expect(rows.first().locator('td.ch-high')).toContainText('+17.1%')
  await expect(rows.first().getByTestId('chance-high-tenth')).toHaveText('1 in 10 go past +70%')
  await expect(lists(page).getByTestId('chance-lead-line')).toHaveCount(0)
  await expect(page.getByTestId('chance-orders-mornings')).toHaveCount(0)
})

test('a morning that did not get its 9:25 order keeps the pre-market order and says so', async ({ page }) => {
  await seedPlus5Model()
  await seedPlus5OrderModel(nyAt(daysAgo(12), '05:00').toISOString())
  await seedMorning(lastWeekday())
  await page.goto('/chance')
  const newest = lists(page)
  await expect(newest.getByTestId('chance-order-line')).toHaveText('The 9:25 order did not load that morning. Ranked by the pre-market move.')
  await expect(newest.getByTestId('chance-pick').first().locator('.sym')).toHaveText('ZQ1')
  await expect(newest.getByTestId('chance-premarket').first()).toContainText('8:25 AM')
})

/** Pins the server's clock to `at` (honoured only under these tests: lib/clock.ts). */
const pinServerClock = (page: Page, at: Date) =>
  page.context().addCookies([{ name: E2E_NOW_COOKIE, value: at.toISOString(), url: 'http://127.0.0.1:3100' }])

/**
 * Mon 2026-11-23 at 9:20 AM, open on the page: the morning's 30 stored, its 9:25 order still to come. Returns once the
 * live prices have answered: the page asks them from the same effects that set OrderWatch's timers, so the tests' clock
 * never runs ahead of a page that is still loading (its timers would then be set for looks the clock has passed).
 */
async function openWaiting(page: Page) {
  await seedPlus5Model()
  await seedPlus5OrderModel('2026-11-21T10:00:00Z')
  await seedMorning('2026-11-23')
  await pinServerClock(page, nyAt('2026-11-23', '09:20'))
  await page.clock.install({ time: nyAt('2026-11-23', '09:20') })
  await page.goto('/chance')
  const newest = lists(page)
  await expect(newest.getByTestId('chance-order-line')).toHaveText(
    'Ranked by the pre-market move for now. The 9:25 order replaces it just before the open.',
  )
  await expect(newest.getByTestId('chance-pick').first().locator('.sym')).toHaveText('ZQ1')
  await expect(newest.getByTestId('chance-now-status')).toBeVisible()
  return newest
}

test('an open page changes to the 9:25 order by itself once it is stored', async ({ page }) => {
  const newest = await openWaiting(page)
  const at = nyAt('2026-11-23', '09:25').toISOString()
  await sql`update plus5_picks set order_rank = 31 - rank, order_price = 1.8, order_move = 0.324, order_at = ${at}
            where day = '2026-11-23'`
  await pinServerClock(page, nyAt('2026-11-23', '09:26'))
  await page.clock.runFor(6 * 60_000 + 6_000)
  await expect(newest.getByTestId('chance-order-line')).toHaveText(ORDERED_LINE)
  await expect(newest.getByTestId('chance-pick').first().locator('.sym')).toHaveText('ZQ30')
  await expect(newest.getByTestId('chance-premarket').first()).toContainText('US$1.80 · 9:25 AM')
})

test('an open page says at the open that the 9:25 order did not load', async ({ page }) => {
  const newest = await openWaiting(page)
  await pinServerClock(page, nyAt('2026-11-23', '09:30'))
  await page.clock.runFor(10 * 60_000 + 6_000)
  await expect(newest.getByTestId('chance-order-line')).toHaveText('The 9:25 order did not load today. Ranked by the pre-market move.')
  await expect(newest.getByTestId('chance-pick').first().locator('.sym')).toHaveText('ZQ1')
})

test("Best: the #1 in the model's top 5 and up 20%+ before the open gets a pill, earlier mornings too, with its record", async ({ page }) => {
  await seedPlus5Model()
  // ZQ1 is the model's #1 and was up +39% before the open: Best on both mornings; yesterday's settled at +10% (2.00 -> 2.20)
  const best = { modelOf: (rank: number) => rank, moveOf: (rank: number) => 0.4 - rank / 100 }
  await seedMorning(today(), best)
  await seedMorning(lastWeekday(), { ...best, status: () => 'hit' })

  await page.goto('/chance')
  const pill = lists(page).getByTestId('chance-best')
  await expect(pill).toHaveCount(1)
  await expect(pill).toHaveText('Best')
  await expect(lists(page).getByTestId('chance-pick').first()).toContainText('ZQ1')
  await expect(lists(page).getByTestId('chance-pick').first().getByTestId('chance-best')).toBeVisible()

  const fold = folds(page).first()
  await expect(fold.getByTestId('chance-fold-best')).toHaveText('Best ZQ1')
  await fold.locator('summary').click()
  await expect(fold.getByTestId('chance-best')).toBeVisible()

  await expect(page.getByTestId('chance-best-record')).toHaveText('Best: 1 settled · high +10% on 1 · +15% on 0 · +20% on 0')
  await expect(page.getByTestId('chance-best-line')).toContainText("the #1 by the pre-market move (about 8:25 ET) when it is also in the model's top 5")

  await page.goto('/chance-model')
  await expect(page.getByTestId('chance-list')).toHaveCount(1)
  await expect(page.getByTestId('chance-best')).toHaveCount(0)
  await expect(page.getByTestId('chance-best-record')).toHaveCount(0)
})

test("Strong: stocks in the model's top 10 up 20%+ before the open get a pill, earlier mornings too, with their record", async ({ page }) => {
  await seedPlus5Model()
  // ZQ3 (the model's #4, +30%) and ZQ4 (#9, +25%) are Strong on both mornings; yesterday's settled at +10% (2.00 -> 2.20).
  // Model ranks are unique a day, so ZQ27 and ZQ22 take ZQ3's and ZQ4's usual 28 and 27.
  const SWAP: Record<number, number> = { 3: 4, 27: 28, 4: 9, 22: 27 }
  const strong = {
    modelOf: (rank: number) => SWAP[rank] ?? 31 - rank,
    moveOf: (rank: number) => (rank === 3 ? 0.3 : rank === 4 ? 0.25 : 0.133 - rank / 100),
  }
  await seedMorning(today(), strong)
  await seedMorning(lastWeekday(), { ...strong, status: () => 'hit' })

  await page.goto('/chance')
  const pills = lists(page).getByTestId('chance-strong')
  await expect(pills).toHaveCount(2)
  await expect(pills.first()).toHaveText('Strong')
  await expect(lists(page).getByTestId('chance-pick').nth(2).getByTestId('chance-strong')).toBeVisible()
  await expect(lists(page).getByTestId('chance-pick').nth(3).getByTestId('chance-strong')).toBeVisible()
  await expect(lists(page).getByTestId('chance-best')).toHaveCount(0)

  const fold = folds(page).first()
  await expect(fold.getByTestId('chance-fold-strong')).toHaveText('Strong ZQ3 ZQ4')
  await fold.locator('summary').click()
  await expect(fold.getByTestId('chance-strong')).toHaveCount(2)

  await expect(page.getByTestId('chance-strong-record')).toHaveText('Strong: 2 settled · high +10% on 2 · +15% on 0 · +20% on 0')
  await expect(page.getByTestId('chance-strong-line')).toContainText("any stock here in the model's top 10")

  await page.goto('/chance-model')
  await expect(page.getByTestId('chance-list')).toHaveCount(1)
  await expect(page.getByTestId('chance-strong')).toHaveCount(0)
  await expect(page.getByTestId('chance-strong-record')).toHaveCount(0)
})

test('Short surge: a top-3 stock far above its short-sale average gets a pill, earlier mornings too, with its record', async ({ page }) => {
  await seedPlus5Model()
  // on both mornings (ranked by the pre-market move) ZQ2 and ZQ5 are 20 points above their 20-session short-sale share:
  // ZQ2 is in the top 3, ZQ5 is not. Yesterday's settled at +10% (2.00 -> 2.20).
  const surge = { shortDevOf: (rank: number) => (rank === 2 || rank === 5 ? 0.2 : null) }
  await seedMorning(today(), surge)
  await seedMorning(lastWeekday(), { ...surge, status: () => 'hit' })

  await page.goto('/chance')
  const rows = lists(page).getByTestId('chance-pick')
  const pill = lists(page).getByTestId('chance-short-surge')
  await expect(pill).toHaveCount(1)
  await expect(pill).toHaveText('Short surge')
  await expect(pill).toHaveAttribute('title', SHORT_SURGE_LINE)
  await expect(rows.nth(1)).toContainText('ZQ2')
  await expect(rows.nth(1).getByTestId('chance-short-surge')).toBeVisible()
  await expect(rows.nth(4)).toContainText('ZQ5')
  await expect(rows.nth(4).getByTestId('chance-short-surge')).toHaveCount(0)

  const fold = folds(page).first()
  await fold.locator('summary').click()
  await expect(fold.getByTestId('chance-short-surge')).toHaveCount(1)
  await expect(fold.getByTestId('chance-pick').nth(1).getByTestId('chance-short-surge')).toBeVisible()

  await expect(page.getByTestId('chance-short-surge-record')).toHaveText('Short surge: 1 settled · high +5% on 1 · +10% on 1')
  await expect(page.getByTestId('chance-short-surge-line')).toHaveText(SHORT_SURGE_LINE)
  await expect(page.locator('main')).not.toContainText(/\bbuy\b|will rise|recommend/i)

  await page.goto('/chance-model')
  await expect(page.getByTestId('chance-list')).toHaveCount(1)
  await expect(page.getByTestId('chance-short-surge')).toHaveCount(0)
  await expect(page.getByTestId('chance-short-surge-record')).toHaveCount(0)
})

test('Heavy volume and Wide range: a top-3 stock with heavy pre-market dollars and a wide range gets both pills, with their records', async ({ page }) => {
  await seedPlus5Model()
  // on both mornings (ranked by the pre-market move) ZQ1 and ZQ5 traded 5 times their usual dollars before the open
  // with a range of 40% of their pre-market price: ZQ1 is in the top 3, ZQ5 is not. Yesterday's settled at +10%.
  const read = { pmOf: (rank: number) => (rank === 1 || rank === 5 ? { volRatio: 5, pmRange: 0.4 } : { volRatio: null, pmRange: null }) }
  await seedMorning(today(), read)
  await seedMorning(lastWeekday(), { ...read, status: () => 'hit' })

  await page.goto('/chance')
  const rows = lists(page).getByTestId('chance-pick')
  const heavy = lists(page).getByTestId('chance-heavy-volume')
  const wide = lists(page).getByTestId('chance-wide-range')
  await expect(heavy).toHaveCount(1)
  await expect(wide).toHaveCount(1)
  await expect(heavy).toHaveText('Heavy volume')
  await expect(wide).toHaveText('Wide range')
  await expect(heavy).toHaveAttribute('title', HEAVY_VOLUME_LINE)
  await expect(wide).toHaveAttribute('title', WIDE_RANGE_LINE)
  await expect(rows.nth(0)).toContainText('ZQ1')
  await expect(rows.nth(0).getByTestId('chance-heavy-volume')).toBeVisible()
  await expect(rows.nth(0).getByTestId('chance-wide-range')).toBeVisible()
  await expect(rows.nth(4)).toContainText('ZQ5')
  await expect(rows.nth(4).getByTestId('chance-heavy-volume')).toHaveCount(0)
  await expect(rows.nth(4).getByTestId('chance-wide-range')).toHaveCount(0)

  const fold = folds(page).first()
  await fold.locator('summary').click()
  await expect(fold.getByTestId('chance-heavy-volume')).toHaveCount(1)
  await expect(fold.getByTestId('chance-wide-range')).toHaveCount(1)

  await expect(page.getByTestId('chance-heavy-volume-record')).toHaveText('Heavy volume: 1 settled · high +5% on 1 · +10% on 1')
  await expect(page.getByTestId('chance-wide-range-record')).toHaveText('Wide range: 1 settled · high +5% on 1 · +10% on 1')
  await expect(page.getByTestId('chance-heavy-volume-line')).toHaveText(HEAVY_VOLUME_LINE)
  await expect(page.getByTestId('chance-wide-range-line')).toHaveText(WIDE_RANGE_LINE)
  await expect(page.locator('main')).not.toContainText(/\bbuy\b|will rise|recommend/i)

  await page.goto('/chance-model')
  await expect(page.getByTestId('chance-list')).toHaveCount(1)
  await expect(page.getByTestId('chance-heavy-volume')).toHaveCount(0)
  await expect(page.getByTestId('chance-wide-range')).toHaveCount(0)
  await expect(page.getByTestId('chance-heavy-volume-record')).toHaveCount(0)
})
