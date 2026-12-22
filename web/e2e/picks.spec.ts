import { expect, test, type Page } from '@playwright/test'
import {
  lastWeekday,
  resetData,
  seedAvoidCheck,
  seedFeatures,
  seedModel,
  seedOutcome,
  seedPick,
  seedPortfolio,
  seedPrediction,
  seedRun,
  seedVerdict,
  seedWeekly5Model,
  seedWeekly5Pick,
  sql,
  today,
} from './db'
import { addDays } from '../lib/dates'
import { TOP5_EMPTY, TOP5_LINE, TOP5_TITLE, sinceHead, weekDay, weekStart, type Weekly5Status } from '../lib/weekly5'

test.beforeEach(async () => {
  await resetData()
  await seedPortfolio()
})

const hourAgo = () => new Date(Date.now() - 3_600_000).toISOString()

/** A published run: the US gate passes with an AAPL Position pick and an MSFT Swing pick; TSX's fails. */
async function seedPicksRun() {
  const runId = await seedRun({ kind: 'pre_close', status: 'success', published: true, finished: hourAgo() })
  await seedModel('stock_us', { picks_enabled: true })
  await seedModel('stock_tsx', { picks_enabled: false, picks_reason: 'only 12 backtest picks (needs 30)' })
  await seedPrediction(runId, 'AAPL', 63, { q10: -0.068, q50: 0.049, q90: 0.16, p: 0.62 })
  await seedPrediction(runId, 'MSFT', 10, { q10: -0.031, q50: 0.024, q90: 0.079, p: 0.6 })
  const factors = [
    { feature: 'ex_bench_63', contribution: 0.02 },
    { feature: 'rev_growth', contribution: 0.01 },
    { feature: 'vol_20', contribution: -0.005 },
  ]
  await seedFeatures(runId, 'AAPL', 'stock', {
    ex_bench_63: 0.098,
    rev_growth: 0.14,
    vol_20: 0.31,
    advice: { horizon: 63, top_factors: factors, catalysts: [], round_trip_cost: 0.031 },
  })
  const pickId = await seedPick(runId, {
    symbol: 'AAPL',
    market: 'US',
    style: 'position',
    horizon: 63,
    rank: 1,
    exitBy: '2027-01-19',
    entry: 229.5,
    stop: 205.1,
    riskLevel: 'medium',
    maxPct: 3,
    topFactors: factors,
    catalysts: [{ type: 'earnings', date: '2026-10-28' }],
  })
  await seedPick(runId, {
    symbol: 'MSFT',
    market: 'US',
    style: 'swing',
    horizon: 10,
    rank: 1,
    exitBy: '2026-11-10',
    entry: 410,
    stop: 380.2,
    riskLevel: 'low',
    maxPct: 5,
  })
  await seedVerdict(runId, {
    symbol: 'TD.TO',
    assetType: 'stock',
    verdict: 'hold',
    reasons: ["doesn't qualify as a buy", 'P(beat XIU.TO) 0.54 is under 0.58 at every horizon'],
    details: { market_picks_enabled: false },
  })
  return { runId, pickId }
}

const usCard = (page: Page, symbol: string) => page.locator('[data-panel="us"] article.pick', { hasText: symbol })

test('picks page before any run says there is no run yet (Review Focus 2)', async ({ page }) => {
  await page.goto('/picks')
  await expect(page.getByRole('heading', { name: "Today's Picks", level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'No run yet', level: 2 })).toBeVisible()
  await expect(page.getByText(/^Picks appear after the first published run\./)).toBeVisible()
  await expect(page.getByText(/best chance/i)).toHaveCount(0)
  await expect(page.locator('article.pick')).toHaveCount(0)
})

const top5 = (page: Page) => page.getByTestId('weekly5')

/** This week's five (made-up symbols), bought at 51.00 on Monday: AAA reached +10% that day, the rest are open. */
async function seedThisWeek() {
  const monday = weekStart(today())
  for (const [i, symbol] of ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].entries()) {
    const target = i === 0
    await seedWeekly5Pick({
      weekOf: monday,
      rank: i + 1,
      symbol,
      name: `${symbol} Corp`,
      pUp: 0.31 - i / 100,
      pDrop: 0.12,
      entry: 51,
      target: 56.1,
      stop: 48.45,
      lastDay: monday,
      lastClose: target ? 56.4 : 52.53,
      exitDay: target ? monday : null,
      exitPrice: target ? 56.1 : null,
      status: target ? 'target' : 'open',
      resultPct: target ? 10 : null,
    })
  }
}

