import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  Check,
  Flame,
  Play,
  Video,
  CalendarClock,
  Dumbbell,
  Quote,
  Activity,
  ChevronRight,
  ShieldCheck,
  Calendar,
  Sparkles,
  ArrowRight,
  Clock,
  UserCheck,
} from 'lucide-react'
import { Avatar, Btn, Card, Dialog, EmptyState, PainChip, Skeleton, SVC } from '../../ui'
import { ErrorState } from '../../components/ui/ErrorState'
import type { Svc } from '../../data'
import { api, getStoredUser } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

function formatTime12(t: string) {
  if (!t) return '12:00 PM'
  if (t.includes('AM') || t.includes('PM')) return t
  const [h, m] = t.split(':').map(Number)
  if (isNaN(h)) return t
  const hr = h % 12 || 12
  const ampm = h < 12 ? 'AM' : 'PM'
  return `${hr}:${String(m || 0).padStart(2, '0')} ${ampm}`
}

function getActionLabel(svc: Svc, t: (k: string, f?: string) => string) {
  if (svc === 'eat') return t('today.swap_meal', 'Swap meal')
  if (svc === 'move') return t('today.preview', 'Preview')
  return t('qac.watch_demo', 'Watch demo')
}

// The server writes the meta line in English ("400 kcal · 20 g protein", "3 sets × 15", "5 min"); say it in the reader's language.
function localizeMeta(meta: string, t: (k: string, f?: string) => string) {
  return String(meta ?? '')
    .split(' · ')
    .map((part) => {
      let m
      if ((m = /^(\d+) kcal$/.exec(part))) return t('qac.meta_kcal').replace('{n}', m[1])
      if ((m = /^(\d+) g protein$/.exec(part))) return t('qac.meta_protein').replace('{n}', m[1])
      if ((m = /^(\d+) min$/.exec(part))) return t('qac.meta_min').replace('{n}', m[1])
      if ((m = /^(\d+) sets × (.+)$/.exec(part))) return t('qac.meta_sets').replace('{sets}', m[1]).replace('{reps}', m[2])
      if (part === 'Healthy meal') return t('qac.meta_meal')
      if (part === 'Exercise') return t('qac.meta_exercise')
      return part
    })
    .join(' · ')
}

