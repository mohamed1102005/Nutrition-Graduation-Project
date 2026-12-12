// Checkout.tsx — buy a membership and/or pay for one session.
//
// Everything this page needs travels in the address (?sp=&slot=&type=&pkg=&plan=), so a refresh or a
// shared link keeps the booking. Prices, discounts and the receipt all come from the server:
//   GET  /checkout/plans   the plans and policy numbers
//   POST /checkout/quote   what this client pays right now
//   POST /checkout        membership + care team + first session, in one transaction
//   POST /bookings        a session for someone who already has a membership
// Both POSTs carry an Idempotency-Key, so a double click or a retry never charges twice.

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { CreditCard, Smartphone, Store, Landmark, CircleCheck, Check, Building2, ShieldCheck, Copy, Calendar, Clock, Video, MessageSquare } from 'lucide-react'
import { Avatar, Btn, Card, EmptyState, Field, Skeleton, inputCls } from '../../ui'
import { api, getStoredUser, type CareField, type CheckoutConfig, type CheckoutQuote, type PaymentMethodId, type PlanName, type Receipt, type BookingView } from '../../api'
import { useLanguage } from '../../context/LanguageContext'
import { CareTeamPicker, type CareChoices } from '../../components/care/CareTeamPicker'
import { SLOT_ERRORS, bookingErrorMessage, cairoSlot, fieldOfType, fmt, forgetIdempotencyKey, idempotencyKeyFor, initialsOf, money } from '../../components/care/bookingUtils'

const METHODS: Record<PaymentMethodId, { labelKey: string; subKey: string; label: string; sub: string; icon: typeof CreditCard }> = {
  card: { labelKey: 'checkout.card', subKey: 'checkout.card_sub', label: 'Bank Card', sub: 'Visa, Mastercard & Meeza', icon: CreditCard },
  instapay: { labelKey: 'checkout.instapay', subKey: 'checkout.instapay_sub', label: 'InstaPay Egypt', sub: 'Instant bank transfer via IPA', icon: Landmark },
  vodafone_cash: { labelKey: 'checkout.vodafone', subKey: 'checkout.vodafone_sub', label: 'Smart Mobile Wallet', sub: 'Vodafone, Orange, Etisalat, WE', icon: Smartphone },
  fawry: { labelKey: 'checkout.fawry', subKey: 'checkout.fawry_sub', label: 'Fawry Pay Kiosk', sub: 'Pay with reference code at any outlet', icon: Store },
}

type Done = { receipt: Receipt; booking: BookingView | null; team: { specialists: any[]; unfilled: string[] } | null }

