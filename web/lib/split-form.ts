/** What My Portfolio and History say about a split of something held, and the check on "Correct the count" (design 2026-12-31). */

import { shortDay } from './dates'
import { fmtQty } from './format'
import { splitName, type SplitCount, type SplitEvent } from './portfolio/splits'
import { parseAmount, type FieldErrors } from './trade-form'

/** Why 0 isn't taken: the shares were sold for cash, and only a sell records what they brought. */
export const NO_COUNT = 'Enter a count above 0. If it was all paid out in cash, add a sell instead.'

/** "1-for-20 split on Jan 12: 110 shares became 5.5." */
export function splitNote(e: SplitEvent): string {
  const name = splitName(e.ratio)
  if (!e.counted && !e.corrected) return `Yahoo lists ${name} on ${shortDay(e.day)}, usually a spin-off. Your count was not changed.`
  const before = `${fmtQty(e.before)} ${e.before === 1 ? 'share' : 'shares'}`
  return `${name} split on ${shortDay(e.day)}: ${before} became ${fmtQty(e.after)}${e.corrected ? ', your count' : ''}.`
}

/** The owner's count from the form, for a split its account really went through. */
export function parseCount(
  form: Record<string, string>,
  events: readonly SplitEvent[],
): { input: SplitCount } | { errors: FieldErrors } {
  const event = events.find((e) => e.symbol === form.symbol && e.day === form.day && e.account === form.account)
  if (!event) return { errors: { qty: 'That split is no longer on this holding. Reload the page.' } }
  const qty = parseAmount(form.qty)
  if (qty === null) return { errors: { qty: 'Enter a number of shares.' } }
  if (qty <= 0) return { errors: { qty: NO_COUNT } }
  return { input: { symbol: event.symbol, day: event.day, account: event.account, qty } }
}