export default function ClientToday() {
  const { t, isRtl, lang } = useLanguage()
  const nav = useNavigate()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [userName, setUserName] = useState(() => getStoredUser()?.name || '')
  const [dashboard, setDashboard] = useState<any>(null)
  const [done, setDone] = useState<string[]>([])
  const [pain, setPain] = useState(3)
  const [draft, setDraft] = useState(3)
  const [open, setOpen] = useState(false)
  const [toast, setToast] = useState('')

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError(false)
    api.getTodayDashboard()
      .then((data) => {
        if (!active) return
        setDashboard(data)
        if (data.user?.name) setUserName(data.user.name)
        if (data.summary?.latestPain !== undefined && data.summary.latestPain !== null) {
          setPain(data.summary.latestPain)
          setDraft(data.summary.latestPain)
        }
        if (Array.isArray(data.plan)) {
          const completedIds = data.plan
            .filter((p: any) => p.status === 'done')
            .map((p: any) => String(p.itemId))
          setDone(completedIds)
        }
      })
      .catch((err) => {
        console.error('Failed to load today dashboard:', err)
        if (active) setLoadError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => { active = false }
  }, [reloadKey])

  const toggleItem = async (itemId: string | number) => {
    const sId = String(itemId)
    const isDone = done.includes(sId)
    const nextStatus = isDone ? 'pending' : 'done'

    // Optimistic update
    setDone((prev) => (isDone ? prev.filter((x) => x !== sId) : [...prev, sId]))

    const numId = Number(itemId)
    if (!isNaN(numId)) {
      try {
        const todayStr = dashboard?.date || new Date().toISOString().slice(0, 10)
        await api.setCompletion(numId, todayStr, nextStatus)
      } catch (err) {
        console.error('Failed to update completion status:', err)
        // Revert on failure
        setDone((prev) => (isDone ? [...prev, sId] : prev.filter((x) => x !== sId)))
      }
    }
  }

  const saveCheckin = async () => {
    try {
      const todayStr = dashboard?.date || new Date().toISOString().slice(0, 10)
      await api.logProgress({ painLevel: draft, date: todayStr })
      setPain(draft)
      setOpen(false)
      setToast(careTeam.length > 0 ? t('today.checkin_saved_team', 'Check-in saved. Your care team can see it.') : t('today.checkin_saved', 'Check-in saved.'))
      setTimeout(() => setToast(''), 4500)
    } catch (err: any) {
      console.error('Failed to log checkin:', err)
      alert(err.message || t('today.checkin_failed', 'Failed to save check-in'))
    }
  }

  const workoutsThisWeek = dashboard?.summary?.workoutsThisWeek ?? 0
  const workoutsTarget = dashboard?.summary?.workoutsTarget ?? 0
  const streak = dashboard?.summary?.streakDays ?? 0
  const painLimit: number | null = dashboard?.summary?.painLimit ?? null
  const currentWeek = dashboard?.weekOfProgram?.current
  const totalWeeks = dashboard?.weekOfProgram?.total
  const careTeam: { id: number; name: string; type: string; field: string }[] = Array.isArray(dashboard?.careTeam) ? dashboard.careTeam : []
  const ptName = careTeam.find((c) => c.type === 'physical_therapist')?.name || ''

  // Format today's plan items (only what the plan really holds)
  const items = (dashboard?.plan ?? []).map((p: any) => ({
    id: String(p.itemId),
    svc: (p.service as Svc) || 'move',
    time: formatTime12(p.time),
    title: p.title,
    meta: localizeMeta(p.meta, t),
    action: getActionLabel((p.service as Svc) || 'move', t),
  }))

  // Next session info: only a real booking
  const nextSession = dashboard?.nextSession
  const sessionName: string = nextSession?.specialist?.name || ''
  const sessionSvc: Svc = nextSession?.specialist?.type === 'trainer' ? 'move' : nextSession?.specialist?.type === 'nutritionist' ? 'eat' : 'recover'
  const sessionInitials = sessionName.replace(/^(Dr\.|Coach)\s+/i, '').split(/\s+/).slice(0, 2).map((w: string) => w[0]?.toUpperCase()).join('') || '?'
  const sessionWhen = nextSession?.startsAt
    ? `${new Date(nextSession.startsAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} · ${new Date(nextSession.startsAt).toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}`
    : ''
  const rescheduleUrl = nextSession
    ? `/app/specialists/${nextSession.specialist.id}/book?reschedule=${nextSession.bookingId}`
    : '/app/my-specialists'

  // Latest specialist note: only a real one
  const latestNote = dashboard?.latestNote
  const noteDate = latestNote?.createdAt
    ? t('today.note_sent', 'Sent {when}').replace('{when}', new Date(latestNote.createdAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: true }))
    : ''

  const nextWorkout = dashboard?.nextWorkout as { dayOfWeek: number; title: string } | null | undefined
  const nextWorkoutDay = nextWorkout
    ? new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, nextWorkout.dayOfWeek)))
    : ''

  const completedCount = items.filter((p: any) => done.includes(p.id)).length

  if (loadError) {
    return (
      <Card className="p-4">
        <ErrorState
          title={t('today.load_error_title', 'We could not load your day')}
          text={t('today.load_error_text', 'Check your connection and try again. Nothing was lost.')}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      </Card>
    )
  }

  return (
    <div>
      {/* Top Header & Immediate Action */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
        <div>
          <p className="text-[16px] text-ink-2">
            {currentWeek && totalWeeks
              ? `${t('plan.week_of', 'Week {cur} of {total}').replace('{cur}', String(currentWeek)).replace('{total}', String(totalWeeks))} · `
              : ''}
            {t('today.active_protocol', 'Active Care Protocol')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Btn
            variant="secondary"
            onClick={() => { setDraft(pain); setOpen(true) }}
            className="min-h-11 px-4 text-[14px]"
          >
            <Activity size={17} className="text-recover" aria-hidden /> {t('progress.log_vitals', 'Log check-in')}
          </Btn>
          <Btn
            onClick={() => nav('/session')}
            className="min-h-11 px-5 text-[14px]"
          >
            <Play size={16} fill="currentColor" aria-hidden /> {t('today.start_session', "Start today's workout")}
          </Btn>
        </div>
      </div>

      {/* Status Toast */}
      {toast && (
        <div role="status" className="mb-6 rounded-2xl bg-ok-tint text-ok font-semibold px-4 py-3 flex gap-2.5 items-center border border-ok/20">
          <Check size={18} aria-hidden />
          <span>{toast}</span>
        </div>
      )}

      {/* Unified Metrics Row (Clean, Neutral Flat Surface, Color on Data Only) */}
      <Card className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-line mb-8">
        {/* Metric 1: Workouts This Week */}
        <div className="p-6">
          <div className="flex items-center justify-between text-ink-2 text-[13px] font-semibold">
            <span>{t('today.metric_workouts_title', 'Workouts this week')}</span>
            <Dumbbell size={16} className="text-move" aria-hidden />
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="num text-[44px] font-bold text-ink leading-none">{workoutsThisWeek}</span>
            <span className="text-[20px] font-semibold text-ink-2">/ {workoutsTarget}</span>
          </div>
          {workoutsTarget > 0 && (
          <div className="grid grid-cols-4 gap-1.5 mt-3.5" aria-label={`${workoutsThisWeek} of ${workoutsTarget} workouts completed`}>
            {Array.from({ length: workoutsTarget }).map((_, i) => (
              <span
                key={i}
                className={`h-2 rounded-full transition-colors ${
                  i < workoutsThisWeek ? 'bg-move' : 'bg-line'
                }`}
              />
            ))}
          </div>
          )}
          <p className="text-[13px] text-ink-2 mt-2.5">
            {workoutsTarget - workoutsThisWeek > 0
              ? `${workoutsTarget - workoutsThisWeek} ${t('today.metric_workouts_remaining', 'session remaining before Sunday.')}`
              : t('today.metric_target_achieved', 'Weekly target achieved! Outstanding adherence.')}
          </p>
        </div>

        {/* Metric 2: Consistency Streak */}
        <div className="p-6">
          <div className="flex items-center justify-between text-ink-2 text-[13px] font-semibold">
            <span>{t('today.metric_streak_title', 'Daily habit streak')}</span>
            <Flame size={16} className="text-warn" aria-hidden />
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="num text-[44px] font-bold text-ink leading-none">{streak}</span>
            <span className="text-[16px] font-semibold text-ink-2">{t('today.metric_days_active', 'days active')}</span>
          </div>
          <div className="mt-3.5 flex items-center gap-2">
            {streak > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-warn-tint text-warn text-[12px] font-bold">
                <Flame size={12} aria-hidden /> {t('today.metric_streak_active', 'Streak Active')}
              </span>
            )}
          </div>
          <p className="text-[13px] text-ink-2 mt-2.5">
            {t('today.metric_streak_msg', 'Daily logs build stable recovery patterns.')}
          </p>
        </div>

        {/* Metric 3: Joint Pain Status */}
        <div className="p-6">
          <div className="flex items-center justify-between text-ink-2 text-[13px] font-semibold">
            <span>{t('today.metric_pain_title', 'Pain status')}</span>
            <Activity size={16} className="text-recover" aria-hidden />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <PainChip n={pain} />
            <button
              type="button"
              onClick={() => { setDraft(pain); setOpen(true) }}
              className="text-[13px] font-bold text-ink underline underline-offset-4 hover:text-ink-2 cursor-pointer"
            >
              {t('common.details', 'Update')}
            </button>
          </div>
          {painLimit !== null && (
            <div className="mt-3.5 flex items-center gap-2 text-[13px] text-ink-2">
              <ShieldCheck size={16} className="text-ok shrink-0" aria-hidden />
              <span>{t('today.metric_limit', 'Safety limit from your plan: {limit}/10.').replace('{limit}', String(painLimit))}</span>
            </div>
          )}
          {ptName && (
            <p className="text-[13px] text-ink-2 mt-2.5">
              {t('today.metric_monitored_by', 'Monitored by {name}.').replace('{name}', ptName)}
            </p>
          )}
        </div>
      </Card>

      {/* Main Content Grid: Schedule (Left) & Care Team Context (Right) */}
      <div className="grid lg:grid-cols-[1.6fr_1fr] gap-8 items-start">
        {/* Left Column: Today's Plan Timeline */}
        <section aria-labelledby="plan-heading">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 id="plan-heading" className="h-display text-[22px] tracking-tight">
                {t('today.care_plan_header', "Today's Care Plan")}
              </h3>
              <p className="text-[13px] text-ink-2 mt-0.5">
                {completedCount} {t('onboarding.of', 'of')} {items.length} {t('today.completed_of', 'completed')}
              </p>
            </div>
            {careTeam.length > 0 && (
              <span className="text-[13px] font-semibold text-ink-2">
                {t('today.team_with', 'With {names}').replace('{names}', careTeam.map((c) => c.name).join(', '))}
              </span>
            )}
          </div>

          <div className="space-y-3">
            {loading ? (
              [0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-2xl" />)
            ) : items.length === 0 ? (
              <Card className="p-6">
                <EmptyState
                  title={t('today.empty_title', 'Nothing scheduled for today')}
                  text={
                    careTeam.length > 0
                      ? t('today.empty_text_team', 'Your care team has no items for today. Your full plan is on the Plan page.')
                      : t('today.empty_text_none', 'Your plan appears here once your care team publishes it.')
                  }
                  action={<Btn to="/app/plan" variant="secondary">{t('today.open_plan', 'Open my plan')}</Btn>}
                />
              </Card>
            ) : (
              items.map((p: any) => {
                const s = SVC[p.svc as Svc] || SVC.move
                const d = done.includes(p.id)
                return (
                  <div
                    key={p.id}
                    className={`bg-white rounded-2xl border border-line p-5 transition ${
                      d ? 'bg-paper/70 opacity-75' : 'hover:border-ink/30'
                    }`}
                  >
                    <div className="flex items-start gap-4">
                      {/* Checkbox Trigger */}
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={d}
                        aria-label={t(d ? 'qac.mark_undone' : 'qac.mark_done').replace('{title}', p.title)}
                        onClick={() => toggleItem(p.id)}
                        className={`size-7 rounded-lg border-2 mt-0.5 grid place-items-center cursor-pointer transition shrink-0 ${
                          d
                            ? 'bg-ink border-ink text-white'
                            : 'border-line hover:border-ink bg-white'
                        }`}
                      >
                        {d && <Check size={16} strokeWidth={3} />}
                      </button>

                      {/* Content */}
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 mb-1.5">
                          <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold ${s.tint} text-ink`}>
                            <s.Icon size={12} strokeWidth={2.4} aria-hidden />
                            {t(`lp.${p.svc}`, s.label)}
                          </span>
                          <span className="text-[13px] font-semibold text-ink-2 num">{p.time}</span>
                          {d && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-ok bg-ok-tint px-2 py-0.5 rounded-full">
                              {t('common.completed', 'Completed')}
                            </span>
                          )}
                        </div>
                        <h4 className={`text-[17px] font-bold text-ink leading-snug ${d ? 'line-through text-ink-2' : ''}`}>
                          {p.title}
                        </h4>
                        <p className="text-[14px] text-ink-2 mt-1">{p.meta}</p>
                      </div>

                      {/* Action Button */}
                      <div className="shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (p.svc === 'move') nav('/session')
                            else if (p.svc === 'eat') nav('/app/plan')
                            else nav('/app/plan')
                          }}
                          className="min-h-10 px-3.5 rounded-xl border border-line bg-paper hover:bg-sand/60 text-ink text-[13px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition"
                        >
                          {p.action} <ChevronRight size={14} className="text-ink-2" aria-hidden />
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </section>

        {/* Right Column: Specialist Consultation & Chart Notes */}
        <aside className="space-y-4">
          {/* Card 1: Next Video Consultation */}
          <Card className="p-6">
            <div className="flex items-center justify-between text-ink-2 text-[13px] font-semibold mb-3">
              <span>{t('today.next_consultation', 'Next consultation')}</span>
              {nextSession && (
                <span className="text-[12px] font-bold text-move bg-move-tint px-2.5 py-0.5 rounded-full">
                  {t('today.video_call', 'Video Call')}
                </span>
              )}
            </div>
            {nextSession ? (
              <>
                <div className="flex items-center gap-4">
                  <Avatar initials={sessionInitials} svc={sessionSvc} />
                  <div>
                    <p className="font-bold text-[17px] text-ink">{sessionName}</p>
                    <p className="text-[13px] text-ink-2 font-medium flex items-center gap-1.5 mt-0.5">
                      <Clock size={14} aria-hidden /> {sessionWhen}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 mt-5">
                  <Btn variant="primary" onClick={() => nav('/session')} className="min-h-11 px-3 text-[14px]">
                    <Video size={16} aria-hidden /> {t('today.join_call', 'Join call')}
                  </Btn>
                  <Btn variant="secondary" onClick={() => nav(rescheduleUrl)} className="min-h-11 px-3 text-[14px]">
                    <CalendarClock size={16} aria-hidden /> {t('today.reschedule', 'Reschedule')}
                  </Btn>
                </div>
              </>
            ) : (
              <>
                <p className="text-[14px] text-ink-2">
                  {careTeam.length > 0
                    ? t('today.no_session', 'You have no video session booked.')
                    : t('today.no_session_no_team', 'Sessions open up once you have a care team.')}
                </p>
                <Btn variant="secondary" to="/app/my-specialists" className="mt-4 min-h-11 px-3 text-[14px]">
                  {careTeam.length > 0 ? t('today.book_session', 'Book a session') : t('plan.cta_team', 'View my care team')}
                </Btn>
              </>
            )}
          </Card>

          {/* Card 2: latest note from a specialist (only when there is one) */}
          {latestNote && (
            <Card className="p-6 border-l-4 border-l-recover">
              <div className="flex items-center justify-between text-[13px] text-ink-2 font-semibold mb-3">
                <span className="flex items-center gap-1.5 font-bold text-ink">
                  <Quote size={14} className="text-recover" aria-hidden /> {t('today.clinical_note', 'Clinical note')}
                </span>
                <span>{noteDate}</span>
              </div>
              <p className="text-[15px] leading-relaxed text-ink font-medium">"{latestNote.body}"</p>
              <div className="mt-4 pt-3 border-t border-line flex items-center justify-between text-[12px] text-ink-2">
                <span className="font-semibold">{latestNote.from}</span>
                <span className="inline-flex items-center gap-1 text-ok font-semibold">
                  <UserCheck size={13} aria-hidden /> {t('today.cross_shared', 'Cross-shared with team')}
                </span>
              </div>
            </Card>
          )}

          {/* Card 3: Upcoming Program Forecast */}
          {nextWorkout && (
          <Card className="p-5 flex items-center gap-4 bg-sand/30">
            <span className="size-11 grid place-items-center text-ink-2 shrink-0">
              <Dumbbell size={20} aria-hidden />
            </span>
            <div>
              <p className="text-[13px] text-ink-2 font-semibold">{t('today.coming_up', 'Coming up next')}</p>
              <p className="text-[15px] font-bold text-ink">{nextWorkoutDay} · {nextWorkout.title}</p>
            </div>
          </Card>
          )}
        </aside>
      </div>

      {/* Ergonomic Pain Check-in Dialog */}
      <Dialog open={open} onClose={() => setOpen(false)} title={t('today.dialog_title_pain', 'Log pain check-in')}>
        <p className="text-[14px] text-ink-2 mb-5">
          {t('today.dialog_sub_pain', "Report your current discomfort level so your care team can fine-tune today's load.")}
        </p>

        <label htmlFor="pain-slider" className="text-[14px] font-semibold text-ink block mb-2">
          {t('today.dialog_discomfort', 'Discomfort level (0–10 scale)')}
        </label>
        
        <div className="bg-paper rounded-2xl p-4 border border-line mb-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[13px] font-bold text-ink-2">{t('today.dialog_rating', 'Current rating:')}</span>
            <PainChip n={draft} />
          </div>
          <input
            id="pain-slider"
            type="range"
            min={0}
            max={10}
            value={draft}
            onChange={(e) => setDraft(+e.target.value)}
            className="w-full h-11 accent-ink cursor-pointer"
            aria-valuetext={`${draft} out of 10`}
          />
          <div className="flex justify-between text-[12px] text-ink-2 font-semibold">
            <span>{t('today.rating_pain_free', '0 · Pain-free')}</span>
            {painLimit !== null && (
              <span>{t('today.rating_limit', '{limit} · Your limit').replace('{limit}', String(painLimit))}</span>
            )}
            <span>{t('today.rating_severe', '10 · Severe pain')}</span>
          </div>
        </div>

        {/* Advisory: based on the limit the plan sets, else on the number itself */}
        {(() => {
          const over = painLimit !== null ? draft > painLimit : draft >= 7
          const mid = painLimit === null && draft >= 4 && draft < 7
          const tone = over ? 'bg-bad-tint text-bad' : mid ? 'bg-warn-tint text-warn' : 'bg-ok-tint text-ok'
          const who = ptName || t('today.your_care_team', 'your care team')
          return (
            <div className={`p-4 rounded-xl text-[13px] font-medium flex gap-3 items-start ${tone}`}>
              <ShieldCheck size={18} className="shrink-0 mt-0.5" aria-hidden />
              <div>
                <p className="font-bold">
                  {over
                    ? t('today.adv_over_title', 'Above your safe limit')
                    : mid
                    ? t('today.adv_mid_title', 'Take it easy today')
                    : t('today.adv_ok_title', 'Within your safe range')}
                </p>
                <p className="mt-0.5 text-[12px] leading-relaxed">
                  {over
                    ? t('today.adv_over_desc', 'Pause the exercises that load the sore area and let {who} know.').replace('{who}', who)
                    : mid
                    ? t('today.adv_mid_desc', 'Keep the load light and stop if the pain grows.')
                    : t('today.adv_ok_desc', 'Carry on with the plan as scheduled.')}
                </p>
              </div>
            </div>
          )
        })()}

        <div className="flex justify-end gap-3 mt-6">
          <Btn variant="secondary" onClick={() => setOpen(false)}>
            {t('common.cancel', 'Cancel')}
          </Btn>
          <Btn onClick={saveCheckin}>
            {t('today.confirm_checkin', 'Confirm check-in')}
          </Btn>
        </div>
      </Dialog>
    </div>
  )
}
