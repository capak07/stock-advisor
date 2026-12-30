import { describe, expect, it } from 'vitest'
import {
  NOTES,
  SMALL_FLOAT_RECORD,
  alertsOf,
  alertsTallyLine,
  byHigh,
  checkLine,
  dayList,
  endLabel,
  endPct,
  highPct,
  isLiveNow,
  isMissingBreakouts,
  isMissingFloats,
  isSmallFloat,
  lastAsOf,
  listsLine,
  recordRows,
  recordTally,
  seenLine,
  smallFloatLine,
  smallFloatTallyLine,
  tallyLine,
  type BreakoutAlert,
  type BreakoutDay,
  type BreakoutsData,
} from './breakout-alerts'

/** 2026-12-22 is a Tuesday; New York is UTC-5. */
function alert(over: Partial<BreakoutAlert> = {}): BreakoutAlert {
  return {
    day: '2026-12-22',
    symbol: 'EZGO',
    seenAt: '2026-12-22T14:37:05+00:00',
    crossedAt: '2026-12-22T14:37:00+00:00',
    listed: true,
    lists: 'Spike watch / Flag',
    open: 2.46,
    prevClose: 2.4,
    alertPrice: 2.95,
    move: 0.199,
    dollars: 8_000_000,
    highAfter: 5.9,
    highAt: '2026-12-22T17:45:00+00:00',
    lastPrice: 5.31,
    lastAt: '2026-12-22T19:00:00+00:00',
    close: null,
    settledAt: null,
    floatShares: null,
    floatValue: null,
    floatSource: null,
    ...over,
  }
}

function day(over: Partial<BreakoutDay> = {}): BreakoutDay {
  return {
    day: '2026-12-22',
    firstCheckAt: '2026-12-22T14:30:45+00:00',
    lastCheckAt: '2026-12-22T15:41:10+00:00',
    checks: 70,
    watched: 84,
    movers: 12,
    answered: 50,
    asked: 52,
    note: null,
    ...over,
  }
}

describe('a day’s alerts', () => {
  it('are in order: seen first, then the earlier first bar close, then symbol', () => {
    const data: BreakoutsData = {
      days: [day()],
      alerts: [
        alert({ symbol: 'LATE', seenAt: '2026-12-22T14:40:00+00:00' }),
        alert({ symbol: 'NOBAR', crossedAt: null }),
        alert({ symbol: 'BBB' }),
        alert({ symbol: 'AAA' }),
        alert({ symbol: 'EARLY', crossedAt: '2026-12-22T14:33:00+00:00' }),
        alert({ symbol: 'OTHER', day: '2026-12-21' }),
      ],
    }
    expect(alertsOf(data, '2026-12-22').map((a) => a.symbol)).toEqual(['EARLY', 'AAA', 'BBB', 'NOBAR', 'LATE'])
  })
})

describe('a day’s alerts by their high', () => {
  it('are highest since the alert first (as a percent of the alert price), no reading last, ties in time order', () => {
    const list = [
      alert({ symbol: 'MID', highAfter: 3.6 }),
      alert({ symbol: 'NONE', highAfter: null }),
      alert({ symbol: 'TOP', highAfter: 5.9, seenAt: '2026-12-22T15:10:00+00:00' }),
      alert({ symbol: 'TIE2', highAfter: 3.1, seenAt: '2026-12-22T14:50:00+00:00' }),
      alert({ symbol: 'TIE1', highAfter: 3.1, seenAt: '2026-12-22T14:40:00+00:00' }),
      alert({ symbol: 'PCT', alertPrice: 1.0, highAfter: 2.5 }), // +150%, on a lower price than TOP's US$5.90
    ]
    expect(byHigh(list).map((a) => a.symbol)).toEqual(['PCT', 'TOP', 'MID', 'TIE1', 'TIE2', 'NONE'])
    expect(list[0].symbol).toBe('MID') // the list given is left as it was
  })
})

