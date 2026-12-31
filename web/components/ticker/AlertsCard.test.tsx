import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { PriceAlert } from '@/lib/data/monitor'
import { AlertText } from './AlertsCard'

vi.mock('@/app/(app)/ticker/[symbol]/alerts', () => ({ addAlert: vi.fn(), deleteAlert: vi.fn(), dismissAlert: vi.fn() }))

const alert: PriceAlert = {
  id: 1,
  direction: 'above',
  level: 1,
  movedTo: 1,
  after: null,
  note: null,
  createdAt: '2026-01-05T15:00:00Z',
  hitAt: null,
  hitPrice: null,
  dismissedAt: null,
}
/** The alert's line as it reads, without the markup. */
const text = (over: Partial<PriceAlert>) =>
  renderToStaticMarkup(<AlertText alert={{ ...alert, ...over }} currency="USD" />).replace(/<[^>]*>/g, '')

describe('AlertText', () => {
  it('shows an active alert as it was set', () => {
    expect(text({ note: 'trim' })).toBe('Above $1.00 USD · trim')
  })

  it('adds the level a split moved it to', () => {
    expect(text({ movedTo: 20, after: 'the 1-for-20 split on Jan 12', note: 'trim' })).toBe(
      'Above $1.00 USD, now $20.00 after the 1-for-20 split on Jan 12 · trim',
    )
    expect(text({ movedTo: 5, after: '2 splits' })).toBe('Above $1.00 USD, now $5.00 after 2 splits')
  })

  it('shows a hit alert at the level that was crossed, and what it was set at', () => {
    const hit = { hitAt: '2026-01-20T21:00:00Z', hitPrice: 21 }
    expect(text({ ...hit, hitPrice: 1.2 })).toBe('Crossed above $1.00 USD by the last run, at $1.20 on Jan 20')
    expect(text({ ...hit, movedTo: 20, after: 'the 1-for-20 split on Jan 12' })).toBe(
      'Crossed above $20.00 USD by the last run, at $21.00 on Jan 20 · set at $1.00 before the 1-for-20 split on Jan 12',
    )
  })
})
