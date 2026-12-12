import { useState, useEffect } from 'react'
import { Link } from 'react-router'
import {
  Building2,
  Copy,
  Check,
  Users,
  UserCheck,
  UserMinus,
  Activity,
  ArrowRight,
  ShieldCheck,
  Dumbbell,
  RefreshCw,
} from 'lucide-react'
import { Card, PageHead, Skeleton, Btn, SVC } from '../../ui'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

/**
 * OrgAdmin Dashboard (/app/org)
 *
 * Operational executive dashboard for enterprise & club wellness managers:
 * - Organization credentials & invite code distribution
 * - Seat utilization & capacity metrics
 * - Aggregate engagement metrics (active members, specialist assignments)
 * - Cross-pillar care distribution (Move, Eat, Recover)
 *
 * Clinical Privacy Rule:
 * Org admins never see medical diagnoses, client profiles, injuries, or personal notes.
 * Only aggregate usage metrics and assignment linkages are surfaced.
 */
export default function OrgDashboard() {
  const { t, lang } = useLanguage()
  const [info, setInfo] = useState<any>(null)
  const [stats, setStats] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)

  const loadData = async () => {
    setLoading(true)
    setError(null)
    try {
      const [infoRes, statsRes] = await Promise.all([
        api.getOrgInfo(),
        api.getOrgStats(),
      ])

      const orgData = infoRes?.organization || infoRes
      setInfo(orgData)
      setStats(statsRes)
    } catch (err: any) {
      console.error('Failed to load organization dashboard:', err)
      setError(err?.message || 'Could not load organization metrics. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [])

  const [rotating, setRotating] = useState(false)
  // Replace a leaked invite code. Existing members keep their seats; the old code stops working.
  const rotateInviteCode = async () => {
    if (!window.confirm(t('org.rotate_confirm', 'Create a new invite code? The old code will stop working straight away. Current members are not affected.'))) return
    setRotating(true)
    try {
      const res = await api.rotateOrgInviteCode()
      setInfo((prev: any) => ({ ...prev, inviteCode: res.inviteCode }))
    } catch (err: any) {
      setError(err?.message || t('org.rotate_failed', 'Could not create a new invite code.'))
    } finally {
      setRotating(false)
    }
  }

  const copyInviteCode = async () => {
    if (!info?.inviteCode) return
    try {
      await navigator.clipboard.writeText(info.inviteCode)
      setCopyError(false)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      // Blocked clipboard (insecure page, denied permission): say so, the code is on screen to copy by hand.
      setCopied(false)
      setCopyError(true)
      setTimeout(() => setCopyError(false), 5000)
    }
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHead
          title={t('org.dashboard_title', 'Organization Dashboard')}
          sub={t('org.dashboard_loading', 'Loading corporate wellness analytics...')}
        />
        <Skeleton className="h-44 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 rounded-2xl" />
          ))}
        </div>
        <div className="grid md:grid-cols-2 gap-6">
          <Skeleton className="h-64 rounded-2xl" />
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="space-y-6">
        <PageHead
          title={t('org.dashboard_title', 'Organization Dashboard')}
          sub={t('org.dashboard_sub', 'Operational metrics & capacity')}
        />
        <Card className="p-8 text-center border-bad/30 bg-bad-tint/30">
          <div className="size-12 rounded-full bg-bad-tint text-bad flex items-center justify-center mx-auto mb-4">
            <RefreshCw size={24} />
          </div>
          <h2 className="text-lg font-bold text-ink">Failed to load organization metrics</h2>
          <p className="text-sm text-ink-2 mt-1 mb-6 max-w-md mx-auto">{error}</p>
          <Btn onClick={loadData}>Try again</Btn>
        </Card>
      </div>
    )
  }

  const seatsUsed = stats?.seatsUsed ?? info?.seatsUsed ?? 0
  const seatLimit = stats?.seatLimit ?? info?.seatLimit ?? 1
  const seatsRemaining = stats?.seatsRemaining ?? info?.seatsRemaining ?? Math.max(0, seatLimit - seatsUsed)
  const occupancyPercent = Math.min(100, Math.round((seatsUsed / seatLimit) * 100))

  // The server sends null for any count that would point at one to four people (MIN_COHORT = 5).
  const approval = info?.approvalStatus ?? 'approved'
  const approved = approval === 'approved'
  const hidden = '—'
  const shown = (n: number | null | undefined) => (n === null || n === undefined ? hidden : n)
  const hiddenTitle = t('orgp.hidden_small', 'Hidden when fewer than 5 members are involved, to protect their privacy.')

  const moveCount = stats?.assignmentsByField?.move ?? null
  const eatCount = stats?.assignmentsByField?.eat ?? null
  const recoverCount = stats?.assignmentsByField?.recover ?? null
  const pillarHidden = moveCount === null || eatCount === null || recoverCount === null
  const totalAssignments = (moveCount ?? 0) + (eatCount ?? 0) + (recoverCount ?? 0)

  return (
    <div className="space-y-8">
      {!approved && (
        <div
          role="status"
          className={`p-4 rounded-2xl border text-sm ${approval === 'rejected' ? 'bg-bad-tint/40 border-bad/30 text-ink' : 'bg-warn/10 border-warn/30 text-ink'}`}
        >
          <strong className="block font-bold">
            {approval === 'rejected'
              ? t('orgp.rejected_title', 'Your organization was not approved')
              : t('orgp.pending_title', 'Waiting for approval')}
          </strong>
          <span className="text-ink-2">
            {approval === 'rejected'
              ? `${t('orgp.rejected_body', 'The Rebound team could not approve this registration.')}${info?.reviewNote ? ` ${info.reviewNote}` : ''}`
              : t('orgp.pending_body', 'The Rebound team reviews every new organization. Until it is approved you will not get an invite code, members cannot join and nothing is sponsored.')}
          </span>
        </div>
      )}

      {/* Header with Title and Team Code */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <span className="p-2.5 rounded-2xl bg-sand text-ink">
              <Building2 size={24} aria-hidden />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="h-display text-[22px] sm:text-[24px] text-ink">
                  {info?.name || t('org.title', 'Organization Dashboard')}
                </h2>
                <span className="px-2.5 py-0.5 rounded-full bg-sand text-[12px] font-bold capitalize text-ink">
                  {info?.type || (lang === 'ar' ? 'مؤسسي' : 'Enterprise')}
                </span>
              </div>
              <p className="text-sm text-ink-2 mt-0.5">
                {t('org.sub', 'Sponsored health & recovery roster for your members and athletes.')}
              </p>
            </div>
          </div>
        </div>

        {/* Invite Code Widget (Flat, High Craft) */}
        <div className="flex items-center gap-3 bg-white border border-line p-2.5 px-4 rounded-2xl">
          <div>
            <span className="text-[11px] font-semibold text-ink-2 block">
              {t('org.invite_code', 'Team Invite Code')}
            </span>
            <span className="text-base font-bold tabular-nums text-ink">
              {info?.inviteCode || '--------'}
            </span>
          </div>
          <Btn
            variant="secondary"
            onClick={copyInviteCode}
            disabled={!info?.inviteCode}
            className="text-xs min-h-9 px-3 gap-1.5 shrink-0"
            aria-label="Copy team invite code"
          >
            {copied ? (
              <>
                <Check size={14} className="text-ok" aria-hidden /> {t('org.copied', 'Copied')}
              </>
            ) : (
              <>
                <Copy size={14} aria-hidden /> {t('org.copy', 'Copy')}
              </>
            )}
          </Btn>
          <Btn
            variant="secondary"
            onClick={rotateInviteCode}
            disabled={rotating || !approved}
            className="text-xs min-h-9 px-3 gap-1.5 shrink-0"
            aria-label={t('org.rotate_aria', 'Create a new invite code')}
          >
            <RefreshCw size={14} aria-hidden /> {t('org.rotate', 'New code')}
          </Btn>
        </div>
      </div>

      {copyError && (
        <p role="alert" className="text-sm font-semibold text-bad">
          {t('orgp.copy_code_failed', 'Could not copy automatically. Select the code and copy it by hand.')}
        </p>
      )}

      {/* Share Notification Banner */}
      {approved && (
      <div className="p-4 rounded-2xl bg-paper border border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
        <div className="flex items-start sm:items-center gap-3">
          <ShieldCheck size={20} className="text-ok shrink-0 mt-0.5 sm:mt-0" aria-hidden />
          <p className="text-ink-2">
            {lang === 'ar' ? (
              <>شارك الرمز <strong className="tabular-nums text-ink font-bold px-1.5 py-0.5 rounded bg-sand/80">{info?.inviteCode}</strong> مع فريقك للانضمام عبر <strong className="text-ink">/join</strong> بتغطية مؤسسية 100%.</>
            ) : (
              <>Share code <strong className="tabular-nums text-ink font-bold px-1.5 py-0.5 rounded bg-sand/80">{info?.inviteCode}</strong> with your team. Members join via <strong className="text-ink">/join</strong> with 100% corporate coverage.</>
            )}
          </p>
        </div>
        <Link
          to="/app/org/members"
          className="font-bold text-ink underline underline-offset-4 text-xs whitespace-nowrap self-end sm:self-auto hover:text-ink-2"
        >
          {t('org.view_roster', 'View member roster')} &rarr;
        </Link>
      </div>
      )}

      {/* Seat Capacity Overview Card */}
      <Card className="p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="text-base font-bold text-ink">{t('org.capacity_title', 'Sponsored Seat Capacity')}</h2>
            <p className="text-xs text-ink-2 mt-0.5">
              {t('org.capacity_sub', 'Active corporate seats occupied by onboarded members.')}
            </p>
          </div>
          <div className="text-right rtl:text-left">
            <span className="num text-2xl font-bold text-ink">
              {seatsUsed}
            </span>
            <span className="text-sm font-semibold text-ink-2"> / {seatLimit} {lang === 'ar' ? 'مقعد' : 'seats'}</span>
          </div>
        </div>

        {/* Capacity Progress Bar */}
        <div className="w-full h-3 rounded-full bg-paper overflow-hidden border border-line">
          <div
            className={`h-full transition-[width] duration-500 rounded-full ${
              occupancyPercent >= 95
                ? 'bg-bad'
                : occupancyPercent >= 80
                ? 'bg-warn'
                : 'bg-ink'
            }`}
            style={{ width: `${occupancyPercent}%` }}
          />
        </div>

        <div className="flex justify-between items-center text-xs text-ink-2 mt-2.5 font-medium">
          <span>{occupancyPercent}% {lang === 'ar' ? 'من السعة مستغلة' : 'capacity utilized'}</span>
          <span className="font-bold text-ink">{seatsRemaining} {lang === 'ar' ? 'مقعد متاح' : 'seats available'}</span>
        </div>
      </Card>

      {/* Operational 4-Up KPI Grid (Flat, Data-Forward) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Members */}
        <Card className="p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-ink-2 mb-3">
            <span className="text-xs font-semibold text-ink-2">{t('org.stat_members', 'Total Members')}</span>
            <Users size={18} className="text-ink-2" aria-hidden />
          </div>
          <div>
            <span className="num text-3xl font-bold text-ink">
              {stats?.totalMembers ?? 0}
            </span>
            <p className="text-xs text-ink-2 mt-1">{t('org.stat_members_sub', 'Enrolled accounts')}</p>
          </div>
        </Card>

        {/* Members With Care Team */}
        <Card className="p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-ink-2 mb-3">
            <span className="text-xs font-semibold text-ink-2">{t('org.stat_assigned', 'Assigned')}</span>
            <UserCheck size={18} className="text-move" aria-hidden />
          </div>
          <div>
            <span className="num text-3xl font-bold text-ink">
              <span title={stats?.membersWithAssignment == null ? hiddenTitle : undefined}>{shown(stats?.membersWithAssignment)}</span>
            </span>
            <p className="text-xs text-ink-2 mt-1">{t('org.stat_assigned_sub', 'Paired with specialist')}</p>
          </div>
        </Card>

        {/* Members Pending Match */}
        <Card className="p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-ink-2 mb-3">
            <span className="text-xs font-semibold text-ink-2">{t('org.stat_unassigned', 'Unassigned')}</span>
            <UserMinus size={18} className="text-warn" aria-hidden />
          </div>
          <div>
            <span className="num text-3xl font-bold text-ink">
              <span title={stats?.membersWithoutAssignment == null ? hiddenTitle : undefined}>{shown(stats?.membersWithoutAssignment)}</span>
            </span>
            <p className="text-xs text-ink-2 mt-1">{t('org.stat_unassigned_sub', 'Awaiting specialist pairing')}</p>
          </div>
        </Card>

        {/* Active Members (Last 7 Days) */}
        <Card className="p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-ink-2 mb-3">
            <span className="text-xs font-semibold text-ink-2">{t('org.stat_active', '7d Active')}</span>
            <Activity size={18} className="text-ok" aria-hidden />
          </div>
          <div>
            <span className="num text-3xl font-bold text-ink">
              <span title={stats?.activeMembersLast7Days == null ? hiddenTitle : undefined}>{shown(stats?.activeMembersLast7Days)}</span>
            </span>
            <p className="text-xs text-ink-2 mt-1">{t('org.stat_active_sub', 'Logged activity this week')}</p>
          </div>
        </Card>
      </div>

      {/* Breakdown Row: Pillar Assignments & Quick Actions */}
      <div className="grid lg:grid-cols-2 gap-6">
        {/* Care Specialization Breakdown */}
        <Card className="p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-bold text-ink">{t('org.pillar_assignments', 'Assignments by Care Pillar')}</h2>
              <p className="text-xs text-ink-2 mt-0.5">
                {t('org.pillar_sub', 'Specialist distribution across Move, Eat, and Recover')}
              </p>
            </div>
            <span className="text-xs font-bold bg-sand px-2.5 py-1 rounded-full text-ink num">
              {pillarHidden ? hidden : totalAssignments} {t('org.active_links', 'Active Links')}
            </span>
          </div>
          {pillarHidden && (
            <p className="text-xs text-ink-2 mb-3">{hiddenTitle}</p>
          )}

          <div className="space-y-4 pt-2">
            {/* Move Pillar */}
            <div>
              <div className="flex items-center justify-between text-sm mb-1.5">
                <span className="font-semibold flex items-center gap-2 text-ink">
                  <span className="size-2 rounded-full bg-move" aria-hidden />
                  Move (Strength & Conditioning)
                </span>
                <span className="num font-bold text-ink">{shown(moveCount)}</span>
              </div>
              <div className="w-full h-2 rounded-full bg-paper overflow-hidden border border-line">
                <div
                  className="h-full bg-move rounded-full transition-[width] duration-500"
                  style={{
                    width: totalAssignments > 0 ? `${((moveCount ?? 0) / totalAssignments) * 100}%` : '0%',
                  }}
                />
              </div>
            </div>

            {/* Eat Pillar */}
            <div>
              <div className="flex items-center justify-between text-sm mb-1.5">
                <span className="font-semibold flex items-center gap-2 text-ink">
                  <span className="size-2 rounded-full bg-eat" aria-hidden />
                  Eat (Clinical Nutrition)
                </span>
                <span className="num font-bold text-ink">{shown(eatCount)}</span>
              </div>
              <div className="w-full h-2 rounded-full bg-paper overflow-hidden border border-line">
                <div
                  className="h-full bg-eat rounded-full transition-[width] duration-500"
                  style={{
                    width: totalAssignments > 0 ? `${((eatCount ?? 0) / totalAssignments) * 100}%` : '0%',
                  }}
                />
              </div>
            </div>

            {/* Recover Pillar */}
            <div>
              <div className="flex items-center justify-between text-sm mb-1.5">
                <span className="font-semibold flex items-center gap-2 text-ink">
                  <span className="size-2 rounded-full bg-recover" aria-hidden />
                  Recover (Physical Therapy & Rehab)
                </span>
                <span className="num font-bold text-ink">{shown(recoverCount)}</span>
              </div>
              <div className="w-full h-2 rounded-full bg-paper overflow-hidden border border-line">
                <div
                  className="h-full bg-recover rounded-full transition-[width] duration-500"
                  style={{
                    width: totalAssignments > 0 ? `${((recoverCount ?? 0) / totalAssignments) * 100}%` : '0%',
                  }}
                />
              </div>
            </div>
          </div>
        </Card>

        {/* Operational Roster Shortcuts */}
        <Card className="p-6 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-bold text-ink">{t('org.operations_title', 'Organization Operations')}</h2>
            <p className="text-xs text-ink-2 mt-0.5 mb-5">
              {t('org.operations_sub', 'Direct access to your corporate team and health specialists.')}
            </p>

            <div className="space-y-3">
              <Link
                to="/app/org/members"
                className="flex items-center justify-between p-4 rounded-xl border border-line hover:border-ink hover:bg-paper transition"
              >
                <div className="flex items-center gap-3">
                  <div className="size-10 flex items-center justify-center text-ink-2 shrink-0">
                    <Users size={18} aria-hidden />
                  </div>
                  <div>
                    <strong className="text-sm font-bold text-ink block">Member Roster</strong>
                    <span className="text-xs text-ink-2">Manage member accounts and specialist pairings</span>
                  </div>
                </div>
                <ArrowRight size={16} className="text-ink-2" aria-hidden />
              </Link>

              <Link
                to="/app/org/specialists"
                className="flex items-center justify-between p-4 rounded-xl border border-line hover:border-ink hover:bg-paper transition"
              >
                <div className="flex items-center gap-3">
                  <div className="size-10 flex items-center justify-center text-ink-2 shrink-0">
                    <Dumbbell size={18} aria-hidden />
                  </div>
                  <div>
                    <strong className="text-sm font-bold text-ink block">Dedicated Specialists</strong>
                    <span className="text-xs text-ink-2">View therapists and trainers assigned to your club</span>
                  </div>
                </div>
                <ArrowRight size={16} className="text-ink-2" aria-hidden />
              </Link>
            </div>
          </div>

          {/* Privacy Footnote */}
          <div className="mt-6 pt-4 border-t border-line text-[12px] text-ink-2 flex items-center gap-2">
            <ShieldCheck size={15} className="shrink-0 text-ok" aria-hidden />
            <span>
              {t('org.privacy_note', 'Clinical privacy protection: Individual medical details, injury history, and chat logs remain confidential between member and physician.')}
            </span>
          </div>
        </Card>
      </div>
    </div>
  )
}
