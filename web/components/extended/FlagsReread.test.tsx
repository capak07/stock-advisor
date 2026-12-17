import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FlagsReread, startFlagsReread } from './FlagsReread'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

/** `hhmm` on New York's clock on `day`, in December (EST, UTC-5), as ISO. */
const iso = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00-05:00`).toISOString()

const MINUTE = 60_000

/** A made-up page: in view unless set otherwise, its one visibility listener kept. */
function page() {
  const p = {
    visibilityState: 'visible' as DocumentVisibilityState,
    listener: null as (() => void) | null,
    addEventListener: vi.fn((_: string, fn: () => void) => {
      p.listener = fn
    }),
    removeEventListener: vi.fn(),
  }
  return p
}

describe('FlagsReread', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('renders nothing', () => {
    expect(renderToStaticMarkup(<FlagsReread />)).toBe('')
  })

  it('re-reads every minute inside the evening window and stops at 8:15 PM', () => {
    vi.setSystemTime(iso('2026-12-07', '20:12')) // a Monday
    const refresh = vi.fn()
    startFlagsReread(refresh, page() as unknown as Document)
    vi.advanceTimersByTime(MINUTE) // 8:13
    vi.advanceTimersByTime(MINUTE) // 8:14
    expect(refresh).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(MINUTE) // 8:15: closed
    vi.advanceTimersByTime(60 * MINUTE) // to 9:15 PM
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('left open overnight, starts again at 4:00 AM, stops at 7:15 AM, picks up the 9:51 AM results and comes back at 4:00 PM', () => {
    vi.setSystemTime(iso('2026-12-07', '23:00'))
    const refresh = vi.fn()
    startFlagsReread(refresh, page() as unknown as Document)
    vi.advanceTimersByTime(5 * 60 * MINUTE) // to 4:00 AM Tuesday: the last tick at 4:00 is in the window
    expect(refresh).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(194 * MINUTE) // to 7:14 AM
    expect(refresh).toHaveBeenCalledTimes(195)
    vi.advanceTimersByTime(MINUTE) // 7:15 AM: closed
    vi.advanceTimersByTime(154 * MINUTE) // to 9:49 AM
    expect(refresh).toHaveBeenCalledTimes(195)
    vi.advanceTimersByTime(MINUTE) // 9:50 AM
    vi.advanceTimersByTime(14 * MINUTE) // to 10:04 AM
    expect(refresh).toHaveBeenCalledTimes(210)
    vi.advanceTimersByTime(MINUTE) // 10:05 AM: closed
    vi.advanceTimersByTime(354 * MINUTE) // to 3:59 PM
    expect(refresh).toHaveBeenCalledTimes(210)
    vi.advanceTimersByTime(MINUTE) // 4:00 PM
    expect(refresh).toHaveBeenCalledTimes(211)
  })

  it('never on a weekend, nor while the tab is out of view; at once when it comes back in a window', () => {
    vi.setSystemTime(iso('2026-12-12', '17:00')) // a Saturday
    const refresh = vi.fn()
    startFlagsReread(refresh, page() as unknown as Document)
    vi.advanceTimersByTime(10 * MINUTE)
    expect(refresh).not.toHaveBeenCalled()

    vi.setSystemTime(iso('2026-12-07', '17:00'))
    const hidden = page()
    hidden.visibilityState = 'hidden'
    const other = vi.fn()
    startFlagsReread(other, hidden as unknown as Document)
    vi.advanceTimersByTime(5 * MINUTE)
    expect(other).not.toHaveBeenCalled()
    hidden.visibilityState = 'visible'
    hidden.listener?.()
    expect(other).toHaveBeenCalledTimes(1)
  })

  it('stops on cleanup and removes its listener', () => {
    vi.setSystemTime(iso('2026-12-07', '17:00'))
    const refresh = vi.fn()
    const p = page()
    const stop = startFlagsReread(refresh, p as unknown as Document)
    stop()
    vi.advanceTimersByTime(5 * MINUTE)
    expect(refresh).not.toHaveBeenCalled()
    expect(p.removeEventListener).toHaveBeenCalledWith('visibilitychange', p.listener)
  })
})
