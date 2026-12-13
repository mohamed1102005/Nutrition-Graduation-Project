import { useEffect, useState, type FormEvent } from 'react'
import { Activity, Coins, Receipt, ShieldCheck, Users } from 'lucide-react'
import { Btn, Card, EmptyState, Field, Gate, PageHead, Skeleton, inputCls, type DemoState } from '../../ui'
import { api, type OrgBilling } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

/**
 * Org admin > Billing (/app/org/billing)
 *
 * What the organization pays the platform and what it gets for it: the price per seat,
 * this month's running cost, every invoice, and engagement counts (cost per active
 * member, sessions delivered, 30-day trends). Money and counts only: no member's health
 * information ever appears here, and averages are hidden for groups under 5 members.
 */
export default function OrgBillingPage() {
  const { t, lang } = useLanguage()
  const [state, setState] = useState<DemoState>('loading')
  const [bill, setBill] = useState<OrgBilling | null>(null)
  const [kpis, setKpis] = useState<any[]>([])
  const [seats, setSeats] = useState('')
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = () => {
    setState('loading')
    api
      .getOrgBilling()
      .then((res) => {
        setBill(res)
        setState('loaded')
      })
      .catch(() => setState('error'))
    // Engagement trends are a nice-to-have: the bill still shows if they fail.
    api.getAnalytics({ range: '30d' }).then((a) => setKpis(Array.isArray(a?.kpis) ? a.kpis : [])).catch(() => setKpis([]))
  }
  useEffect(load, [])

  const cur = lang === 'ar' ? 'ج.م' : 'EGP'
  const money = (n: number) => `${n.toLocaleString('en-US')} ${cur}`
  const day = (s: string | null) => (s ? new Date(s).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-')

  const requestSeats = async (e: FormEvent) => {
    e.preventDefault()
    const n = Number(seats)
    if (!Number.isInteger(n) || n < 1) {
      setMsg({ ok: false, text: t('billing.seats_invalid', 'Enter how many seats you want in total.') })
      return
    }
    setBusy(true)
    setMsg(null)
    try {
      await api.requestOrgSeats(n, note.trim() || undefined)
      setMsg({ ok: true, text: t('billing.request_sent', 'Request sent. The Rebound team will confirm your new seat limit.') })
      setSeats('')
      setNote('')
    } catch (err: any) {
      setMsg({ ok: false, text: err?.message || t('billing.request_failed', 'Could not send the request. Please try again.') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHead
        title={t('billing.title', 'Billing')}
        sub={t('billing.sub', 'What your organization pays Rebound, and what your members get for it.')}
      />

      <Gate
        state={state}
        retry={load}
        skeleton={<div className="space-y-4"><Skeleton className="h-32" /><Skeleton className="h-64" /></div>}
        empty={<Card><EmptyState title={t('billing.empty', 'No billing information yet')} text="" /></Card>}
      >
        {bill && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2"><span className="label">{t('billing.seat_price', 'Price per seat')}</span><Coins size={18} aria-hidden /></div>
                <p className="num text-[28px] leading-none mt-3">{money(bill.seatPriceEgp)}</p>
                <p className="text-[13px] text-ink-2 mt-2">{t('billing.per_month', 'per month, for each seat in use')}</p>
              </Card>
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2"><span className="label">{t('billing.this_month', 'Running cost')}</span><Receipt size={18} aria-hidden /></div>
                <p className="num text-[28px] leading-none mt-3">{money(bill.monthlyRunRateEgp)}</p>
                <p className="text-[13px] text-ink-2 mt-2">
                  {t('billing.seats_of', '{used} of {limit} seats in use').replace('{used}', String(bill.seatsUsed)).replace('{limit}', String(bill.seatLimit))}
                </p>
              </Card>
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2"><span className="label">{t('billing.unpaid', 'Unpaid invoices')}</span><Receipt size={18} aria-hidden /></div>
                <p className={`num text-[28px] leading-none mt-3 ${bill.totals.unpaidEgp > 0 ? 'text-warn' : ''}`}>{money(bill.totals.unpaidEgp)}</p>
                <p className="text-[13px] text-ink-2 mt-2">{t('billing.paid_so_far', '{amount} paid so far').replace('{amount}', money(bill.totals.paidEgp))}</p>
              </Card>
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2"><span className="label">{t('billing.cost_per_active', 'Cost per active member')}</span><Users size={18} aria-hidden /></div>
                <p className="num text-[28px] leading-none mt-3">
                  {bill.usage.costPerActiveMemberEgp === null ? '-' : money(bill.usage.costPerActiveMemberEgp)}
                </p>
                <p className="text-[13px] text-ink-2 mt-2">
                  {bill.usage.suppressed
                    ? t('billing.too_few', 'Hidden until you have 5 or more members, to protect privacy.')
                    : t('billing.active_7d', '{n} members active in the last 7 days').replace('{n}', String(bill.usage.activeMembersLast7Days ?? 0))}
                </p>
              </Card>
            </div>

            <Card className="p-6">
              <h3 className="font-bold text-[18px]">{t('billing.what_you_get', 'What your members got')}</h3>
              <div className="grid sm:grid-cols-2 gap-4 mt-4">
                <div className="p-4 rounded-xl bg-paper border border-line">
                  <p className="label text-ink-2">{t('billing.sessions_done', 'Sessions delivered')}</p>
                  <p className="num text-[26px] mt-1">{bill.usage.sessionsDelivered}</p>
                </div>
                <div className="p-4 rounded-xl bg-paper border border-line">
                  <p className="label text-ink-2">{t('billing.sessions_next', 'Sessions coming up')}</p>
                  <p className="num text-[26px] mt-1">{bill.usage.sessionsUpcoming}</p>
                </div>
              </div>
              <p className="text-[13px] text-ink-2 mt-4 flex items-center gap-1.5">
                <ShieldCheck size={14} aria-hidden /> {t('billing.privacy', 'Counts and money only. Members’ health information stays between them and their specialists.')}
              </p>
            </Card>

            {kpis.length > 0 && (
              <Card className="p-6">
                <h3 className="font-bold text-[18px] flex items-center gap-2"><Activity size={18} aria-hidden /> {t('billing.trends', 'Engagement, last 30 days')}</h3>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-4">
                  {kpis.map((k: any) => {
                    // The engine reports rates as 0-1 ratios with unit '%'; people read 44%, not 0.443.
                    const show = (v: unknown) =>
                      v === null || v === undefined ? '-' : k.unit === '%' ? `${Math.round(Number(v) * 1000) / 10}%` : `${v}${k.unit ? ` ${k.unit}` : ''}`
                    return (
                      <div key={k.key ?? k.label} className="p-4 rounded-xl border border-line">
                        <p className="text-[12px] font-semibold text-ink-2">{t(`qaa.kpi_${k.key}`, k.label)}</p>
                        {k.suppressed ? (
                          <p className="text-[13px] text-ink-2 mt-2">{t('billing.too_few_short', 'Hidden: fewer than 5 members')}</p>
                        ) : (
                          <>
                            <p className="num text-[24px] mt-1">{show(k.value)}</p>
                            {k.previous !== null && k.previous !== undefined && (
                              <p className="text-[12px] text-ink-2 mt-1">
                                {t('billing.before', 'Before: {v}').replace('{v}', show(k.previous))}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    )
                  })}
                </div>
              </Card>
            )}

            <Card className="p-6" data-testid="invoice-calculation">
              <h3 className="font-bold text-[18px]">{t('orgp.calc_title', 'How your invoice is calculated')}</h3>
              <p className="text-ink-2 text-[14px] mt-1">
                {t('orgp.calc_body', 'You pay per seat-day: one member holding a seat for one day. The day someone joins and the day they leave both count, so a member who joins mid-month, or is removed mid-month, is only billed for the days they had a seat.')}
              </p>
              <p className="mt-3 px-4 py-3 rounded-xl bg-paper border border-line text-[14px] font-semibold num">
                {t('orgp.calc_formula', 'Invoice = seat-days in the month × price per seat ÷ days in the month')}
              </p>
              {bill.calculation && (
                <div className="mt-4 p-4 rounded-xl border border-line">
                  <p className="label text-ink-2">{t('orgp.calc_month', 'This month so far')}</p>
                  <p className="num text-[15px] mt-1.5">
                    {t('orgp.calc_so_far', '{seatDays} seat-days × {price} ÷ {days} days = {amount} so far ({elapsed} of {days} days)')
                      .replace('{seatDays}', String(bill.calculation.currentMonth.accruedSeatDays))
                      .replace('{price}', money(bill.seatPriceEgp))
                      .replace(/\{days\}/g, String(bill.calculation.currentMonth.daysInPeriod))
                      .replace('{amount}', money(bill.calculation.currentMonth.accruedEgp))
                      .replace('{elapsed}', String(bill.calculation.currentMonth.daysElapsed))}
                  </p>
                  <p className="text-[13px] text-ink-2 mt-1.5">
                    {t('orgp.calc_projected', 'If everyone now in your organization stays until the end of the month: about {amount}.')
                      .replace('{amount}', money(bill.calculation.currentMonth.projectedEgp))}
                  </p>
                </div>
              )}
            </Card>

            <Card className="p-6">
              <h3 className="font-bold text-[18px] mb-4">{t('billing.invoices', 'Invoices')}</h3>
              {bill.invoices.length === 0 ? (
                <p className="text-ink-2">{t('billing.no_invoices', 'No invoices yet. Your first invoice is issued after your first full month.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[14px]">
                    <thead className="text-[12px] text-ink-2 border-b border-line">
                      <tr>
                        <th className="pb-3 font-semibold text-start">{t('billing.th_period', 'Period')}</th>
                        <th className="pb-3 font-semibold text-start">{t('billing.th_ref', 'Reference')}</th>
                        <th className="pb-3 font-semibold text-end">{t('orgp.th_calc', 'Calculation')}</th>
                        <th className="pb-3 font-semibold text-end">{t('billing.th_amount', 'Amount')}</th>
                        <th className="pb-3 font-semibold text-start ps-6">{t('billing.th_status', 'Status')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {bill.invoices.map((i) => (
                        <tr key={i.id}>
                          <td className="py-3 num">{day(i.periodStart)} - {day(i.periodEnd)}</td>
                          <td className="py-3 num text-[12px] font-bold">{i.reference}</td>
                          <td className="py-3 text-end num">
                            {i.seatDays != null && i.daysInPeriod != null
                              ? `${i.seatDays} ${t('orgp.seat_days', 'seat-days')} × ${money(i.seatPriceEgp)} ÷ ${i.daysInPeriod}`
                              : `${i.seatsBilled} × ${money(i.seatPriceEgp)}`}
                          </td>
                          <td className="py-3 text-end num font-bold">{money(i.amountEgp)}</td>
                          <td className="py-3 ps-6">
                            <span className={`px-2 py-0.5 rounded text-[12px] font-bold ${i.status === 'paid' ? 'bg-ok-tint text-ok' : 'bg-warn-tint text-warn'}`}>
                              {i.status === 'paid' ? `${t('billing.paid', 'Paid')} ${day(i.paidAt)}` : t('billing.issued', 'Unpaid')}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card className="p-6">
              <h3 className="font-bold text-[18px]">{t('billing.need_seats', 'Need more seats?')}</h3>
              <p className="text-ink-2 text-[14px] mt-1 mb-4">
                {t('billing.need_seats_sub', 'Seats are billed, so the Rebound team confirms any change to your limit of {limit}.').replace('{limit}', String(bill.seatLimit))}
              </p>
              {msg && <p role="status" className={`rounded-xl px-4 py-3 font-semibold mb-4 ${msg.ok ? 'bg-sand' : 'bg-bad-tint text-bad'}`}>{msg.text}</p>}
              <form onSubmit={requestSeats} className="grid sm:grid-cols-[180px_1fr_auto] gap-3 items-end">
                <Field label={t('billing.seats_total', 'Seats in total')}>
                  {(p) => <input {...p} type="number" min={bill.seatsUsed || 1} className={inputCls} value={seats} onChange={(e) => setSeats(e.target.value)} />}
                </Field>
                <Field label={t('billing.note', 'Note (optional)')}>
                  {(p) => <input {...p} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />}
                </Field>
                <Btn type="submit" disabled={busy}>{t('billing.send_request', 'Send request')}</Btn>
              </form>
            </Card>
          </>
        )}
      </Gate>
    </div>
  )
}
