import { FIRST_ALERT, FIRST_ALERT_LINE } from '@/lib/breakout-alerts'

/** The mark on the day's first alert, in a table sorted by the high since the alert. */
export function FirstMark() {
  return (
    <span className="chip bo-mark" title={FIRST_ALERT_LINE} data-testid="bo-first-mark">
      {FIRST_ALERT}
    </span>
  )
}
