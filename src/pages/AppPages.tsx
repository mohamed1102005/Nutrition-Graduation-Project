import { useEffect, useState } from 'react'
import { Navigate, Link, useNavigate } from 'react-router'
import {
  CircleCheck,
  OctagonAlert,
  TriangleAlert,
  Video,
  ArrowRight,
  Clock,
  CalendarCheck,
  Activity,
  UserCheck,
  FileText,
  ShieldCheck,
} from 'lucide-react'
import { Card, PageHead, Btn, Avatar } from '../ui'
import { useRole } from './Shell'
import ClientToday from './client/Today'
import { api, getStoredUser } from '../api'
import WaitingForApproval from './specialist/WaitingForApproval'
import { useLanguage } from '../context/LanguageContext'

function SpecialistToday() {
  const { t, lang } = useLanguage()
  const user = getStoredUser()
  const nav = useNavigate()
  if (user?.role === 'specialist' && user?.approvalStatus && user.approvalStatus !== 'approved') {
    return <WaitingForApproval user={user} />
  }

  const [loading, setLoading] = useState(true)
  // Rows: [client name, client id, session type, time, pain status]. Only real sessions, never sample data.
  const [rows, setRows] = useState<string[][]>([])
  const [earnings, setEarnings] = useState<Awaited<ReturnType<typeof api.getSpecialistEarnings>> | null>(null)

  useEffect(() => {
    let active = true
    const cairoDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d)
    const today = cairoDay(new Date())

    Promise.all([
      api.getSpecialistSchedule().catch(() => ({ slots: [] })),
      api.getSpecialistClients().catch(() => ({ clients: [] })),
      api.getSpecialistEarnings().catch(() => null),
    ]).then(([schedData, clientData, earn]) => {
      if (!active) return
      const clientMap = new Map((clientData.clients || []).map((c: any) => [c.id, c]))

      // Today's upcoming sessions only (Cairo day), earliest first.
      const todays = (schedData.slots || [])
        .filter((s: any) => s.booking?.client && s.booking.status === 'confirmed' && s.startsAt && cairoDay(new Date(s.startsAt)) === today)
        .sort((a: any, b: any) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())

      setRows(
        todays.map((s: any) => {
          const c: any = clientMap.get(s.booking.client.id)
          const pain = c?.latestPain ?? 0
          const status = pain >= 7 ? 'bad' : pain >= 4 ? 'warn' : 'ok'
          const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' }).format(new Date(s.startsAt))
          return [s.booking.client.name, String(s.booking.client.id), s.booking.notes || s.booking.sessionType || 'Session', time, status]
        })
      )
      setEarnings(earn)
      setLoading(false)
    })
    return () => { active = false }
  }, [])

  const st = {
    ok: [t('specialist.pain_mild', 'Mild (0–3)'), 'bg-ok-tint text-ok', CircleCheck],
    warn: [t('specialist.pain_moderate', 'Moderate (4–6)'), 'bg-warn-tint text-warn', TriangleAlert],
    bad: [t('specialist.pain_elevated', 'Elevated (7–10)'), 'bg-bad-tint text-bad', OctagonAlert],
  } as const

  const needsAttention = rows.filter((r) => r[4] === 'warn' || r[4] === 'bad').length

  return (
    <div className="space-y-8">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-[15px] font-semibold text-ink-2 mb-1">
            {t('specialist.badge_practice', 'Specialist Practice')} · {t('specialist.sub_discipline', 'Clinical Rehabilitation & Training')}
          </p>
          <h2 className="h-display text-[20px] sm:text-[22px] text-ink leading-tight">
            {t('specialist.header_today', "Today's Consultations")} · {new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}
          </h2>
        </div>
        <div className="flex items-center gap-3">
          <Btn
            variant="secondary"
            to="/app/schedule"
            className="min-h-11 px-4 text-[14px]"
          >
            <Clock size={16} aria-hidden /> {t('specialist.manage_schedule', 'Manage Schedule')}
          </Btn>
          <Btn
            to="/app/clients"
            className="min-h-11 px-5 text-[14px]"
          >
            <UserCheck size={16} aria-hidden /> {t('specialist.view_all_clients', 'View All Clients')}
          </Btn>
        </div>
      </div>

      {/* KPI Triage Panel (Flat, High Contrast) */}
      <Card className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-line">
        <div className="p-6">
          <div className="flex items-center justify-between text-ink-2 text-[13px] font-semibold">
            <span>{t('specialist.scheduled_today', 'Scheduled Today')}</span>
            <CalendarCheck size={16} className="text-ink-2" aria-hidden />
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="num text-[44px] font-bold text-ink leading-none">{rows.length}</span>
            <span className="text-[16px] font-semibold text-ink-2">{t('specialist.consultations_unit', 'consultations')}</span>
          </div>
          <p className="text-[13px] text-ink-2 mt-3">
            {rows.length > 0
              ? t('specialist.scheduled_desc', 'Confirmed sessions still to come today.')
              : t('specialist.scheduled_none', 'No sessions left today.')}
          </p>
        </div>

        <div className="p-6">
          <div className="flex items-center justify-between text-ink-2 text-[13px] font-semibold">
            <span>{t('specialist.triage_priority', 'Triage Priority')}</span>
            <Activity size={16} className={needsAttention > 0 ? 'text-warn' : 'text-ok'} aria-hidden />
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="num text-[44px] font-bold text-ink leading-none">{needsAttention}</span>
            <span className="text-[16px] font-semibold text-ink-2">{t('specialist.need_attention', 'need attention')}</span>
          </div>
          <p className="text-[13px] text-ink-2 mt-3">
            {needsAttention > 0
              ? t('specialist.triage_attention_desc', 'Pain reports ≥ 4/10 require review prior to exercise loading.')
              : t('specialist.triage_ok_desc', 'All reporting clients within comfortable baseline tolerances.')}
          </p>
        </div>

        <div className="p-6">
          <div className="flex items-center justify-between text-ink-2 text-[13px] font-semibold">
            <span>{t('specialist.earnings_tile', 'Ready to be paid')}</span>
            <ShieldCheck size={16} className="text-ok" aria-hidden />
          </div>
          {earnings && !earnings.paidByPlatform ? (
            <p className="text-[16px] font-semibold text-ink mt-3">{t('earn.org_paid_title', 'Your organization pays you')}</p>
          ) : (
            <div className="flex items-baseline gap-2 mt-2">
              <span className="num text-[44px] font-bold text-ink leading-none">{(earnings?.totals.owed ?? 0).toLocaleString('en-US')}</span>
              <span className="text-[16px] font-semibold text-ink-2">{lang === 'ar' ? 'ج.م' : 'EGP'}</span>
            </div>
          )}
          <p className="text-[13px] text-ink-2 mt-3">
            <Link to="/app/earnings" className="font-bold text-ink underline underline-offset-4">{t('specialist.see_earnings', 'See your earnings')}</Link>
          </p>
        </div>
      </Card>

      {/* Clinical Consultation Table */}
      <Card className="overflow-hidden">
        <div className="p-6 border-b border-line flex items-center justify-between">
          <div>
            <h2 className="text-[18px] font-bold text-ink">{t('specialist.roster_title', 'Consultation & Triage Roster')}</h2>
            <p className="text-xs text-ink-2 mt-0.5">
              {t('specialist.roster_sub', 'Review current symptoms, pain ratings, and launch video sessions.')}
            </p>
          </div>
          <span className="text-xs font-bold text-ink bg-sand px-3 py-1 rounded-full num">
            {rows.length} {t('specialist.total_patients', 'Total Patients')}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left rtl:text-right min-w-[620px]">
            <thead>
              <tr className="text-[12px] text-ink-2 border-b border-line">
                <th className="px-6 py-3 font-semibold">{t('specialist.col_patient', 'Patient / Client')}</th>
                <th className="px-6 py-3 font-semibold">{t('specialist.col_scope', 'Session Scope')}</th>
                <th className="px-6 py-3 font-semibold">{t('specialist.col_time', 'Scheduled Time')}</th>
                <th className="px-6 py-3 font-semibold">{t('specialist.col_status', 'Pain Status')}</th>
                <th className="px-6 py-3 font-semibold text-right rtl:text-left">{t('specialist.col_actions', 'Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-6 py-10 text-center text-ink-2">
                    {loading ? t('common.loading', 'Loading...') : t('specialist.no_sessions_today', 'No sessions left today. Open your schedule to add free times.')}
                  </td>
                </tr>
              )}
              {rows.map(([n, id, s, tSession, k]) => {
                const [lbl, cls, I] = st[k as keyof typeof st]
                const clientHref = `/app/clients/${id}`
                const initials = n.split(' ').map((w: string) => w[0]).join('').slice(0, 2)
                return (
                  <tr key={n + tSession} className="hover:bg-paper/40 transition">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <Avatar initials={initials} svc="recover" />
                        <div>
                          <Link to={clientHref} className="font-bold text-ink hover:underline">
                            {n}
                          </Link>
                          <span className="text-xs text-ink-2 block">ID #{id}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-sm font-medium text-ink">
                      {s}
                    </td>
                    <td className="px-6 py-4 num text-sm font-bold text-ink">
                      {tSession}
                    </td>
                    <td className="px-6 py-4">
                      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-bold text-[12px] ${cls}`}>
                        <I size={14} aria-hidden /> {lbl}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right rtl:text-left">
                      <div className="inline-flex items-center gap-2">
                        <Link
                          to={clientHref}
                          className="min-h-9 px-3 rounded-lg border border-line hover:border-ink bg-white text-xs font-bold inline-flex items-center gap-1 text-ink transition"
                        >
                          <FileText size={13} aria-hidden /> {t('specialist.chart', 'Chart')}
                        </Link>
                        <Btn
                          onClick={() => nav('/session')}
                          className="min-h-9 px-3 text-xs"
                        >
                          <Video size={13} aria-hidden /> {t('specialist.video', 'Video')}
                        </Btn>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}

export function Today() {
  const role = useRole()
  if (role === 'Client') return <ClientToday />
  if (role === 'Specialist') return <SpecialistToday />
  if (role === 'Finance') return <Navigate to="/app/finance/overview" replace />
  if (role === 'OrgAdmin') return <Navigate to="/app/org" replace />
  return <Navigate to="/app/overview" replace />
}
