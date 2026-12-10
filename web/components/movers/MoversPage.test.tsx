import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { NOT_SET_UP_LINE, TITLE } from '@/lib/movers'

// The page's server parts, stood in for: the owner is signed in, and the loader finds no tables (migration 0030 not
// applied yet: lib/data/movers loadMovers gives null).
vi.mock('@/lib/auth', () => ({ ownerClient: async () => ({}) }))
vi.mock('@/lib/data/movers', () => ({ loadMovers: async () => null }))
vi.mock('@/lib/data/clock', () => ({ serverNow: async () => '2026-12-10T13:40:00Z' }))
vi.mock('@/app/(app)/movers/actions', () => ({ refreshMoversNow: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const { default: MoversPage } = await import('@/app/(app)/movers/page')

describe('the Pre-market movers page', () => {
  it('says the lists are not set up yet when the tables are missing, and shows nothing else', async () => {
    const html = renderToStaticMarkup(await MoversPage())
    expect(html).toContain(`>${TITLE}</h1>`)
    expect(html).toMatch(new RegExp(`data-testid="mv-not-set-up"[^>]*><p class="sub">${NOT_SET_UP_LINE}</p>`))
    for (const testId of ['mv-error', 'mv-empty', 'mv-list', 'mv-record', 'mv-notes']) expect(html).not.toContain(`data-testid="${testId}"`)
  })
})