describe('the day’s list', () => {
  it('keeps the order the alerts came in while the day’s checks go on, and is by the high once the day is over', () => {
    const list = [
      alert({ symbol: 'THIRD', highAfter: 4.0, seenAt: '2026-12-22T14:50:00+00:00' }),
      alert({ symbol: 'FIRST', highAfter: 3.0 }),
      alert({ symbol: 'SECOND', highAfter: 5.9, seenAt: '2026-12-22T14:40:00+00:00' }),
    ]
    expect(dayList(list, true).map((a) => a.symbol)).toEqual(['FIRST', 'SECOND', 'THIRD'])
    expect(dayList(list, false).map((a) => a.symbol)).toEqual(['SECOND', 'THIRD', 'FIRST'])
    expect(list[0].symbol).toBe('THIRD') // the list given is left as it was
  })
})

describe('an alert’s lines', () => {
  it('call the last price the price now while the day’s checks go on, and give its time only when it is old', () => {
    expect(endLabel(alert(), true)).toBe('Price now')
    expect(endLabel(alert({ close: 2.0 }), true)).toBe('Close')
    const lastCheckAt = '2026-12-22T15:41:10+00:00'
    expect(lastAsOf(alert({ lastAt: '2026-12-22T15:40:50+00:00' }), lastCheckAt)).toBeNull()
    expect(lastAsOf(alert({ lastAt: '2026-12-22T15:38:10+00:00' }), lastCheckAt)).toBeNull() // three minutes: not old yet
    expect(lastAsOf(alert({ lastAt: '2026-12-22T15:36:00+00:00' }), lastCheckAt)).toBe('10:36 AM')
    expect(lastAsOf(alert({ lastAt: null }), lastCheckAt)).toBeNull()
  })

  it('count the high and the end from the alert price', () => {
    expect(highPct(alert())).toBeCloseTo(5.9 / 2.95 - 1)
    expect(highPct(alert({ highAfter: null }))).toBeNull()
    expect(endPct(alert())).toBeCloseTo(5.31 / 2.95 - 1)
    expect(endLabel(alert())).toBe('Last')
    const settled = alert({ close: 2.0, settledAt: '2026-12-23T14:31:00+00:00' })
    expect(endPct(settled)).toBeCloseTo(2.0 / 2.95 - 1)
    expect(endLabel(settled)).toBe('Close')
    expect(endPct(alert({ lastPrice: null }))).toBeNull()
  })

  it('say the first bar close only when it was more than a minute before the check', () => {
    expect(seenLine(alert())).toBe('9:37 AM')
    expect(seenLine(alert({ crossedAt: '2026-12-22T14:33:00+00:00' }))).toBe('9:37 AM · first bar close 9:33 AM')
    expect(seenLine(alert({ crossedAt: null }))).toBe('9:37 AM')
  })

  it('name the lists, or say it was on none', () => {
    expect(listsLine(alert())).toBe('Spike watch / Flag')
    expect(listsLine(alert({ listed: false, lists: null }))).toBe('Not on a morning list')
  })
})

describe('the check line', () => {
  it('says the last check, the counts and any problem', () => {
    expect(checkLine(day())).toBe('Last check 10:41 AM · 84 list stocks · 12 Alpaca movers · Yahoo answered 50 of 52')
    expect(checkLine(day({ watched: 1, movers: 1, note: 'Alpaca movers: HTTP 500' }))).toBe(
      'Last check 10:41 AM · 1 list stock · 1 Alpaca mover · Yahoo answered 50 of 52 · Alpaca movers: HTTP 500',
    )
  })
})

describe('live', () => {
  it('is a weekday from 9:25 AM to 4:05 PM New York time', () => {
    expect(isLiveNow('2026-12-22T14:24:59Z')).toBe(false)
    expect(isLiveNow('2026-12-22T14:25:00Z')).toBe(true)
    expect(isLiveNow('2026-12-22T21:04:00Z')).toBe(true)
    expect(isLiveNow('2026-12-22T21:05:00Z')).toBe(false)
    expect(isLiveNow('2026-12-26T15:00:00Z')).toBe(false) // a Saturday
  })
})

