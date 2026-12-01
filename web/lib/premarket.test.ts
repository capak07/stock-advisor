import { describe, expect, it } from 'vitest'
import { premarketLine, type PremarketReading } from './premarket'

const reading = (over: Partial<PremarketReading> = {}): PremarketReading => ({
  premarketStatus: 'priced',
  premarketMove: 0.123,
  premarketAt: '2026-12-01T13:25:00Z', // 8:25 AM in New York
  ...over,
})

describe('premarketLine', () => {
  it('gives a priced move with its sign, one decimal and the New York time', () => {
    expect(premarketLine(reading())).toBe('Pre-market +12.3% at 8:25 AM')
    expect(premarketLine(reading({ premarketMove: -0.084, premarketAt: '2026-12-01T13:24:00Z' }))).toBe(
      'Pre-market −8.4% at 8:24 AM',
    )
    expect(premarketLine(reading({ premarketMove: 0 }))).toBe('Pre-market 0.0% at 8:25 AM')
  })
  it('reads the time on the New York clock in summer too', () => {
    expect(premarketLine(reading({ premarketAt: '2026-07-01T12:25:00Z' }))).toBe('Pre-market +12.3% at 8:25 AM')
  })
  it('says no trades and unavailable apart', () => {
    expect(premarketLine(reading({ premarketStatus: 'no_trades', premarketMove: null, premarketAt: null }))).toBe(
      'No pre-market trades',
    )
    expect(premarketLine(reading({ premarketStatus: 'failed', premarketMove: null, premarketAt: null }))).toBe(
      'Pre-market price unavailable',
    )
  })
  it('reads a priced row without a move as unavailable, and leaves the time out without one', () => {
    expect(premarketLine(reading({ premarketMove: null }))).toBe('Pre-market price unavailable')
    expect(premarketLine(reading({ premarketAt: null }))).toBe('Pre-market +12.3%')
  })
  it('gives no line without a status (rows from before the pre-market reading)', () => {
    expect(premarketLine(reading({ premarketStatus: null, premarketMove: null, premarketAt: null }))).toBeNull()
  })
})