/** Last week's five, settled: two reached +10%, two stopped at −5%, one closed at the end up 2.4%. */
async function seedLastWeek() {
  const monday = addDays(weekStart(today()), -7)
  const outcomes: [Weekly5Status, number][] = [['target', 10], ['target', 10], ['stop', -5], ['stop', -5], ['closed', 2.4]]
  for (const [i, [status, resultPct]] of outcomes.entries()) {
    await seedWeekly5Pick({
      weekOf: monday,
      rank: i + 1,
      symbol: `ZQ${i + 1}`,
      name: null,
      entry: 51,
      target: 56.1,
      stop: 48.45,
      lastDay: addDays(monday, 2),
      lastClose: 52,
      exitDay: addDays(monday, status === 'closed' ? 4 : 2),
      status,
      resultPct,
    })
  }
}

test("the Picks page leads with this week's top 5 and its record", async ({ page }) => {
  await seedWeekly5Model()
  await seedThisWeek()
  await seedLastWeek()
  await page.goto('/picks')

  // above the picks (no picks run: their empty state)
  const section = top5(page)
  const empty = page.getByRole('region', { name: 'No run yet' })
  await expect(section).toBeVisible()
  await expect(empty).toBeVisible()
  const [sectionBox, emptyBox] = [await section.boundingBox(), await empty.boundingBox()]
  expect(sectionBox!.y).toBeLessThan(emptyBox!.y)

  await expect(section.getByRole('heading', { name: TOP5_TITLE, level: 2 })).toBeVisible()
  await expect(section).toContainText(TOP5_LINE)
  const rows = section.getByTestId('weekly5-pick')
  await expect(rows).toHaveCount(5)
  await expect(rows.first()).toContainText('AAA')
  await expect(rows.first()).toContainText('Chance of +10%: 31%')
  await expect(rows.first()).toContainText('Drop risk: 12%')
  await expect(rows.first()).toContainText('Target $56.10 · Stop $48.45')
  await expect(rows.first()).toContainText('Reached +10% on')
  await expect(rows.first()).toContainText('+10.0% before costs')
  await expect(rows.nth(1)).toContainText('BBB')
  await expect(rows.nth(1)).toContainText(
    `Open · last close $52.53 on ${weekDay(weekStart(today()))} (+3.0% on the entry)`,
  )

  // the record: this week's AAA and last week's five
  const record = section.getByTestId('weekly5-record')
  await expect(record).toContainText('6 finished picks: 3 reached +10%')
  await expect(record).toContainText('2 stopped')
  await expect(record).toContainText('1 closed at the end')
  await expect(record).toContainText('+3.7% a pick before costs, +3.5% after costs')
  await expect(record).toContainText('Misses averaged −2.7% after costs')
  await expect(section.getByTestId('weekly5-test-line')).toHaveText(
    'In testing 2021–2026 on stocks still listed today, the top 5 reached +10% on 24% of picks; average after costs +0.4% a pick (2021–2023) and +0.9% (2024–2026); misses averaged −1.9%.',
  )
  await expect(section.getByTestId('weekly5-model-line')).toHaveText(
    /^Model trained \w{3} \d{1,2}, \d{4}, on data to \w{3} \d{1,2}, \d{4}\.$/,
  )

  const earlier = section.getByTestId('weekly5-earlier')
  await expect(earlier.getByRole('heading', { level: 3 })).toHaveText(/^Week of \w{3}, \w{3} \d{1,2}$/)
  await expect(earlier).toContainText('ZQ1')
  await expect(earlier).toContainText('Stopped on')
  await expect(earlier).toContainText('Closed at the end, ')
  // display only: the section has no button
  await expect(section.getByRole('button')).toHaveCount(0)
})

