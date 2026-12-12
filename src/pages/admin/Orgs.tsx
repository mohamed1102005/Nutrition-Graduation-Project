import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowRight, Building2, Coins, Search, TriangleAlert, Users } from 'lucide-react'
import { Card, EmptyState, Gate, PageHead, Skeleton, inputCls, type DemoState } from '../../ui'
import { api, type AdminOrgSummary } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

type Totals = { organizations: number; pending?: number; seatsUsed: number; seatLimit: number; monthlyRunRateEgp: number; invoicedEgp: number; unpaidEgp: number }

/**
 * Admin > Organizations (/app/orgs)
 *
 * Every organization on the platform: how full its seats are, what it pays each month,
 * and whether it has unpaid invoices. Account and billing information only: a platform
 * admin does not see members' health data here.
 */
export default function AdminOrgs() {
  const { t, lang } = useLanguage()
  const [state, setState] = useState<DemoState>('loading')
  const [orgs, setOrgs] = useState<AdminOrgSummary[]>([])
  const [totals, setTotals] = useState<Totals | null>(null)
  const [q, setQ] = useState('')
  const [onlyPending, setOnlyPending] = useState(false)

  const load = (term = q) => {
    setState('loading')
    api
      .getAdminOrgs(term.trim() || undefined)
      .then((res) => {
        setOrgs(res.organizations)
        setTotals(res.totals)
        setState('loaded')
      })
      .catch(() => setState('error'))
  }
  // Search as the admin types, without a request per keystroke.
  useEffect(() => {
    const id = setTimeout(() => load(q), 250)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])

  const visible = onlyPending ? orgs.filter((o) => o.approvalStatus === 'pending') : orgs
  const cur = lang === 'ar' ? 'ج.م' : 'EGP'
  const money = (n: number) => `${n.toLocaleString('en-US')} ${cur}`

  return (
    <div className="space-y-6">
      <PageHead
        title={t('orgs.title', 'Organizations')}
        sub={t('orgs.sub', 'Companies, universities and clubs that sponsor their members. Seats, billing and invoices.')}
      />

      {totals && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="p-5">
            <div className="flex items-center justify-between text-ink-2"><span className="label">{t('orgs.total_orgs', 'Organizations')}</span><Building2 size={18} aria-hidden /></div>
            <p className="num text-[32px] leading-none mt-3">{totals.organizations}</p>
            {(totals.pending ?? 0) > 0 && (
              <p className="text-[13px] font-semibold text-warn mt-2">{t('orgp.pending_count', '{n} waiting for approval').replace('{n}', String(totals.pending))}</p>
            )}
          </Card>
          <Card className="p-5">
            <div className="flex items-center justify-between text-ink-2"><span className="label">{t('orgs.total_seats', 'Seats in use')}</span><Users size={18} aria-hidden /></div>
            <p className="num text-[32px] leading-none mt-3">{totals.seatsUsed}<span className="text-[16px] text-ink-2"> / {totals.seatLimit}</span></p>
          </Card>
          <Card className="p-5">
            <div className="flex items-center justify-between text-ink-2"><span className="label">{t('orgs.run_rate', 'Monthly run-rate')}</span><Coins size={18} aria-hidden /></div>
            <p className="num text-[26px] leading-none mt-3">{money(totals.monthlyRunRateEgp)}</p>
            <p className="text-[13px] text-ink-2 mt-2">{t('orgs.run_rate_sub', 'Seats in use x seat price')}</p>
          </Card>
          <Card className="p-5">
            <div className="flex items-center justify-between text-ink-2"><span className="label">{t('orgs.unpaid', 'Unpaid invoices')}</span><TriangleAlert size={18} aria-hidden /></div>
            <p className="num text-[26px] leading-none mt-3">{money(totals.unpaidEgp)}</p>
            <p className="text-[13px] text-ink-2 mt-2">{t('orgs.invoiced_sub', '{amount} invoiced in total').replace('{amount}', money(totals.invoicedEgp))}</p>
          </Card>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-4">
      <div className="relative max-w-sm flex-1 min-w-[220px]">
        <Search size={16} className="absolute start-3 top-1/2 -translate-y-1/2 text-ink-2" aria-hidden />
        <input
          className={`${inputCls} ps-9`}
          placeholder={t('orgs.search_ph', 'Search by name or admin email')}
          aria-label={t('orgs.search_ph', 'Search by name or admin email')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <label className="inline-flex items-center gap-2 text-[14px] font-semibold min-h-11">
        <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />
        {t('orgp.only_pending', 'Waiting for approval only')}
      </label>
      </div>

      <Gate
        state={state === 'loaded' && visible.length === 0 ? 'empty' : state}
        retry={() => load()}
        skeleton={<Skeleton className="h-72" />}
        empty={<Card><EmptyState title={t('orgs.empty', 'No organizations found')} text={t('orgs.empty_sub', 'Organizations appear here when they register.')} /></Card>}
      >
        <Card className="overflow-x-auto">
          <table className="w-full text-[14px] min-w-[860px]">
            <thead className="text-[12px] text-ink-2 border-b border-line">
              <tr>
                <th className="p-4 font-semibold text-start">{t('orgs.th_org', 'Organization')}</th>
                <th className="p-4 font-semibold text-start">{t('orgs.th_admin', 'Admin contact')}</th>
                <th className="p-4 font-semibold text-start">{t('orgs.th_seats', 'Seats')}</th>
                <th className="p-4 font-semibold text-end">{t('orgs.th_price', 'Seat price')}</th>
                <th className="p-4 font-semibold text-end">{t('orgs.th_monthly', 'Per month')}</th>
                <th className="p-4 font-semibold text-end">{t('orgs.th_unpaid', 'Unpaid')}</th>
                <th className="p-4" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {visible.map((o) => {
                const pct = Math.min(100, Math.round((o.seatsUsed / o.seatLimit) * 100))
                return (
                  <tr key={o.id} className="hover:bg-paper/50">
                    <td className="p-4">
                      <Link to={`/app/orgs/${o.id}`} className="font-bold hover:underline">{o.name}</Link>
                      <p className="text-[12px] text-ink-2 capitalize">
                        {o.type}
                        {o.approvalStatus === 'pending' && <span className="ms-2 px-2 py-0.5 rounded bg-warn-tint text-warn font-bold">{t('orgp.badge_pending', 'Waiting for approval')}</span>}
                        {o.approvalStatus === 'rejected' && <span className="ms-2 px-2 py-0.5 rounded bg-bad-tint text-bad font-bold">{t('orgp.badge_rejected', 'Rejected')}</span>}
                        {o.status === 'suspended' && <span className="ms-2 px-2 py-0.5 rounded bg-bad-tint text-bad font-bold">{t('orgs.suspended', 'Suspended')}</span>}
                      </p>
                    </td>
                    <td className="p-4">
                      <p className="font-semibold">{o.adminName ?? '-'}</p>
                      <p className="text-[12px] text-ink-2">{o.adminEmail ?? ''}</p>
                    </td>
                    <td className="p-4 min-w-[150px]">
                      <p className="num font-semibold">{o.seatsUsed} / {o.seatLimit}</p>
                      <div className="h-2 mt-1.5 rounded-full bg-paper border border-line overflow-hidden">
                        <div className={`h-full rounded-full ${pct >= 95 ? 'bg-bad' : pct >= 80 ? 'bg-warn' : 'bg-ink'}`} style={{ width: `${pct}%` }} />
                      </div>
                    </td>
                    <td className="p-4 text-end num">{money(o.seatPriceEgp)}</td>
                    <td className="p-4 text-end num font-bold">{money(o.monthlyRunRateEgp)}</td>
                    <td className={`p-4 text-end num ${o.unpaidEgp > 0 ? 'font-bold text-warn' : 'text-ink-2'}`}>{money(o.unpaidEgp)}</td>
                    <td className="p-4 text-end">
                      <Link to={`/app/orgs/${o.id}`} aria-label={`${t('orgs.open', 'Open')} ${o.name}`} className="inline-flex size-9 items-center justify-center rounded-full hover:bg-ink/[0.06]">
                        <ArrowRight size={16} aria-hidden />
                      </Link>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Card>
      </Gate>
    </div>
  )
}
