import { expect, test, type Page } from '@playwright/test'
import {
  CHANCE_LINE,
  EMPTY_LINE,
  FALLBACK_LINE,
  LIKELY_HIGH_NOTE,
  MODEL_ORDER_LINE,
  MODEL_ORDER_TITLE,
  PREMARKET_ORDER_TITLE,
  STUDY_LINE,
  type ChanceStatus,
} from '../lib/chance'
import { longDay } from '../lib/dates'
import type { PremarketStatus } from '../lib/premarket'
import { daysAgo, nyAt, resetData, seedPlus5Model, seedPlus5Pick, seedRun, today } from './db'

const lists = (page: Page) => page.getByTestId('chance-list')

/**
 * A morning of 30 made-up picks (ZQ1-ZQ30 by rank). Ranked by the pre-market move: rank r is the model's
 * `modelOf(r)`th (by default the (31 - r)th), all priced at 8:25 AM (+12.3% on ZQ1, a point less each rank) but
 * ZQ2 (no trades). A fallback morning: rank = model rank, all but the first 3 failed. `status` gives each rank's
 * settled outcome.
 */
async function seedMorning(
  day: string,
  {
    fallback = false,
    status,
    modelOf = (rank) => 31 - rank,
  }: { fallback?: boolean; status?: (rank: number) => ChanceStatus; modelOf?: (rank: number) => number } = {},
) {
  for (let rank = 1; rank <= 30; rank++) {
    const premarketStatus: PremarketStatus = fallback ? (rank <= 3 ? 'priced' : 'failed') : rank === 2 ? 'no_trades' : 'priced'
    const priced = premarketStatus === 'priced'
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
      premarketMove: priced ? 0.133 - rank / 100 : null,
      premarketAt: priced ? nyAt(day, '08:25').toISOString() : null,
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

  // the newest list first, then the record, then the earlier list
  await expect(lists(page)).toHaveCount(2)
  const newest = lists(page).first()
  await expect(newest).toContainText('AKAN')
  await expect(newest).toContainText('71%')
  await expect(newest).toContainText('Likely high +9.2%')
  await expect(newest).toContainText('Not settled yet')
  await expect(newest).toContainText(LIKELY_HIGH_NOTE)
  await expect(page.getByText(LIKELY_HIGH_NOTE)).toHaveCount(1) // once, under the newest list only
  const earlier = lists(page).last()
  await expect(earlier).toContainText('JAGX')
  await expect(earlier).toContainText('Reached +5%')
  await expect(earlier).toContainText('+US$5.00')
  await expect(earlier).toContainText('Reached the likely high')

  const record = page.getByRole('region', { name: 'Record' })
  await expect(record.getByTestId('chance-record-3')).toContainText('Top 3: 1 of 1 reached +5%')
  await expect(record.getByTestId('chance-record-3')).toContainText('1 of 1 reached the likely high')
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
  await expect(page.getByRole('region', { name: 'Record' })).toHaveCount(0)
})

test('a morning ranked by the pre-market move shows its top 10 in rank order with both lines', async ({ page }) => {
  await seedPlus5Model()
  await seedMorning(today())
  await page.goto('/chance')
  const newest = lists(page).first()
  const rows = newest.getByTestId('chance-pick')
  await expect(rows).toHaveCount(10)
  expect(await rows.locator('a.sym').allTextContents()).toEqual(Array.from({ length: 10 }, (_, i) => `ZQ${i + 1}`))
  await expect(rows.nth(0).getByTestId('chance-premarket')).toHaveText('Pre-market +12.3% at 8:25 AM')
  await expect(rows.nth(0).getByTestId('chance-model-rank')).toHaveText('Model #30 of 30')
  await expect(rows.nth(1).getByTestId('chance-premarket')).toHaveText('No pre-market trades')
  await expect(rows.nth(1).getByTestId('chance-model-rank')).toHaveText('Model #29 of 30')
  await expect(rows.nth(9).getByTestId('chance-model-rank')).toHaveText('Model #21 of 30')
  await expect(newest.getByTestId('chance-order-line')).toHaveCount(0)
})

