import { toneOf } from '@/components/ListCells'
import { nyTime } from '@/lib/daytrade'
import { fromCloseLine } from '@/lib/extended'
import type { NowQuote } from '@/lib/spikes-now'

/**
 * Under a Price now on Pre & after hours (the lists and the Pre-market forecast): the latest trade's change from the
 * close a broker measures it from, in its words ("+39.2% after hours"), with the day named for a regular-session trade
 * from before the day of `at` (the answer's time, ISO); nothing when Yahoo gave no such close.
 */
export function CloseLine({ quote, at, testId }: { quote: NowQuote | undefined; at: string; testId: string }) {
  const line = quote ? fromCloseLine(quote, nyTime(at).day) : null
  if (!line) return null
  return (
    <div className={`sub num ${toneOf(line.change)}`.trimEnd()} title={line.title} data-testid={testId}>
      {line.text}
    </div>
  )
}
