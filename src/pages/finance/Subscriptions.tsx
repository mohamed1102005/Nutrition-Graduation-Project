import { useEffect, useState } from 'react'
import { CreditCard, Users, TrendingUp, Sparkles, CheckCircle2 } from 'lucide-react'
import { Card, PageHead, Skeleton, Gate, type DemoState } from '../../ui'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

export default function FinanceSubscriptions() {
  const { t } = useLanguage()
  const [state, setState] = useState<DemoState>('loading')
  const [data, setData] = useState<any>(null)

  const loadData = () => {
    setState('loading')
    api.getFinanceSubscriptions()
      .then((res) => {
        setData(res)
        setState('loaded')
      })
      .catch((err) => {
        console.error('Failed to load subscriptions:', err)
        setState('error')
      })
  }

  useEffect(() => {
    loadData()
  }, [])

  const mrr = data?.mrr ?? 0
  const totalActive = data?.totalActive ?? 0
  // Tier names and prices come from the server's price table, never from this page.
  const tiers: Record<string, { count: number; price: number | null; revenue: number }> = { ...(data?.tiers || {}) }
  // Plans the price table does not know are shown, not dropped, so the cards add up to the MRR.
  if (data?.other?.count > 0) {
    tiers[data.other.plans.join(', ') || t('wpe.other_plans', 'Other plans')] = { count: data.other.count, price: null, revenue: data.other.revenue }
  }
  const subscribers = data?.subscribers || []

  const arpu = totalActive > 0 ? Math.round(mrr / totalActive) : 0

  return (
    <div>
      <PageHead
        title={t('finance.subscriptions_title', 'Subscriptions & MRR')}
        sub={t('finance.subscriptions_sub', 'Monthly recurring revenue run-rate, tier distribution, and active membership roster.')}
      />

      <Gate
        state={state}
        retry={loadData}
        skeleton={
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-32" />
              ))}
            </div>
            <Skeleton className="h-64" />
          </div>
        }
        empty={<Card className="p-8 text-center text-ink-2">{t('wpe.no_subscriptions', 'No subscription data found.')}</Card>}
      >
        {/* KPI Row */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
          <div className="bg-eat-tint rounded-2xl p-5 sm:p-6">
            <div className="flex items-center justify-between">
              <span className="label text-ink-2">{t('finance.monthly_recurring_rev', 'Monthly Recurring Revenue')}</span>
              <TrendingUp size={18} className="text-eat" />
            </div>
            <p className="num text-[36px] sm:text-[44px] leading-none mt-3 text-eat">
              {(mrr ?? 0).toLocaleString('en-US')} <span className="text-[14px] font-normal font-sans text-ink-2">{t('wpe.egp_per_mo', 'EGP / mo')}</span>
            </p>
            <p className="text-[13px] text-ink-2 mt-2">{t('finance.mrr_sub', 'Active recurring subscription run-rate')}</p>
          </div>

          <div className="bg-sand rounded-2xl p-5 sm:p-6">
            <div className="flex items-center justify-between">
              <span className="label text-ink-2">{t('finance.active_subscribers', 'Active Subscribers')}</span>
              <Users size={18} className="text-ink-2" />
            </div>
            <p className="num text-[36px] sm:text-[44px] leading-none mt-3">
              {totalActive ?? 0} <span className="text-[14px] font-normal font-sans text-ink-2">{t('wpe.members', 'Members')}</span>
            </p>
            <p className="text-[13px] text-ink-2 mt-2">{t('wpe.of_total_subs', 'of {n} memberships on record').replace('{n}', String(data?.totalSubscribers ?? 0))}</p>
          </div>

          <div className="bg-paper border border-line rounded-2xl p-5 sm:p-6">
            <div className="flex items-center justify-between">
              <span className="label text-ink-2">{t('finance.arpu_label', 'Average ARPU')}</span>
              <Sparkles size={18} className="text-ink-2" />
            </div>
            <p className="num text-[36px] sm:text-[44px] leading-none mt-3">
              {(arpu ?? 0).toLocaleString('en-US')} <span className="text-[14px] font-normal font-sans text-ink-2">{t('wpe.egp_per_member', 'EGP / member')}</span>
            </p>
            <p className="text-[13px] text-ink-2 mt-2">{t('finance.arpu_sub', 'Average revenue per active user')}</p>
          </div>
        </div>

        {/* Tier Distribution Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
          {Object.entries(tiers).map(([tierName, tier]) => {
            const share = mrr > 0 ? Math.round((tier.revenue / mrr) * 100) : 0
            const tintClass =
              tierName === 'Full Team'
                ? 'border-move/40 bg-move-tint/30'
                : tierName === 'Plus'
                ? 'border-eat/40 bg-eat-tint/30'
                : 'border-line bg-paper'

            return (
              <Card key={tierName} className={`p-5 ${tintClass}`}>
                <div className="flex justify-between items-start mb-2">
                  <div>
                    <p className="font-bold text-[18px]">{tierName}</p>
                    <p className="text-[13px] text-ink-2">{tier.price != null ? `${tier.price} ${t('wpe.egp_per_month', 'EGP / month')}` : t('wpe.not_in_price_table', 'Not in the price table')}</p>
                  </div>
                  <span className="label px-2 py-0.5 rounded font-bold bg-white border border-line">
                    {tier.count} {tier.count === 1 ? t('wpe.member_one', 'member') : t('wpe.member_many', 'members')}
                  </span>
                </div>

                <p className="num text-[28px] mt-4 font-bold">
                  {(tier.revenue ?? 0).toLocaleString('en-US')} <span className="text-[12px] font-normal font-sans text-ink-2">{t('wpe.egp_per_mo', 'EGP / mo')}</span>
                </p>

                <div className="mt-3">
                  <div className="flex justify-between text-[12px] text-ink-2 mb-1">
                    <span>{t('wpe.share_of_mrr', 'Share of MRR')}</span>
                    <span className="font-bold">{share}%</span>
                  </div>
                  <div className="w-full h-2 bg-white rounded-full overflow-hidden border border-line">
                    <div
                      className={`h-full rounded-full ${tierName === 'Full Team' ? 'bg-move' : tierName === 'Plus' ? 'bg-eat' : 'bg-ink'}`}
                      style={{ width: `${share}%` }}
                    />
                  </div>
                </div>
              </Card>
            )
          })}
        </div>

        {/* Active Subscribers Roster */}
        <Card className="overflow-x-auto">
          <div className="p-5 border-b border-line">
            <p className="font-bold text-[18px]">{t('wpe.roster_title', 'Subscriber Roster')}</p>
            <p className="text-[13px] text-ink-2">{t('wpe.roster_sub', 'All registered membership plans')}</p>
          </div>

          <table className="w-full text-left text-[14px]">
            <thead className="bg-paper border-b border-line text-[12px] text-ink-2">
              <tr>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_client', 'Client')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_tier', 'Tier')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_rate', 'Monthly Rate')}</th>
                <th className="py-3 px-5 font-semibold">{t('finance.th_method', 'Method')}</th>
                <th className="py-3 px-5 font-semibold">{t('finance.th_ref', 'Reference')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_start', 'Start Date')}</th>
                <th className="py-3 px-5 font-semibold text-end">{t('wpe.th_status', 'Status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {subscribers.map((s: any) => (
                <tr key={s.id} className="hover:bg-paper/30 transition">
                  <td className="py-4 px-5">
                    <p className="font-semibold text-ink">{s.client_name}</p>
                    <p className="text-[12px] text-ink-2">{s.client_email}</p>
                  </td>
                  <td className="py-4 px-5 font-semibold">
                    <span className="px-2.5 py-1 rounded-lg text-[12px] font-bold bg-sand">
                      {s.plan_name}
                    </span>
                  </td>
                  <td className="py-4 px-5 font-bold text-ink">
                    {(s?.price_egp ?? 0).toLocaleString('en-US')} EGP
                  </td>
                  <td className="py-4 px-5 capitalize text-ink-2">
                    {s.method.replace('_', ' ')}
                  </td>
                  <td className="py-4 px-5 num font-sans text-[12px] text-ink font-semibold">
                    {s.reference}
                  </td>
                  <td className="py-4 px-5 text-ink-2 text-[13px]">
                    {new Date(s.created_at).toLocaleDateString('en-GB', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </td>
                  <td className="py-4 px-5 text-end">
                    <span className={`px-2.5 py-1 rounded-md text-[12px] font-bold ${s.status === 'active' ? 'bg-ok-tint text-ok' : 'bg-sand text-ink-2'}`}>
                      {s.status === 'active' ? t('wpe.active', 'Active') : s.status === 'expired' ? t('finance.expired', 'Expired') : s.status === 'cancelled' ? t('wpe.cancelled', 'Cancelled') : s.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </Gate>
    </div>
  )
}