test("each pick shows its move since Monday's open, from its live price once Yahoo priced it this week", async ({ page }) => {
  // the Yahoo stub (e2e/yahoo-stub.mjs) prices every stock at US$1.45 at 4:00 PM on the latest weekday before today:
  // from Tuesday on that is this week, after the entry; on a Monday it is last Friday's, so the move stays on the last
  // close the pipeline read (BBB's $52.53 on Monday, +3.0% on the $51.00 entry)
  await seedWeekly5Model()
  await seedThisWeek()
  await page.goto('/picks')
  const monday = weekStart(today())
  const section = top5(page)
  await expect(section.getByRole('columnheader', { name: sinceHead(monday) })).toBeVisible()
  const since = section.getByTestId('weekly5-since')
  await expect(since).toHaveCount(5)
  const bbb = since.nth(1)
  if (lastWeekday() >= monday) {
    await expect(bbb).toContainText('−97.2%')
    await expect(bbb).toContainText(`last close $1.45 on ${weekDay(lastWeekday())}`)
  } else {
    await expect(bbb).toContainText('+3.0%')
    await expect(bbb).toContainText(`last close $52.53 on ${weekDay(monday)}`)
  }
  // display only: no Refresh button
  await expect(section.getByRole('button')).toHaveCount(0)
})

test('with no runs yet the Picks page says when the first list comes', async ({ page }) => {
  await page.goto('/picks')
  await expect(top5(page)).toContainText(TOP5_EMPTY)
  await expect(top5(page)).not.toContainText(TOP5_LINE)
  await expect(top5(page).getByTestId('weekly5-pick')).toHaveCount(0)
})

test("a skipped weekly stage says why there is no list this week", async ({ page }) => {
  await seedWeekly5Model()
  await seedLastWeek()
  const skipped = 'only 3 of 7 stocks priced for 2026-12-04'
  await seedRun({ kind: 'pre_open', status: 'success', published: true, finished: new Date().toISOString(), summary: { weekly5: { skipped } } })
  await page.goto('/picks')
  await expect(top5(page).getByTestId('weekly5-no-list')).toHaveText(`No list this week: ${skipped}`)
  await expect(top5(page).getByTestId('weekly5-pick')).toHaveCount(0)
  await expect(top5(page).getByTestId('weekly5-earlier')).toContainText('ZQ1')
})

test("a morning run that crashed this week names its error as the reason there is no list", async ({ page }) => {
  await seedWeekly5Model()
  await seedLastWeek()
  const error = 'OperationalError: connection lost'
  await seedRun({ kind: 'pre_open', status: 'failed', published: false, finished: new Date().toISOString(), summary: { error } })
  await page.goto('/picks')
  await expect(top5(page).getByTestId('weekly5-no-list')).toHaveText(`No list this week: the check failed (${error})`)
  await expect(top5(page).getByTestId('weekly5-pick')).toHaveCount(0)
})

const TSX_BASIS = 'Price and sector only: TSX stocks have no company filings in this model, so weigh this call accordingly.'

