import { Fragment } from 'react'
import { toneOf } from '@/components/ListCells'
import type { ResultPiece } from '@/lib/extended-forecast'

/**
 * Under a settled result on Pre & after hours (both forecasts): where it runs from, the end change and the high over
 * T's close as a broker shows it (lib/extended-forecast resultPieces), joined by " · ", the two changes toned and each
 * part titled by `titles`. It wraps between words (styles/pages.css `.xf-res`), so a narrow column never scrolls
 * sideways; nothing without a part.
 */
export function ResultDetail({
  pieces,
  titles,
  testId,
}: {
  pieces: ResultPiece[]
  titles: Record<ResultPiece['kind'], string>
  testId: string
}) {
  if (pieces.length === 0) return null
  return (
    <div className="sub num xf-res" data-testid={testId}>
      {pieces.map((piece, i) => (
        <Fragment key={piece.kind}>
          {i > 0 && ' · '}
          <span className={piece.change === null ? undefined : toneOf(piece.change) || undefined} title={titles[piece.kind]}>
            {piece.text}
          </span>
        </Fragment>
      ))}
    </div>
  )
}
