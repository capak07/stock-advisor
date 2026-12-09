import { toneOf } from '@/components/ListCells'
import { closeLine } from '@/lib/extended'
import type { NowQuote } from '@/lib/spikes-now'

/**
 * Under a Price now on Pre & after hours (the lists and the Pre-market forecast): the latest trade's change from the
 * close a broker measures it from, in its words ("+39.2% after hours"); nothing when Yahoo gave no such close.
 */
export function CloseLine({ quote, testId }: { quote: NowQuote | undefined; testId: string }) {
  const line = quote ? closeLine(quote) : null
  if (!line) return null
  return (
    <div className={`sub num ${toneOf(line.change)}`.trimEnd()} title={line.title} data-testid={testId}>
      {line.text}
    </div>
  )
}
