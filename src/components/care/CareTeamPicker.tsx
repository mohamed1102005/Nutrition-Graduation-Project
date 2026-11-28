// CareTeamPicker.tsx — the client's care team at checkout (first purchase and renewal).
//
// The platform suggests a specialist per field (the client's current one, or the best match);
// the client can keep it or pick anyone else who is eligible. Starter covers one specialist, so
// there the client picks a single trainer or dietitian.

import { useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { Avatar } from '../ui/Avatar'
import { api, type CareField, type CareTeamOption, type CareTeamOptions } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

type Plan = 'Starter' | 'Plus' | 'Full Team'
export type CareChoices = Partial<Record<CareField, number>>

function initialsOf(name = '') {
  return name
    .replace(/^(Dr\.|Coach)\s+/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('')
}

export function CareTeamPicker({ plan, choices, onChange }: { plan: Plan; choices: CareChoices; onChange: (next: CareChoices) => void }) {
  const { t } = useLanguage()
  // undefined = loading, null = could not load (the server then suggests everything itself)
  const [options, setOptions] = useState<CareTeamOptions | null | undefined>(undefined)
  const [open, setOpen] = useState<Partial<Record<CareField, boolean>>>({})
  const latest = useRef(choices)
  latest.current = choices

  useEffect(() => {
    let live = true
    setOptions(undefined)
    api
      .getCareTeamOptions(plan)
      .then((o) => {
        if (!live) return
        setOptions(o)
        // Keep earlier picks that still make sense for this plan, otherwise use the suggestion.
        const stillValid = (field: CareField, id?: number) =>
          id !== undefined && o.fields.find((f) => f.field === field)?.specialists.some((s) => s.id === id)
        const prev = Object.entries(latest.current) as Array<[CareField, number]>
        let next: CareChoices = { ...o.defaultChoices }
        if (o.pickOne) {
          const keep = prev.find(([field, id]) => stillValid(field, id))
          if (keep) next = { [keep[0]]: keep[1] }
        } else {
          for (const [field, id] of prev) if (field in next && stillValid(field, id)) next[field] = id
        }
        onChange(next)
      })
      .catch(() => {
        if (!live) return
        setOptions(null)
        onChange({})
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan])

  if (options === null) return null
  if (options === undefined) {
    return <p className="text-xs text-ink-2">{t('care.loading', 'Finding your best matches...')}</p>
  }

  const fieldName = (f: CareField) => t(`checkout.field_${f}`, f)

  const row = (field: CareField, s: CareTeamOption, currentId: number | null, selectable: boolean) => {
    const selected = choices[field] === s.id
    // Starter covers one specialist, so only the suggested field carries the tag.
    const tag = s.suggested && (!options.pickOne || field in options.defaultChoices) ? (currentId === s.id ? t('care.current', 'Your specialist') : t('care.suggested', 'Suggested')) : null
    const body = (
      <>
        <Avatar initials={initialsOf(s.name)} svc={field} size={40} />
        <span className="min-w-0 flex-1 text-left rtl:text-right">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-bold text-sm text-ink">{s.name}</span>
            {tag && <span className="text-[11px] font-bold rounded-full bg-sand px-2 py-0.5 text-ink">{tag}</span>}
          </span>
          <span className="block text-xs text-ink-2 truncate">{s.credentials}</span>
          <span className="block text-xs text-ink-2 mt-0.5">
            {s.reviewsCount > 0 ? `★ ${s.rating.toFixed(1)} (${s.reviewsCount})` : t('care.new', 'New')} · {s.rateEgp.toLocaleString('en-US')} {t('care.per_session', 'EGP per session')}
            {' · '}
            {s.openSlots} {t('care.open_slots', 'open slots')}
          </span>
        </span>
        {selectable && (
          <span className={`size-5 shrink-0 rounded-full border grid place-items-center ${selected ? 'bg-ink border-ink text-white' : 'border-ink/30'}`} aria-hidden>
            {selected && <Check size={12} />}
          </span>
        )}
      </>
    )
    const cls = `w-full flex items-center gap-3 p-3 rounded-xl border bg-white ${selected ? 'border-ink border-2' : 'border-line'}`
    return selectable ? (
      <button
        key={s.id}
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={() => onChange(options.pickOne ? { [field]: s.id } : { ...choices, [field]: s.id })}
        className={`${cls} cursor-pointer ${selected ? '' : 'hover:border-ink/40'}`}
      >
        {body}
      </button>
    ) : (
      <div key={s.id} className={cls}>
        {body}
      </div>
    )
  }

  return (
    <div>
      <p className="text-xs font-bold text-ink-2 mb-1">{t('checkout.team_title', 'Your care team')}</p>
      <p className="text-xs text-ink-2 mb-3">
        {options.pickOne
          ? t('care.hint_one', 'Your plan includes one specialist. Choose a trainer or a dietitian.')
          : t('care.hint', 'We picked these for you from who is available and best rated. You can choose someone else.')}
      </p>
      <div className="space-y-4">
        {options.fields.map(({ field, currentId, specialists }) => {
          if (specialists.length === 0) return null
          const expanded = options.pickOne || Boolean(open[field])
          const picked = specialists.find((s) => s.id === choices[field])
          return (
            <div key={field} role="radiogroup" aria-label={fieldName(field)} className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ink">{fieldName(field)}</span>
                {!options.pickOne && specialists.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setOpen({ ...open, [field]: !open[field] })}
                    className="text-xs font-semibold underline underline-offset-4 cursor-pointer"
                  >
                    {expanded ? t('care.done', 'Done') : t('care.change', 'Choose someone else')}
                  </button>
                )}
              </div>
              {expanded
                ? specialists.map((s) => row(field, s, currentId, true))
                : picked && row(field, picked, currentId, false)}
            </div>
          )
        })}
      </div>
    </div>
  )
}
