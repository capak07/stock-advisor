import type { StartCell } from '@/lib/extended-forecast'

/**
 * The price a forecast's result runs from (both cards: First trade, 4:10 PM price), as Spike watch's Pre-market: the
 * price over its New York time and its change from T's close ("4:05 AM · +35.9% from close", lib/extended-forecast
 * startCell). That line breaks only between its two parts (styles/pages.css `.xf-start-sub`), so a narrow column never
 * scrolls sideways.
 */
export function StartPrice({ cell }: { cell: StartCell }) {
  return (
    <>
      <span className="num">{cell.price}</span>
      {(cell.at !== null || cell.change !== null) && (
        <div className="sub num xf-start-sub">
          {cell.at !== null && <span>{cell.change === null ? cell.at : `${cell.at} ·`}</span>}
          {cell.at !== null && cell.change !== null && ' '}
          {cell.change !== null && <span>{cell.change}</span>}
        </div>
      )}
    </>
  )
}
