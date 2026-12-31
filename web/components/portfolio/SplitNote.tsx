'use client'

import { TriangleAlert } from 'lucide-react'
import { useActionState, useCallback, useEffect, useState, useTransition } from 'react'
import { clearCount, correctCount } from '@/app/(app)/splits'
import { Drawer } from '@/components/Drawer'
import { useToast } from '@/components/Toast'
import { useFieldErrors } from '@/components/useFieldErrors'
import { shortDay } from '@/lib/dates'
import { plainNumber } from '@/lib/format'
import type { SplitEvent } from '@/lib/portfolio/splits'
import { ACCOUNT_LABELS } from '@/lib/portfolio/types'
import { splitNote } from '@/lib/split-form'
import type { FormState } from '@/lib/trade-form'

/** "Shares you hold after it", for one account and split; "Use Yahoo's" drops the owner's own count. */
export function CountForm({ event: e, onDone }: { event: SplitEvent; onDone: (message: string) => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(correctCount, {})
  const { error, touch } = useFieldErrors(state)
  // as the note shows it: 37 shares 1-for-7 are 5.28571429
  const [qty, setQty] = useState(plainNumber(Number(e.after.toFixed(8))))
  const [refused, setRefused] = useState<string | null>(null)
  const [clearing, startClearing] = useTransition()
  useEffect(() => {
    if (state.ok && state.message) onDone(state.message)
  }, [state, onDone])

  const clear = () =>
    startClearing(async () => {
      const result = await clearCount(e.symbol, e.day, e.account)
      if (result.ok && result.message) onDone(result.message)
      else setRefused(result.message ?? null)
    })
  const message = refused ?? (state.ok ? null : state.message)

  return (
    <form action={action} onSubmit={() => setRefused(null)} style={{ display: 'contents' }} noValidate>
      <div className="drawer-body">
        {message && (
          <div className="banner danger" role="alert">
            <TriangleAlert />
            <div>{message}</div>
          </div>
        )}
        <p className="sub" style={{ margin: 0 }}>
          {e.symbol} · {ACCOUNT_LABELS[e.account]} · {splitNote(e)}
        </p>
        <input type="hidden" name="symbol" value={e.symbol} />
        <input type="hidden" name="day" value={e.day} />
        <input type="hidden" name="account" value={e.account} />
        <label className={`field ${error('qty') ? 'invalid' : ''}`}>
          <span>Shares you hold after it</span>
          <input
            className="input num-input"
            name="qty"
            inputMode="decimal"
            value={qty}
            onChange={(event) => {
              setQty(event.target.value)
              touch('qty')
            }}
          />
          <span className="hint">Right after the split, before any later trade.</span>
          <span className="error">{error('qty')}</span>
        </label>
      </div>
      <div className="drawer-foot">
        {e.corrected && (
          <button type="button" className="btn btn-secondary" disabled={pending || clearing} onClick={clear}>
            Use Yahoo&apos;s
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={pending || clearing}>
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  )
}

/** What a split did to one account's shares, and the box to correct the count (under a holding, and in History). */
export function SplitNote({ event: e }: { event: SplitEvent }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  // counts the openings: each starts the form again, and none is drawn before the first
  const [opened, setOpened] = useState(0)
  const close = useCallback(() => setOpen(false), [])
  const done = useCallback(
    (message: string) => {
      setOpen(false)
      toast(message)
    },
    [toast],
  )
  return (
    <span className="sub split-note">
      {splitNote(e)}{' '}
      <button
        type="button"
        className="text-link"
        aria-haspopup="dialog"
        aria-label={`Correct the count: ${e.symbol} in your ${ACCOUNT_LABELS[e.account]}, ${shortDay(e.day)}`}
        onClick={() => {
          setOpened((n) => n + 1)
          setOpen(true)
        }}
      >
        Correct the count
      </button>
      <Drawer id={`split-${e.account}-${e.symbol}-${e.day}`} title="Correct the count" open={open} onClose={close}>
        {opened > 0 && <CountForm key={opened} event={e} onDone={done} />}
      </Drawer>
    </span>
  )
}