test('a TSX pick shows the filings note and a US pick does not', async ({ page }) => {
  const runId = await seedRun({ kind: 'pre_close', status: 'success', published: true, finished: hourAgo() })
  await seedModel('stock_us', { picks_enabled: true })
  await seedModel('stock_tsx', { picks_enabled: true })
  await seedPrediction(runId, 'AAPL', 63, { q10: -0.02, q50: 0.04, q90: 0.1, p: 0.62 })
  await seedPrediction(runId, 'RY.TO', 63, { q10: -0.02, q50: 0.04, q90: 0.1, p: 0.62 })
  await seedFeatures(runId, 'AAPL', 'stock', { advice: { horizon: 63, top_factors: [], catalysts: [], round_trip_cost: 0.01 } })
  await seedFeatures(runId, 'RY.TO', 'stock', {
    advice: { horizon: 63, top_factors: [], catalysts: [], round_trip_cost: 0.003, basis: TSX_BASIS },
  })
  await seedPick(runId, {
    symbol: 'AAPL', market: 'US', style: 'position', horizon: 63, rank: 1,
    exitBy: '2027-01-19', entry: 200, stop: 180, riskLevel: 'medium', maxPct: 3,
  })
  await seedPick(runId, {
    symbol: 'RY.TO', market: 'TSX', style: 'position', horizon: 63, rank: 1,
    exitBy: '2027-01-19', entry: 140, stop: 120, riskLevel: 'medium', maxPct: 3,
  })
  await page.goto('/picks')
  // a US | TSX control (spec §7.4) whose tabs carry each market's count, so no market's picks hide behind a bare tab (2026-11-08)
  const market = page.getByRole('tablist', { name: 'Market' })
  await expect(market.getByRole('tab', { name: 'US · 1' })).toHaveAttribute('aria-selected', 'true')
  await expect(market.getByRole('tab', { name: 'TSX · 1' })).toHaveAttribute('aria-selected', 'false')
  await expect(usCard(page, 'AAPL')).toBeVisible()
  await expect(usCard(page, 'AAPL')).not.toContainText(TSX_BASIS)
  const ry = page.locator('[data-panel="tsx"] article.pick', { hasText: 'RY.TO' })
  await expect(ry).toBeHidden()
  await market.getByRole('tab', { name: 'TSX · 1' }).click()
  await expect(ry).toBeVisible()
  await expect(ry).toContainText(TSX_BASIS)
  await expect(usCard(page, 'AAPL')).toBeHidden()
})

test('a US pick card shows its range, rule, hold, stop, size and cost', async ({ page }) => {
  await seedPicksRun()
  await page.goto('/picks')
  await expect(page.getByText(/^From the \d\d:\d\d pre-close run$/)).toBeVisible()
  await expect(page.getByText('At most 10 Swing and 10 Position picks per market, 3 per sector.')).toBeVisible()
  const card = usCard(page, 'AAPL')
  await expect(card).toContainText('#1')
  await expect(card).toContainText('Apple Inc.')
  await expect(card).toContainText('Likely 63-day return relative to SPY')
  await expect(card.getByRole('img', { name: /^Likely range relative to SPY: q10 −6\.8%, median \+4\.9%, q90 \+16\.0%$/ })).toBeVisible()
  await expect(card.locator('.pick-chosen')).toContainText("Chosen byThe model's rule: P(beat) at least 0.58")
  await expect(card).toContainText('No chance of beating SPY is shown')
  await expect(card).not.toContainText('62%') // no P promise (owner decision 2026-11-07)
  await expect(card.locator('.pick-rlabels')).toHaveText('−6.8%mid +4.9%+16.0%')
  await expect(card.locator('.pick-levels')).toContainText('Entry US$229.50')
  await expect(card.locator('.pick-levels')).toContainText('Stop US$205.103 × ATR')
  await expect(card.locator('[data-exit]')).toHaveText('Exit byJan 19~3 months')
  await expect(card.locator('[data-size]')).toHaveText(/^Max size 3% · C\$[\d,]+ · A long hold keeps TFSA trades low$/)
  await expect(card).toContainText('3.1% round trip USD conversion 1.5% each way + spread')
  await expect(card.locator('.pick-why li')).toHaveText([
    'Return vs SPY over 63 days +9.8%',
    'Revenue growth, year over year +14.0%',
    '20-day volatility, annualised 31.0%',
  ])
  await expect(card).toContainText('Earnings Oct 28, inside the hold')
  await expect(card).toContainText('A long hold keeps TFSA trades low')

  const us = page.locator('[data-panel="us"]')
  await expect(us.locator('[data-style="swing"] .paper-banner')).toHaveText(
    'Not yet validated. 0 of 100 Swing picks graded live; treat these as a paper trial.',
  )
  await expect(us.locator('[data-style="position"] .paper-banner')).toHaveText(
    'Validated on backtest only. 0 of 50 Position picks graded live.',
  )
  // a pick without a stored cost or factors still shows what it has
  await expect(usCard(page, 'MSFT')).toContainText('No catalysts inside the hold')
  await expect(usCard(page, 'MSFT')).not.toContainText('round trip')
})

