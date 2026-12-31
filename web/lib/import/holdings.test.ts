import { describe, expect, it } from 'vitest'
import type { SplitEvent } from '../portfolio/splits'
import type { Trade } from '../portfolio/types'
import { parseCsv } from './csv'
import { isHoldingsReport, readHoldingsReport, type HeldPosition } from './holdings'

// Wealthsimple's holdings report, header as exported (four blank columns before Date); account numbers made up
const HEADER =
  'Account Name,Account Type,Account Classification,Account Number,Symbol,Exchange,MIC,Name,Security Type,Quantity,Position Direction,Market Price,Market Price Currency,Book Value (CAD),Book Value Currency (CAD),Book Value (Market),Book Value Currency (Market),Market Value,Market Value Currency,Market Unrealized Returns,Market Unrealized Returns Currency,,,,Date'
const BONK = 'Crypto,Crypto,Trade,AAAA00000CAD,BONK,,,Bonk,CRYPTOCURRENCY,95934743,LONG,4.28956E-06,CAD,500,CAD,500,CAD,411.3481641,CAD,-88.65183592,CAD,,,,10/27/2026'
const VEEA = 'TFSA,TFSA,Trade,BBBB00000CAD,VEEA,NASDAQ,XNAS,Veea Inc.,EQUITY,118,LONG,6,USD,986.36,CAD,678.4977517,USD,708,USD,29.50224834,USD,,,,10/27/2026'
const XRPN = 'TFSA,TFSA,Trade,BBBB00000CAD,XRPN,NASDAQ,XNAS,Evernorth Holdings Inc.,EQUITY,10.147,LONG,15.115,USD,699.97,CAD,481.6610035,USD,153.371905,USD,-328.2890985,USD,,,,10/27/2026'
const RCI = 'TFSA,TFSA,Trade,BBBB00000CAD,RCI.B,TSX,XTSE,Rogers Communications Inc.,EQUITY,4,LONG,52.10,CAD,200,CAD,200,CAD,208.4,CAD,8.4,CAD,,,,10/27/2026'

const TODAY = '2026-10-27'
const report = (...lines: string[]) => parseCsv([HEADER, ...lines].join('\r\n'))
const read = (lines: string[], held: HeldPosition[] = [], rateFrom: string | null = '2017-01-03', existing: Trade[] = []) =>
  readHoldingsReport(report(...lines), { today: TODAY, held, rateFrom, existing })
const holding = (p: Partial<HeldPosition> & Pick<HeldPosition, 'account' | 'symbol' | 'qty' | 'costCad'>): HeldPosition => ({
  assetType: p.account === 'crypto' ? 'crypto' : 'stock',
  lastClose: null,
  splits: [],
  ...p,
})

describe('isHoldingsReport', () => {
  it("knows Wealthsimple's holdings report by its header", () => {
    expect(isHoldingsReport(parseCsv(HEADER)[0])).toBe(true)
    expect(isHoldingsReport(['Date', 'Activity Type', 'Symbol', 'Quantity', 'Price', 'Account'])).toBe(false)
  })
})

