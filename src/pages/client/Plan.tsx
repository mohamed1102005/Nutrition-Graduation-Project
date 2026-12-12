import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import {
  ChevronDown,
  ShieldCheck,
  Link2,
  Hourglass,
  Dumbbell,
  Utensils,
  HeartPulse,
  CheckCircle2,
  Circle,
  Play,
  Info,
  Calendar,
  Sparkles,
} from 'lucide-react'
import { Btn, Card, EmptyState, SafetyCallout, SVC, Skeleton, Tabs } from '../../ui'
import { ErrorState } from '../../components/ui/ErrorState'
import { api, getStoredUser } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

type Svc = 'move' | 'eat' | 'recover'
const dayKeys = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

type Ex = {
  name: string
  sets: string
  tempo: string
  rest: string
  how: string
  cleared: boolean
  painLimit: number | null
}

type Meal = { name: string; what: string; kcal: number | null; p: number | null; c: number | null; f: number | null; timing: string }

type Person = { name: string; type: string }

const FIELD_TO_SVC: Record<string, Svc> = {
  trainer: 'move',
  nutritionist: 'eat',
  physical_therapist: 'recover',
}

const SVC_OF_TYPE = (type: string): Svc | null => FIELD_TO_SVC[type] ?? null

function initialsOf(name: string) {
  return (
    name
      .replace(/^(Dr\.?|Coach)\s+/i, '')
      .replace(/,.*$/, '')
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('') || '?'
  )
}

/** Today's weekday key (Mon..Sun) in Cairo time. */
function todayKey() {
  const wd = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', weekday: 'short' }).format(new Date())
  return dayKeys.includes(wd) ? wd : 'Mon'
}

function formatSets(it: any) {
  const sets = it.sets ? String(it.sets) : ''
  const reps = it.reps ? String(it.reps) : ''
  if (sets && reps) return `${sets} × ${reps}`
  return sets || reps || ''
}

function toExercise(it: any): Ex {
  return {
    name: it.title,
    sets: formatSets(it),
    tempo: it.tempo || '',
    rest: it.restSec ? `${it.restSec}s` : '',
    how: [it.instructions, it.safetyNote].filter(Boolean).join('\n'),
    cleared: it.ptCleared !== false,
    painLimit: typeof it.painLimit === 'number' ? it.painLimit : null,
  }
}