test('a pick card says how to place the buy and its stop', async ({ page }) => {
  const { runId } = await seedPicksRun()
  // log_adv20 under the liquid line, so no market-order note; a 2% daily range gives a 0.5% buffer
  await seedFeatures(runId, 'F', 'stock', { atr_14_pct: 0.02, log_adv20: Math.log1p(5e6) })
  await seedPick(runId, { symbol: 'F', market: 'US', style: 'swing', horizon: 10, rank: 2, exitBy: '2026-11-10', entry: 12, stop: 11, riskLevel: 'low', maxPct: 5 })
  await seedPrediction(runId, 'F', 10, { q10: -0.04, q50: 0.03, q90: 0.1, p: 0.6 })
  await page.goto('/picks')
  const guide = page.locator('[data-panel="us"] article.pick[data-symbol="F"] .order-guide')
  await expect(guide).toContainText('How to place it')
  await expect(guide).toContainText(/Limit buy \d+ sh at US\$12\.06 · (Day order|set it to expire at the end of the next trading day)/)
  await expect(guide).toContainText(/Then a stop-limit sell \d+ sh: stop US\$11\.00, limit US\$10\.89, expiry 90 days/)
  await expect(guide).toContainText('A stop-limit won’t fill if the price gaps below its limit')
  // the same buy as one bracket: take-profit at the top of the range, US$12 × 1.10
  await expect(guide).toContainText(
    /Or as one bracket order: limit buy \d+ sh at US\$12\.06 · (Day order|set it to expire at the end of the next trading day), take profit US\$13\.20 \(\+9%\), stop loss US\$11\.00 \(−9%\)/,
  )
  await expect(guide).toContainText('A bracket’s stop loss sells at market once hit')
  await expect(page.getByText("Order guidance is a rule of thumb for Wealthsimple's order types, not a price forecast.")).toHaveCount(1)
})

test('a disabled market shows its gate reason and still lists verdicts', async ({ page }) => {
  const { runId } = await seedPicksRun()
  // written before a retrain turned the gate off: the page goes by the active model's gate
  await seedPick(runId, {
    symbol: 'RY.TO',
    market: 'TSX',
    style: 'swing',
    horizon: 10,
    rank: 1,
    exitBy: '2026-11-10',
    entry: 180,
    stop: 170,
    riskLevel: 'low',
    maxPct: 5,
  })
  await page.goto('/picks')
  await page.getByRole('tab', { name: 'TSX · 0' }).click()
  const tsx = page.locator('[data-panel="tsx"]')
  await expect(tsx.getByText('No TSX picks today: model check failed')).toBeVisible()
  await expect(tsx).toContainText('only 12 backtest picks (needs 30)')
  await expect(tsx).toContainText('Watchlist verdicts and holding actions still run.')
  await expect(tsx.locator('article.pick')).toHaveCount(0)
  // the run's verdicts sit once, under both markets
  const row = page.locator('.verdict', { hasText: 'TD.TO' })
  await expect(row.locator('.chip.neutral')).toHaveText('No clear edge') // one name per verdict, as on the Watchlist
  await expect(row).toContainText('picks off for TSX this run')
})

test("a watched stock's Avoid for the model rank gives the rank sentence, then the check's numbers", async ({ page }) => {
  const { runId } = await seedPicksRun()
  await seedVerdict(runId, {
    symbol: 'AKAN',
    assetType: 'stock',
    verdict: 'avoid',
    reasons: ['model rank: bottom 1% of 3,712 US stocks'],
    details: { rule: 'rank', pct: 0.004, scored: 3712, market_picks_enabled: true },
  })
  await seedAvoidCheck({ stats: { rel_21: -0.036, rel_63: -0.0832, beat_21: 0.35, beat_all_21: 0.45 } })
  await page.goto('/picks')
  const row = page.locator('.verdict', { hasText: 'AKAN' })
  await expect(row.locator('.chip')).toHaveText('Avoid')
  await expect(row.locator('span.sub').last()).toHaveText(
    'Bottom 1% of the model’s ranking of 3,712 US stocks. In testing, stocks flagged this way trailed the average US stock ' +
      'by 3.6% over a month and 8.3% over three months, and 35% of them beat the S&P 500 (all stocks: 45%).',
  )
})

