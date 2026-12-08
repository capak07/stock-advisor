/** Number formats from the Ledger mockups: a real minus sign, and en-CA grouping. */

const MINUS = '−'

/** "+6.0%", "−16.1%", "0.0%" */
export const fmtPct = (value: number, digits = 1): string => {
  const rounded = Number(Math.abs(value).toFixed(digits))
  const sign = rounded === 0 ? '' : value > 0 ? '+' : MINUS
  return `${sign}${rounded.toFixed(digits)}%`
}

/** How far `to` is from `from`, in percent: "+4.7%", "−2.4%"; "0.0%" without a base price. */
export const fmtMove = (from: number, to: number): string => fmtPct(from > 0 ? (to / from - 1) * 100 : 0)

const grouped = (value: number, digits: number): string =>
  Math.abs(value).toLocaleString('en-CA', { minimumFractionDigits: digits, maximumFractionDigits: digits })

/** "C$34,237", "−C$405"; `signed` adds "+" to gains. */
export const fmtMoney = (value: number, { prefix = 'C$', digits = 0, signed = false } = {}): string => {
  const text = grouped(value, digits)
  const zero = Number(text.replace(/,/g, '')) === 0
  const sign = zero ? '' : value < 0 ? MINUS : signed ? '+' : ''
  return `${sign}${prefix}${text}`
}

/** A bare amount for table cells: "2,115", "−405", "+937" when signed. */
export const fmtAmount = (value: number, { digits = 0, signed = false } = {}): string =>
  fmtMoney(value, { prefix: '', digits, signed })

/** A price in its own currency: "US$163.40", "C$171.20"; under 1, four significant figures, so a
 * coin worth a fraction of a cent still shows: "C$0.4321", "US$0.000002500". */
export const fmtPrice = (value: number, currency: 'CAD' | 'USD'): string => {
  const prefix = currency === 'USD' ? 'US$' : 'C$'
  if (value === 0 || Math.abs(value) >= 1) return fmtMoney(value, { prefix, digits: value < 1 ? 4 : 2 })
  // Intl's standard notation never switches to an exponent
  const text = Math.abs(value).toLocaleString('en-CA', { minimumSignificantDigits: 4, maximumSignificantDigits: 4 })
  return `${value < 0 ? MINUS : ''}${prefix}${text}`
}

/** Quantities keep up to 8 decimals for coins: "10", "0.5", "1.25". */
export const fmtQty = (value: number): string =>
  value.toLocaleString('en-CA', { maximumFractionDigits: 8 })

/** A number as an input box should hold it: plain decimals (never `1e-7`), no grouping, no rounding a coin quantity away. */
export const plainNumber = (value: number): string =>
  value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 })

/** US dollars, short: "US$1.2M", "US$95K", "US$800". */
export const fmtUsdShort = (n: number): string => {
  if (n >= 1_000_000_000) return `US$${(n / 1_000_000_000).toFixed(1)}B`
  if (n >= 1_000_000) return `US$${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `US$${Math.round(n / 1_000)}K`
  return `US$${Math.round(n)}`
}