function ExerciseCard({
  e,
  index,
  completed,
  onToggleComplete,
  svc,
}: {
  e: Ex
  index: number
  completed: boolean
  onToggleComplete: () => void
  svc: Svc
}) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)

  return (
    <div
      className={`rounded-2xl border transition-colors duration-200 ${
        completed ? 'bg-paper/40 border-line/50 opacity-80' : 'bg-white border-line hover:border-ink/30'
      }`}
    >
      <div className="p-4 sm:p-5 flex items-start gap-3.5">
        <button
          type="button"
          onClick={onToggleComplete}
          aria-label={(completed ? t('plan.mark_incomplete', 'Mark {name} incomplete') : t('plan.mark_complete', 'Mark {name} complete')).replace('{name}', e.name)}
          className={`mt-0.5 size-7 rounded-xl flex items-center justify-center shrink-0 transition cursor-pointer ${
            completed
              ? 'bg-ok text-white'
              : 'border-2 border-line hover:border-ink [&>svg]:opacity-0 hover:[&>svg]:opacity-60'
          }`}
        >
          {completed ? <CheckCircle2 size={18} strokeWidth={2.5} /> : <Circle size={14} />}
        </button>

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="num text-xs font-bold text-ink-2 bg-paper px-2 py-0.5 rounded-md border border-line">
              #{index + 1}
            </span>
            <h3 className={`font-bold text-[16px] text-ink leading-tight ${completed ? 'line-through text-ink-2' : ''}`}>
              {e.name}
            </h3>

            {svc !== 'eat' &&
              (e.cleared ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-ok-tint text-[#1d6b3d] px-2.5 py-0.5 text-[11px] font-bold tracking-tight">
                  <ShieldCheck size={12} aria-hidden /> {t('plan.cleared', 'Cleared')}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-warn-tint text-[#7a5200] px-2.5 py-0.5 text-[11px] font-bold tracking-tight">
                  <Hourglass size={12} aria-hidden /> {t('plan.waiting_pt', 'Waiting for PT')}
                </span>
              ))}
          </div>

          {(e.sets || e.tempo || e.rest) && (
            <div className="flex flex-wrap items-center gap-3 mt-2 text-[13px] text-ink-2">
              {e.sets && <span className="font-semibold text-ink num">{e.sets}</span>}
              {e.tempo && (
                <span>
                  {t('plan.tempo', 'Tempo: ')}
                  <strong className="text-ink font-semibold">{e.tempo}</strong>
                </span>
              )}
              {e.rest && (
                <span>
                  {t('plan.rest', 'Rest: ')}
                  <strong className="text-ink font-semibold">{e.rest}</strong>
                </span>
              )}
            </div>
          )}

          {open && (
            <div className="mt-3.5 pt-3.5 border-t border-line text-[14px] leading-relaxed text-ink-2 bg-sand/30 p-3.5 rounded-xl">
              <p className="font-medium text-ink mb-1 flex items-center gap-1.5 text-xs">
                <Info size={13} className="text-ink-2" aria-hidden /> {t('plan.cues_title', 'Execution & Form Cues')}
              </p>
              <p className="whitespace-pre-line">{e.how}</p>
              {e.painLimit !== null && (
                <p className="mt-2 text-xs font-semibold text-ink">
                  {t('plan.item_pain_limit', 'Stop if your pain goes above {limit}/10.').replace('{limit}', String(e.painLimit))}
                </p>
              )}
            </div>
          )}
        </div>

        {(e.how || e.painLimit !== null) && (
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-label={open ? t('plan.hide_details', 'Hide details') : t('plan.show_details', 'Show details')}
            className="size-8 rounded-lg hover:bg-paper grid place-items-center text-ink-2 transition shrink-0 cursor-pointer"
          >
            <ChevronDown size={18} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
    </div>
  )
}

function MealCard({ m }: { m: Meal }) {
  const { t } = useLanguage()
  const macros: [string, number | null][] = [
    [t('plan.protein', 'Protein'), m.p],
    [t('plan.carbs', 'Carbs'), m.c],
    [t('plan.fats', 'Fats'), m.f],
  ]
  const shown = macros.filter(([, v]) => v !== null)

  return (
    <div className="bg-white rounded-2xl border border-line p-5 transition hover:border-ink/20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-ink-2">{m.name}</span>
            {m.timing && <span className="text-xs text-ink-2 font-medium">· {m.timing}</span>}
          </div>
          <h3 className="font-bold text-[17px] text-ink mt-1">{m.what}</h3>
        </div>

        {m.kcal !== null && (
          <div className="text-end shrink-0">
            <span className="num font-bold text-[20px] text-ink leading-tight block">{m.kcal}</span>
            <span className="text-[12px] font-semibold text-ink-2">kcal</span>
          </div>
        )}
      </div>

      {shown.length > 0 && (
        <div
          className="grid gap-3 mt-4 pt-3.5 border-t border-line/60 bg-paper/50 -mx-5 -mb-5 p-4 rounded-b-2xl"
          style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}
        >
          {shown.map(([label, v]) => (
            <div key={label} className="text-center">
              <span className="text-[12px] font-semibold text-ink-2 block">{label}</span>
              <span className="num font-bold text-[15px] text-ink">{v}g</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function CareTeamBadge({ service, person }: { service: Svc; person: Person }) {
  const { t } = useLanguage()
  const S = SVC[service]
  const pillar = t(`plan.pillar_${service}`, S.label)
  const role = t(`plan.role_${person.type}`, '')
  return (
    <div className="flex items-center gap-3 p-3.5 rounded-xl border border-line bg-white">
      <div className={`size-10 rounded-xl ${S.bg} text-white grid place-items-center font-bold text-sm shrink-0`}>
        {initialsOf(person.name)}
      </div>
      <div className="min-w-0">
        <p className="text-xs font-semibold text-ink-2">{t('plan.specialist_of', '{pillar} specialist').replace('{pillar}', pillar)}</p>
        <p className="font-bold text-[14px] text-ink truncate">{person.name}</p>
        {role && <p className="text-[12px] text-ink-2 truncate">{role}</p>}
      </div>
    </div>
  )
}

type LoadState = 'loading' | 'error' | 'ready'

export default function Plan() {
  const { t, lang } = useLanguage()
  const [tab, setTab] = useState<Svc>('move')
  const [day, setDay] = useState(todayKey)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [reloadKey, setReloadKey] = useState(0)
  const [plansData, setPlansData] = useState<any[]>([])
  const [careTeam, setCareTeam] = useState<any[]>([])
  const [programInfo, setProgramInfo] = useState<{ week: number; total: number } | null>(null)
  const [completedItems, setCompletedItems] = useState<Record<string, boolean>>({})

  const user = getStoredUser()
  const isOrgMember = Boolean(user?.organization || user?.organizationId)

  useEffect(() => {
    let active = true
    setLoadState('loading')
    Promise.all([
      api.getPlans(),
      // The care team and profile only enrich the page: the plan itself is what must load.
      api.getMySpecialists().catch(() => ({ specialists: [] as any[] })),
      api.getProfile().catch(() => ({ profile: null as any })),
    ])
      .then(([plansRes, teamRes, profRes]) => {
        if (!active) return
        setPlansData(Array.isArray(plansRes?.plans) ? plansRes.plans : [])
        setCareTeam(Array.isArray(teamRes?.specialists) ? teamRes.specialists : [])
        const p = profRes?.profile
        const start = p?.plan_start_date || p?.planStartDate
        if (start) {
          const total = p.program_weeks || p.programWeeks || 8
          const diffDays = Math.floor((Date.now() - new Date(start).getTime()) / (1000 * 60 * 60 * 24))
          setProgramInfo({ week: Math.max(1, Math.min(total, Math.floor(diffDays / 7) + 1)), total })
        } else {
          setProgramInfo(null)
        }
        setLoadState('ready')
      })
      .catch(() => {
        if (active) setLoadState('error')
      })
    return () => {
      active = false
    }
  }, [reloadKey])

  const planOf = (svc: Svc) => plansData.find((p) => p.service === svc) ?? null
  const movePlan = planOf('move')
  const eatPlan = planOf('eat')
  const recoverPlan = planOf('recover')

  /** Who looks after a pillar: the plan's author first, otherwise the active care-team specialist. */
  const personFor = (svc: Svc): Person | null => {
    const author = planOf(svc)?.author
    if (author?.name) return { name: author.name, type: author.type }
    const member = careTeam.find((s) => SVC_OF_TYPE(s.type) === svc)
    return member ? { name: member.name, type: member.type } : null
  }

  const dayItems = (plan: any, dayNum: number): any[] => {
    const d = plan?.days?.find((x: any) => x.dayOfWeek === dayNum)
    return Array.isArray(d?.items) ? d.items : []
  }

  const dayNum = dayKeys.indexOf(day) + 1
  const moveItems = movePlan ? dayItems(movePlan, dayNum) : []
  const currentMove = moveItems.length
    ? {
        title: movePlan.title as string,
        minutes: moveItems.reduce((s: number, it: any) => s + (Number(it.durationMin) || 0), 0),
        ex: moveItems.map(toExercise),
      }
    : null
  const moveTrainingDays = new Set<number>((movePlan?.days ?? []).map((d: any) => d.dayOfWeek))

  // Eat: the meals of the selected day
  const meals: Meal[] = dayItems(eatPlan, dayNum).map((it: any) => ({
    name: it.mealType ? t(`plan.meal_${it.mealType}`, it.mealType) : t('plan.meal_generic', 'Meal'),
    what: it.title,
    kcal: it.kcal ?? null,
    p: it.proteinG ?? null,
    c: it.carbsG ?? null,
    f: it.fatG ?? null,
    timing: it.timeOfDay || '',
  }))
  const sum = (k: 'kcal' | 'p' | 'c' | 'f') => {
    const vals = meals.map((m) => m[k]).filter((v): v is number => v !== null)
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null
  }
  const totalKcal = sum('kcal')

  // Recover: every distinct exercise of the plan
  const recoverRaw: any[] = []
  ;(recoverPlan?.days ?? []).forEach((d: any) =>
    (d.items ?? []).forEach((it: any) => {
      if (!recoverRaw.some((x) => x.title === it.title)) recoverRaw.push(it)
    }),
  )
  const recExercises: Ex[] = recoverRaw.map(toExercise)
  const recoverLimits = recExercises.map((e) => e.painLimit).filter((v): v is number => v !== null)
  const recoverPainLimit = recoverLimits.length ? Math.min(...recoverLimits) : null

  const summaries = plansData
    .filter((p) => p.summary)
    .map((p) => ({ svc: p.service as Svc, text: p.summary as string }))
  const allReviewed = plansData.length > 0 && plansData.every((p) => p.source === 'specialist' && p.author)
  const hasAiDraft = plansData.some((p) => p.source === 'ai' && !p.author)
  const badges = (['move', 'eat', 'recover'] as Svc[])
    .map((svc) => ({ svc, person: personFor(svc) }))
    .filter((b): b is { svc: Svc; person: Person } => b.person !== null)

  const toggleComplete = (id: string) => setCompletedItems((prev) => ({ ...prev, [id]: !prev[id] }))

  const totalExercises = currentMove ? currentMove.ex.length : 0
  const completedCount = currentMove ? currentMove.ex.filter((_, idx) => completedItems[`${day}-${idx}`]).length : 0

  const dayLabel = (key: string) => {
    // 2024-01-01 was a Monday
    const d = new Date(Date.UTC(2024, 0, 1 + dayKeys.indexOf(key)))
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { weekday: 'short', timeZone: 'UTC' }).format(d)
  }
  const dayLong = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { weekday: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, 0, 1 + dayKeys.indexOf(day))),
  )

  // ── Loading / error / empty ────────────────────────────────────────────────
  if (loadState === 'loading') {
    return (
      <div className="space-y-3" aria-busy="true" aria-label={t('common.loading', 'Loading')}>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
    )
  }

  if (loadState === 'error') {
    return (
      <Card className="p-4">
        <ErrorState
          title={t('plan.load_error_title', 'We could not load your plan')}
          text={t('plan.load_error_text', 'Check your connection and try again. Nothing was lost.')}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      </Card>
    )
  }

  if (plansData.length === 0) {
    const hasTeam = careTeam.length > 0
    return (
      <Card className="p-8">
        <EmptyState
          title={
            hasTeam
              ? t('plan.empty_team_title', 'Your care team will publish your plan')
              : isOrgMember
                ? t('plan.empty_org_title', 'Your organization is assigning your care team')
                : t('plan.empty_none_title', "You don't have a care team yet")
          }
          text={
            hasTeam
              ? t('plan.empty_team_text', 'Your specialists are preparing your weekly plan. It appears here as soon as they publish it.')
              : isOrgMember
                ? t('plan.empty_org_text', 'Once your specialists are assigned and publish your plan, it appears here.')
                : t('plan.empty_none_text', 'Choose a membership and you get a care team that builds your plan.')
          }
          action={
            hasTeam ? (
              <Btn to="/app/my-specialists">{t('plan.cta_team', 'View my care team')}</Btn>
            ) : isOrgMember ? undefined : (
              <Btn to="/app/bookings/checkout">{t('account.choose_plan', 'Choose a plan')}</Btn>
            )
          }
        />
      </Card>
    )
  }

  const pillarEmpty = (svc: Svc) => {
    const pillar = t(`plan.pillar_${svc}`, SVC[svc].label)
    return (
      <Card className="p-8">
        <EmptyState
          title={t('plan.pillar_empty_title', 'No {pillar} plan yet').replace('{pillar}', pillar)}
          text={
            personFor(svc)
              ? t('plan.pillar_empty_text', 'Your {pillar} specialist has not published a plan for you yet.').replace('{pillar}', pillar)
              : t('plan.pillar_no_specialist', 'Your care team has no {pillar} specialist yet.').replace('{pillar}', pillar)
          }
          action={
            <Link to="/app/my-specialists" className="font-semibold underline underline-offset-4 text-ink">
              {t('plan.cta_team', 'View my care team')}
            </Link>
          }
        />
      </Card>
    )
  }

  const recoverAuthor = personFor('recover')
  const eatAuthor = personFor('eat')

  return (
    <div className="space-y-6">
      {/* Top Protocol Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-line pb-6">
        <div>
          <p className="text-[15px] font-semibold text-ink-2 mb-1">
            {t('plan.active_protocol', 'Active Protocol')}
            {programInfo &&
              ` · ${t('plan.week_of', 'Week {cur} of {total}').replace('{cur}', String(programInfo.week)).replace('{total}', String(programInfo.total))}`}
          </p>
          <h2 className="h-display text-[20px] sm:text-[22px] text-ink leading-tight">
            {t('plan.title', 'Integrated Health & Performance Plan')}
          </h2>
          <p className="text-ink-2 text-sm max-w-2xl mt-1">
            {t('plan.subtitle_team', 'Coordinated care from your own specialists, kept in step in real time.')}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Btn to="/session" className="gap-2">
            <Play size={16} fill="currentColor" aria-hidden /> {t('plan.launch_session', "Launch Today's Session")}
          </Btn>
        </div>
      </div>

      {/* Care team banner: only what the API says */}
      {(summaries.length > 0 || badges.length > 0 || hasAiDraft) && (
        <div className="rounded-2xl border border-line bg-sand/30 p-5 sm:p-6 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-line/60 pb-4">
            <div className="flex items-center gap-2.5">
              <span className="size-8 rounded-xl bg-ink text-white grid place-items-center shrink-0">
                <Link2 size={16} aria-hidden />
              </span>
              <div>
                <h2 className="font-bold text-[16px] text-ink">{t('plan.sync_title_team', 'Your care team')}</h2>
                <p className="text-xs text-ink-2">{t('plan.sync_subtitle_team', "Your specialists review each other's plan changes")}</p>
              </div>
            </div>
            {allReviewed && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ok bg-ok-tint px-3 py-1 rounded-full w-fit">
                <ShieldCheck size={14} aria-hidden /> {t('plan.reviewed_by_team', 'Written by your specialists')}
              </span>
            )}
            {!allReviewed && hasAiDraft && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#7a5200] bg-warn-tint px-3 py-1 rounded-full w-fit">
                <Hourglass size={14} aria-hidden /> {t('plan.ai_draft', 'Draft awaiting specialist review')}
              </span>
            )}
          </div>

          {summaries.map((s) => (
            <p key={s.svc} className="text-[14px] leading-relaxed text-ink/90 font-medium max-w-4xl">
              "{s.text}"
            </p>
          ))}

          {badges.length > 0 && (
            <div className="grid sm:grid-cols-3 gap-3 pt-1">
              {badges.map((b) => (
                <CareTeamBadge key={b.svc} service={b.svc} person={b.person} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Service Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
        <Tabs
          label={t('plan.tabs_label', 'Plan category')}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'move', label: t('plan.tab_move', 'Move · Strength & Conditioning'), icon: <Dumbbell size={15} aria-hidden /> },
            { id: 'eat', label: t('plan.tab_eat', 'Eat · Nutrition & Fueling'), icon: <Utensils size={15} aria-hidden /> },
            { id: 'recover', label: t('plan.tab_recover', 'Recover · Physical Therapy'), icon: <HeartPulse size={15} aria-hidden /> },
          ]}
        />

        {tab === 'move' && currentMove && (
          <div className="text-sm font-semibold text-ink-2">
            {t('plan.completed_stat', 'Completed: {count} / {total} exercises')
              .replace('{count}', String(completedCount))
              .replace('{total}', String(totalExercises))}
          </div>
        )}
      </div>

      {/* Day Selector for Move & Eat tabs */}
      {((tab === 'move' && movePlan) || (tab === 'eat' && eatPlan)) && (
        <div role="radiogroup" aria-label={t('plan.days_label', 'Days of the week')} className="grid grid-cols-7 gap-1.5 sm:gap-2">
          {dayKeys.map((d, i) => {
            const isSelected = day === d
            const plan = tab === 'move' ? movePlan : eatPlan
            const hasItems = dayItems(plan, i + 1).length > 0
            return (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => setDay(d)}
                className={`min-h-14 p-2 rounded-xl border flex flex-col items-center justify-center transition cursor-pointer ${
                  isSelected ? 'bg-ink text-white border-ink' : 'bg-white border-line hover:border-ink/40 text-ink'
                }`}
              >
                <span className="text-[12px] font-semibold opacity-80">{dayLabel(d)}</span>
                <span className={`size-1.5 rounded-full mt-1 ${isSelected ? 'bg-white' : hasItems ? 'bg-ink' : 'bg-line'}`} />
              </button>
            )
          })}
        </div>
      )}

      {/* MOVE TAB */}
      {tab === 'move' &&
        (!movePlan ? (
          pillarEmpty('move')
        ) : currentMove ? (
          <div className="space-y-4">
            <Card className="p-5 sm:p-6 bg-white border border-line">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-ink-2 mb-1">
                    <Calendar size={13} aria-hidden /> {dayLong}
                    {currentMove.minutes > 0 && ` · ${currentMove.minutes} ${t('plan.min_short', 'min')}`}
                  </div>
                  <h2 className="h-display text-[22px] sm:text-[24px] font-bold text-ink">{currentMove.title}</h2>
                </div>

                <Btn to="/session" variant="secondary" className="gap-2 shrink-0">
                  <Play size={14} fill="currentColor" aria-hidden /> {t('plan.enter_session', 'Enter Guided Session')}
                </Btn>
              </div>
            </Card>

            <div className="space-y-3">
              {currentMove.ex.map((e, idx) => (
                <ExerciseCard
                  key={`${e.name}-${idx}`}
                  e={e}
                  index={idx}
                  completed={Boolean(completedItems[`${day}-${idx}`])}
                  onToggleComplete={() => toggleComplete(`${day}-${idx}`)}
                  svc="move"
                />
              ))}
            </div>
          </div>
        ) : (
          <Card className="p-12 text-center">
            <div className="size-12 rounded-2xl bg-sand text-ink grid place-items-center mx-auto mb-3">
              <Sparkles size={22} aria-hidden />
            </div>
            <h3 className="h-display text-[20px] font-bold text-ink">{t('plan.rest_day_title', 'Scheduled Rest & Regeneration Day')}</h3>
            <p className="text-ink-2 text-sm max-w-md mx-auto mt-2">
              {moveTrainingDays.size > 0
                ? t('plan.rest_day_desc', 'Recovery is where tissue remodeling and strength gains occur. Aim for 7,000 brisk steps, adequate hydration, and prioritize 8 hours of sleep.')
                : t('plan.no_training_days', 'This plan has no training days yet.')}
            </p>
            {recoverPlan && (
              <div className="mt-5">
                <Btn variant="secondary" onClick={() => setTab('recover')}>
                  {t('plan.view_recover', 'View my recovery plan')}
                </Btn>
              </div>
            )}
          </Card>
        ))}

      {/* EAT TAB */}
      {tab === 'eat' &&
        (!eatPlan ? (
          pillarEmpty('eat')
        ) : (
          <div className="space-y-5">
            <Card className="p-5 sm:p-6 bg-white border-line">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                <div>
                  <span className="text-xs font-bold text-ink-2">
                    {t('plan.day_blueprint', "{day}'s nutrition plan").replace('{day}', dayLong)}
                  </span>
                  {totalKcal !== null && (
                    <div className="flex items-baseline gap-2 mt-1">
                      <span className="num font-bold text-[32px] text-ink leading-none">{totalKcal.toLocaleString('en-US')}</span>
                      <span className="text-ink-2 text-sm font-semibold">{t('plan.kcal_total', 'kcal in total')}</span>
                    </div>
                  )}
                  <h2 className="h-display text-[20px] font-bold text-ink mt-1">{eatPlan.title}</h2>
                  {eatAuthor && (
                    <p className="text-xs text-ink-2 mt-1">
                      {t('plan.prescribed_by', 'Prescribed by {name}').replace('{name}', eatAuthor.name)}
                    </p>
                  )}
                </div>

                {meals.length > 0 && (
                  <div className="grid grid-cols-3 gap-4 flex-1 max-w-lg">
                    {([
                      [t('plan.protein', 'Protein'), sum('p')],
                      [t('plan.carbs', 'Carbs'), sum('c')],
                      [t('plan.fats', 'Fats'), sum('f')],
                    ] as [string, number | null][])
                      .filter(([, v]) => v !== null)
                      .map(([label, v]) => (
                        <div key={label} className="text-center">
                          <span className="text-[12px] font-semibold text-ink-2 block">{label}</span>
                          <span className="num font-bold text-[18px] text-ink">{v}g</span>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </Card>

            {meals.length > 0 ? (
              <div className="grid md:grid-cols-2 gap-4">
                {meals.map((m, idx) => (
                  <MealCard key={`${m.name}-${idx}`} m={m} />
                ))}
              </div>
            ) : (
              <Card className="p-8">
                <EmptyState
                  title={t('plan.no_meals_title', 'No meals planned for this day')}
                  text={t('plan.no_meals_text', 'Pick another day to see your meals.')}
                />
              </Card>
            )}
          </div>
        ))}

      {/* RECOVER TAB */}
      {tab === 'recover' &&
        (!recoverPlan ? (
          pillarEmpty('recover')
        ) : (
          <div className="space-y-5">
            {recoverPainLimit !== null && (
              <SafetyCallout title={t('plan.pain_limit_title', 'Pain limit from your care team')}>
                {recoverAuthor
                  ? t('plan.pain_limit_by', '{name} set a pain limit of {limit}/10. If your pain goes above it, pause these exercises and log it in your progress tracker.')
                      .replace('{name}', recoverAuthor.name)
                      .replace('{limit}', String(recoverPainLimit))
                  : t('plan.pain_limit_team', 'Your care team set a pain limit of {limit}/10. If your pain goes above it, pause these exercises and log it in your progress tracker.').replace(
                      '{limit}',
                      String(recoverPainLimit),
                    )}
              </SafetyCallout>
            )}

            <Card className="p-5 sm:p-6 bg-white border-line">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-ok mb-1">
                    <ShieldCheck size={14} aria-hidden /> {t('plan.pt_routine', 'Daily Physical Therapy Routine')}
                  </div>
                  <h2 className="h-display text-[22px] sm:text-[24px] font-bold text-ink">{recoverPlan.title}</h2>
                  {recoverAuthor && (
                    <p className="text-sm text-ink-2 mt-0.5">
                      {t('plan.prescribed_by', 'Prescribed by {name}').replace('{name}', recoverAuthor.name)}
                    </p>
                  )}
                </div>

                <Btn to="/session" className="gap-2 shrink-0">
                  <Play size={14} fill="currentColor" aria-hidden /> {t('plan.start_routine', 'Start Guided Routine')}
                </Btn>
              </div>
            </Card>

            <div className="space-y-3">
              {recExercises.map((e, idx) => (
                <ExerciseCard
                  key={`${e.name}-${idx}`}
                  e={e}
                  index={idx}
                  completed={Boolean(completedItems[`rec-${idx}`])}
                  onToggleComplete={() => toggleComplete(`rec-${idx}`)}
                  svc="recover"
                />
              ))}
            </div>
          </div>
        ))}
    </div>
  )
}
