import { shortDay, todayInToronto } from './dates'
import { splitName, type Split } from './portfolio/splits'
import type { AssetType } from './portfolio/types'
import { isValidSymbol, marketOf } from './symbols'
import { parseAmount, type FieldErrors } from './trade-form'

export const MAX_NOTE = 200
export const MAX_ACTIVE_ALERTS = 20

export type AlertDirection = 'above' | 'below'

export interface AlertInput {
  symbol: string
  assetType: string
  direction: string
  level: string
  note?: string
}

export type ParsedAlert =
  | { ok: true; value: { symbol: string; assetType: AssetType; direction: AlertDirection; level: number; note: string | null } }
  | { ok: false; errors: FieldErrors }

/** The currency an alert's level is in: the asset's price currency (CAD for TSX stocks, USD otherwise, coins included). */
export const alertCurrency = (symbol: string, assetType: AssetType): 'USD' | 'CAD' =>
  assetType === 'stock' && marketOf(symbol) === 'TSX' ? 'CAD' : 'USD'

/** The level as the alert lists show it: "$400.00". One a split moved (100 / 3) is rounded; one that was typed is not. */
export const fmtLevel = (value: number, moved = false): string => {
  const shown = !moved ? value : value >= 1 ? Math.round(value * 100) / 100 : Number(value.toPrecision(4))
  return `$${shown.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 8 })}`
}

/** The feed line for a hit alert (the card shows the symbol before it). */
export const alertTitle = (direction: AlertDirection, level: number, moved = false): string =>
  `crossed ${direction} ${fmtLevel(level, moved)} by the last run`

/**
 * An alert's level in the shares the runs check it in (the pipeline's `move_level`), and the splits that moved it:
 * "the 1-for-20 split on Jan 12", or "2 splits". Those from after the New York day it was set count, up to the day
 * it was hit. A hit whose price never reached the moved level was checked against the typed one, before splits
 * were counted, so it keeps that.
 */
export function alertLevel(
  a: { level: number; direction: AlertDirection; createdAt: string; hitAt: string | null; hitPrice: number | null },
  splits: readonly Split[],
): { level: number; after: string | null } {
  const set = todayInToronto(new Date(a.createdAt))
  const hit = a.hitAt === null ? null : todayInToronto(new Date(a.hitAt))
  const since = splits.filter((s) => s.counted && s.day > set && (hit === null || s.day <= hit))
  const level = since.reduce((value, s) => value / s.ratio, a.level)
  const crossed = (price: number) => (a.direction === 'above' ? price >= level : price <= level)
  if (since.length === 0 || (hit !== null && (a.hitPrice === null || !crossed(a.hitPrice)))) return { level: a.level, after: null }
  return { level, after: since.length > 1 ? `${since.length} splits` : `the ${splitName(since[0].ratio)} split on ${shortDay(since[0].day)}` }
}

/** Checks an alert form's input; the database's CHECKs are the last line. */
export function parseAlert(input: AlertInput): ParsedAlert {
  const errors: FieldErrors = {}
  const assetType = input.assetType === 'stock' || input.assetType === 'crypto' ? input.assetType : null
  if (!assetType || !isValidSymbol(input.symbol, assetType)) errors.symbol = 'That is not a stock or coin symbol.'
  if (input.direction !== 'above' && input.direction !== 'below') errors.direction = 'Choose above or below.'

  const raw = (input.level ?? '').replace(/[,\s$]/g, '')
  const level = parseAmount(input.level)
  if (level === null || level <= 0) errors.level = 'Enter a price greater than zero.'
  else if (/\.\d{9,}$/.test(raw)) errors.level = 'Use at most 8 decimal places.'

  const note = (input.note ?? '').trim()
  if (note.length > MAX_NOTE) errors.note = `Keep the note to ${MAX_NOTE} characters.`

  if (Object.keys(errors).length || !assetType || level === null) return { ok: false, errors }
  return {
    ok: true,
    value: { symbol: input.symbol, assetType, direction: input.direction as AlertDirection, level, note: note || null },
  }
}
