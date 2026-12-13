import { useEffect, useState } from 'react'
import { Building2, CalendarClock, CircleCheck, Coins, Wallet } from 'lucide-react'
import { Card, EmptyState, Gate, PageHead, Skeleton, type DemoState } from '../../ui'
import { api, type SpecialistEarnings } from '../../api'
import { LineChart } from '@/components/charts/LineChart'
import { useLanguage } from '../../context/LanguageContext'

/**
 * Specialist Earnings (/app/earnings)
 *
 * What the specialist has earned from sessions on the platform: the amount waiting to be
 * paid, what was already paid out, the weekly trend, every finished session with the
 * platform fee taken, and the payout history. Numbers come from the same service the
 * finance team settles from, so both sides always see the same figures.
 */
export default function Earnings() {
  const { t, lang } = useLanguage()
  const [state, setState] = useState<DemoState>('loading')
  const [data, setData] = useState<SpecialistEarnings | null>(null)

  const load = () => {
    setState('loading')
    api
      .getSpecialistEarnings()
      .then((res) => {
        setData(res)
        setState('loaded')
      })
      .catch(() => setState('error'))
  }
  useEffect(load, [])

  const cur = lang === 'ar' ? 'ج.م' : 'EGP'
  const money = (n: number) => `${n.toLocaleString('en-US')} ${cur}`
  const day = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-'

  const tot = data?.totals
  const weekly = data?.weekly ?? []
  const points = weekly.map((w) => w.net)
  const maxP = points.length ? Math.max(100, Math.ceil(Math.max(...points) / 100) * 100) : 100
  const ticks = [0, maxP / 4, maxP / 2, (maxP * 3) / 4, maxP].map((v) => Math.round(v))

  return (
    <div className="space-y-6">
      <PageHead title={t('earn.title', 'Earnings')} sub={t('earn.sub', 'What you have earned from sessions on Rebound.')} />

      <Gate
        state={state}
        retry={load}
        skeleton={
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32" />)}
            </div>
            <Skeleton className="h-72" />
          </div>
        }
        empty={<Card><EmptyState title={t('earn.empty_sessions', 'No finished sessions yet')} text="" /></Card>}
      >
        {data && !data.paidByPlatform && (
          <Card className="p-8 flex gap-4 items-start">
            <span className="size-12 rounded-xl bg-sand grid place-items-center shrink-0"><Building2 size={22} aria-hidden /></span>
            <div>
              <h3 className="font-bold text-[18px]">{t('earn.org_paid_title', 'Your organization pays you')}</h3>
              <p className="text-ink-2 mt-1 max-w-xl">
                {t('earn.org_paid_text', 'You work for an organization, so it pays you directly. Rebound does not pay you for these sessions, so there are no earnings to show here.')}
              </p>
            </div>
          </Card>
        )}

        {data && data.paidByPlatform && tot && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2">
                  <span className="label">{t('earn.owed_now', 'Ready to be paid')}</span>
                  <Wallet size={18} aria-hidden />
                </div>
                <p className="num text-[34px] leading-none mt-3">{money(tot.owed)}</p>
                <p className="text-[13px] text-ink-2 mt-3">
                  {tot.owed > 0 ? t('earn.owed_sub', 'Finance settles this on the next payout.') : t('earn.no_owed', 'Nothing waiting. You are fully paid.')}
                </p>
              </Card>

              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2">
                  <span className="label">{t('earn.total_earned', 'Total earned')}</span>
                  <Coins size={18} aria-hidden />
                </div>
                <p className="num text-[34px] leading-none mt-3">{money(tot.net)}</p>
                <p className="text-[13px] text-ink-2 mt-3">
                  {t('earn.total_earned_sub', '{n} finished sessions').replace('{n}', String(tot.sessions))}
                </p>
              </Card>

              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2">
                  <span className="label">{t('earn.paid_out', 'Paid to you')}</span>
                  <CircleCheck size={18} aria-hidden />
                </div>
                <p className="num text-[34px] leading-none mt-3">{money(tot.paid)}</p>
                <p className="text-[13px] text-ink-2 mt-3">
                  {tot.lastPaidAt
                    ? t('earn.paid_out_sub', 'Last payout {date}').replace('{date}', day(tot.lastPaidAt))
                    : t('earn.paid_out_none', 'No payout yet')}
                </p>
              </Card>

              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2">
                  <span className="label">{t('earn.upcoming', 'Coming up')}</span>
                  <CalendarClock size={18} aria-hidden />
                </div>
                <p className="num text-[34px] leading-none mt-3">{money(tot.upcomingNet)}</p>
                <p className="text-[13px] text-ink-2 mt-3">
                  {t('earn.upcoming_sub', '{n} booked sessions, paid once they happen').replace('{n}', String(tot.upcomingSessions))}
                </p>
              </Card>
            </div>

            <Card className="p-6">
              <p className="font-bold text-[18px]">{t('earn.weekly', 'Earnings by week')}</p>
              <p className="text-[14px] text-ink-2 mb-4">
                {t('earn.weekly_sub', 'Your share after the {pct}% platform fee, last 12 weeks.').replace('{pct}', String(Math.round(data.commissionRate * 100)))}
              </p>
              <LineChart
                labels={weekly.map((w) => String(w.weekLabel).replace(/^W(\d+)$/, (_, n) => t('qas.wk', 'W{n}').replace('{n}', n)))}
                data={points}
                min={0}
                max={maxP}
                ticks={ticks}
                unit={cur}
                desc={t('earn.weekly', 'Earnings by week')}
                color="#14161A"
              />
              <p className="text-[13px] text-ink-2 mt-4">
                {t('earn.how', 'You are paid your share of every finished session. A session the client misses still counts. Cancelled sessions are refunded to the client and never count.')}
              </p>
            </Card>

            <Card className="p-6">
              <p className="font-bold text-[18px] mb-4">{t('earn.sessions', 'Finished sessions')}</p>
              {data.sessions.length === 0 ? (
                <p className="text-ink-2">{t('earn.empty_sessions', 'No finished sessions yet. They appear here after you mark a session complete.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-[14px]">
                    <thead className="text-[12px] text-ink-2 border-b border-line">
                      <tr>
                        <th className="pb-3 font-semibold text-start">{t('earn.th_date', 'Date')}</th>
                        <th className="pb-3 font-semibold text-start">{t('earn.th_client', 'Client')}</th>
                        <th className="pb-3 font-semibold text-start">{t('earn.th_status', 'Status')}</th>
                        <th className="pb-3 font-semibold text-end">{t('earn.th_gross', 'Session price')}</th>
                        <th className="pb-3 font-semibold text-end">{t('earn.th_fee', 'Platform fee')}</th>
                        <th className="pb-3 font-semibold text-end">{t('earn.th_net', 'Your share')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.sessions.map((s) => (
                        <tr key={s.id}>
                          <td className="py-3 num">{day(s.startsAt)}</td>
                          <td className="py-3 font-semibold">{s.clientName}</td>
                          <td className="py-3">
                            <span className={`px-2 py-0.5 rounded text-[12px] font-bold ${s.status === 'no_show' ? 'bg-warn-tint text-warn' : 'bg-ok-tint text-ok'}`}>
                              {s.status === 'no_show' ? t('earn.status_no_show', 'Client absent') : t('earn.status_completed', 'Completed')}
                            </span>
                          </td>
                          <td className="py-3 text-end num">{money(s.gross)}</td>
                          <td className="py-3 text-end num text-ink-2">-{money(s.commission)}</td>
                          <td className="py-3 text-end num font-bold">{money(s.net)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card className="p-6">
              <p className="font-bold text-[18px] mb-4">{t('earn.payouts', 'Payout history')}</p>
              {data.payouts.length === 0 ? (
                <p className="text-ink-2">{t('earn.empty_payouts', 'No payouts yet.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[14px]">
                    <thead className="text-[12px] text-ink-2 border-b border-line">
                      <tr>
                        <th className="pb-3 font-semibold text-start">{t('earn.th_paid_on', 'Paid on')}</th>
                        <th className="pb-3 font-semibold text-start">{t('earn.th_ref', 'Reference')}</th>
                        <th className="pb-3 font-semibold text-start">{t('earn.th_period', 'Covers')}</th>
                        <th className="pb-3 font-semibold text-end">{t('earn.th_net', 'Your share')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.payouts.map((p) => (
                        <tr key={p.id}>
                          <td className="py-3 num">{day(p.paidAt)}</td>
                          <td className="py-3 num font-bold text-[12px]">{p.reference ?? '-'}</td>
                          <td className="py-3 text-ink-2 num">{day(p.periodStart)} - {day(p.periodEnd)}</td>
                          <td className="py-3 text-end num font-bold">{money(p.netPayoutEgp)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </>
        )}
      </Gate>
    </div>
  )
}