export default function Checkout() {
  const { t, lang } = useLanguage()
  const loc = useLocation()
  const [params, setParams] = useSearchParams()
  const user = getStoredUser()
  const orgName: string = user?.organization?.name || t('checkout.your_org', 'Your Organization')

  // ── The booking, read from the address ──────────────────────────────────
  const spId = Number(params.get('sp')) || 0
  const slotId = Number(params.get('slot')) || 0
  const sessionType: 'video' | 'chat' = params.get('type') === 'chat' ? 'chat' : 'video'
  const packageId = Number(params.get('pkg')) || undefined
  const bookingMode = spId > 0 && slotId > 0
  const brokenLink = (spId > 0) !== (slotId > 0) // half a booking: start again

  const [config, setConfig] = useState<CheckoutConfig | null>(null)
  const [spec, setSpec] = useState<any>(null)
  const [slot, setSlot] = useState<any | null | undefined>(undefined) // undefined = loading, null = no longer open
  const [loadError, setLoadError] = useState(false)
  const [quote, setQuote] = useState<CheckoutQuote | null>(null)
  const [quoteBusy, setQuoteBusy] = useState(true)
  const [quoteFailed, setQuoteFailed] = useState(false)

  const legacyPlan = (loc.state as { plan?: string } | null)?.plan
  const [plan, setPlan] = useState<PlanName>(() => {
    const wanted = params.get('plan') ?? legacyPlan
    return (['Starter', 'Plus', 'Full Team'] as const).find((p) => p === wanted) ?? 'Starter'
  })
  const [method, setMethod] = useState<PaymentMethodId>('card')
  const [f, setF0] = useState(() => ({ name: user?.name || '', num: '', exp: '', cvc: '', phone: '', handle: '' }))
  const [err, setErr] = useState<Record<string, string>>({})
  // Editing a field clears its message right away instead of leaving a stale error on screen.
  const setF = (next: typeof f) => {
    setF0(next)
    setErr((e) => {
      const changed = (Object.keys(next) as Array<keyof typeof f>).filter((k) => next[k] !== f[k])
      if (!changed.length || !changed.some((k) => k in e)) return e
      const copy = { ...e }
      for (const k of changed) delete copy[k]
      return copy
    })
  }
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)
  const [done, setDone] = useState<Done | null>(null)
  const [copied, setCopied] = useState(false)
  // Care team: the platform suggests a specialist per field and the client can pick someone else.
  const [choices, setChoices] = useState<CareChoices>({})
  const [slotError, setSlotError] = useState(false)

  // ── Load what the page needs; every failure is shown, none is swallowed ─────
  const load = useCallback(() => {
    setLoadError(false)
    setSlot(bookingMode ? undefined : null)
    Promise.all([
      api.getCheckoutConfig(),
      bookingMode ? api.getSpecialist(spId) : Promise.resolve(null),
      bookingMode ? api.getSpecialistSlots(spId) : Promise.resolve(null),
    ])
      .then(([cfg, spRes, slotsRes]) => {
        setConfig(cfg)
        if (spRes) setSpec(spRes.specialist)
        if (slotsRes) setSlot((slotsRes.slots || []).find((x: any) => x.id === slotId) ?? null)
      })
      .catch((e) => {
        console.error('Checkout failed to load:', e)
        setLoadError(true)
      })
  }, [bookingMode, spId, slotId])

  useEffect(() => {
    if (!brokenLink) load()
  }, [load, brokenLink])

  // The server's numbers: what this client pays right now for this plan and session.
  const refreshQuote = useCallback(() => {
    if (!config || brokenLink) return Promise.resolve()
    setQuoteBusy(true)
    setQuoteFailed(false)
    return api
      .quoteCheckout({ planName: plan, booking: bookingMode ? { specialistId: spId, sessionType, packageId } : undefined })
      .then((q) => setQuote(q))
      .catch((e) => {
        console.error('Quote failed:', e)
        setQuoteFailed(true)
      })
      .finally(() => setQuoteBusy(false))
  }, [config, brokenLink, plan, bookingMode, spId, sessionType, packageId])

  useEffect(() => {
    refreshQuote()
  }, [refreshQuote])

  const isSponsored = Boolean(quote?.sponsored)
  const needsPlan = Boolean(quote && !quote.hasMembership && !quote.sponsored)
  const bookedField: CareField | null = spec ? fieldOfType(spec.type) : null

  // The booked specialist is the starting pick for their field: you confirm who you are booking.
  useEffect(() => {
    if (needsPlan && bookingMode && spec && bookedField) {
      setChoices((c) => (Object.keys(c).length ? c : { [bookedField]: spec.id }))
    }
  }, [needsPlan, bookingMode, spec, bookedField])

  // A plan that does not cover the booked specialist's field cannot be chosen.
  const planCovers = (p: CheckoutConfig['plans'][number]) => !bookingMode || !bookedField || p.fields.includes(bookedField)
  useEffect(() => {
    if (!config || !needsPlan) return
    const current = config.plans.find((p) => p.name === plan)
    if (current && !planCovers(current)) {
      const alt = config.plans.find(planCovers)
      if (alt) setPlan(alt.name)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, needsPlan, bookedField])

  const changePlan = (name: PlanName) => {
    setPlan(name)
    setParams((p) => { p.set('plan', name); return p }, { replace: true })
  }

  const mismatch = needsPlan && bookingMode && spec && bookedField && Object.keys(choices).length > 0 && choices[bookedField] !== spec.id
  const total = quote?.totalEgp ?? 0
  const fieldName = (fl: string) => t(`checkout.field_${fl.toLowerCase()}`, fl)
  const planNote: Record<PlanName, string> = {
    Starter: t('checkout.plan_starter', 'One specialist: a trainer or a dietitian.'),
    Plus: t('checkout.plan_plus', 'A trainer and a dietitian, working together.'),
    'Full Team': t('checkout.plan_full', 'Move, Eat and Recover specialists together.'),
  }

  // ── Submit ──────────────────────────────────────────────────────────────
  const validate = () => {
    const v: Record<string, string> = {}
    if (total > 0) {
      if (method === 'card') {
        if (f.name.trim().length < 2) v.name = t('checkout.err_name', 'Cardholder name is required.')
        if (f.num.replace(/\s/g, '').length !== 16) v.num = t('checkout.err_card', 'Enter a valid 16-digit card number.')
        const m = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(f.exp)
        if (!m) v.exp = t('checkout.err_exp', 'Use format MM/YY.')
        else {
          const now = new Date()
          const expired = Number(m[2]) < now.getFullYear() % 100 || (Number(m[2]) === now.getFullYear() % 100 && Number(m[1]) < now.getMonth() + 1)
          if (expired) v.exp = t('checkout.err_exp_past', 'This card has expired.')
        }
        if (!/^\d{3,4}$/.test(f.cvc)) v.cvc = t('checkout.err_cvc', 'Enter the 3 or 4 digit security code.')
      }
      if (method === 'vodafone_cash' && !/^01[0125][0-9]{8}$/.test(f.phone)) {
        v.phone = t('checkout.err_phone', 'Enter an 11-digit Egyptian mobile number (e.g. 01012345678).')
      }
      if (method === 'instapay' && !/^[^\s@]+@[^\s@]+$/.test(f.handle)) {
        v.handle = t('checkout.err_handle', 'Enter a valid InstaPay address (e.g. name@instapay).')
      }
    }
    return v
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    // A second click while the first request is still running must do nothing.
    if (inFlight.current || submitting || !quote || quoteBusy || !config) return
    const v = validate()
    setErr(v)
    if (Object.keys(v).length) return
    if (mismatch) return setErr({ general: bookingErrorMessage({ code: 'BOOKING_SPECIALIST_NOT_CHOSEN' }, t) })

    inFlight.current = true
    setSubmitting(true)
    setSlotError(false)
    const booking = bookingMode ? { specialistId: spId, slotId, sessionType, packageId } : undefined
    const fingerprint = `${needsPlan ? 'checkout' : 'booking'}:${spId}:${slotId}:${sessionType}:${packageId ?? 0}:${needsPlan ? plan : ''}`
    const key = idempotencyKeyFor(fingerprint)
    try {
      let result: Done
      if (needsPlan) {
        const res = await api.checkout({ planName: plan, method, choices, booking }, key)
        result = { receipt: res.receipt, booking: res.booking, team: res.careTeam }
      } else if (booking) {
        const res = await api.createBooking({ ...booking, paymentMethod: isSponsored ? undefined : method }, key)
        result = { receipt: res.receipt, booking: res.booking, team: null }
      } else {
        return
      }
      forgetIdempotencyKey(fingerprint)
      setDone(result)
    } catch (error: any) {
      console.error('Checkout error:', error)
      if (SLOT_ERRORS.has(error?.code)) setSlotError(true)
      // The membership changed under us (bought in another tab, or sponsored): show the right form.
      if (error?.code === 'ALREADY_SUBSCRIBED' || error?.code === 'ALREADY_SPONSORED' || error?.code === 'SUBSCRIPTION_REQUIRED') refreshQuote()
      setErr({ general: bookingErrorMessage(error, t) })
    } finally {
      inFlight.current = false
      setSubmitting(false)
    }
  }

  const copyReference = (text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // ── States before the form ──────────────────────────────────────────────
  const startAgain = (title: string, text: string, to = '/app/my-specialists', label = t('checkout.start_again', 'Start again')) => (
    <div className="max-w-xl mx-auto py-8">
      <Card className="p-4 sm:p-8">
        <EmptyState title={title} text={text} action={<Btn to={to}>{label}</Btn>} />
      </Card>
    </div>
  )

  if (brokenLink) {
    return startAgain(t('checkout.broken_title', 'This booking link is incomplete'), t('checkout.broken_text', 'Choose a specialist and a time again to continue.'))
  }
  if (loadError) {
    return (
      <div className="max-w-xl mx-auto py-8">
        <Card className="p-4 sm:p-8">
          <EmptyState
            title={t('checkout.load_failed_title', 'We could not load checkout')}
            text={t('checkout.load_failed_text', 'Nothing was charged. Check your connection and try again.')}
            action={<Btn onClick={load}>{t('my_specialists.retry', 'Try again')}</Btn>}
          />
        </Card>
      </div>
    )
  }
  if (!config || slot === undefined) return <Skeleton className="h-[420px] max-w-4xl mx-auto" />
  if (bookingMode && (!spec || slot === null)) {
    return startAgain(
      t('checkout.slot_gone_title', 'This time is no longer available'),
      t('checkout.slot_gone_text', 'Someone may have booked it, or it has passed. Pick another time. Nothing was charged.'),
      `/app/specialists/${spId}/book`,
      t('checkout.pick_another', 'Choose another time'),
    )
  }
  if (quoteFailed && !quote) {
    return (
      <div className="max-w-xl mx-auto py-8">
        <Card className="p-4 sm:p-8">
          <EmptyState
            title={t('checkout.load_failed_title', 'We could not load checkout')}
            text={t('checkout.load_failed_text', 'Nothing was charged. Check your connection and try again.')}
            action={<Btn onClick={() => refreshQuote()}>{t('my_specialists.retry', 'Try again')}</Btn>}
          />
        </Card>
      </div>
    )
  }
  if (!quote) return <Skeleton className="h-[420px] max-w-4xl mx-auto" />

  // Nothing to buy: a membership page for someone who already has one.
  if (!bookingMode && !needsPlan && !done) {
    return startAgain(
      isSponsored ? t('checkout.sponsored_title', 'Your organization covers your membership') : t('checkout.has_plan_title', 'Your membership is already active'),
      isSponsored ? t('checkout.sponsored_text', 'You do not need to pay. Book sessions with the specialists your organization assigned.') : t('checkout.has_plan_text', 'You can book sessions with your care team.'),
      '/app/my-specialists',
      t('checkout.go_team', 'Meet my care team'),
    )
  }

  // ── Success ─────────────────────────────────────────────────────────────
  if (done) {
    const refs = done.receipt.lines.filter((l) => l.reference)
    const mainRef = done.booking?.reference ?? refs[0]?.reference ?? ''
    const lineLabel: Record<string, string> = {
      membership: t('checkout.line_membership', 'Membership'),
      package: t('checkout.line_package', 'Session package'),
      session: t('checkout.line_session', 'Session'),
      credit: t('checkout.line_credit', 'Session (package credit)'),
      sponsored: t('checkout.line_sponsored', 'Session (covered by your organization)'),
    }
    const team = done.team
    return (
      <div className="max-w-xl mx-auto py-8 space-y-6">
        <Card className="p-8 text-center bg-white border border-line space-y-5">
          <div className="size-16 rounded-2xl bg-ok-tint text-ok grid place-items-center mx-auto">
            <CircleCheck size={36} strokeWidth={2.5} />
          </div>

          <div>
            <span className="text-xs font-bold text-ok">
              {done.receipt.totalEgp === 0 && isSponsored ? t('checkout.sponsorship_verified', 'Corporate Sponsorship Verified') : t('checkout.payment_ok', 'Payment Successfully Processed')}
            </span>
            <h2 className="h-display text-[22px] sm:text-[24px] text-ink mt-1">
              {done.booking ? t('checkout.confirmed_title', 'Your Session is Confirmed') : t('checkout.membership_active', 'Your membership is active')}
            </h2>
            <p className="text-sm text-ink-2 mt-1 max-w-md mx-auto">
              {done.booking
                ? t('checkout.confirmed_text', 'You will find the session and its join link in My bookings.')
                : team && team.specialists.length > 0
                  ? t('checkout.team_ready', 'We matched your care team. You can book sessions with them now.')
                  : t('checkout.membership_ready', 'You can now book sessions with your specialists.')}
            </p>
          </div>

          {team && (team.specialists.length > 0 || team.unfilled.length > 0) && (
            <div className="p-4 rounded-xl border border-line/60 bg-white text-left rtl:text-right">
              <p className="text-xs font-bold text-ink-2 mb-2">{t('checkout.team_title', 'Your care team')}</p>
              <ul className="space-y-2">
                {team.specialists.map((sp: any) => (
                  <li key={sp.specialistId} className="flex items-center justify-between gap-3 text-sm">
                    <span>
                      <span className="font-bold text-ink block">{sp.name}</span>
                      <span className="text-ink-2 text-xs">{fieldName(sp.field)}</span>
                    </span>
                    {!done.booking && (
                      <Link to={`/app/specialists/${sp.specialistId}/book`} className="text-xs font-bold underline underline-offset-4 whitespace-nowrap">
                        {t('checkout.book_first', 'Book first session')}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
              {team.unfilled.length > 0 && (
                <p className="text-xs text-ink-2 mt-2">
                  {t('checkout.team_unfilled', 'We are still matching you in')} {team.unfilled.map(fieldName).join(', ')}.
                </p>
              )}
            </div>
          )}

          {mainRef && (
            <div className="p-4 rounded-xl border border-line bg-paper/60 text-center">
              <span className="text-xs font-semibold text-ink-2 block">{done.booking ? t('checkout.ref_code', 'Booking Confirmation Reference') : t('checkout.membership_ref', 'Membership reference')}</span>
              <div className="flex items-center justify-center gap-2 mt-1">
                <span className="num font-bold text-xl text-ink">{mainRef}</span>
                <button type="button" onClick={() => copyReference(mainRef)} className="size-8 rounded-lg hover:bg-white text-ink-2 hover:text-ink grid place-items-center transition cursor-pointer" aria-label={t('checkout.copy_ref', 'Copy reference code')}>
                  {copied ? <Check size={16} className="text-ok" /> : <Copy size={16} />}
                </button>
              </div>
              {copied && <p className="text-xs text-ok font-semibold mt-1">{t('checkout.copied', 'Copied to clipboard')}</p>}
            </div>
          )}

          {/* The receipt is what the server charged, line by line */}
          <div className="p-4 rounded-xl border border-line/60 bg-white text-left rtl:text-right space-y-2 text-xs">
            {done.booking && (
              <>
                <div className="flex justify-between py-1 border-b border-line/60">
                  <span className="text-ink-2 font-medium">{t('checkout.assigned_specialist', 'Specialist:')}</span>
                  <span className="font-bold text-ink">{done.booking.specialist.name}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-line/60">
                  <span className="text-ink-2 font-medium">{t('checkout.scheduled_date', 'Scheduled Time:')}</span>
                  <span className="font-bold text-ink num">{cairoSlot(done.booking.slot.startsAt, lang).label}</span>
                </div>
              </>
            )}
            {done.receipt.lines.map((l, i) => (
              <div key={i} className="flex justify-between py-1 border-b border-line/60">
                <span className="text-ink-2 font-medium">{lineLabel[l.kind]}{l.reference ? ` · ${l.reference}` : ''}</span>
                <span className="font-bold text-ink num">{money(l.amountEgp, lang)}</span>
              </div>
            ))}
            <div className="flex justify-between py-1">
              <span className="text-ink font-bold">{t('checkout.total_paid', 'Total Amount Paid:')}</span>
              <span className="font-bold text-ink num">{money(done.receipt.totalEgp, lang)}</span>
            </div>
          </div>

          <div className="pt-2 flex flex-col sm:flex-row gap-3">
            {done.booking ? (
              <Btn to="/app/bookings" className="w-full">{t('checkout.go_bookings', 'View in My Bookings')}</Btn>
            ) : (
              <Btn to="/app/my-specialists" className="w-full">{t('checkout.go_team', 'Meet my care team')}</Btn>
            )}
            <Btn to="/app/today" variant="secondary" className="w-full">{t('checkout.return_dashboard', 'Return to Dashboard')}</Btn>
          </div>
        </Card>
      </div>
    )
  }

  // ── Form ────────────────────────────────────────────────────────────────
  const when = slot ? cairoSlot(slot.startsAt, lang).label : ''
  const payNothing = total === 0
  const sessionLine = quote.session
  const sessionLabel =
    sessionLine?.kind === 'package'
      ? fmt(t('checkout.pkg_line', 'Package: {name}'), { name: sessionLine.packageName ?? '' })
      : sessionLine?.kind === 'credit'
        ? t('checkout.credit_line', 'Session (package credit)')
        : t('checkout.session_base', 'Session Base Rate')
  const submitLabel = submitting
    ? t('checkout.securing', 'Securing Reservation...')
    : isSponsored
      ? t('checkout.confirm_sponsored', 'Confirm Employer-Sponsored Reservation')
      : `${bookingMode ? t('checkout.complete_res', 'Complete Reservation') : t('checkout.start_membership', 'Start membership')} · ${money(total, lang)}`
  const canSubmit = !submitting && !quoteBusy && Boolean(quote) && Boolean(config) && !mismatch

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div className="border-b border-line pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-ink-2 mb-1">
            <ShieldCheck size={14} className="text-ok" aria-hidden /> {t('checkout.encrypted', '256-bit Encrypted Checkout')}
          </div>
          <h2 className="h-display text-[22px] sm:text-[24px] text-ink">
            {bookingMode ? t('checkout.title', 'Confirm & Reserve Session') : t('checkout.membership_title', 'Start your membership')}
          </h2>
        </div>
        {bookingMode && (
          <Link to={`/app/specialists/${spId}/book`} className="text-xs font-bold text-ink-2 hover:text-ink transition underline cursor-pointer">
            {t('checkout.change_date', 'Change date')}
          </Link>
        )}
      </div>

      <form onSubmit={submit} noValidate className="grid lg:grid-cols-[1fr_360px] gap-8 items-start">
        <div className="space-y-6">
          {isSponsored ? (
            <Card className="p-6 bg-sand/30 border border-line space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-ink">
                <Building2 size={16} aria-hidden /> {t('checkout.corp_covered', 'Corporate Benefit Covered')}
              </div>
              <h2 className="text-lg font-bold text-ink">{fmt(t('checkout.sponsored_by', 'Sponsored by {org}'), { org: orgName })}</h2>
              <p className="text-xs text-ink/80 leading-relaxed">
                {t('checkout.sponsored_body', "Your consultation is 100% sponsored under your employer's health and performance benefit tier. Zero out-of-pocket payment or credit card is required.")}
              </p>
            </Card>
          ) : (
            <div className="space-y-4">
              {needsPlan && (
                <div>
                  <p className="text-xs font-bold text-ink-2 mb-2">
                    {bookingMode ? t('checkout.choose_plan_required', 'Choose your membership (required to book)') : t('checkout.choose_plan', 'Choose your membership')}
                  </p>
                  <div role="radiogroup" aria-label={t('checkout.membership', 'Membership')} className="grid gap-3">
                    {config.plans.map((pl) => {
                      const covers = planCovers(pl)
                      return (
                        <button
                          key={pl.name}
                          type="button"
                          role="radio"
                          aria-checked={plan === pl.name}
                          disabled={!covers}
                          onClick={() => changePlan(pl.name)}
                          className={`text-left rtl:text-right p-4 rounded-xl border flex items-center justify-between gap-3 ${covers ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'} ${plan === pl.name ? 'border-ink border-2 bg-white' : 'border-line bg-white hover:border-ink/40'}`}
                        >
                          <span>
                            <span className="font-bold text-sm block">{pl.name}</span>
                            <span className="text-xs text-ink-2">{covers ? planNote[pl.name] : t('checkout.plan_no_cover', 'Does not include the specialist you are booking.')}</span>
                          </span>
                          <span className="num font-bold whitespace-nowrap">{money(pl.priceEgp, lang)}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
              {needsPlan && <CareTeamPicker plan={plan} choices={choices} onChange={setChoices} />}
              {mismatch && spec && (
                <p role="alert" className="text-xs font-semibold text-bad p-3 rounded-xl bg-bad-tint">
                  {fmt(t('checkout.mismatch', 'You are booking {name}, but chose someone else for {field}. Pick {name} above, or change your booking.'), { name: spec.name, field: fieldName(bookedField!) })}
                </p>
              )}

              {payNothing ? (
                <Card className="p-6 bg-sand/30 border border-line">
                  <p className="text-sm text-ink">{t('checkout.nothing_to_pay', 'Nothing to pay today: this session is covered by a package you already paid for.')}</p>
                </Card>
              ) : (
                <>
                  <div>
                    <p className="text-xs font-bold text-ink-2 block mb-2" id="pay-method-label">{t('checkout.select_method', 'Select Payment Method')}</p>
                    <div role="radiogroup" aria-labelledby="pay-method-label" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {config.paymentMethods.map((id) => {
                        const m = METHODS[id]
                        const I = m.icon
                        const isSelected = method === id
                        return (
                          <button
                            key={id}
                            type="button"
                            role="radio"
                            aria-checked={isSelected}
                            onClick={() => { setMethod(id); setErr({}) }}
                            className={`text-left rtl:text-right p-4 rounded-xl border transition cursor-pointer flex items-start gap-3 ${isSelected ? 'bg-ink text-white border-ink' : 'bg-white border-line hover:border-ink/40 text-ink'}`}
                          >
                            <I size={20} className={`shrink-0 mt-0.5 ${isSelected ? 'text-white' : 'text-ink-2'}`} />
                            <div>
                              <p className="font-bold text-sm leading-tight">{t(m.labelKey, m.label)}</p>
                              <p className={`text-xs mt-0.5 ${isSelected ? 'text-white/80' : 'text-ink-2'}`}>{t(m.subKey, m.sub)}</p>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <Card className="p-6 bg-white border border-line">
                    {method === 'card' && (
                      <div className="space-y-4">
                        <Field label={t('checkout.cardholder_name', 'Cardholder Name')} error={err.name}>
                          {(p) => <input {...p} autoComplete="cc-name" placeholder="e.g. Sara Hassan" className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}
                        </Field>
                        <Field label={t('checkout.card_number', 'Card Number')} error={err.num}>
                          {(p) => (
                            <input {...p} autoComplete="cc-number" inputMode="numeric" placeholder="•••• •••• •••• ••••" className={`${inputCls} num`} value={f.num} onChange={(e) => setF({ ...f, num: e.target.value.replace(/\D/g, '').slice(0, 16).replace(/(\d{4})(?=\d)/g, '$1 ') })} />
                          )}
                        </Field>
                        <div className="grid grid-cols-2 gap-4">
                          <Field label={t('checkout.exp_date', 'Expiration Date')} error={err.exp} helper="MM/YY">
                            {(p) => (
                              <input {...p} autoComplete="cc-exp" inputMode="numeric" placeholder="08/28" className={`${inputCls} num`} value={f.exp} onChange={(e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 4); setF({ ...f, exp: d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d }) }} />
                            )}
                          </Field>
                          <Field label={t('checkout.cvc', 'Security Code (CVC)')} error={err.cvc}>
                            {(p) => (
                              <input {...p} autoComplete="cc-csc" inputMode="numeric" placeholder="123" className={`${inputCls} num`} value={f.cvc} onChange={(e) => setF({ ...f, cvc: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
                            )}
                          </Field>
                        </div>
                      </div>
                    )}

                    {method === 'instapay' && (
                      <div className="space-y-3">
                        <Field label={t('checkout.instapay_address', 'InstaPay IPA Address')} error={err.handle} helper={t('checkout.instapay_helper', 'Instant payment address registered with Central Bank IPN')}>
                          {(p) => <input {...p} placeholder="username@instapay" className={inputCls} value={f.handle} onChange={(e) => setF({ ...f, handle: e.target.value })} />}
                        </Field>
                        <p className="text-xs text-ink-2 bg-paper/60 p-3 rounded-xl border border-line">
                          {t('checkout.instapay_note', "After clicking confirm, an instant transfer prompt will be requested through your bank's InstaPay gateway.")}
                        </p>
                      </div>
                    )}

                    {method === 'vodafone_cash' && (
                      <div className="space-y-3">
                        <Field label={t('checkout.wallet_number', 'Smart Mobile Wallet Number')} error={err.phone} helper={t('checkout.wallet_helper', 'Vodafone, Orange, Etisalat, or WE Pay mobile number')}>
                          {(p) => (
                            <input {...p} inputMode="numeric" placeholder="01012345678" className={`${inputCls} num`} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value.replace(/\D/g, '').slice(0, 11) })} />
                          )}
                        </Field>
                        <p className="text-xs text-ink-2 bg-paper/60 p-3 rounded-xl border border-line">
                          {t('checkout.wallet_note', 'You will receive an automated PIN verification prompt directly on your mobile handset to approve the transaction.')}
                        </p>
                      </div>
                    )}

                    {method === 'fawry' && (
                      <div className="space-y-2 text-xs text-ink-2 leading-relaxed bg-paper/60 p-4 rounded-xl border border-line">
                        <p className="font-bold text-sm text-ink mb-1">{t('checkout.fawry_title', 'Pay at any Fawry Outlet across Egypt')}</p>
                        <p>{t('checkout.fawry_note', 'A unique Fawry reference code is generated when you confirm. Present it at any Fawry kiosk or retail point of sale to complete the payment.')}</p>
                      </div>
                    )}
                  </Card>
                </>
              )}
            </div>
          )}

          {err.general && (
            <div role="alert" className="text-xs font-semibold text-bad p-3 rounded-xl bg-bad-tint space-y-1">
              <p>{err.general}</p>
              {slotError && spId > 0 && (
                <Link to={`/app/specialists/${spId}/book`} className="underline underline-offset-4 font-bold">
                  {t('checkout.pick_another', 'Choose another time')}
                </Link>
              )}
            </div>
          )}

          <Btn type="submit" disabled={!canSubmit} aria-busy={submitting || quoteBusy} className="w-full !h-12 text-sm font-bold">
            {quoteBusy && !submitting ? t('checkout.updating', 'Updating price...') : submitLabel}
          </Btn>
        </div>

        {/* Order summary: the server's numbers */}
        <Card className="p-6 bg-white border border-line space-y-5 lg:sticky lg:top-24">
          <h2 className="font-bold text-[17px] text-ink pb-3 border-b border-line">{t('checkout.summary_title', 'Reservation Summary')}</h2>

          {bookingMode && spec && (
            <div className="flex items-center gap-3">
              <Avatar initials={initialsOf(spec.name)} svc={fieldOfType(spec.type)} size={48} />
              <p className="font-bold text-sm text-ink">{spec.name}</p>
            </div>
          )}

          {bookingMode && (
            <div className="space-y-2.5 text-xs text-ink-2 border-y border-line py-4">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5"><Calendar size={13} /> {t('checkout.scheduled_date', 'Scheduled Time:')}</span>
                <strong className="text-ink font-semibold num">{when}</strong>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5">{sessionType === 'video' ? <Video size={13} /> : <MessageSquare size={13} />} {t('checkout.session_format', 'Session Format:')}</span>
                <strong className="text-ink font-semibold">{sessionType === 'video' ? t('booking.video_call', 'Video call') : t('booking.chat_checkin', 'Chat check-in')}</strong>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5"><Clock size={13} /> {t('checkout.duration', 'Duration:')}</span>
                <strong className="text-ink font-semibold">{t('checkout.thirty_min', '30 minutes')}</strong>
              </div>
            </div>
          )}

          <div className="space-y-2 text-xs" aria-busy={quoteBusy}>
            {quote.membership && (
              <div className="flex justify-between text-ink-2">
                <span>{fmt(t('checkout.plan_line', '{plan} membership'), { plan: quote.membership.planName })}</span>
                <span className="num font-semibold text-ink">{money(quote.membership.priceEgp, lang)}</span>
              </div>
            )}
            {sessionLine && (
              <div className="flex justify-between text-ink-2">
                <span>{sessionLabel}</span>
                <span className="num font-semibold text-ink">{money(isSponsored ? sessionLine.priceEgp : sessionLine.chargeEgp, lang)}</span>
              </div>
            )}
            <div className="flex justify-between text-base font-bold text-ink pt-2 border-t border-line">
              <span>{t('checkout.total_payable', 'Total Payable')}</span>
              <span className="num text-xl">{money(total, lang)}</span>
            </div>
          </div>

          <div className="pt-2">
            <p className="text-[11px] leading-relaxed text-ink-2 bg-sand/30 p-3 rounded-xl border border-line/60">
              <strong className="text-ink">{t('checkout.policy_title', 'Cancellation policy:')}</strong>{' '}
              {fmt(t('checkout.policy_text', 'Free cancellation and rescheduling up to {h} hours before the session.'), { h: config.cancelWindowHours })}
            </p>
          </div>
        </Card>
      </form>
    </div>
  )
}
