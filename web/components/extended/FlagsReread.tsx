'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'
import { flagsRereadOpen } from '@/lib/afterhours-flags'

/** How often the open page looks at the clock, in ms. */
const EVERY = 60_000

/** What the re-read needs of the page: whether the tab is in view, and its visibility events. */
type Page = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>

/**
 * Every `every` ms, and as soon as the tab is back in view, calls `refresh` while the tab is in view and the browser's
 * clock is in the flags' windows (lib/afterhours-flags flagsRereadOpen: weekdays 4:00 to 8:15 PM, 4:00 to 7:15 AM and
 * 9:50 to 10:05 AM New York time); outside them it only looks. Returns the cleanup. As components/daytrade/AutoRefresh,
 * but always running, so a page left open overnight picks up the 4:00 AM flags and the 9:51 AM results, and moves to the
 * next night at its first build.
 */
export function startFlagsReread(refresh: () => void, page: Page, every = EVERY): () => void {
  const due = () => page.visibilityState === 'visible' && flagsRereadOpen(new Date().toISOString())
  const id = setInterval(() => {
    if (due()) refresh()
  }, every)
  const onShow = () => {
    if (due()) refresh()
  }
  page.addEventListener('visibilitychange', onShow)
  return () => {
    clearInterval(id)
    page.removeEventListener('visibilitychange', onShow)
  }
}

/**
 * The After-hours flags card's re-read (Pre & after hours mounts it whenever the card shows): re-renders the page from
 * the server (`router.refresh`) once a minute while the browser's clock is in the flags' windows, so new flags appear
 * and a new night replaces the last without a reload. Nothing is asked of Yahoo here.
 */
export function FlagsReread() {
  const router = useRouter()
  useEffect(() => startFlagsReread(() => router.refresh(), document), [router])
  return null
}
