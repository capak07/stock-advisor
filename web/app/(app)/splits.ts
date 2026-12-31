'use server'

import { revalidatePath } from 'next/cache'
import { loadBook, loadFx } from '@/lib/data/portfolio'
import { shortDay } from '@/lib/dates'
import { fmtQty } from '@/lib/format'
import type { SplitCount } from '@/lib/portfolio/splits'
import { problemsOfCounting } from '@/lib/portfolio/trade-list'
import { ACCOUNT_LABELS } from '@/lib/portfolio/types'
import type { Account } from '@/lib/portfolio/types'
import { parseCount } from '@/lib/split-form'
import { createClient } from '@/lib/supabase/server'
import { formFields, type FormState } from '@/lib/trade-form'

const failed = (message: string): FormState => ({ message, at: Date.now() })

const refresh = () => {
  revalidatePath('/')
  revalidatePath('/portfolio')
  revalidatePath('/history')
  revalidatePath('/ticker/[symbol]', 'page')
}

const sameSplit = (a: Omit<SplitCount, 'qty'>, b: Omit<SplitCount, 'qty'>) =>
  a.symbol === b.symbol && a.day === b.day && a.account === b.account

/**
 * Save what one account holds right after a split (a `split_counts` row); it beats Yahoo's ratio from then on.
 * Refused when a later sell would no longer fit. Row-level security lets only the owner write.
 */
export async function correctCount(_: FormState, form: FormData): Promise<FormState> {
  const fields = formFields(form)
  const supabase = await createClient()
  const [{ typed, splits, events }, fx] = await Promise.all([
    loadBook(supabase, { symbol: fields.symbol ?? '', assetType: 'stock' }),
    loadFx(supabase),
  ])
  const parsed = parseCount(fields, events)
  if ('errors' in parsed) return { errors: parsed.errors, at: Date.now() }
  const count = parsed.input
  const [problem] = problemsOfCounting(typed, splits, [...splits.counts.filter((c) => !sameSplit(c, count)), count], fx)
  if (problem !== undefined) return failed(problem)

  const { error } = await supabase
    .from('split_counts')
    .upsert({ ...count, updated_at: new Date().toISOString() }, { onConflict: 'symbol,day,account' })
  if (error) return failed(`The count wasn't saved: ${error.message}`)
  refresh()
  return {
    ok: true,
    message: `Count saved: ${fmtQty(count.qty)} ${count.symbol} in ${ACCOUNT_LABELS[count.account]} after the ${shortDay(count.day)} split`,
    at: Date.now(),
  }
}

/** Drop the owner's own count of a split, so Yahoo's ratio counts again. Refused when a later sell would no longer fit. */
export async function clearCount(symbol: string, day: string, account: Account): Promise<FormState> {
  if (typeof symbol !== 'string' || typeof day !== 'string' || typeof account !== 'string') return failed('That count was not found.')
  const supabase = await createClient()
  const [{ typed, splits }, fx] = await Promise.all([loadBook(supabase, { symbol, assetType: 'stock' }), loadFx(supabase)])
  const kept = splits.counts.filter((c) => !sameSplit(c, { symbol, day, account }))
  if (kept.length === splits.counts.length) return failed('That count was already gone.')
  const [problem] = problemsOfCounting(typed, splits, kept, fx)
  if (problem !== undefined) return failed(problem)

  const { error } = await supabase.from('split_counts').delete().eq('symbol', symbol).eq('day', day).eq('account', account)
  if (error) return failed(`The count wasn't changed: ${error.message}`)
  refresh()
  return { ok: true, message: `Back to Yahoo's count of ${symbol} in ${ACCOUNT_LABELS[account]}`, at: Date.now() }
}
