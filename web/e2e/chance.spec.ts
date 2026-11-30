import { expect, test, type Page } from '@playwright/test'
import { CHANCE_LINE, EMPTY_LINE, LIKELY_HIGH_NOTE } from '../lib/chance'
import { daysAgo, resetData, seedPlus5Model, seedPlus5Pick, seedRun, today } from './db'

const lists = (page: Page) => page.getByTestId('chance-list')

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
    'In testing since 2021 on stocks still listed today, the top 3 reached +5% on 62% of picks; average after costs −0.4% a pick',
  )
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
