'use server'

import { revalidatePath } from 'next/cache'
import { todayInToronto } from '@/lib/dates'
import { loadBook, loadFx } from '@/lib/data/portfolio'
import { isListedStock } from '@/lib/data/symbols'
import { fmtQty } from '@/lib/format'
import { buildLedger, positionKey } from '@/lib/portfolio/ledger'
import { splitsOf } from '@/lib/portfolio/splits'
import { buyChangedAsset, problemsOfAdding, replaceTrade } from '@/lib/portfolio/trade-list'
import { ACCOUNT_LABELS } from '@/lib/portfolio/types'
import type { RecordedTrade } from '@/lib/portfolio/types'
import { createClient } from '@/lib/supabase/server'
import { formFields, parseBuy, parseSell, type FormState } from '@/lib/trade-form'

const failed = (message: string): FormState => ({ message, at: Date.now() })

/** Add a buy (a `lots` row). Row-level security lets only the owner insert. */
export async function addBuy(_: FormState, form: FormData): Promise<FormState> {
  const fields = formFields(form)
  const parsed = parseBuy(fields, todayInToronto())
  if ('errors' in parsed) return { errors: parsed.errors, at: Date.now() }
  const buy = parsed.input
  const supabase = await createClient()

  // A held stock Yahoo can't price leaves every run degraded, so a typo is worth a second look.
  // ETFs aren't in the lists, so the owner can still confirm one.
  if (buy.assetType === 'stock' && fields.confirmUnlisted !== 'on' && !(await isListedStock(supabase, buy.symbol))) {
    return {
      confirm: `${buy.symbol} isn't in the US or TSX stock lists (ETFs aren't listed). Check the symbol, or save it anyway.`,
      at: Date.now(),
    }
  }

  let rate = buy.fxRateCad
  if (buy.currency === 'USD' && rate === null) {
    rate = (await loadFx(supabase)).on(buy.day)
    if (rate === null) {
      return { errors: { fxRate: 'No Bank of Canada rate on or before that day yet; enter the rate.' }, at: Date.now() }
    }
  }

  const { error } = await supabase.from('lots').insert({
    account: buy.account,
    symbol: buy.symbol,
    asset_type: buy.assetType,
    qty: buy.qty,
    price: buy.price,
    currency: buy.currency,
    fx_rate_cad: buy.currency === 'USD' ? rate : null,
    bought_at: buy.day,
    notes: buy.notes,
    pick_id: buy.pickId,
  })
  if (error) return failed(`The buy wasn't saved: ${error.message}`)
  revalidatePath('/')
  revalidatePath('/portfolio')
  revalidatePath('/history')
  return { ok: true, message: `Buy saved: ${fmtQty(buy.qty)} ${buy.symbol} in ${ACCOUNT_LABELS[buy.account]}`, at: Date.now() }
}

/**
 * Delete a buy or a sell (Plan 5c). Row-level security lets only the owner delete; a row that
 * isn't there (deleted in another tab) is reported, not ignored.
 */
export async function deleteTrade(side: 'buy' | 'sell', id: number): Promise<FormState> {
  if ((side !== 'buy' && side !== 'sell') || !Number.isSafeInteger(id) || id <= 0) {
    return failed("That trade can't be deleted.")
  }
  const supabase = await createClient()
  const { data, error } = await supabase
    .from(side === 'buy' ? 'lots' : 'sells')
    .delete()
    .eq('id', id)
    .select('symbol, qty')
  if (error) return failed(`The ${side} wasn't deleted: ${error.message}`)
  const row = (data as { symbol: string; qty: string | number }[] | null)?.[0]
  if (!row) return failed(`That ${side} was already gone.`)
  revalidatePath('/')
  revalidatePath('/portfolio')
  revalidatePath('/history')
  return {
    ok: true,
    message: `${side === 'buy' ? 'Buy' : 'Sell'} deleted: ${fmtQty(Number(row.qty))} ${row.symbol}`,
    at: Date.now(),
  }
}

/**
 * Change a recorded buy or sell. A sell keeps its account and symbol. The edit is refused when it
 * would leave a later sell with more than was held, or sell more than the position holds.
 */