describe('the record', () => {
  const data: BreakoutsData = {
    days: [day(), day({ day: '2026-12-21' }), day({ day: '2026-12-18' }), day({ day: '2026-12-17' })],
    alerts: [
      alert(),
      alert({ day: '2026-12-21', symbol: 'MON2', seenAt: '2026-12-21T15:00:00+00:00', highAfter: 3.1 }),
      alert({ day: '2026-12-21', symbol: 'MON1', seenAt: '2026-12-21T14:40:00+00:00', highAfter: 3.6 }),
      alert({ day: '2026-12-18', symbol: 'FRI', seenAt: '2026-12-18T14:50:00+00:00', highAfter: 3.0 }),
    ],
  }

  it('takes each earlier day’s first alert, newest first, and skips a day with none', () => {
    const rows = recordRows(data, '2026-12-22')
    expect(rows.map((r) => [r.day, r.first.symbol])).toEqual([
      ['2026-12-21', 'MON1'],
      ['2026-12-18', 'FRI'],
    ])
  })

  it('counts the first alerts whose high reached +20% and their median high', () => {
    const rows = recordRows(data, '2026-12-22')
    const t = recordTally(rows)
    expect(t.days).toBe(2)
    expect(t.up20).toBe(1) // MON1 3.60 is +22%; FRI 3.00 is +1.7%
    expect(t.medianHigh).toBeCloseTo((3.6 / 2.95 - 1 + (3.0 / 2.95 - 1)) / 2)
    expect(tallyLine(rows)).toBe('Since Dec 18, the first alert’s high reached +20% on 1 of 2 days; median high +12%.')
    expect(tallyLine([])).toBeNull()
  })

  it('keeps every alert of each earlier day, highest since its alert first, and the day’s first alert by time', () => {
    const six = [6, 5, 4, 3, 2, 1].map((i) =>
      alert({ day: '2026-12-21', symbol: `S${i}`, seenAt: `2026-12-21T14:4${i}:00+00:00`, highAfter: 3 + i / 10 }),
    )
    const rows = recordRows({ days: [day({ day: '2026-12-21' })], alerts: six }, '2026-12-22')
    expect(rows[0].alerts.map((a) => a.symbol)).toEqual(['S6', 'S5', 'S4', 'S3', 'S2', 'S1'])
    expect(rows[0].first.symbol).toBe('S1')
    expect(recordRows(data, '2026-12-22').map((r) => r.alerts.map((a) => a.symbol))).toEqual([['MON1', 'MON2'], ['FRI']])
  })

  it('counts every record alert whose high reached +20% and their median high', () => {
    // MON1 3.60 is +22%, MON2 3.10 is +5.1%, FRI 3.00 is +1.7%
    expect(alertsTallyLine(recordRows(data, '2026-12-22'))).toBe(
      'Every alert: 1 of 3 reached +20% after the alert; median high +5%.',
    )
    expect(alertsTallyLine([])).toBeNull()
  })
})

