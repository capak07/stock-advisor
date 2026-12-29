'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'
import { nyTime } from '@/lib/daytrade'

/** When the page looks for the 9:25 order, in minutes on New York's clock: 9:26 to 9:30 AM (the job stores it by then). */
const LOOKS = [566, 567, 568, 569, 570]

/** Seconds into the minute of each look: the last one is then past the open on the server's clock too. */
const INTO = 5

/** What the watch needs of the page: whether the tab is in view, and its visibility events. */
type Page = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>

/**
 * Calls `refresh` at each look on `day` (New York) while the tab is in view, and when a tab hidden through one comes
 * back into view on that day; never on another day. Returns the cleanup.
 */
export function startOrderWatch(refresh: () => void, page: Page, day: string): () => void {
  const look = () => {
    const now = nyTime(new Date().toISOString())
    if (page.visibilityState === 'visible' && now.day === day && now.minutes >= LOOKS[0]) refresh()
  }
  const now = new Date()
  const ny = nyTime(now.toISOString())
  const sinceMidnight = ny.minutes * 60_000 + now.getSeconds() * 1000 + now.getMilliseconds()
  const waits = ny.day === day ? LOOKS.map((at) => (at * 60 + INTO) * 1000 - sinceMidnight).filter((wait) => wait > 0) : []
  const ids = waits.map((wait) => setTimeout(look, wait))
  page.addEventListener('visibilitychange', look)
  return () => {
    ids.forEach((id) => clearTimeout(id))
    page.removeEventListener('visibilitychange', look)
  }
}

/**
 * +5% Chance's watch for the 9:25 order (the page mounts it only while today's list waits for one): re-renders the page
 * from the server (`router.refresh`) each minute from 9:26 to 9:30 AM, so an open page changes to the new order by
 * itself, or says at the open that it did not load. Nothing is asked of Yahoo here.
 */
export function OrderWatch({ day }: { day: string }) {
  const router = useRouter()
  useEffect(() => startOrderWatch(() => router.refresh(), document, day), [router, day])
  return null
}