test("a run with no picks shows the run's best chance against the 58% bar, and why", async ({ page }) => {
  const runId = await seedRun({ kind: 'pre_open', status: 'success', published: true, finished: hourAgo() })
  await seedModel('stock_us', { picks_enabled: true })
  await seedPrediction(runId, 'AAPL', 21, { q10: -0.05, q50: 0.01, q90: 0.06, p: 0.527 })
  await seedPrediction(runId, 'AAPL', 63, { q10: -0.05, q50: 0.01, q90: 0.06, p: 0.49 })
  await page.goto('/picks')
  await expect(page.getByRole('heading', { name: 'No picks today', level: 2 })).toBeVisible()
  await expect(
    page.getByText('The best chance of beating the market was US 52.7% vs SPY; a pick needs 58%. Nothing has enough evidence to buy.'),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: "See the watchlist's verdicts" })).toHaveAttribute('href', '/watchlist')
  await page.getByRole('link', { name: 'Why?' }).click()
  const why = page.locator('#picks-why')
  await expect(why).toBeInViewport()
  await expect(why.locator('.stat')).toHaveText(['Best chance today52.7%vs SPY', 'A pick needs58%', 'And a backtest of30 picks'])
  await expect(why).toContainText('52.7% is close to a coin flip. There is no clear edge today.')
  await expect(why).toContainText('a pick needs a chance of at least 58%')
  await expect(why.locator('[data-market="us"]')).toHaveText('USNothing cleared the bar this run.')
  await expect(why.locator('[data-market="tsx"]')).toHaveText('TSXNo trained model yet.')
  await expect(page.getByRole('tablist', { name: 'Market' })).toHaveCount(0)
  await expect(page.locator('article.pick')).toHaveCount(0)
})

test('an exited pick shows in the Exit early card', async ({ page }) => {
  const earlier = await seedRun({ kind: 'pre_open', status: 'success', published: true, finished: new Date(Date.now() - 3 * 86_400_000).toISOString() })
  const exited = await seedPick(earlier, {
    symbol: 'NVDA',
    market: 'US',
    style: 'swing',
    horizon: 10,
    rank: 2,
    exitBy: '2026-11-03',
    entry: 180,
    stop: 166,
    riskLevel: 'high',
    maxPct: 1.5,
    status: 'exited_early',
  })
  await seedPicksRun()
  await seedOutcome(exited, { exitPrice: 174.24, exitReason: 'exit_early', ret: -0.032, benchRet: 0.004, beat: false })
  await page.goto('/picks')
  const card = page.locator('#exit-early-us')
  await expect(card.getByRole('heading', { name: 'Exit early' })).toBeVisible()
  await expect(card.locator('.verdict')).toHaveCount(1)
  await expect(card).toContainText('NVDA')
  await expect(card).toContainText('Swing · 10d')
  await expect(card).toContainText('P fell to 0.42 or below · exited at US$174.24 · −3.2%')
  // none for TSX, so its card is hidden
  await expect(page.locator('#exit-early-tsx')).toHaveCount(0)
})

