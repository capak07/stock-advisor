import { SAVED_FLOAT_LINE, SMALL_FLOAT, SMALL_FLOAT_RECORD, isSmallFloat, smallFloatLine, type BreakoutAlert } from '@/lib/breakout-alerts'

/** The mark on an alert whose float was worth under US$5M at the last close, its numbers and the replay's figures in
 * the tooltip; nothing on any other alert. A fact about the stock, not a rank. */
export function SmallFloatMark({ a }: { a: BreakoutAlert }) {
  if (!isSmallFloat(a)) return null
  const title = [smallFloatLine(a), a.floatSource === 'saved' ? SAVED_FLOAT_LINE : null, SMALL_FLOAT_RECORD]
  return (
    <span className="chip bo-mark" title={title.filter((line) => line !== null).join(' ')} data-testid="bo-small-float">
      {SMALL_FLOAT}
    </span>
  )
}