test("a morning ranked by the pre-market move shows the model's top 10 beside its list", async ({ page }) => {
  await seedPlus5Model()
  // the model's #2 is ZQ25, listed #25: out of the top 10 as listed (the model's #6 is ZQ29)
  await seedMorning(today(), { modelOf: (rank) => (rank === 25 ? 2 : rank === 29 ? 6 : 31 - rank) })
  await seedPlus5Pick({ day: daysAgo(1), rank: 1, symbol: 'ZQOLD' }) // before the pre-market reading: one list
  await page.goto('/chance')
  await expect(page.getByTestId('chance-notice')).toHaveCount(0) // the newest list is today's

  const listed = lists(page).first()
  const model = page.getByTestId('chance-model-list')
  await expect(listed).toBeVisible()
  await expect(model).toHaveCount(1) // today's; the earlier morning has one order
  await expect(model).toBeVisible()
  await expect(listed.getByRole('heading', { level: 3 })).toHaveText(PREMARKET_ORDER_TITLE)
  await expect(model.getByRole('heading', { level: 3 })).toHaveText(MODEL_ORDER_TITLE)
  await expect(page.getByText('US$100 at the open each')).toHaveCount(2) // one heading for today's pair, one for the earlier list

  await expect(listed.getByTestId('chance-pick')).toHaveCount(10)
  await expect(listed).not.toContainText('ZQ25')
  const rows = model.getByTestId('chance-model-pick')
  await expect(rows).toHaveCount(10)
  expect(await rows.locator('td:first-child').allTextContents()).toEqual(Array.from({ length: 10 }, (_, i) => String(i + 1)))
  await expect(rows.nth(1).locator('a.sym')).toHaveText('ZQ25')
  await expect(rows.nth(1).getByTestId('chance-listed-rank')).toHaveText('Listed #25 of 30')
  await expect(rows.nth(1).getByTestId('chance-premarket')).toHaveText('Pre-market −11.7% at 8:25 AM')
  await expect(page.getByText(LIKELY_HIGH_NOTE)).toHaveCount(1)

  // side by side on a desktop, stacked on a phone
  const box = async () => ({ listed: (await listed.boundingBox())!, model: (await model.boundingBox())! })
  const wide = await box()
  expect(wide.model.x).toBeGreaterThanOrEqual(wide.listed.x + wide.listed.width)
  expect(Math.abs(wide.model.y - wide.listed.y)).toBeLessThan(1)
  await page.setViewportSize({ width: 390, height: 844 })
  const narrow = await box()
  expect(narrow.model.y).toBeGreaterThanOrEqual(narrow.listed.y + narrow.listed.height)
  expect(Math.abs(narrow.model.x - narrow.listed.x)).toBeLessThan(1)
})

test("a morning whose pre-market prices did not load, or that has no reading, says the list is in the model's order", async ({ page }) => {
  await seedPlus5Model()
  await seedMorning(today(), { fallback: true })
  await seedPlus5Pick({ day: daysAgo(1), rank: 1, symbol: 'ZQOLD' }) // before the pre-market reading
  await page.goto('/chance')
  const newest = lists(page).first()
  await expect(newest.getByTestId('chance-order-line')).toHaveText(FALLBACK_LINE)
  const rows = newest.getByTestId('chance-pick')
  await expect(rows).toHaveCount(10)
  await expect(rows.nth(0).getByTestId('chance-model-rank')).toHaveText('Model #1 of 30')
  await expect(rows.nth(3).getByTestId('chance-premarket')).toHaveText('Pre-market price unavailable')
  const old = lists(page).last()
  await expect(old).toContainText('ZQOLD')
  await expect(old.getByTestId('chance-order-line')).toHaveText(MODEL_ORDER_LINE) // no reading at all
  await expect(old.getByTestId('chance-premarket')).toHaveCount(0)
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
  await expect(record.getByTestId('chance-record-3')).toContainText('Top 3: 7 of 7 reached +5%')
  await expect(record.getByTestId('chance-order-changed')).toHaveText(
    `The order changed on ${longDay(daysAgo(1))}: earlier mornings, and mornings whose pre-market prices did not load, are in the model's order.`,
  )
  await expect(record.getByTestId('chance-compare-mornings')).toHaveText('On the same 1 morning ranked by the pre-market move:')
  await expect(record.getByTestId('chance-compare-listed-3')).toContainText('Top 3 as listed: 3 of 3 reached +5%')
  await expect(record.getByTestId('chance-compare-model-3')).toContainText("Model's top 3: 0 of 3 reached +5%")
  await expect(record.getByTestId('chance-compare-listed-5')).toContainText('Top 5 as listed: 3 of 5 reached +5%')
  await expect(record.getByTestId('chance-compare-model-5')).toContainText("Model's top 5: 0 of 5 reached +5%")
})