test('with TSX picks only the page opens on TSX, and an early exit shows above the tabs whichever is open', async ({ page }) => {
  const earlier = await seedRun({ kind: 'pre_open', status: 'success', published: true, finished: new Date(Date.now() - 3 * 86_400_000).toISOString() })
  const exited = await seedPick(earlier, {
    symbol: 'NVDA', market: 'US', style: 'swing', horizon: 10, rank: 2,
    exitBy: '2026-11-03', entry: 180, stop: 166, riskLevel: 'high', maxPct: 1.5, status: 'exited_early',
  })
  const runId = await seedRun({ kind: 'pre_close', status: 'success', published: true, finished: hourAgo() })
  await seedModel('stock_us', { picks_enabled: true })
  await seedModel('stock_tsx', { picks_enabled: true })
  await seedPrediction(runId, 'RY.TO', 63, { q10: -0.02, q50: 0.04, q90: 0.1, p: 0.62 })
  await seedPick(runId, {
    symbol: 'RY.TO', market: 'TSX', style: 'position', horizon: 63, rank: 1,
    exitBy: '2027-01-19', entry: 140, stop: 120, riskLevel: 'medium', maxPct: 3,
  })
  await seedOutcome(exited, { exitPrice: 174.24, exitReason: 'exit_early', ret: -0.032, benchRet: 0.004, beat: false })
  await page.goto('/picks')
  const market = page.getByRole('tablist', { name: 'Market' })
  await expect(market.getByRole('tab', { name: 'TSX · 1' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('[data-panel="tsx"] article.pick', { hasText: 'RY.TO' })).toBeVisible()
  await expect(page.locator('[data-panel="us"]')).toBeHidden()
  // the US exit is on screen although the US tab is not open, headed by its market
  const exit = page.locator('#exit-early-us')
  await expect(exit).toBeVisible()
  await expect(exit.getByRole('heading', { name: 'Exit early US' })).toBeVisible()
  await expect(exit).toContainText('NVDA')
  await market.getByRole('tab', { name: 'US · 0' }).click()
  await expect(exit).toBeVisible()
  await expect(page.locator('[data-panel="us"]').getByText('No US picks today', { exact: true })).toBeVisible()
})

test('I bought this saves a buy linked to the pick', async ({ page }) => {
  const { pickId } = await seedPicksRun()
  await page.goto('/picks')
  await usCard(page, 'AAPL').getByRole('button', { name: 'I bought this' }).click()
  const drawer = page.getByRole('dialog', { name: 'Add a buy' })
  await expect(drawer.getByText('Linked to the AAPL pick')).toBeVisible()
  await expect(drawer.getByLabel('Symbol')).toHaveValue('AAPL')
  await expect(drawer.getByLabel('Account')).toHaveValue('tfsa')
  await expect(drawer.getByLabel('Price (USD)')).toHaveValue('229.5')
  await drawer.getByLabel('Quantity').fill('2')
  await drawer.getByRole('button', { name: 'Save buy' }).click()
  await expect(page.getByText('Buy saved: 2 AAPL in TFSA')).toBeVisible()
  const [lot] = await sql`select pick_id from lots where symbol = 'AAPL' order by id desc limit 1`
  expect(Number(lot.pick_id)).toBe(pickId)
})

test('a buy whose symbol was changed is not linked to the pick', async ({ page }) => {
  await seedPicksRun()
  await page.goto('/picks')
  await usCard(page, 'MSFT').getByRole('button', { name: 'I bought this' }).click()
  const drawer = page.getByRole('dialog', { name: 'Add a buy' })
  await drawer.getByLabel('Symbol').fill('AAPL')
  await expect(drawer.getByText('Linked to the MSFT pick')).toHaveCount(0)
  await drawer.getByLabel('Quantity').fill('1')
  await drawer.getByRole('button', { name: 'Save buy' }).click()
  await expect(page.getByText('Buy saved: 1 AAPL in TFSA')).toBeVisible()
  const [lot] = await sql`select pick_id from lots where symbol = 'AAPL' order by id desc limit 1`
  expect(lot.pick_id).toBeNull()
})

test('the nav links to Picks', async ({ page }) => {
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Main' })
  // the brand, then every page in order
  await expect(sidebar.getByRole('link')).toHaveText([/ADVISOR/, 'Today', 'Portfolio', 'Day trade', 'Runners', '+5% Chance', 'Model top 10', 'Spike watch', 'Pre & after hours', 'Pre-market movers', 'Breakouts', 'Picks', 'History', 'Invest', 'Watchlist', 'Sources', 'Settings'])
  await sidebar.getByRole('link', { name: 'Picks' }).click()
  await expect(page.getByRole('heading', { name: "Today's Picks", level: 1 })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Picks' })).toHaveAttribute('aria-current', 'page')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('Picks is a tab, and the page is no wider than the screen', async ({ page }) => {
    await seedPicksRun()
    await page.goto('/')
    const tabs = page.getByRole('navigation', { name: 'Main' }).last()
    await tabs.getByRole('link', { name: 'Picks' }).click()
    await expect(page.getByRole('heading', { name: "Today's Picks", level: 1 })).toBeVisible()
    await expect(tabs.getByRole('link', { name: 'Picks' })).toHaveAttribute('aria-current', 'page')
    await expect(usCard(page, 'AAPL')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)  })
})
