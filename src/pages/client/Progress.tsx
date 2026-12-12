import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Plus,
  TrendingDown,
  Dumbbell,
  HeartPulse,
  Scale,
  Calendar,
  CheckCircle2,
  AlertTriangle,
  Info,
  Clock,
  ArrowUpRight,
  Sparkles,
} from 'lucide-react'
import {
  Btn,
  Card,
  Dialog,
  EmptyState,
  Field,
  inputCls,
  PageHead,
  PainChip,
  Segment,
  Skeleton,
} from '../../ui'

import { LineChart } from '@/components/charts/LineChart'
import { BarChart } from '@/components/charts/BarChart'
import { ErrorState } from '../../components/ui/ErrorState'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

export { LineChart, BarChart }

const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

export default function Progress() {
  const { t } = useLanguage()
  const [range, setRange] = useState('8 weeks')
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'ready'>('loading')
  const [open, setOpen] = useState(false)
  const [weight, setWeight] = useState<{ label: string; value: number }[]>([])
  const [pain, setPain] = useState<{ label: string; value: number }[]>([])
  const [workouts, setWorkouts] = useState<{ label: string; value: number }[]>([])
  const [safeLimit, setSafeLimit] = useState<number | null>(null)
  const [weeklyTarget, setWeeklyTarget] = useState<number | null>(null)
  const [ptName, setPtName] = useState('')
  const [hasTeam, setHasTeam] = useState(false)
  const [toast, setToast] = useState('')
  const [form, setForm] = useState({ w: '', done: 'Yes', pain: '', note: '' })
  const [err, setErr] = useState<Record<string, string>>({})

  const rangeParam = range === '4 weeks' ? '4w' : range === '8 weeks' ? '8w' : 'all'

  const loadProgress = async () => {
    try {
      const res = await api.getProgress(rangeParam)
      setSafeLimit(typeof res?.safeLimit === 'number' ? res.safeLimit : null)
      setWeight((res?.weight ?? []).map((x) => ({ label: fmtDate(x.date), value: x.value })))
      setPain((res?.pain ?? []).map((x) => ({ label: fmtDate(x.date), value: x.value })))
      setWorkouts((res?.workoutsPerWeek ?? []).map((x) => ({ label: fmtDate(x.weekStart), value: x.count })))
      setLoadState('ready')
    } catch (e) {
      console.error('Failed to load progress from API:', e)
      setLoadState('error')
    }
  }

  useEffect(() => {
    setLoadState('loading')
    loadProgress()
  }, [rangeParam])

  // Who looks after the client, and how many sessions a week they aim for (both optional)
  useEffect(() => {
    api.getMySpecialists()
      .then((r) => {
        const team = r?.specialists ?? []
        setHasTeam(team.length > 0)
        setPtName(team.find((s: any) => s.type === 'physical_therapist')?.name || '')
      })
      .catch(() => {})
    api.getProfile()
      .then((r) => {
        const d = r?.profile?.daysPerWeek ?? r?.profile?.days_per_week
        setWeeklyTarget(typeof d === 'number' && d > 0 ? d : null)
      })
      .catch(() => {})
  }, [])

  const L_w = weight.map((x) => x.label)
  const wt = weight.map((x) => x.value)
  const L_p = pain.map((x) => x.label)
  const pn = pain.map((x) => x.value)
  const L_k = workouts.map((x) => x.label)
  const wk = workouts.map((x) => x.value)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    const v: Record<string, string> = {}
    const w = Number(form.w)
    if (!form.w || isNaN(w) || w < 30 || w > 250) v.w = t('progress.err_weight', 'Enter your weight in kg, between 30 and 250.')
    if (form.pain === '' || Number(form.pain) < 0 || Number(form.pain) > 10) v.pain = t('progress.err_pain', 'Choose a pain level from 0 to 10.')
    setErr(v)
    if (Object.keys(v).length) return

    try {
      await api.logProgress({
        weightKg: w,
        workoutDone: form.done === 'Yes',
        painLevel: Number(form.pain),
        note: form.note || undefined,
      })
      await loadProgress()
      setOpen(false)
      setToast(
        safeLimit !== null && Number(form.pain) > safeLimit
          ? t('progress.toast_over', 'Entry recorded. Your pain is above your {limit}/10 limit. {who} can see this entry.')
              .replace('{limit}', String(safeLimit))
              .replace('{who}', ptName || t('progress.your_care_team', 'Your care team'))
          : t('progress.toast_ok', 'Entry recorded. Your progress is updated.'),
      )
      setForm({ w: '', done: 'Yes', pain: '', note: '' })
    } catch (error: any) {
      console.error('Failed to save progress entry:', error)
      alert(error.message || t('progress.save_failed', 'Failed to save progress entry.'))
    }
  }

  const delta = wt.length >= 2 ? (wt[wt.length - 1] - wt[0]).toFixed(1) : '0.0'
  const minW = wt.length > 0 ? Math.floor(Math.min(...wt)) - 1 : 70
  const maxW = wt.length > 0 ? Math.ceil(Math.max(...wt)) + 1 : 78
  const stepW = Math.max(1, Math.round((maxW - minW) / 4))
  const ticksW = [minW, minW + stepW, minW + stepW * 2, minW + stepW * 3, maxW]
  const currentPain: number | null = pn.length ? pn[pn.length - 1] : null
  const targetWorkoutsMet = weeklyTarget ? wk.filter((x) => x >= weeklyTarget).length : 0
  const trend = Number(delta) < 0 ? t('progress.trend_down', 'Trend Down') : Number(delta) > 0 ? t('progress.trend_up', 'Trend Up') : t('progress.trend_flat', 'Steady')
  const noData = wt.length === 0 && pn.length === 0 && wk.length === 0
  const firstLabel = L_w[0] ?? L_p[0] ?? L_k[0]
  const lastLabel = (L_w[L_w.length - 1] ?? L_p[L_p.length - 1] ?? L_k[L_k.length - 1])

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-line pb-6">
        <div>
          <p className="text-[15px] font-semibold text-ink-2 mb-1">{t('progress.eyebrow', 'Daily log')}</p>
          <h2 className="h-display text-[20px] sm:text-[22px] text-ink leading-tight">
            {t('progress.title', 'Progress & Recovery Trends')}
          </h2>
          <p className="text-sm text-ink-2 max-w-2xl mt-1">
            {t('progress.subtitle_generic', 'Tracking your body weight, training consistency and pain over time.')}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <Btn onClick={() => setOpen(true)} className="gap-2">
            <Plus size={16} aria-hidden /> {t('progress.log_vitals', 'Log Daily Vitals')}
          </Btn>
        </div>
      </div>

      {toast && (
        <div role="status" className="rounded-xl bg-ok-tint border border-ok/30 p-4 text-xs font-bold text-[#1d6b3d] flex items-center gap-2.5">
          <CheckCircle2 size={16} className="shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Metric Highlight Ribbon */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Weight Stat */}
        <Card className="p-5 bg-white border border-line">
          <div className="flex items-center justify-between text-xs font-semibold text-ink-2">
            <span className="flex items-center gap-1.5"><Scale size={14} /> {t('progress.current_weight', 'Current Weight')}</span>
            {wt.length >= 2 && <span className="text-ok font-bold">{trend}</span>}
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="num text-[32px] font-bold text-ink leading-none">{wt.length ? wt[wt.length - 1] : '—'}</span>
            <span className="text-sm text-ink-2 font-medium">kg</span>
          </div>
          {wt.length >= 2 && (
            <p className="text-xs text-ink-2 mt-1">
              <strong className="text-ink num font-semibold">{Number(delta) > 0 ? `+${delta}` : delta} kg</strong> {t('progress.net_change', 'net change over')} {range}
            </p>
          )}
        </Card>

        {/* Knee Pain Stat */}
        <Card className="p-5 bg-white border border-line">
          <div className="flex items-center justify-between text-xs font-semibold text-ink-2">
            <span className="flex items-center gap-1.5"><HeartPulse size={14} /> {t('progress.joint_symptoms', 'Joint Symptom Score')}</span>
            {currentPain !== null && safeLimit !== null && (
              <span className={`font-bold ${currentPain <= safeLimit ? 'text-ok' : 'text-bad'}`}>
                {currentPain <= safeLimit ? t('progress.within_limit', 'Within limit') : t('progress.above_limit', 'Above limit')}
              </span>
            )}
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="num text-[32px] font-bold text-ink leading-none">{currentPain ?? '—'}</span>
            {currentPain !== null && <span className="text-sm text-ink-2 font-medium">/ 10</span>}
          </div>
          {safeLimit !== null && (
            <p className="text-xs text-ink-2 mt-1">
              {t('progress.safe_ceiling', 'Safe ceiling: ')}<strong className="text-ink num font-semibold">{safeLimit}/10</strong>
              {ptName && ` ${t('progress.set_by', '(set by {name})').replace('{name}', ptName)}`}
            </p>
          )}
        </Card>

        {/* Adherence Stat */}
        <Card className="p-5 bg-white border border-line">
          <div className="flex items-center justify-between text-xs font-semibold text-ink-2">
            <span className="flex items-center gap-1.5"><Dumbbell size={14} /> {t('progress.consistency', 'Target Consistency')}</span>
            {weeklyTarget !== null && wk.length > 0 && (
              <span className="text-ink font-bold num">{Math.round((targetWorkoutsMet / wk.length) * 100)}%</span>
            )}
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            {weeklyTarget !== null ? (
              <>
                <span className="num text-[32px] font-bold text-ink leading-none">{targetWorkoutsMet}</span>
                <span className="text-sm text-ink-2 font-medium">{t('onboarding.of', 'of')} {wk.length} {t('progress.on_target', 'weeks on target')}</span>
              </>
            ) : (
              <span className="num text-[32px] font-bold text-ink leading-none">{wk.length ? wk[wk.length - 1] : '—'}</span>
            )}
          </div>
          <p className="text-xs text-ink-2 mt-1">
            {weeklyTarget !== null
              ? t('progress.target_sessions_n', 'Target: {n} sessions weekly').replace('{n}', String(weeklyTarget))
              : t('progress.sessions_latest', 'Sessions in your latest week')}
          </p>
        </Card>
      </div>

      {/* Range Filter */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Segment
          label="Time Range"
          options={['4 weeks', '8 weeks', 'All']}
          value={range}
          onChange={setRange}
        />
        <span className="text-xs font-semibold text-ink-2 bg-paper px-3 py-1.5 rounded-lg border border-line">
          {t('progress.reporting_window', 'Reporting Window: ')}<strong className="text-ink">{firstLabel ? `${firstLabel} — ${lastLabel}` : '—'}</strong>
        </span>
      </div>

      {loadState === 'loading' ? (
        <div className="grid gap-4" aria-busy="true" aria-label={t('common.loading', 'Loading')}>
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-64" />)}
        </div>
      ) : loadState === 'error' ? (
        <Card className="p-4">
          <ErrorState
            title={t('progress.load_error_title', 'We could not load your progress')}
            text={t('progress.load_error_text', 'Check your connection and try again. Nothing was lost.')}
            onRetry={() => { setLoadState('loading'); loadProgress() }}
          />
        </Card>
      ) : noData ? (
        <Card className="p-8">
          <EmptyState
            title={t('progress.empty_title', 'No entries recorded yet')}
            text={t('progress.empty_text', 'Log your weight and pain to see your trend lines here.')}
            action={<Btn onClick={() => setOpen(true)}>{t('progress.empty_cta', "Log today's entry")}</Btn>}
          />
        </Card>
      ) : (
        <div className="grid gap-6">
          {/* Main Weight Chart */}
          <Card className="p-6 bg-white border border-line space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-line">
              <div>
                <div className="flex items-center gap-2">
                  <TrendingDown size={18} className="text-ink-2" aria-hidden />
                  <h2 className="font-bold text-[18px] text-ink">{t('progress.body_mass', 'Body Mass Trajectory')}</h2>
                </div>
                <p className="text-xs text-ink-2">{t('progress.body_mass_sub', 'Calculated from calibrated morning weigh-ins')}</p>
              </div>
              <div className="text-right">
                <span className="num font-bold text-[22px] text-ink">
                  {Number(delta) > 0 ? `+${delta}` : delta} kg
                </span>
                {L_w[0] && <span className="text-xs text-ink-2 block">{t('progress.since', 'since')} {L_w[0]}</span>}
              </div>
            </div>

            {wt.length > 0 ? (
            <LineChart
              labels={L_w}
              data={wt}
              min={minW}
              max={maxW}
              ticks={ticksW}
              unit="kg"
              color="#14161A"
              desc={t('progress.weight_desc', 'Weight trend from {from} to {to} kg.').replace('{from}', String(wt[0])).replace('{to}', String(wt[wt.length - 1]))}
            />
            ) : (
              <p className="text-sm text-ink-2">{t('progress.no_weight', 'No weight entries in this range.')}</p>
            )}
          </Card>

          {/* 2-Column Grid: Workouts vs Pain */}
          <div className="grid lg:grid-cols-2 gap-6">
            {/* Workouts Bar Chart */}
            <Card className="p-6 bg-white border border-line space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-line">
                <div>
                  <div className="flex items-center gap-2">
                    <Dumbbell size={18} className="text-ink-2" aria-hidden />
                    <h2 className="font-bold text-[17px] text-ink">{t('progress.volume_title', 'Training Volume (Sessions / Wk)')}</h2>
                  </div>
                  {weeklyTarget !== null && (
                    <p className="text-xs text-ink-2">{t('progress.volume_sub_n', 'Target: {n} sessions weekly').replace('{n}', String(weeklyTarget))}</p>
                  )}
                </div>
                {weeklyTarget !== null && wk.length > 0 && (
                  <span className="text-xs font-bold text-ok bg-ok-tint px-2.5 py-1 rounded-full">
                    {t('progress.target_met', 'Target Met: ')}{targetWorkoutsMet} / {wk.length}
                  </span>
                )}
              </div>

              {wk.length > 0 ? (
                <BarChart labels={L_k} data={wk} target={weeklyTarget ?? 0} />
              ) : (
                <p className="text-sm text-ink-2">{t('progress.no_workouts', 'No workouts logged in this range.')}</p>
              )}
            </Card>

            {/* Knee Pain Symptom Line Chart */}
            <Card className="p-6 bg-white border border-line space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-line">
                <div>
                  <div className="flex items-center gap-2">
                    <HeartPulse size={18} className="text-ink-2" aria-hidden />
                    <h2 className="font-bold text-[17px] text-ink">{t('progress.pain_trajectory', 'Pain Trajectory')}</h2>
                  </div>
                  {safeLimit !== null && (
                    <p className="text-xs text-ink-2">{t('progress.hard_threshold', 'Hard safety threshold set at ')}{safeLimit}/10</p>
                  )}
                </div>
                {currentPain !== null && <PainChip n={currentPain} />}
              </div>

              {pn.length > 0 ? (
              <LineChart
                labels={L_p}
                data={pn}
                min={0}
                max={10}
                ticks={[0, 2, 4, 6, 8, 10]}
                unit="/10"
                color="#14161A"
                safeBelow={safeLimit ?? undefined}
                desc={t('progress.pain_desc', 'Pain tracked from {from} to {to} out of 10.').replace('{from}', String(pn[0])).replace('{to}', String(currentPain))}
              />
              ) : (
                <p className="text-sm text-ink-2">{t('progress.no_pain', 'No pain entries in this range.')}</p>
              )}
            </Card>
          </div>
        </div>
      )}

      {/* Log Today Modal */}
      <Dialog open={open} onClose={() => setOpen(false)} title={t('progress.log_modal_title', "Log Today's Health Vitals")} side>
        <form onSubmit={save} noValidate className="space-y-5">
          <Field label={t('progress.weight_label', 'Body Weight (kg)')} error={err.w} helper={t('progress.weight_helper', 'Weigh yourself after waking and prior to breakfast')}>
            {(p) => (
              <input
                {...p}
                inputMode="decimal"
                placeholder="72.6"
                className={`${inputCls} num text-base`}
                value={form.w}
                onChange={(e) => setForm({ ...form, w: e.target.value })}
              />
            )}
          </Field>

          <div>
            <label className="text-xs font-bold text-ink-2 block mb-2">
              {t('progress.workout_completed_q', 'Did you complete your scheduled workout?')}
            </label>
            <Segment
              label={t('progress.workout_done_label', 'Workout done')}
              options={[
                { val: 'Yes', label: t('common.yes', 'Yes') },
                { val: 'No', label: t('common.no', 'No') },
                { val: 'Rest day', label: t('common.rest_day', 'Rest day') },
              ]}
              value={form.done}
              onChange={(v) => setForm({ ...form, done: v })}
            />
          </div>

          <div>
            <label className="text-xs font-bold text-ink-2 block mb-2" id="pain-lbl">
              {t('progress.pain_level_generic', 'Pain or discomfort (0 to 10 scale)')}
            </label>
            <div role="radiogroup" aria-labelledby="pain-lbl" className="grid grid-cols-6 gap-2">
              {Array.from({ length: 11 }, (_, i) => {
                const isSelected = form.pain === String(i)
                const isSevere = safeLimit !== null && i > safeLimit
                return (
                  <button
                    type="button"
                    key={i}
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => setForm({ ...form, pain: String(i) })}
                    className={`min-h-12 rounded-xl border font-bold text-sm cursor-pointer num transition ${
                      isSelected
                        ? 'bg-ink text-white border-ink'
                        : isSevere
                        ? 'bg-warn-tint/40 border-warn-tint hover:border-ink/40 text-ink'
                        : 'bg-white border-line hover:border-ink text-ink'
                    }`}
                  >
                    {i}
                  </button>
                )
              })}
            </div>

            {err.pain && <p role="alert" className="text-bad font-semibold text-xs mt-2">{err.pain}</p>}

            {safeLimit !== null && form.pain !== '' && Number(form.pain) > safeLimit && (
              <div className="mt-3 rounded-xl bg-warn-tint border border-warn/30 p-3 text-xs text-[#7a5200] leading-relaxed">
                <strong className="block font-bold">
                  {t('progress.pain_alert_title', 'Pain Above Safe Threshold ({pain}/10):').replace('{pain}', form.pain)}
                </strong>
                {hasTeam
                  ? t('progress.pain_alert_team', 'Pause the exercises that load the sore area today. {who} can see this entry.').replace('{who}', ptName || t('progress.your_care_team', 'Your care team'))
                  : t('progress.pain_alert_solo', 'Pause the exercises that load the sore area today.')}
              </div>
            )}
          </div>

          <Field
            label={t('progress.notes_label', 'Clinical Observation or Notes (Optional)')}
            helper={t('progress.notes_helper', 'Any swelling, sleep quality notes, or muscle tightness')}
          >
            {(p) => (
              <textarea
                {...p}
                rows={3}
                placeholder={t('progress.notes_placeholder_generic', 'e.g. Mild tightness after climbing stairs...')}
                className={`${inputCls} h-auto py-3 text-sm leading-relaxed`}
                value={form.note}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
              />
            )}
          </Field>

          <div className="flex gap-3 justify-end pt-3 border-t border-line">
            <Btn type="button" variant="secondary" onClick={() => setOpen(false)}>
              {t('common.cancel', 'Cancel')}
            </Btn>
            <Btn type="submit">{t('progress.submit_log', 'Submit Daily Log')}</Btn>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
