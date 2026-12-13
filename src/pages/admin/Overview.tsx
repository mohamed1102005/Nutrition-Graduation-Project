import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import {
  UserPlus,
  CalendarCheck,
  ShieldCheck,
  ClipboardList,
  TriangleAlert,
  ArrowRight,
  Users,
  Headset,
  FileCheck,
  Building2,
  Coins,
  Wallet,
  TrendingUp,
  CreditCard,
} from 'lucide-react'
import { Card, EmptyState, Gate, Skeleton, Btn, SVC, type DemoState } from '../../ui'
import type { Svc } from '../../data'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'
import AuditLog from './AuditLog'

function getIconForType(type: string) {
  if (type === 'user_registered') return UserPlus
  if (type === 'plan_updated') return ClipboardList
  if (type === 'specialist_application') return ShieldCheck
  if (type === 'subscription_created') return CreditCard
  return CalendarCheck
}

function getSvcForType(svcOrRole?: string): Svc {
  if (!svcOrRole) return 'move'
  const s = svcOrRole.toLowerCase()
  if (s.includes('recover') || s.includes('therapist') || s.includes('pt')) return 'recover'
  if (s.includes('eat') || s.includes('nutrition') || s.includes('diet')) return 'eat'
  return 'move'
}

function formatRelativeTime(timestamp: string | undefined, t: (k: string, fb?: string) => string) {
  if (!timestamp) return t('nav.just_now', 'Just now')
  const mins = Math.floor((Date.now() - new Date(timestamp).getTime()) / 60000)
  if (mins < 60) return `${Math.max(1, mins)} ${t('admin.min_ago', 'min ago')}`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} ${t('admin.h_ago', 'h ago')}`
  const days = Math.floor(hours / 24)
  if (days === 1) return t('admin.yesterday', 'Yesterday')
  return `${days} ${t('admin.days_ago', 'days ago')}`
}

type Overview = Awaited<ReturnType<typeof api.getAdminOverview>>

export default function AdminOverview() {
  const { t, lang } = useLanguage()
  const [state, setState] = useState<DemoState>('loading')
  const [data, setData] = useState<Overview | null>(null)

  const load = () => {
    setState('loading')
    api
      .getAdminOverview()
      .then((res) => {
        setData(res)
        setState('loaded')
      })
      .catch((err) => {
        console.error('Failed to load admin overview:', err)
        setState('error')
      })
  }
  useEffect(load, [])

  const c = data?.counts
  const fin = data?.finance
  const cur = lang === 'ar' ? 'ج.م' : 'EGP'
  const money = (n: number) => `${n.toLocaleString('en-US')} ${cur}`
  const pendingCount: number = c?.pendingSpecialists ?? 0

  const tiles = c
    ? ([
        [t('admin.total_users', 'Total Users'), (c.users ?? 0).toLocaleString('en-US'), t('admin.total_users_sub', 'Clients, specialists and staff'), Users],
        [t('admin.active_plans', 'Active Plans'), (c.activePlans ?? 0).toLocaleString('en-US'), t('admin.active_plans_sub', 'Plans specialists have activated'), ClipboardList],
        [t('admin.weekly_bookings', 'Weekly Bookings'), (c.bookingsThisWeek ?? 0).toLocaleString('en-US'), t('admin.weekly_bookings_sub', 'Booked in the last 7 days, cancellations excluded'), CalendarCheck],
        [t('admin.verified_specialists', 'Verified Specialists'), (c.approvedSpecialists ?? 0).toLocaleString('en-US'), `${pendingCount} ${t('admin.pending_review', 'waiting for review')}`, ShieldCheck],
      ] as const)
    : []

  // The feed text is built on the server in English; known sentence shapes are translated here.
  const activityText = (d: string) => {
    const rules: [RegExp, string, string][] = [
      [/^(.+) created an account$/, 'qaa.act_registered', '{a} created an account'],
      [/^(.+) booked a session with (.+)$/, 'qaa.act_booked', '{a} booked a session with {b}'],
      [/^(.+) subscribed to (.+) plan$/, 'qaa.act_subscribed', '{a} subscribed to {b} plan'],
      [/^(.+) updated (\w+) plan for (.+)$/, 'qaa.act_plan', '{a} updated {b} plan for {c}'],
      [/^(.+) applied as a (.+)$/, 'qaa.act_applied', '{a} applied as a {b}'],
    ]
    for (const [re, key, fb] of rules) {
      const m = d.match(re)
      if (m) return t(key, fb).replace('{a}', m[1]).replace('{b}', m[2] ?? '').replace('{c}', m[3] ?? '')
    }
    return d
  }

  const activity = (data?.recentActivity ?? []).map((a: any) => ({
    Icon: getIconForType(a.type),
    svc: getSvcForType(a.svc_or_role),
    text: activityText(a.description as string),
    when: formatRelativeTime(a.timestamp, t),
  }))

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-[15px] font-semibold text-ink-2 mb-1">
            {t('admin.ops_center', 'Operations Center')} · {t('admin.governance_sub', 'Platform Governance & Telehealth Compliance')}
          </p>
          <h2 className="h-display text-[20px] sm:text-[22px] text-ink leading-tight">
            {t('admin.ops_title', 'Platform Operations & Analytics')}
          </h2>
        </div>
        <div className="flex items-center gap-3">
          <Btn variant="secondary" to="/app/users" className="min-h-11 px-4 text-[14px]">
            <Users size={16} aria-hidden /> {t('admin.user_accounts', 'User Accounts')}
          </Btn>
          <Btn to="/app/approvals" className="min-h-11 px-5 text-[14px]">
            <FileCheck size={16} aria-hidden /> {t('admin.pending_approvals', 'Pending Approvals')} ({pendingCount})
          </Btn>
        </div>
      </div>

      <Gate
        state={state}
        retry={load}
        skeleton={
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36 rounded-2xl" />)}
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 rounded-2xl" />)}
            </div>
            <Skeleton className="h-72 rounded-2xl" />
          </div>
        }
        empty={<Card><EmptyState title={t('admin.no_activity', 'No activity yet')} text={t('admin.no_activity_sub', 'Platform analytics will appear here as users engage.')} /></Card>}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {tiles.map(([label, value, sub, Icon]) => (
            <Card key={label} className="p-6 flex flex-col justify-between">
              <div className="flex items-center justify-between text-ink-2">
                <span className="text-xs font-semibold text-ink-2">{label}</span>
                <Icon size={18} className="text-ink-2" aria-hidden />
              </div>
              <div className="mt-4">
                <p className="num text-[40px] sm:text-[46px] font-bold text-ink leading-none">{value}</p>
                <p className="text-[13px] font-semibold text-ink-2 mt-2">{sub}</p>
              </div>
            </Card>
          ))}
        </div>

        {/* Money: the same numbers the finance team sees */}
        {fin && (
          <section aria-label={t('admin.finance_title', 'Money')} className="space-y-3">
            <div className="flex items-end justify-between gap-3">
              <div>
                <h2 className="text-[18px] font-bold text-ink">{t('admin.finance_title', 'Money')}</h2>
                <p className="text-xs text-ink-2 mt-0.5">{t('admin.finance_sub', 'Cash in, what the platform keeps, and what specialists are owed.')}</p>
              </div>
              <Link to="/app/finance/overview" className="font-bold text-[14px] text-ink hover:underline inline-flex items-center gap-1.5">
                {t('admin.open_finance', 'Open finance')} <ArrowRight size={16} aria-hidden />
              </Link>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2">
                  <span className="text-xs font-semibold">{t('admin.cash_in', 'Cash in')}</span>
                  <Coins size={18} aria-hidden />
                </div>
                <p className="num text-[28px] font-bold leading-none mt-3">{money(fin.grossRevenue)}</p>
                <p className="text-[13px] text-ink-2 mt-2">{t('admin.cash_in_sub', 'Memberships, sessions and organization invoices')}</p>
              </Card>
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2">
                  <span className="text-xs font-semibold">{t('admin.platform_keeps', 'Platform keeps')}</span>
                  <Wallet size={18} aria-hidden />
                </div>
                <p className="num text-[28px] font-bold leading-none mt-3">{money(fin.netPlatformProfit)}</p>
                <p className="text-[13px] text-ink-2 mt-2">{t('admin.platform_keeps_sub', 'Memberships, invoices and the session fee')}</p>
              </Card>
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2">
                  <span className="text-xs font-semibold">{t('admin.mrr', 'Active memberships')}</span>
                  <TrendingUp size={18} aria-hidden />
                </div>
                <p className="num text-[28px] font-bold leading-none mt-3">{money(fin.mrr)}</p>
                <p className="text-[13px] text-ink-2 mt-2">{t('admin.mrr_sub', 'Paid memberships valid today')}</p>
              </Card>
              <Card className="p-5">
                <div className="flex items-center justify-between text-ink-2">
                  <span className="text-xs font-semibold">{t('admin.owed_specialists', 'Owed to specialists')}</span>
                  <Coins size={18} aria-hidden />
                </div>
                <p className="num text-[28px] font-bold leading-none mt-3">{money(fin.specialistPending)}</p>
                <p className="text-[13px] text-ink-2 mt-2">
                  {t('admin.paid_so_far', '{amount} already paid out').replace('{amount}', money(fin.specialistDisbursed))}
                </p>
              </Card>
            </div>
          </section>
        )}

        {pendingCount > 0 && (
          <div className="p-5 rounded-2xl bg-warn-tint/60 border border-warn/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3.5">
              <span className="size-10 grid place-items-center text-warn shrink-0">
                <TriangleAlert size={20} aria-hidden />
              </span>
              <div>
                <p className="font-bold text-ink text-[15px]">
                  {pendingCount} {t('admin.awaiting_verification', 'Specialist Credentials Awaiting Verification')}
                </p>
                <p className="text-xs text-ink-2 mt-0.5">
                  {t('admin.license_signoff', 'Physical therapy syndicate licenses and nutrition certifications require compliance sign-off prior to client booking.')}
                </p>
              </div>
            </div>
            <Link
              to="/app/approvals"
              className="min-h-10 px-4 rounded-xl bg-ink text-white text-xs font-bold inline-flex items-center gap-1.5 self-end sm:self-auto hover:bg-ink/90 transition shrink-0"
            >
              {t('admin.review_queue', 'Review Queue')} <ArrowRight size={14} aria-hidden />
            </Link>
          </div>
        )}

        <div className="grid lg:grid-cols-2 gap-6">
          <Card className="p-6">
            <div className="mb-4">
              <h2 className="text-[18px] font-bold text-ink">{t('admin.admin_controls', 'Administrative Controls')}</h2>
              <p className="text-xs text-ink-2 mt-0.5">{t('admin.admin_controls_sub', 'Platform governance, dispute resolution, and security.')}</p>
            </div>

            <div className="space-y-3">
              {[
                {
                  to: '/app/approvals',
                  Icon: ShieldCheck,
                  title: t('admin.license_verification', 'Syndicate License Verification'),
                  sub: t('admin.license_sub', 'Egyptian Medical Syndicate & PT licenses'),
                  badge: `${pendingCount} ${t('common.pending', 'Pending')}`,
                },
                {
                  to: '/app/orgs',
                  Icon: Building2,
                  title: t('admin.orgs_title', 'Organizations'),
                  sub: t('admin.orgs_sub', 'Seats, billing and invoices for every organization'),
                  badge: String(c?.organizations ?? 0),
                },
                {
                  to: '/app/users',
                  Icon: Users,
                  title: t('admin.users_title', 'User Accounts & Roles'),
                  sub: t('admin.users_sub', 'Role management, client rosters, and suspension audit'),
                  badge: null,
                },
                {
                  to: '/app/admin/support',
                  Icon: Headset,
                  title: t('admin.support_title', 'Support Tickets & Disputes'),
                  sub: t('admin.support_sub', 'Session refunds, conduct reports, and operations'),
                  badge: `${c?.openTickets ?? 0} ${t('admin.open', 'open')}`,
                },
              ].map(({ to, Icon, title, sub, badge }) => (
                <Link key={to} to={to} className="flex items-center justify-between p-4 rounded-xl border border-line hover:border-ink hover:bg-paper transition">
                  <div className="flex items-center gap-3.5">
                    <div className="size-10 flex items-center justify-center text-ink-2 shrink-0">
                      <Icon size={20} aria-hidden />
                    </div>
                    <div>
                      <strong className="text-sm font-bold text-ink block">{title}</strong>
                      <span className="text-xs text-ink-2">{sub}</span>
                    </div>
                  </div>
                  {badge ? <span className="num text-xs font-bold bg-sand px-2.5 py-1 rounded-full text-ink">{badge}</span> : <ArrowRight size={16} className="text-ink-2" aria-hidden />}
                </Link>
              ))}
            </div>
          </Card>

          <Card className="p-6">
            <div className="mb-4">
              <h2 className="text-[18px] font-bold text-ink">{t('admin.live_activity', 'Live Platform Activity')}</h2>
              <p className="text-xs text-ink-2 mt-0.5">{t('admin.live_activity_sub', 'Real-time audit events across Move, Eat, and Recover.')}</p>
            </div>

            {activity.length === 0 ? (
              <p className="text-ink-2 text-[14px]">{t('admin.no_activity', 'No activity yet')}</p>
            ) : (
              <ul className="space-y-3">
                {activity.map(({ Icon, svc, text, when }, i) => (
                  <li key={i} className="p-3.5 rounded-xl border border-line bg-white hover:bg-paper/40 transition flex items-center gap-3.5">
                    <span className={`size-10 rounded-xl grid place-items-center shrink-0 ${(SVC[svc] || SVC.move).tint}`}>
                      <Icon size={18} aria-hidden />
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-[14px] font-semibold text-ink leading-tight truncate">{text}</p>
                      <span className="text-[12px] text-ink-2 mt-0.5 block">{when}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <AuditLog />
      </Gate>
    </div>
  )
}