export async function updateTrade(_: FormState, form: FormData): Promise<FormState> {
  const fields = formFields(form)
  const side = fields.side
  const id = Number(fields.id)
  if ((side !== 'buy' && side !== 'sell') || !Number.isSafeInteger(id) || id <= 0) {
    return failed("That trade can't be edited.")
  }
  const supabase = await createClient()
  const [{ typed, splits }, fx] = await Promise.all([loadBook(supabase), loadFx(supabase)])
  const current = typed.find((t) => t.side === side && t.id === id)
  if (!current) return failed(`That ${side === 'buy' ? 'buy' : 'sell'} was already gone.`)

  if (side === 'sell') {
    fields.account = current.account
    fields.symbol = current.symbol
    fields.notes = ''
  }
  const parsed = parseBuy(fields, todayInToronto())
  if ('errors' in parsed) return { errors: parsed.errors, at: Date.now() }
  const buy = parsed.input

  if (
    side === 'buy' &&
    buyChangedAsset(current, buy) &&
    buy.assetType === 'stock' &&
    fields.confirmUnlisted !== 'on' &&
    !(await isListedStock(supabase, buy.symbol))
  ) {
    return {
      confirm: `${buy.symbol} isn't in the US or TSX stock lists (ETFs aren't listed). Check the symbol, or save it anyway.`,
      at: Date.now(),
    }
  }

  let rate = buy.fxRateCad
  if (buy.currency === 'USD' && rate === null) {
    rate = fx.on(buy.day)
    if (rate === null) {
      return { errors: { fxRate: 'No Bank of Canada rate on or before that day yet; enter the rate.' }, at: Date.now() }
    }
  }

  const next: RecordedTrade =
    side === 'buy'
      ? {
          id,
          side,
          account: buy.account,
          symbol: buy.symbol,
          assetType: buy.assetType,
          qty: buy.qty,
          price: buy.price,
          currency: buy.currency,
          fxRateCad: buy.currency === 'USD' ? rate : null,
          day: buy.day,
          notes: buy.notes,
        }
      : {
          ...current,
          qty: buy.qty,
          price: buy.price,
          day: buy.day,
          fxRateCad: current.currency === 'USD' ? rate : null,
        }
  const check = replaceTrade(typed, next, splits, fx)
  if ('error' in check) return failed(check.error)

  const shared = {
    qty: next.qty,
    price: next.price,
    fx_rate_cad: next.fxRateCad,
  }
  const { data, error } =
    side === 'buy'
      ? await supabase
          .from('lots')
          .update({
            ...shared,
            account: next.account,
            symbol: next.symbol,
            asset_type: next.assetType,
            currency: next.currency,
            bought_at: next.day,
            notes: next.notes,
            ...(buyChangedAsset(current, next) ? { pick_id: null } : {}),
          })
          .eq('id', id)
          .select('symbol, qty')
      : await supabase
          .from('sells')
          .update({ ...shared, sold_at: next.day })
          .eq('id', id)
          .select('symbol, qty')
  if (error) return failed(`The ${side} wasn't saved: ${error.message}`)
  const row = (data as { symbol: string; qty: string | number }[] | null)?.[0]
  if (!row) return failed(`That ${side} was already gone.`)
  revalidatePath('/')
  revalidatePath('/portfolio')
  revalidatePath('/history')
  const label = side === 'buy' ? 'Buy' : 'Sell'
  return { ok: true, message: `${label} updated: ${fmtQty(Number(row.qty))} ${row.symbol}`, at: Date.now() }
}

/** Add a sell (a `sells` row), checked against what the ledger says is held. */
export async function addSell(_: FormState, form: FormData): Promise<FormState> {
  const supabase = await createClient()
  const [{ typed, trades, splits, events }, fx] = await Promise.all([loadBook(supabase), loadFx(supabase)])
  const held = buildLedger(trades, fx).positions.map((p) => ({ ...p, key: positionKey(p), splits: splitsOf(events, p) }))
  const parsed = parseSell(formFields(form), held, todayInToronto())
  if ('errors' in parsed) return { errors: parsed.errors, at: Date.now() }
  const sell = parsed.input

  let rate = sell.fxRateCad
  if (sell.currency === 'USD' && rate === null) {
    rate = fx.on(sell.day)
    if (rate === null) {
      return { errors: { fxRate: 'No Bank of Canada rate on or before that day yet; enter the rate.' }, at: Date.now() }
    }
  }
  const fxRateCad = sell.currency === 'USD' ? rate : null
  const [problem] = problemsOfAdding(typed, [{ ...sell, side: 'sell', fxRateCad }], splits, fx)
  if (problem !== undefined) return failed(problem)

  const { error } = await supabase.from('sells').insert({
    account: sell.account,
    symbol: sell.symbol,
    asset_type: sell.assetType,
    qty: sell.qty,
    price: sell.price,
    currency: sell.currency,
    fx_rate_cad: fxRateCad,
    sold_at: sell.day,
  })
  if (error) return failed(`The sell wasn't saved: ${error.message}`)
  revalidatePath('/')
  revalidatePath('/portfolio')
  revalidatePath('/history')
  return { ok: true, message: `Sell saved: ${fmtQty(sell.qty)} ${sell.symbol} from ${ACCOUNT_LABELS[sell.account]}`, at: Date.now() }
}
