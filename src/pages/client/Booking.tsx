import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ArrowLeft, ArrowRight, Check, MessageSquare, Video, Info } from 'lucide-react'
import { Avatar, Btn, Card, EmptyState, SVC, Skeleton, Tag } from '../../ui'
import { api, getStoredUser, type CheckoutConfig, type CheckoutQuote } from '../../api'
import { useLanguage } from '../../context/LanguageContext'
import { SupportModal } from '../../components/support/SupportModal'
import { SLOT_ERRORS, bookingErrorMessage, cairoSlot, fieldOfType, fmt, initialsOf, money } from '../../components/care/bookingUtils'

// `credit` = sessions already paid for in an earlier purchase of this package (nothing to pay now).
type PackageOption = { id: string; packageId?: number; name: string; n: number; price: number; note: string; credit?: number }
type SessionType = 'video' | 'chat'

export default function Booking() {
  const { t, lang, isRtl } = useLanguage()
  const { id } = useParams()
  const nav = useNavigate()
  const [sp] = useSearchParams()
  const user = getStoredUser()
  const isOrgMember = Boolean(user?.organization || user?.organizationId)

  const [spData, setSpData] = useState<any>(null)
  const [serverSlots, setServerSlots] = useState<any[]>([])
  const [credits, setCredits] = useState<{ packageId: number; sessionsLeft: number }[]>([])
  const [config, setConfig] = useState<CheckoutConfig | null>(null)
  const [team, setTeam] = useState<{ onTeam: boolean; hasMembership: boolean } | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const resched = sp.get('reschedule') === '1' || Boolean(sp.get('reschedule') && sp.get('reschedule') !== '0')
  const reschedBookingId = sp.get('bookingId') || sp.get('booking_id') || (sp.get('reschedule') && sp.get('reschedule') !== '1' ? sp.get('reschedule') : null) || undefined
  // The booking being moved, as the server describes it (it also says whether it may still be moved).
  const [reschedTarget, setReschedTarget] = useState<{ startsAt: string; canReschedule: boolean } | null | undefined>(resched ? undefined : null)

  const [step, setStep] = useState(resched ? 1 : 0)
  const [pkg, setPkg] = useState('single')
  const [type, setType] = useState<SessionType>('video')
  const [dayKey, setDayKey] = useState<string | null>(null)
  const [slotId, setSlotId] = useState<number | null>(null)
  const [err, setErr] = useState('')
  const [moving, setMoving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [quote, setQuote] = useState<CheckoutQuote | null | undefined>(undefined) // undefined = loading, null = failed

  useEffect(() => {
    if (!id) return
    setLoading(true)
    setFailed(false)
    Promise.all([
      api.getSpecialist(id),
      api.getSpecialistSlots(id),
      // Prepaid package sessions. If this fails the checkout total still comes from the server, so
      // it can never charge for a package the client already owns.
      api.getPackageCredits(id).catch((e) => {
        console.warn('Package credits unavailable:', e)
        return { credits: [] as { packageId: number; sessionsLeft: number }[] }
      }),
      api.getCheckoutConfig(),
      api.getMySpecialists(),
      resched ? api.getBookings('upcoming') : Promise.resolve(null),
    ])
      .then(([sRes, slotsRes, creditRes, cfg, mine, bookings]) => {
        setSpData(sRes.specialist)
        setCredits(creditRes.credits || [])
        setConfig(cfg)
        setTeam({
          onTeam: (mine.specialists || []).some((m: any) => String(m.specialistId) === String(sRes.specialist.id)),
          hasMembership: mine.hasMembership !== false,
        })
        if (bookings) {
          const b = bookings.bookings.find((x) => String(x.id) === String(reschedBookingId))
          setReschedTarget(b ? { startsAt: b.slot.startsAt, canReschedule: b.canReschedule } : null)
        }
        const slots = slotsRes.slots || []
        setServerSlots(slots)
        // ?slotId= comes from the "next available" chips on the profile page.
        const wanted = Number(sp.get('slotId'))
        const pre = slots.find((x: any) => x.id === wanted)
        if (pre) {
          setDayKey(cairoSlot(pre.startsAt, 'en').key)
          setSlotId(pre.id)
        }
      })
      .catch((e) => {
        console.error('Booking page failed to load:', e)
        setFailed(true)
      })
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const days = useMemo(() => {
    const map = new Map<string, { key: string; weekday: string; day: string; month: string; slots: { id: number; time: string }[] }>()
    serverSlots.forEach((sl) => {
      const c = cairoSlot(sl.startsAt, lang)
      if (!map.has(c.key)) map.set(c.key, { key: c.key, weekday: c.weekday, day: c.day, month: c.month, slots: [] })
      map.get(c.key)!.slots.push({ id: sl.id, time: c.time })
    })
    return [...map.values()].slice(0, 14)
  }, [serverSlots, lang])

  useEffect(() => {
    if (!dayKey && days.length) setDayKey(days[0].key)
  }, [days, dayKey])

  // Reload the free times (the server tops up a calendar that ran dry). If the day or time the user had
  // picked is gone, the selection is cleared so the grid never offers something that cannot be booked.
  const refreshSlots = async (): Promise<any[] | null> => {
    if (!id) return null
    setRefreshing(true)
    try {
      const res = await api.getSpecialistSlots(id)
      const fresh = res.slots || []
      setServerSlots(fresh)
      if (slotId !== null && !fresh.some((x: any) => x.id === slotId)) setSlotId(null)
      if (dayKey && !fresh.some((x: any) => cairoSlot(x.startsAt, 'en').key === dayKey)) setDayKey(null)
      return fresh
    } catch (e) {
      console.error('Could not refresh times:', e)
      setErr(bookingErrorMessage(e, t))
      return null
    } finally {
      setRefreshing(false)
    }
  }

  // "Single session" is always offered; the rest are the specialist's real packages.
  const rate: number = spData?.rateEgp || 0
  const options: PackageOption[] = spData
    ? [
        { id: 'single', name: t('booking.single', 'Single session'), n: 1, price: rate, note: t('booking.single_note', 'One 30 minute session. Good for a first chat or a one-off question.') },
        ...((spData.packages || []) as any[]).filter((p) => p.sessionsCount > 1).map((p) => {
          const left = credits.find((c) => c.packageId === p.id)?.sessionsLeft ?? 0
          return {
            id: String(p.id),
            packageId: p.id as number,
            name: p.name as string,
            n: p.sessionsCount as number,
            price: p.priceEgp as number,
            credit: left,
            note:
              left > 0
                ? fmt(t('booking.credit_left', 'You already paid for this package. {n} sessions left: nothing to pay today.'), { n: left })
                : (p.description as string) || fmt(t('booking.sessions_with', '{n} sessions with {name}.'), { n: p.sessionsCount, name: spData.name }),
          }
        }),
      ]
    : []
  const pk = options.find((p) => p.id === pkg) ?? options[0]

  // What the whole session costs comes from the server, never from a rule in this file.
  const quotePackageId = pk?.packageId
  useEffect(() => {
    if (!spData || resched) return
    let live = true
    setQuote(undefined)
    api
      .quoteCheckout({ booking: { specialistId: spData.id, sessionType: type, packageId: quotePackageId } })
      .then((q) => live && setQuote(q))
      .catch((e) => {
        console.warn('Quote failed:', e)
        if (live) setQuote(null)
      })
    return () => {
      live = false
    }
  }, [spData, type, quotePackageId, resched])

  if (loading) return <Skeleton className="h-[420px]" />

  if (!spData || failed || !team || !config)
    return (
      <Card>
        <EmptyState
          title={t('booking.not_found_title', "We couldn't find that specialist")}
          text={t('booking.not_found_text', 'Go back to your care team and pick one of your specialists.')}
          action={<Btn to="/app/my-specialists">{t('booking.back_team', 'Back to my specialists')}</Btn>}
        />
      </Card>
    )

  // Org members and clients with a membership book only their care team. A new individual confirms
  // this specialist as part of picking a plan, so they may continue.
  const blockedNotOnTeam = !resched && !team.onTeam && (isOrgMember || team.hasMembership)
  if (blockedNotOnTeam)
    return (
      <Card>
        <EmptyState
          title={t('specialists.not_on_team_title', 'Not on your care team')}
          text={t('specialists.not_on_team_sub', 'Specialists are matched to you, so you can only book the ones on your care team. You can change a specialist when you renew your plan.')}
          action={<Btn to="/app/my-specialists">{t('booking.back_team', 'Back to my specialists')}</Btn>}
        />
      </Card>
    )

  if (resched && (reschedTarget === null || reschedTarget === undefined || !reschedTarget.canReschedule))
    return (
      <Card>
        <EmptyState
          title={reschedTarget ? t('booking.resched_closed_title', 'This session can no longer be moved') : t('booking.resched_missing_title', 'We could not find that booking')}
          text={
            reschedTarget
              ? fmt(t('booking.resched_closed_text', 'Free rescheduling ends {h} hours before a session.'), { h: config.cancelWindowHours })
              : t('booking.resched_missing_text', 'It may have been cancelled or already moved.')
          }
          action={<Btn to="/app/bookings">{t('booking.go_bookings', 'Go to my bookings')}</Btn>}
        />
      </Card>
    )

  const s = {
    id: spData.id,
    name: spData.name,
    initials: initialsOf(spData.name),
    svc: fieldOfType(spData.type),
    role:
      spData.type === 'physical_therapist'
        ? t('role.physical_therapist', 'Physical therapist')
        : spData.type === 'nutritionist'
          ? t('role.dietitian', 'Dietitian')
          : t('role.trainer', 'Personal trainer'),
  }
  const chatSavingPct = Math.round((1 - config.chatSessionFactor) * 100)
  const steps = [t('booking.step_package', 'Package'), t('booking.step_time', 'Date and time'), t('booking.step_review', 'Review')]
  const sessionTypeLabel = (v: SessionType) => (v === 'video' ? t('booking.video_call', 'Video call') : t('booking.chat_checkin', 'Chat check-in'))

  const day = days.find((d) => d.key === dayKey)
  const chosen = serverSlots.find((x) => x.id === slotId)
  const when = chosen ? cairoSlot(chosen.startsAt, lang).label : null
  const wasWhen = reschedTarget ? cairoSlot(reschedTarget.startsAt, lang).label : null

  const next = () => {
    if (step === 1 && !chosen) return // the button is disabled until a time is picked
    setErr('')
    setStep(step + 1)
  }

  const confirm = async () => {
    if (!chosen) return
    if (resched) {
      if (moving) return
      setMoving(true)
      setErr('')
      try {
        await api.rescheduleBooking(reschedBookingId!, chosen.id)
        nav('/app/bookings', { state: { notice: 'rescheduled' } })
      } catch (e: any) {
        setMoving(false)
        if (SLOT_ERRORS.has(e?.code)) {
          // Someone took this time while the page was open: say so, refresh the grid, pick again.
          await refreshSlots()
          setSlotId(null)
          setStep(1)
        }
        setErr(bookingErrorMessage(e, t))
      }
      return
    }
    // Check the time is still free before sending the client to pay.
    setMoving(true)
    const fresh = await refreshSlots()
    setMoving(false)
    if (!fresh) return
    if (!fresh.some((x: any) => x.id === chosen.id)) {
      setSlotId(null)
      setStep(1)
      setErr(bookingErrorMessage({ code: 'SLOT_TAKEN' }, t))
      return
    }
    // Everything the checkout needs travels in the address, so a refresh or a shared link keeps it.
    const qs = new URLSearchParams({ sp: String(s.id), slot: String(chosen.id), type })
    if (pk.packageId) qs.set('pkg', String(pk.packageId))
    nav(`/app/bookings/checkout?${qs.toString()}`)
  }

  const Back = isRtl ? ArrowRight : ArrowLeft
  const Forward = isRtl ? ArrowLeft : ArrowRight
  const totalShown =
    resched
      ? 0
      : quote
        ? quote.session?.chargeEgp ?? 0
        : null
  const chargeKind = quote?.session?.kind

  return (
    <div>
      <button onClick={() => (step > 0 && !(resched && step === 1) ? setStep(step - 1) : nav(-1))} className="inline-flex items-center gap-2 min-h-11 font-semibold mb-2 cursor-pointer">
        <Back size={18} aria-hidden /> {t('booking.back', 'Back')}
      </button>
      <div className="mb-8" role="progressbar" aria-valuemin={1} aria-valuemax={3} aria-valuenow={step + 1} aria-label={fmt(t('booking.step_of', 'Step {n} of 3'), { n: step + 1 })}>
        <p className="font-semibold text-[15px] mb-3">
          {fmt(t('booking.step_of', 'Step {n} of 3'), { n: step + 1 })}: {steps[step]}
        </p>
        <div className="flex gap-2 max-w-xl">
          {steps.map((label, i) => (
            <span key={label} className={`h-2 flex-1 rounded-full ${i <= step ? 'bg-ink' : 'bg-line'}`} />
          ))}
        </div>
      </div>

      {!resched && !team.onTeam && (
        <p role="note" className="mb-6 rounded-xl bg-sand px-4 py-3 text-[15px] flex gap-2 items-start">
          <Info size={18} className="mt-0.5 shrink-0" aria-hidden />
          {fmt(t('booking.new_member_note', 'You will confirm {name} as part of your care team when you choose your plan, in the next step.'), { name: s.name })}
        </p>
      )}

      <div className="grid lg:grid-cols-[1fr_360px] gap-8 items-start">
        <div className="min-w-0">
          {step === 0 && (
            <div>
              <h2 className="h-display text-[28px]" style={{ letterSpacing: '-0.025em' }}>{t('booking.choose_package', 'Choose a package')}</h2>
              <div role="radiogroup" aria-label={t('booking.package', 'Package')} className="grid gap-3 mt-5">
                {options.map((p) => (
                  <button
                    key={p.id}
                    role="radio"
                    aria-checked={pkg === p.id}
                    onClick={() => setPkg(p.id)}
                    className={`text-left rtl:text-right rounded-2xl p-5 bg-white border-2 flex gap-4 items-start cursor-pointer ${pkg === p.id ? 'border-ink' : 'border-line hover:border-ink/40'}`}
                  >
                    <span className={`mt-1 size-6 rounded-full border-2 border-ink grid place-items-center shrink-0 ${pkg === p.id ? 'bg-ink text-white' : ''}`}>{pkg === p.id && <Check size={14} strokeWidth={3} />}</span>
                    <span className="flex-1">
                      <span className="font-bold block">{p.name}</span>
                      <span className="text-[15px] text-ink-2 block">{p.note}</span>
                    </span>
                    <span className="text-right rtl:text-left shrink-0">
                      {p.credit ? (
                        <span className="text-[14px] font-bold text-ok">{t('booking.prepaid', 'Prepaid')}</span>
                      ) : (
                        <>
                          <span className="num text-[22px] block">{p.price.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US')}</span>
                          <span className="text-[13px] text-ink-2">{t('booking.egp', 'EGP')}</span>
                        </>
                      )}
                    </span>
                  </button>
                ))}
              </div>
              <h3 className="font-bold mt-8 mb-3">{t('booking.session_type', 'Session type')}</h3>
              <div role="radiogroup" aria-label={t('booking.session_type', 'Session type')} className="grid sm:grid-cols-2 gap-3">
                {([
                  ['video', Video, t('booking.video_desc', '30 minutes, live with your specialist.')],
                  ['chat', MessageSquare, fmt(t('booking.chat_desc', 'Send updates in the app. Reply within 4 hours. {pct}% cheaper on single sessions.'), { pct: chatSavingPct })],
                ] as const).map(([value, Icon, d]) => (
                  <button
                    key={value}
                    role="radio"
                    aria-checked={type === value}
                    onClick={() => setType(value)}
                    className={`text-left rtl:text-right rounded-2xl p-5 bg-white border-2 cursor-pointer ${type === value ? 'border-ink' : 'border-line hover:border-ink/40'}`}
                  >
                    <span className="flex items-center gap-2 font-bold"><Icon size={20} aria-hidden /> {sessionTypeLabel(value)}{type === value && <Check size={18} className="ms-auto" aria-hidden />}</span>
                    <span className="text-[15px] text-ink-2 block mt-1">{d}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 1 && (
            <div>
              <h2 className="h-display text-[28px]" style={{ letterSpacing: '-0.025em' }}>
                {resched ? t('booking.pick_new_time', 'Pick a new time') : t('booking.pick_date_time', 'Pick a date and time')}
              </h2>
              <p className="text-ink-2 mt-1 flex items-center gap-2"><Info size={16} aria-hidden /> {t('booking.cairo_time', 'All times are Cairo time.')}</p>
              {serverSlots.length > 0 && (
                <p className="mt-1 text-[15px] font-semibold">{fmt(t('booking.next_free', 'Next free time: {when}'), { when: cairoSlot(serverSlots[0].startsAt, lang).label })}</p>
              )}
              {days.length === 0 ? (
                <Card className="mt-6 p-4 sm:p-8">
                  <EmptyState
                    title={fmt(t('booking.no_times_title', '{name} has no free times right now'), { name: s.name })}
                    text={t('booking.no_times_text', 'New times open every day. Try again in a moment, or tell us and we will help you get a session.')}
                    action={
                      <div className="flex flex-col items-stretch gap-2 w-full max-w-xs mx-auto">
                        <Btn onClick={refreshSlots} disabled={refreshing}>{refreshing ? t('booking.refreshing', 'Checking...') : t('booking.refresh_times', 'Check again')}</Btn>
                        <Btn to="/app/my-specialists" variant="secondary">{t('booking.back_team', 'Back to my specialists')}</Btn>
                        <Btn variant="ghost" className="underline" onClick={() => setSupportOpen(true)}>{t('booking.contact_support', 'Contact support')}</Btn>
                      </div>
                    }
                  />
                </Card>
              ) : (
                <>
                  <div role="radiogroup" aria-label={t('booking.date', 'Date')} className="mt-5 grid grid-cols-4 sm:grid-cols-7 gap-2">
                    {days.map((d) => (
                      <button
                        key={d.key}
                        role="radio"
                        aria-checked={dayKey === d.key}
                        aria-label={`${d.weekday} ${d.day} ${d.month}`}
                        onClick={() => { setDayKey(d.key); setSlotId(null) }}
                        className={`min-h-[72px] rounded-xl border-2 flex flex-col items-center justify-center cursor-pointer ${dayKey === d.key ? 'bg-ink text-white border-ink' : 'bg-white border-line hover:border-ink/40'}`}
                      >
                        <span className="text-[13px] font-semibold">{d.weekday}</span>
                        <span className="num text-[22px]">{d.day}</span>
                        <span className="text-[11px] opacity-70">{d.month}</span>
                      </button>
                    ))}
                  </div>
                  {day && (
                    <>
                      <h3 className="font-bold mt-8 mb-3">{fmt(t('booking.free_times_on', 'Free times on {day}'), { day: `${day.weekday} ${day.day} ${day.month}` })}</h3>
                      <div role="radiogroup" aria-label={t('booking.time', 'Time')} className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {day.slots.map((sl) => (
                          <button
                            key={sl.id}
                            role="radio"
                            aria-checked={slotId === sl.id}
                            onClick={() => { setSlotId(sl.id); setErr('') }}
                            className={`min-h-12 rounded-xl border font-bold cursor-pointer ${slotId === sl.id ? 'bg-ink text-white border-ink' : 'bg-white border-ink/25 hover:border-ink'}`}
                          >
                            {sl.time}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
              {!chosen && days.length > 0 && <p id="time-hint" className="text-ink-2 text-[14px] mt-4">{t('booking.choose_time_first', 'Choose a time to continue.')}</p>}
              {err && <p role="alert" className="text-bad font-semibold text-[14px] mt-3">{err}</p>}
            </div>
          )}

          {step === 2 && (
            <div>
              <h2 className="h-display text-[28px]" style={{ letterSpacing: '-0.025em' }}>{t('booking.review_confirm', 'Review and confirm')}</h2>
              <Card className="mt-5 divide-y divide-line">
                {(resched
                  ? [
                      [t('booking.specialist', 'Specialist'), s.name],
                      [t('booking.current_time', 'Current time'), wasWhen ?? ''],
                      [t('booking.new_time', 'New time'), `${when}, ${t('booking.cairo_suffix', 'Cairo time')}`],
                    ]
                  : [
                      [t('booking.specialist', 'Specialist'), s.name],
                      [t('booking.package', 'Package'), `${pk.name} (${pk.n} ${pk.n === 1 ? t('booking.session_one', 'session') : t('booking.session_many', 'sessions')})`],
                      [t('booking.type', 'Type'), sessionTypeLabel(type)],
                      [t('booking.first_session', 'First session'), `${when}, ${t('booking.cairo_suffix', 'Cairo time')}`],
                    ]
                ).map(([k, v]) => (
                  <div key={k} className="p-4 flex justify-between gap-4">
                    <span className="text-ink-2">{k}</span>
                    <span className="font-bold text-right rtl:text-left">{v}</span>
                  </div>
                ))}
              </Card>
              <p className="text-[15px] text-ink-2 mt-4 max-w-lg">
                {fmt(t('booking.policy', 'Free cancellation and rescheduling up to {h} hours before. After that the session cannot be changed online.'), { h: config.cancelWindowHours })}
              </p>
              {err && <p role="alert" className="text-bad font-semibold text-[14px] mt-3">{err}</p>}
            </div>
          )}

          <div className="flex justify-between mt-10 gap-3">
            {step > 0 && !(resched && step === 1) ? (
              <Btn variant="secondary" onClick={() => setStep(step - 1)}><Back size={18} aria-hidden /> {t('booking.back', 'Back')}</Btn>
            ) : <span />}
            {step < 2 ? (
              <Btn onClick={next} disabled={step === 1 && !chosen} aria-describedby={step === 1 && !chosen ? 'time-hint' : undefined}>{t('booking.continue', 'Continue')} <Forward size={18} aria-hidden /></Btn>
            ) : (
              <Btn onClick={confirm} disabled={moving || (!resched && quote === undefined)}>
                {resched ? (moving ? t('booking.moving', 'Moving your session...') : t('booking.confirm_new_time', 'Confirm new time')) : t('booking.to_payment', 'Continue to payment')} <Forward size={18} aria-hidden />
              </Btn>
            )}
          </div>
        </div>

        <aside className="lg:sticky lg:top-24">
          <Card className="p-6">
            <p className="label text-ink-2">{t('booking.your_booking', 'Your booking')}</p>
            <div className="flex items-center gap-3 mt-3">
              <Avatar initials={s.initials} svc={s.svc} />
              <div>
                <p className="font-bold leading-5">{s.name}</p>
                <Tag svc={s.svc}>{s.role}</Tag>
              </div>
            </div>
            <dl className="mt-5 space-y-3 text-[15px]">
              {!resched && (
                <>
                  <div className="flex justify-between gap-3"><dt className="text-ink-2">{t('booking.package', 'Package')}</dt><dd className="font-semibold text-right rtl:text-left">{pk.name}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-ink-2">{t('booking.type', 'Type')}</dt><dd className="font-semibold">{sessionTypeLabel(type)}</dd></div>
                </>
              )}
              <div className="flex justify-between gap-3"><dt className="text-ink-2">{t('booking.when', 'When')}</dt><dd className="font-semibold text-right rtl:text-left">{when ?? t('booking.not_chosen', 'Not chosen yet')}</dd></div>
            </dl>
            {resched ? (
              <p className="mt-5 rounded-xl p-4 bg-sand text-[15px] font-semibold">{t('booking.resched_free', 'Moving a session is free. No payment is needed.')}</p>
            ) : (
              <>
                <div className={`mt-5 rounded-xl p-4 flex items-baseline justify-between ${(SVC[s.svc] || SVC.move).tint}`}>
                  <span className="font-semibold">{t('booking.total', 'Session total')}</span>
                  <span className="num text-[28px]" aria-busy={totalShown === null}>{totalShown === null ? (quote === null ? '–' : '…') : money(totalShown, lang)}</span>
                </div>
                {quote === null && <p role="alert" className="text-bad text-[13px] font-semibold mt-2">{t('booking.quote_failed', 'We could not load the price. You will see it before you pay.')}</p>}
                {chargeKind === 'package' && quote?.session && (
                  <p className="text-[13px] text-ink-2 mt-2">{fmt(t('booking.note_package', 'The first session buys the whole package ({n} sessions). The next ones are prepaid.'), { n: quote.session.packageSessions ?? '' })}</p>
                )}
                {chargeKind === 'credit' && <p className="text-[13px] text-ink-2 mt-2">{t('booking.note_credit', 'Paid with a credit from your package.')}</p>}
                {chargeKind === 'sponsored' && <p className="text-[13px] text-ink-2 mt-2">{t('booking.note_sponsored', 'Covered by your organization.')}</p>}
                {quote && !quote.hasMembership && !quote.sponsored && (
                  <p className="text-[13px] text-ink-2 mt-2">{t('booking.note_membership', 'Your membership is added at the payment step.')}</p>
                )}
              </>
            )}
          </Card>
          <Link to="/app/my-specialists" className="inline-flex min-h-11 items-center mt-3 text-[15px] font-semibold underline underline-offset-4">{t('booking.back_team', 'Back to my specialists')}</Link>
        </aside>
      </div>
      <SupportModal open={supportOpen} onClose={() => setSupportOpen(false)} initialCategory="session_dispute" />
    </div>
  )
}