describe('a small float', () => {
  it('is a float worth under US$5M at the last close; no reading is none', () => {
    expect(isSmallFloat(alert({ floatShares: 1_000_000, floatValue: 4_999_999, floatSource: 'yahoo' }))).toBe(true)
    expect(isSmallFloat(alert({ floatShares: 1_000_000, floatValue: 5_000_000, floatSource: 'yahoo' }))).toBe(false)
    expect(isSmallFloat(alert({ floatShares: 1_000_000, floatValue: null, floatSource: 'yahoo' }))).toBe(false) // no last close
    expect(isSmallFloat(alert())).toBe(false) // stored before the readings existed
  })

  it('has a line with its shares and what they were worth, as the email says it', () => {
    const line = (floatShares: number | null, floatValue: number | null) =>
      smallFloatLine(alert({ floatShares, floatValue, floatSource: 'yahoo' }))
    expect(line(1_190_000, 3_094_000)).toBe(
      'Small float: about 1.1M shares free to trade, worth US$3.0M at the last close.',
    )
    expect(line(812_400, 640_000)).toBe('Small float: about 812.4K shares free to trade, worth US$640.0K at the last close.')
    expect(line(1_200_000_000, 4_999_999)).toBe('Small float: about 1.2B shares free to trade, worth US$4.9M at the last close.')
    expect(line(1_000_000, 4_970_000)).toContain('worth US$4.9M') // cut, not rounded: never the limit itself
    expect(line(999_960, 950)).toBe('Small float: about 999.9K shares free to trade, worth US$950 at the last close.')
    expect(line(3_000_000, 2_099_999.9999999998)).toContain('worth US$2.1M') // a float's noise is not cut
    expect(line(3_100_000, 3_100_000)).toContain('about 3.1M shares free to trade, worth US$3.1M')
    expect(line(2_000_000, 5_000_000)).toBeNull()
    expect(line(null, 3_000_000)).toBeNull()
    expect(smallFloatLine(alert())).toBeNull()
  })

  it('has the replay’s figures and a note, the last note kept last', () => {
    expect(SMALL_FLOAT_RECORD).toBe(
      'In a replay of Oct 1 to Dec 21 2026 (828 alerts with a float reading), alerts with a float worth under US$5M at the last close reached +20% above the alert price on 38%, the others on 22%; they also closed lower (typically 6% under the alert price, against 3% under). Past days, not a forecast.',
    )
    expect(NOTES.filter((n) => n.includes('Small float'))).toHaveLength(1)
    expect(NOTES[NOTES.length - 1]).toBe('Rule matches, not recommendations. Past days, not a forecast. Nothing is ordered.')
  })

  it('is counted in the record beside the other alerts with a float reading', () => {
    const small = { floatShares: 1_000_000, floatValue: 2_000_000, floatSource: 'yahoo' as const }
    const large = { floatShares: 9_000_000, floatValue: 20_000_000, floatSource: 'saved' as const }
    const on = (symbol: string, over: Partial<BreakoutAlert>) => alert({ day: '2026-12-21', symbol, ...over })
    const rows = (alerts: BreakoutAlert[]) => recordRows({ days: [day({ day: '2026-12-21' })], alerts }, '2026-12-22')
    expect(
      smallFloatTallyLine(
        rows([
          on('S1', { ...small, highAfter: 2.95 * 1.2 }), // +20% exactly counts
          on('S2', { ...small, highAfter: 3.0 }),
          on('S3', { ...small, highAfter: null }), // no high read: not counted
          on('L1', { ...large, highAfter: 5.9 }),
          on('L2', { ...large, highAfter: 3.0 }),
          on('L3', { ...large, highAfter: 3.1 }),
          on('OLD', { highAfter: 5.9 }), // no reading: in neither count
          on('NOCLOSE', { floatShares: 1_000_000, floatSource: 'yahoo', highAfter: 5.9 }), // a float, no value
        ]),
      ),
    ).toBe('Small float: 1 of 2 reached +20% after the alert; the others with a float reading, 1 of 3.')
    expect(smallFloatTallyLine(rows([on('OLD', {})]))).toBeNull()
    // never "0 of 0": no small float with a high read is no line, and no other reading ends the sentence early
    expect(smallFloatTallyLine(rows([on('L1', large), on('S3', { ...small, highAfter: null })]))).toBeNull()
    expect(smallFloatTallyLine(rows([on('S1', small), on('S2', { ...small, highAfter: 3.0 }), on('OLD', {})]))).toBe(
      'Small float: 1 of 2 reached +20% after the alert.',
    )
    expect(smallFloatTallyLine([])).toBeNull()
  })

  it('is not readable before migration 0047: a missing column naming a float one', () => {
    expect(isMissingFloats({ code: '42703', message: 'column breakout_alerts.float_shares does not exist' })).toBe(true)
    expect(isMissingFloats({ code: '42703', message: 'column breakout_alerts.lists does not exist' })).toBe(false)
    expect(isMissingFloats({ code: '500', message: 'float_shares' })).toBe(false)
    expect(isMissingFloats(null)).toBe(false)
  })
})

describe('missing tables', () => {
  it('are a missing-table error naming the Breakouts tables', () => {
    expect(isMissingBreakouts({ code: '42P01', message: 'relation "breakout_days" does not exist' })).toBe(true)
    expect(isMissingBreakouts({ code: 'PGRST205', message: "Could not find the table 'public.breakout_days'" })).toBe(true)
    expect(isMissingBreakouts({ code: '42P01', message: 'relation "lots" does not exist' })).toBe(false)
    expect(isMissingBreakouts(null)).toBe(false)
  })
})
