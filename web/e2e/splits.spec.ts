import { expect, test, type Page } from '@playwright/test'
import { longDay, shortDay } from '../lib/dates'
import { QUOTES_COOKIE, encodeQuotes } from '../lib/quotes'
import { daysAgo, resetData, seedAlert, seedCloses, seedFx, seedLot, seedSell, seedSplit, seedSymbols, sql, weekdays } from './db'

// Made-up stock XYZ: 110 shares bought at US$0.50, then a 1-for-20 split. 5.5 shares at US$10.00 are the same money.
const BOUGHT = daysAgo(40)
const SPLIT = daysAgo(10)
const NOTE = `1-for-20 split on ${shortDay(SPLIT)}: 110 shares became 5.5.`
const XYZ = { account: 'tfsa', symbol: 'XYZ', asset_type: 'stock', currency: 'USD', fx_rate_cad: 1.4 } as const

test.beforeEach(async () => {
  await resetData()
  await seedSymbols([{ symbol: 'XYZ', market: 'US', name: 'Example Corp.' }])
  await seedFx(weekdays(daysAgo(50)), 1.4)
  await seedLot({ ...XYZ, qty: 110, price: 0.5, bought_at: BOUGHT })
})

/** What a run leaves once it knows the split: the split, and every past close on the new shares. */
async function runKnowsTheSplit() {
  await seedSplit({ symbol: 'XYZ', day: SPLIT, ratio: 0.05 })
  await seedCloses('XYZ', 'stock', 'USD', weekdays(daysAgo(45)), 10, 0)
}

const holding = (page: Page) => page.locator('#holdings tbody tr').filter({ hasText: 'XYZ' })
const correct = (page: Page) => page.getByRole('button', { name: /^Correct the count: XYZ/ })

test('My Portfolio counts the new shares and says what the split did', async ({ page }) => {
  await runKnowsTheSplit()
  await page.goto('/portfolio')
  await expect(holding(page).locator('.h-shares')).toHaveText('5.5')
  await expect(holding(page).locator('.h-value')).toHaveText('C$77')
  await expect(holding(page).locator('.h-pl')).toContainText('C$0')
  await expect(holding(page)).toContainText(NOTE)
})

for (const width of [1280, 390]) {
  test(`the owner's own count replaces Yahoo's, and can be dropped again (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    await runKnowsTheSplit()
    await page.goto('/portfolio')
    await correct(page).click()
    const drawer = page.getByRole('dialog', { name: 'Correct the count' })
    await expect(drawer.getByText('Right after the split, before any later trade.')).toBeVisible()
    await expect(drawer.getByRole('button', { name: "Use Yahoo's" })).toHaveCount(0)
    const count = drawer.getByLabel('Shares you hold after it')
    await expect(count).toHaveValue('5.5')

    await count.fill('0')
    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect(drawer.getByText('Enter a count above 0. If it was all paid out in cash, add a sell instead.')).toBeVisible()
    await count.fill('6')
    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('status')).toHaveText(`Count saved: 6 XYZ in TFSA after the ${shortDay(SPLIT)} split`)
    await expect(drawer).toBeHidden()

    // half a share more at US$10.00, and what was paid is the same C$77
    await expect(holding(page)).toContainText(`110 shares became 6, your count.`)
    await expect(holding(page).locator('.h-value')).toHaveText('C$84')
    await expect(holding(page).locator('.h-pl')).toContainText('+C$7')
    expect(await sql`select qty::float as qty, account from split_counts`).toEqual([{ qty: 6, account: 'tfsa' }])
    expect(await sql`select qty::float as qty, price::float as price from lots`).toEqual([{ qty: 110, price: 0.5 }])
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(sideways).toBeLessThanOrEqual(0)

    await correct(page).click()
    await drawer.getByRole('button', { name: "Use Yahoo's" }).click()
    await expect(page.getByRole('status')).toHaveText("Back to Yahoo's count of XYZ in TFSA")
    await expect(holding(page)).toContainText(NOTE)
    await expect(holding(page).locator('.h-value')).toHaveText('C$77')
    expect(await sql`select 1 from split_counts`).toHaveLength(0)
  })

  test(`History keeps the trade as typed, and shows the split over it (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    await runKnowsTheSplit()
    await seedLot({ ...XYZ, qty: 4, price: 9, bought_at: daysAgo(5) })
    await page.goto('/history')
    await expect(page.getByText('2 recorded · newest first')).toBeVisible()
    const rows = page.locator('#trades tbody tr')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).not.toContainText('counts as')
    await expect(rows.nth(1)).toContainText(NOTE)
    await expect(rows.nth(1).getByText(longDay(SPLIT)).filter({ visible: true })).toHaveCount(1)
    await expect(rows.nth(2).getByText('counts as 5.5 @ US$10.00')).toBeVisible()
    await expect(rows.nth(2).getByText(/US\$0\.5000/).filter({ visible: true })).toHaveCount(1)
    if (width === 390) {
      // the typed quantity and price stay readable beside the edit and delete buttons
      const typed = (await rows.nth(2).locator('.t-meta').boundingBox())!
      const edit = (await rows.nth(2).getByRole('button', { name: /^Edit/ }).boundingBox())!
      expect(edit.x).toBeGreaterThanOrEqual(typed.x + typed.width)
    }
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(sideways).toBeLessThanOrEqual(0)
  })
}