describe('readHoldingsReport', () => {
  it('reads every position as a buy on the report date when nothing is recorded', () => {
    const rows = read([BONK, VEEA, RCI])
    expect(rows.map((r) => [r.line, r.status, r.reason])).toEqual([
      [2, 'ready', 'New position.'],
      [3, 'ready', 'New position.'],
      [4, 'ready', 'New position.'],
    ])
    const [bonk, veea, rci] = rows.map((r) => r.trade!)
    expect(bonk).toMatchObject({ side: 'buy', account: 'crypto', assetType: 'crypto', symbol: 'BONK', qty: 95934743, day: TODAY, fxRate: null })
    expect(bonk.qty * bonk.price).toBeCloseTo(500, 9)
    expect(veea).toMatchObject({ side: 'buy', account: 'tfsa', assetType: 'stock', symbol: 'VEEA', qty: 118, day: TODAY })
    expect(veea.price).toBeCloseTo(678.4977517 / 118, 9)
    expect(veea.fxRate).toBeCloseTo(1.4537, 4) // the book values' own rate: 986.36 / 678.4977517
    expect(veea.qty * veea.price * veea.fxRate!).toBeCloseTo(986.36, 6)
    expect(rci).toMatchObject({ symbol: 'RCI-B.TO', qty: 4, price: 50, fxRate: null })
  })

  it('records a larger position as a buy whose cost is the rise in book value', () => {
    const [row] = read([VEEA], [holding({ account: 'tfsa', symbol: 'VEEA', qty: 100, costCad: 800 })])
    expect([row.status, row.reason]).toEqual(['ready', 'Up from 100.'])
    const t = row.trade!
    expect(t).toMatchObject({ side: 'buy', qty: 18, day: TODAY })
    expect(t.qty * t.price * t.fxRate!).toBeCloseTo(186.36, 6) // so the recorded cost matches 986.36
  })

  it('asks for a transfer to be added by hand, never a split: the quantity moved but the book value did not follow', () => {
    const rows = read(
      [VEEA, XRPN],
      [
        holding({ account: 'tfsa', symbol: 'VEEA', qty: 100, costCad: 1200 }),
        holding({ account: 'tfsa', symbol: 'XRPN', qty: 40, costCad: 600 }),
      ],
    )
    expect(rows.map((r) => [r.status, r.reason, r.trade])).toEqual([
      ['error', "VEEA (TFSA) rose from 100 but its book value didn't. If it split, add nothing: the next run counts it. Add a transfer in under Buy.", null],
      ['error', "XRPN (TFSA) fell from 40 but its book value didn't. If it split, add nothing: the next run counts it. Add a transfer out under Sell.", null],
    ])
    const [coin] = read([BONK], [holding({ account: 'crypto', symbol: 'BONK', qty: 90000000, costCad: 600 })])
    expect(coin.reason).toBe("BONK (Crypto) rose from 90,000,000 but its book value didn't. Add a transfer in under Buy.") // runs count no coin's split
  })

  it('shows recorded quantities as quantities, and reads a rounded report quantity as no change', () => {
    const [up] = read([VEEA], [holding({ account: 'tfsa', symbol: 'VEEA', qty: 0.1 + 0.2, costCad: 2 })])
    expect(up.reason).toBe('Up from 0.3.')
    const [same] = read([XRPN], [holding({ account: 'tfsa', symbol: 'XRPN', qty: 10.14723, costCad: 699.9 })])
    expect([same.status, same.reason]).toEqual(['duplicate', 'No change since it was recorded.']) // the report prints 10.147
  })

  it('refuses a report older than the trades recorded for a position', () => {
    const later: Trade = { side: 'buy', account: 'tfsa', symbol: 'VEEA', assetType: 'stock', qty: 18, price: 6, currency: 'USD', fxRateCad: 1.4, day: '2026-10-29' }
    const rows = readHoldingsReport(report(VEEA, RCI), {
      today: '2026-10-30',
      held: [holding({ account: 'tfsa', symbol: 'VEEA', qty: 118, costCad: 986.36 }), holding({ account: 'tfsa', symbol: 'GONE', qty: 3, costCad: 90 })],
      rateFrom: '2017-01-03',
      existing: [later, { ...later, symbol: 'GONE', day: '2026-10-28' }],
    })
    expect(rows.map((r) => [r.line, r.status, r.reason])).toEqual([
      [2, 'error', 'VEEA (TFSA) has a trade recorded on Oct 29, after this report: import a newer report.'],
      [3, 'ready', 'New position.'],
      [null, 'error', 'GONE (TFSA) has a trade recorded on Oct 28, after this report: import a newer report.'],
    ])
  })

  it('trades nothing for a position in the report twice, as with two accounts of one type', () => {
    const rows = read([VEEA, VEEA.replace('118', '10')], [holding({ account: 'tfsa', symbol: 'VEEA', qty: 128, costCad: 1100 })])
    const twice = 'VEEA (TFSA) is in the report more than once: add its changes under Buy or Sell.'
    expect(rows.map((r) => [r.status, r.reason, r.trade])).toEqual([
      ['error', twice, null],
      ['error', twice, null],
    ])
  })

  it("never sells a recorded position in an account whose report rows couldn't all be read", () => {
    const rows = read(
      [VEEA.replace('VEEA,NASDAQ,XNAS', 'AAPL,NEO,NEOE').replace(/,USD,/g, ',CAD,'), BONK],
      [
        holding({ account: 'tfsa', symbol: 'AAPL', qty: 2, costCad: 600, lastClose: { day: '2026-10-24', close: 250, currency: 'USD' } }),
        holding({ account: 'crypto', symbol: 'ETH', qty: 0.5, costCad: 2000, lastClose: { day: '2026-10-24', close: 5000, currency: 'CAD' } }),
      ],
    )
    expect(rows.map((r) => [r.line, r.status, r.reason])).toEqual([
      [2, 'error', 'Only TSX and US listings can be imported (AAPL trades on NEOE).'],
      [3, 'ready', 'New position.'],
      [null, 'error', "AAPL (TFSA) is not in the report, but some of its TFSA rows couldn't be read, so it isn't sold."],
      [null, 'ready', 'Not in the report: sold at the last close (Oct 24).'],
    ])
  })

  it('names a last close in the wrong currency', () => {
    const rows = read([BONK], [holding({ account: 'crypto', symbol: 'ETH', qty: 0.5, costCad: 2000, lastClose: { day: '2026-10-24', close: 3500, currency: 'USD' } })])
    expect(rows[1].reason).toBe('ETH (Crypto) is not in the report and its last close is in USD, not CAD: add its sell under Sell.')
  })

  it('records a smaller position as a sell at the market price, at the Bank of Canada rate', () => {
    const [row] = read([XRPN], [holding({ account: 'tfsa', symbol: 'XRPN', qty: 20, costCad: 1400 })])
    expect([row.status, row.reason]).toEqual(['ready', 'Down from 20.'])
    expect(row.trade).toMatchObject({ side: 'sell', price: 15.115, fxRate: null, day: TODAY })
    expect(row.trade!.qty).toBeCloseTo(9.853, 9)
  })

  it('sells a position the report no longer lists at its last close, in the accounts the report covers', () => {
    const rows = read(
      [BONK, VEEA],
      [
        holding({ account: 'crypto', symbol: 'ETH', qty: 0.5, costCad: 2000, lastClose: { day: '2026-10-24', close: 5000, currency: 'CAD' } }),
        holding({ account: 'tfsa', symbol: 'GONE', qty: 3, costCad: 90 }),
        holding({ account: 'rrsp', symbol: 'RY.TO', qty: 2, costCad: 300 }), // an account the report doesn't cover
      ],
    )
    expect(rows).toHaveLength(4)
    const [eth, gone] = rows.slice(2)
    expect(eth).toMatchObject({ line: null, status: 'ready' })
    expect(eth.reason).toMatch(/^Not in the report: sold at the last close/)
    expect(eth.trade).toMatchObject({ side: 'sell', account: 'crypto', symbol: 'ETH', qty: 0.5, price: 5000, day: TODAY })
    expect(gone).toMatchObject({ line: null, status: 'error', trade: null })
    expect(gone.reason).toBe('GONE (TFSA) is not in the report and has no stored close: add its sell under Sell.')
  })

  it('adds nothing for a report already recorded', () => {
    const rows = read([BONK, VEEA], [
      holding({ account: 'crypto', symbol: 'BONK', qty: 95934743, costCad: 500 }),
      holding({ account: 'tfsa', symbol: 'VEEA', qty: 118, costCad: 986.36 }),
    ])
    expect(rows.map((r) => [r.status, r.reason, r.trade])).toEqual([
      ['duplicate', 'No change since it was recorded.', null],
      ['duplicate', 'No change since it was recorded.', null],
    ])
  })

  describe('from before a split', () => {
    // 110 held on the report's day, Oct 9; a 1-for-20 split on Oct 12; 5.5 held now
    const split: SplitEvent = { symbol: 'VEEA', day: '2026-10-12', ratio: 0.05, counted: true, account: 'tfsa', before: 110, after: 5.5, yahoo: 5.5, corrected: false, factor: 0.05 }
    const now = holding({ account: 'tfsa', symbol: 'VEEA', qty: 5.5, costCad: 900, splits: [split], lastClose: { day: '2026-10-26', close: 100, currency: 'USD' } })
    const of = (row: string) => row.replace('10/27/2026', '10/09/2026')

    it('compares with what was held that day', () => {
      const same = read([of(VEEA.replace('118', '110'))], [now])
      expect(same.map((r) => [r.status, r.reason, r.trade])).toEqual([['duplicate', 'No change since it was recorded.', null]])
      const [up] = read([of(VEEA)], [now])
      expect([up.status, up.reason]).toEqual(['ready', 'Up from 110.'])
      expect(up.trade!.qty).toBeCloseTo(8)
      const [down] = read([of(VEEA.replace('118', '100').replace('986.36', '800'))], [now])
      expect([down.status, down.reason]).toEqual(['ready', 'Down from 110.'])
      expect(down.trade!.qty).toBeCloseTo(10)
    })

    it('compares a report from after it with what is held now', () => {
      expect(read([VEEA.replace('118', '5.5')], [now])[0].status).toBe('duplicate')
    })

    it('points at the count when the broker rounded the split', () => {
      const [up] = read([VEEA.replace('118', '6').replace('986.36', '900')], [now])
      expect([up.status, up.reason]).toEqual([
        'error',
        'VEEA (TFSA) rose from 5.5 but its book value didn\'t. If your broker rounded its split, use "Correct the count" on My Portfolio. Add a transfer in under Buy.',
      ])
      const [before] = read([of(VEEA.replace('986.36', '900'))], [now])
      expect(before.reason).toContain('If it split, add nothing') // the report is from before that split
    })

    it("sells a position gone from the report in that day's shares, at a close put back on them", () => {
      const [, gone] = read([of(RCI)], [now])
      expect(gone.status).toBe('ready')
      expect(gone.trade).toMatchObject({ side: 'sell', symbol: 'VEEA', day: '2026-10-09' })
      expect(gone.trade!.qty).toBeCloseTo(110)
      expect(gone.trade!.price).toBeCloseTo(5) // US$100 now is US$5 on the old shares
    })
  })

  it("refuses a USD sell when no Bank of Canada rate is stored for the report's day", () => {
    const [row] = read([XRPN], [holding({ account: 'tfsa', symbol: 'XRPN', qty: 20, costCad: 1400 })], null)
    expect(row.status).toBe('error')
    expect(row.reason).toMatch(/^No Bank of Canada rate is stored for 2026-10-27/)
  })

  it('explains the rows it cannot read, and never sells a position because its row was unreadable', () => {
    const rows = read(
      [
        VEEA.replace('LONG', 'SHORT'),
        RCI.replace('TSX,XTSE', 'NEO,NEOE'),
        XRPN.replace('10/27/2026', '10/28/2026'),
        BONK.replace('Crypto,Crypto', 'TFSA,TFSA'),
        RCI.replace(',4,', ',lots,'),
        VEEA.replaceAll('VEEA', 'ABCD'),
        VEEA.replaceAll('VEEA', 'ABCD'),
      ],
      [holding({ account: 'tfsa', symbol: 'VEEA', qty: 118, costCad: 986.36 }), holding({ account: 'tfsa', symbol: 'XRPN', qty: 20, costCad: 1400 })],
    )
    expect(rows.map((r) => [r.line, r.status, r.reason])).toEqual([
      [2, 'error', "A short position can't be imported."],
      [3, 'error', 'Only TSX and US listings can be imported (RCI.B trades on NEOE).'],
      [4, 'error', 'The date is after today.'],
      [5, 'error', 'BONK is a coin, but the account is TFSA.'],
      [6, 'error', 'Can\'t read the quantity "lots".'],
      [7, 'error', 'ABCD (TFSA) is in the report more than once: add its changes under Buy or Sell.'],
      [8, 'error', 'ABCD (TFSA) is in the report more than once: add its changes under Buy or Sell.'],
    ]) // no "not in the report" sells of the recorded VEEA or XRPN
  })
})
