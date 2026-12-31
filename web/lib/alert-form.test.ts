import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { alertCurrency, alertLevel, alertTitle, fmtLevel, parseAlert } from './alert-form'
import type { Split } from './portfolio/splits'

const good = { symbol: 'TSLA', assetType: 'stock', direction: 'above', level: '400', note: '' }

describe('parseAlert', () => {
  it('accepts a good alert', () => {
    expect(parseAlert({ ...good, level: '$1,400.50', note: ' trim me ' })).toEqual({
      ok: true,
      value: { symbol: 'TSLA', assetType: 'stock', direction: 'above', level: 1400.5, note: 'trim me' },
    })
  })
  it('stores no note as null', () => {
    expect(parseAlert(good)).toMatchObject({ ok: true, value: { note: null } })
  })
  it('rejects a bad level', () => {
    expect(parseAlert({ ...good, level: 'abc' })).toEqual({ ok: false, errors: { level: expect.any(String) } })
    expect(parseAlert({ ...good, level: '' })).toMatchObject({ ok: false })
    expect(parseAlert({ ...good, level: '-5' })).toMatchObject({ ok: false })
  })
  it('rejects zero', () => {
    expect(parseAlert({ ...good, level: '0' })).toMatchObject({ ok: false, errors: { level: expect.any(String) } })
  })
  it('allows 8 decimals but not 9', () => {
    expect(parseAlert({ ...good, level: '0.00000123' })).toMatchObject({ ok: true })
    expect(parseAlert({ ...good, level: '0.000001234' })).toMatchObject({ ok: false })
  })
  it('rejects a note over 200 characters', () => {
    expect(parseAlert({ ...good, note: 'x'.repeat(201) })).toMatchObject({ ok: false, errors: { note: expect.any(String) } })
    expect(parseAlert({ ...good, note: 'x'.repeat(200) })).toMatchObject({ ok: true })
  })
  it('rejects a bad direction, asset type or symbol', () => {
    expect(parseAlert({ ...good, direction: 'sideways' })).toMatchObject({ ok: false, errors: { direction: expect.any(String) } })
    expect(parseAlert({ ...good, assetType: 'bond' })).toMatchObject({ ok: false })
    expect(parseAlert({ ...good, symbol: 'not a symbol' })).toMatchObject({ ok: false })
  })
})

describe('alertCurrency', () => {
  it('is USD for US stocks and coins, CAD for TSX', () => {
    expect(alertCurrency('TSLA', 'stock')).toBe('USD')
    expect(alertCurrency('ETH', 'crypto')).toBe('USD')
    expect(alertCurrency('RY.TO', 'stock')).toBe('CAD')
  })
})

describe('alertTitle', () => {
  it('names the direction and level', () => {
    expect(alertTitle('above', 400)).toBe('crossed above $400.00 by the last run')
    expect(alertTitle('below', 0.5)).toBe('crossed below $0.50 by the last run')
  })
})

describe('fmtLevel', () => {
  it('keeps the digits of a sub-cent price', () => {
    expect(fmtLevel(400)).toBe('$400.00')
    expect(fmtLevel(0.00000123)).toBe('$0.00000123')
  })
  it("rounds a level a split moved, which nobody typed", () => {
    expect(fmtLevel(100 / 3, true)).toBe('$33.33')
    expect(fmtLevel(20, true)).toBe('$20.00')
    expect(fmtLevel(0.1 / 3, true)).toBe('$0.03333')
  })
})

describe('alertLevel', () => {
  const CASES = JSON.parse(readFileSync(new URL('../../testdata/stock_splits.json', import.meta.url), 'utf8')) as {
    levels: { level: number; day: string; splits: [string, number, boolean][]; moved: number }[]
  }
  const split = (day: string, ratio: number, counted = true): Split => ({ symbol: 'XYZ', day, ratio, counted })
  const active = { level: 1, direction: 'above' as const, createdAt: '2026-01-05T15:00:00Z', hitAt: null, hitPrice: null }

  it.each(CASES.levels)('moves $level set on $day to $moved, as the pipeline does', ({ level, day, splits, moved }) => {
    const found = alertLevel(
      { ...active, level, createdAt: `${day}T15:00:00Z` },
      splits.map(([on, ratio, counted]) => split(on, ratio, counted)),
    )
    expect(found.level).toBeCloseTo(moved, 9)
    expect(found.after === null).toBe(moved === level)
  })

  it('names the split, or how many there were', () => {
    expect(alertLevel(active, [split('2026-01-12', 0.05)])).toEqual({ level: 20, after: 'the 1-for-20 split on Jan 12' })
    expect(alertLevel(active, [split('2026-02-02', 0.1), split('2026-06-01', 2)])).toEqual({ level: 5, after: '2 splits' })
    expect(alertLevel(active, [])).toEqual({ level: 1, after: null })
  })

  it('goes by the New York day it was set', () => {
    // 11 PM on Jan 11 in New York is Jan 12 in UTC
    expect(alertLevel({ ...active, createdAt: '2026-01-12T04:00:00Z' }, [split('2026-01-12', 0.05)]).level).toBe(20)
  })

  it('shows a hit alert at the level it was checked against', () => {
    const hit = { ...active, hitAt: '2026-01-20T21:00:00Z', hitPrice: 21 }
    expect(alertLevel(hit, [split('2026-01-12', 0.05)])).toEqual({ level: 20, after: 'the 1-for-20 split on Jan 12' })
    expect(alertLevel({ ...hit, direction: 'below', hitPrice: 19 }, [split('2026-01-12', 0.05)]).level).toBe(20)
  })

  it('leaves out a split from after the hit', () => {
    const hit = { ...active, hitAt: '2026-01-08T21:00:00Z', hitPrice: 1.1 }
    expect(alertLevel(hit, [split('2026-01-12', 0.05)])).toEqual({ level: 1, after: null })
  })

  it('keeps the typed level on a false hit from before splits were counted', () => {
    // US$10 after the split was checked against the typed US$1
    const wrong = { ...active, hitAt: '2026-01-12T21:00:00Z', hitPrice: 10 }
    expect(alertLevel(wrong, [split('2026-01-12', 0.05)])).toEqual({ level: 1, after: null })
    expect(alertLevel({ ...wrong, hitPrice: null }, [split('2026-01-12', 0.05)])).toEqual({ level: 1, after: null })
  })
})
