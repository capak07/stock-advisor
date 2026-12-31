import { describe, expect, it } from 'vitest'
import type { SplitEvent } from './portfolio/splits'
import { NO_COUNT, parseCount, splitNote } from './split-form'

const event = (over: Partial<SplitEvent> = {}): SplitEvent => ({
  symbol: 'XYZ',
  day: '2026-01-12',
  ratio: 0.05,
  counted: true,
  account: 'tfsa',
  before: 110,
  after: 5.5,
  yahoo: 5.5,
  corrected: false,
  factor: 0.05,
  ...over,
})

describe('splitNote', () => {
  it('says what a counted split did to the shares', () => {
    expect(splitNote(event())).toBe('1-for-20 split on Jan 12: 110 shares became 5.5.')
    expect(splitNote(event({ ratio: 10, before: 1, after: 10 }))).toBe('10-for-1 split on Jan 12: 1 share became 10.')
  })

  it("says when the count is the owner's own", () => {
    expect(splitNote(event({ after: 6, corrected: true }))).toBe('1-for-20 split on Jan 12: 110 shares became 6, your count.')
  })

  it("says that an odd ratio above 1 didn't change the count", () => {
    const spinOff = event({ day: '2026-01-04', ratio: 1.281, counted: false, before: 100, after: 100, yahoo: 100, factor: 1 })
    expect(splitNote(spinOff)).toBe('Yahoo lists 1,281-for-1,000 on Jan 4, usually a spin-off. Your count was not changed.')
    expect(splitNote({ ...spinOff, after: 128, corrected: true })).toBe(
      '1,281-for-1,000 split on Jan 4: 100 shares became 128, your count.',
    )
  })
})

describe('parseCount', () => {
  const form = (qty: string, over: Record<string, string> = {}) => ({ symbol: 'XYZ', day: '2026-01-12', account: 'tfsa', qty, ...over })
  const events = [event(), event({ account: 'rrsp', before: 20, after: 1, yahoo: 1 })]

  it("takes the owner's count for that split and account", () => {
    expect(parseCount(form('6'), events)).toEqual({ input: { symbol: 'XYZ', day: '2026-01-12', account: 'tfsa', qty: 6 } })
    expect(parseCount(form('1,000.5', { account: 'rrsp' }), events)).toMatchObject({ input: { account: 'rrsp', qty: 1000.5 } })
  })

  it('refuses 0, which is a sell and not a split', () => {
    expect(parseCount(form('0'), events)).toEqual({ errors: { qty: NO_COUNT } })
    expect(NO_COUNT).toBe('Enter a count above 0. If it was all paid out in cash, add a sell instead.')
  })

  it.each(['', 'six', '-5'])('refuses %j', (qty) => {
    expect(parseCount(form(qty), events)).toMatchObject({ errors: { qty: expect.stringContaining('Enter') } })
  })

  it('refuses a split that this account did not go through', () => {
    const gone = { errors: { qty: 'That split is no longer on this holding. Reload the page.' } }
    expect(parseCount(form('6', { account: 'fhsa' }), events)).toEqual(gone)
    expect(parseCount(form('6', { day: '2026-01-13' }), events)).toEqual(gone)
    expect(parseCount(form('6', { symbol: 'ABC' }), events)).toEqual(gone)
  })
})
