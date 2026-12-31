import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SplitEvent } from '@/lib/portfolio/splits'
import { CountForm, SplitNote } from './SplitNote'

vi.mock('@/app/(app)/splits', () => ({ correctCount: vi.fn(), clearCount: vi.fn() }))

const event: SplitEvent = {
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
}

describe('SplitNote', () => {
  it('says what the split did, with a button to correct the count', () => {
    const html = renderToStaticMarkup(<SplitNote event={event} />)
    expect(html).toContain('1-for-20 split on Jan 12: 110 shares became 5.5.')
    expect(html).toMatch(/<button[^>]*aria-label="Correct the count: XYZ in your TFSA, Jan 12"[^>]*>Correct the count<\/button>/)
  })
})

describe('CountForm', () => {
  const render = (e: SplitEvent) => renderToStaticMarkup(<CountForm event={e} onDone={() => {}} />)

  it('asks for the shares held right after the split, starting from what is counted now', () => {
    const html = render({ ...event, after: 37 / 7, before: 37 })
    expect(html).toContain('Shares you hold after it')
    expect(html).toContain('Right after the split, before any later trade.')
    expect(html).toMatch(/name="qty"[^>]*value="5.28571429"/)
    expect(html).toMatch(/name="account" value="tfsa"/)
    expect(html).toContain('Save')
  })

  it("offers Yahoo's count only when the owner's own is in use", () => {
    expect(render(event)).not.toContain('Use Yahoo')
    expect(render({ ...event, after: 6, corrected: true })).toContain('Use Yahoo&#x27;s')
  })
})
