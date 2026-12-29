import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrderWatch, startOrderWatch } from './OrderWatch'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const DAY = '2027-01-05' // a Tuesday, New York on UTC-5
const iso = (time: string, day = DAY) => new Date(`${day}T${time}-05:00`)
const MINUTE = 60_000

/** A made-up page: in view unless set otherwise, its one visibility listener kept. */
function page() {
  const p = {
    visibilityState: 'visible' as DocumentVisibilityState,
    listener: null as (() => void) | null,
    addEventListener: vi.fn((_: string, fn: () => void) => {
      p.listener = fn
    }),
    removeEventListener: vi.fn(() => {
      p.listener = null
    }),
  }
  return p
}

/** Starts the watch at `time` and returns the New York times (h:mm:ss) it refreshed at, as they come. */
function watch(time: string, p = page(), day = DAY) {
  vi.setSystemTime(iso(time, day))
  const at: string[] = []
  const stop = startOrderWatch(
    () => at.push(new Date().toLocaleTimeString('en-GB', { timeZone: 'America/New_York' })),
    p as unknown as Document,
    DAY,
  )
  return { at, stop, p }
}

describe('OrderWatch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('renders nothing', () => {
    expect(renderToStaticMarkup(<OrderWatch day={DAY} />)).toBe('')
  })

  it('refreshes at 9:26, 9:27, 9:28, 9:29 and 9:30 AM New York time, five seconds in, and never again', () => {
    const { at } = watch('08:31:12')
    vi.advanceTimersByTime(54 * MINUTE) // 9:25:12
    expect(at).toEqual([])
    vi.advanceTimersByTime(10 * 60 * MINUTE)
    expect(at).toEqual(['09:26:05', '09:27:05', '09:28:05', '09:29:05', '09:30:05'])
  })

  it('opened between two looks, makes only the ones left', () => {
    const { at } = watch('09:28:30')
    vi.advanceTimersByTime(60 * MINUTE)
    expect(at).toEqual(['09:29:05', '09:30:05'])
  })

  it('leaves a hidden tab alone and refreshes it when it comes back after 9:26', () => {
    const { at, p } = watch('08:31:00')
    p.listener!() // back in view at 8:31: too early
    p.visibilityState = 'hidden'
    vi.advanceTimersByTime(150 * MINUTE) // 11:01
    p.listener!()
    expect(at).toEqual([])
    p.visibilityState = 'visible'
    p.listener!()
    expect(at).toEqual(['11:01:00'])
  })

  it('never refreshes on another day', () => {
    const { at, p } = watch('09:20:00', page(), '2027-01-04')
    vi.advanceTimersByTime(60 * MINUTE)
    p.listener?.()
    expect(at).toEqual([])
  })

  it('stops looking once the list has its order (the page takes it away)', () => {
    const { at, stop, p } = watch('09:25:30')
    vi.advanceTimersByTime(MINUTE)
    stop()
    vi.advanceTimersByTime(60 * MINUTE)
    expect(at).toEqual(['09:26:05'])
    expect(p.listener).toBeNull()
  })
})
