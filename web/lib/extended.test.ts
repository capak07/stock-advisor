import { describe, expect, it } from 'vitest'
import type { NowQuote } from './spikes-now'
import { fromCloseLine } from './extended'

describe('fromCloseLine', () => {
  const quote = (fromClose?: { close: number; session: 'pre' | 'day' | 'post' }): NowQuote => ({
    price: 0.5553,
    dayHigh: null,
    open: null,
    at: '2026-12-09T00:55:00Z',
    ...(fromClose ? { fromClose } : {}),
  })

  it("measures the latest trade from its close, in a broker's words for the session", () => {
    const after = fromCloseLine(quote({ close: 0.399, session: 'post' }))
    expect(after?.text).toBe('+39.2% after hours')
    expect(after?.change).toBeCloseTo(0.5553 / 0.399 - 1, 10)
    expect(after?.title).toBe("From the day's close")
    expect(fromCloseLine(quote({ close: 0.617, session: 'pre' }))).toMatchObject({ text: '\u221210.0% pre-market', title: 'From the last close' })
    expect(fromCloseLine(quote({ close: 0.5553, session: 'day' }))).toMatchObject({ change: 0, text: '0.0% today', title: 'From the previous close' })
  })

  it('gives none without a close', () => {
    expect(fromCloseLine(quote())).toBeNull()
  })

  it("names the day of a regular-session trade from a day before today, New York time", () => {
    // the quote's trade is Tue 2026-12-08, 10:00 AM New York; a day's session that is not today's is named
    const tue = { ...quote({ close: 0.5, session: 'day' }), at: '2026-12-08T15:00:00Z' }
    expect(fromCloseLine(tue, '2026-12-08')?.text).toBe('+11.1% today')
    expect(fromCloseLine(tue, '2026-12-09')?.text).toBe('+11.1% on Tue')
    expect(fromCloseLine(tue)?.text).toBe('+11.1% today')
    // the extended sessions keep their names
    expect(fromCloseLine(quote({ close: 0.5, session: 'post' }), '2026-12-09')?.text).toBe('+11.1% after hours')
  })
})