test('selling all the new shares closes the holding', async ({ page }) => {
  await runKnowsTheSplit()
  await page.goto('/portfolio')
  await page.getByRole('button', { name: 'Sell' }).click()
  const drawer = page.getByRole('dialog', { name: 'Add a sell' })
  await expect(drawer.getByLabel('Quantity')).toHaveValue('5.5')
  await drawer.getByLabel('Quantity').fill('110')
  await drawer.getByLabel('Price (USD)').fill('12')
  await drawer.getByRole('button', { name: 'Save sell' }).click()
  await expect(drawer.getByText('You hold 5.5 in your TFSA. If the split was counted wrong, correct the count on My Portfolio.')).toBeVisible()
  await drawer.getByLabel('Quantity').fill('5.5')
  await drawer.getByRole('button', { name: 'Save sell' }).click()
  await expect(page.getByRole('status')).toHaveText('Sell saved: 5.5 XYZ from TFSA')
  await expect(holding(page)).toHaveCount(0)
})

test('a count that a later sell needs is not dropped', async ({ page }) => {
  await runKnowsTheSplit()
  await sql`insert into split_counts (symbol, day, account, qty) values ('XYZ', ${SPLIT}, 'tfsa', 6)`
  await seedSell({ ...XYZ, qty: 6, price: 12, sold_at: daysAgo(3) })
  await page.goto('/history') // sold in full, so only History still shows the split
  await correct(page).click()
  const drawer = page.getByRole('dialog', { name: 'Correct the count' })
  await drawer.getByRole('button', { name: "Use Yahoo's" }).click()
  await expect(drawer.getByRole('alert')).toHaveText(`XYZ on ${daysAgo(3)}: sold 6 but held 5.5; counted as 5.5.`)
  expect(await sql`select qty::float as qty from split_counts`).toEqual([{ qty: 6 }])
})

test('the alert sheet and Today show the level a split moved', async ({ page }) => {
  await runKnowsTheSplit()
  const createdAt = new Date(Date.now() - 20 * 86_400_000)
  await seedAlert({ symbol: 'XYZ', direction: 'above', level: 1, createdAt })
  await seedAlert({ symbol: 'XYZ', direction: 'below', level: 0.6, createdAt, hit: { hoursAgo: 1, price: 11 } })
  await page.goto('/ticker/XYZ')
  await page.getByRole('button', { name: 'Alerts' }).click()
  const rows = page.getByRole('dialog', { name: 'Alerts' }).getByTestId('alert-row')
  await expect(rows.filter({ hasText: 'Active' })).toContainText(`Above $1.00 USD, now $20.00 after the 1-for-20 split on ${shortDay(SPLIT)}`)
  await expect(rows.filter({ hasText: 'Hit' })).toContainText('Crossed below $12.00 USD by the last run, at $11.00')
  await page.goto('/')
  await expect(page.getByText('crossed below $12.00 by the last run')).toBeVisible()
})

test("a refresh on the split's morning, before a run knows it, keeps the value right", async ({ page }) => {
  // the stored closes are still on the old shares, and Yahoo already asks US$10.40 for a new one
  await seedCloses('XYZ', 'stock', 'USD', weekdays(daysAgo(45)), 0.5, 0)
  const now = new Date().toISOString()
  const quote = { price: 10.4, currency: 'USD' as const, at: now, split: { day: daysAgo(0), ratio: 0.05 } }
  const value = encodeQuotes({ fetchedAt: now, quotes: { 'stock:XYZ': quote } })
  await page.context().addCookies([{ name: QUOTES_COOKIE, value: encodeURIComponent(value), url: 'http://127.0.0.1:3100' }])
  await page.goto('/portfolio')
  await expect(page.locator('#live-prices')).toContainText('Live prices')
  await expect(holding(page).locator('.h-shares')).toHaveText('110')
  await expect(holding(page).locator('.h-value')).toHaveText('C$80') // 110 × US$0.52 × 1.4
})
