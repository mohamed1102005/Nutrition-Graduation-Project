import { useEffect, useMemo, useRef, useState } from 'react'
import {
  RefreshCw,
  Send,
  Sparkles,
  CircleCheck,
  ShieldCheck,
  Dumbbell,
  Utensils,
  HeartPulse,
  BrainCircuit,
  Check,
} from 'lucide-react'
import { Btn, Card, Chip, Field, inputCls, SafetyCallout, Segment, Skeleton, SVC } from '../../ui'
import { api } from '../../api'
import type { AiDraftItem, AiDraftMeal, AiPlanDraft } from '../../api/client'
import { useLanguage } from '../../context/LanguageContext'

type Svc = 'move' | 'eat' | 'recover'

const equipmentOpts = ['Full Gym', 'Dumbbells', 'Resistance Bands', 'Bodyweight Only']

const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, b) => a + (b || 0), 0)

export default function AiPlan() {
  const { t, lang, isRtl } = useLanguage()
  const isAr = lang === 'ar'

  const goalItems = [
    { id: 'Lose fat', label: t('ai.goal_lose_fat', 'Lose Body Fat'), desc: t('ai.goal_lose_fat_desc', 'Caloric deficit with high protein retention') },
    { id: 'Build muscle', label: t('ai.goal_build_muscle', 'Build Muscle'), desc: t('ai.goal_build_muscle_desc', 'Hypertrophy loading with caloric surplus') },
    { id: 'Get stronger', label: t('ai.goal_strength', 'Athletic Strength'), desc: t('ai.goal_strength_desc', 'Progressive neuromuscular force output') },
    { id: 'Move without pain', label: t('ai.goal_rehab', 'Pain-Free Rehab'), desc: t('ai.goal_rehab_desc', 'Tissue resilience & joint restoration') },
  ]

  const equipmentMap: Record<string, string> = {
    'Full Gym': t('ai.eq_full_gym', 'Full Gym'),
    Dumbbells: t('ai.eq_dumbbells', 'Dumbbells'),
    'Resistance Bands': t('ai.eq_bands', 'Resistance Bands'),
    'Bodyweight Only': t('ai.eq_bodyweight', 'Bodyweight Only'),
  }

  const dietOptions = [
    { val: 'No restriction', label: t('ai.diet_no_res', 'No restriction') },
    { val: 'High protein', label: t('ai.diet_high_prot', 'High protein') },
    { val: 'Vegetarian', label: t('ai.diet_veg', 'Vegetarian') },
    { val: 'Low carb', label: t('ai.diet_low_carb', 'Low carb') },
  ]

  const [goal, setGoal] = useState('Lose fat')
  const [days, setDays] = useState('4')
  const [injury, setInjury] = useState('')
  const [equip, setEquip] = useState<string[]>(['Full Gym'])
  const [diet, setDiet] = useState('No restriction')
  const [phase, setPhase] = useState<'idle' | 'loading' | 'done'>('idle')
  const [loadingStep, setLoadingStep] = useState(0)
  const [draft, setDraft] = useState<AiPlanDraft | null>(null)
  const [source, setSource] = useState<'ai' | 'fallback'>('fallback')
  const [selDay, setSelDay] = useState('1')
  const [requestId, setRequestId] = useState<number | null>(null)
  const [sent, setSent] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendErr, setSendErr] = useState('')
  const [err, setErr] = useState('')
  const [genErr, setGenErr] = useState('')
  const stepTimer = useRef<number>(0)

  useEffect(() => () => clearInterval(stepTimer.current), [])

  // Monday first, like the server's dayOfWeek (1 = Monday). 1 Jan 2024 was a Monday.
  const dayOptions = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => ({
        val: String(i + 1),
        label: new Date(2024, 0, 1 + i).toLocaleDateString(isAr ? 'ar-EG' : 'en-US', { weekday: 'short' }),
      })),
    [isAr],
  )

  const generate = async () => {
    if (!equip.length) return setErr(t('ai.equip_required', 'Please select at least one available equipment option.'))
    setErr('')
    setGenErr('')
    setSent(false)
    setSendErr('')
    setPhase('loading')
    setLoadingStep(0)

    clearInterval(stepTimer.current)
    stepTimer.current = window.setInterval(() => {
      setLoadingStep((s) => (s < 2 ? s + 1 : s))
    }, 450)

    try {
      const res = await api.generateAiPlan({
        goal,
        daysPerWeek: Number(days),
        equipment: equip,
        // The server reads the injuries on file and any body areas named in these notes.
        injuryNotes: injury.trim() || undefined,
        diet,
      })
      setRequestId(res.requestId)
      setSource(res.source)
      setDraft(res.draft)
      setSelDay('1')
      setPhase('done')
    } catch (e: any) {
      // Never show a made-up plan: the specialist would receive something different.
      setGenErr(e?.message || t('ai.generate_failed', 'Could not build your draft. Please try again.'))
      setPhase(draft ? 'done' : 'idle')
    } finally {
      clearInterval(stepTimer.current)
    }
  }

  const sendToSpecialist = async () => {
    if (!requestId) return
    setSending(true)
    setSendErr('')
    try {
      await api.sendAiPlan(requestId)
      setSent(true)
    } catch (e: any) {
      // Show the real reason (for example: book a specialist first). Never pretend it was sent.
      setSendErr(e?.message || t('ai.send_failed', 'Could not send your plan. Please try again.'))
    } finally {
      setSending(false)
    }
  }

  const toggle = (e: string) => setEquip(equip.includes(e) ? equip.filter((x) => x !== e) : [...equip, e])

  // Numbers shown in the three summary tiles come from the draft itself.
  const stats = useMemo(() => {
    if (!draft) return null
    const trainingDays = new Set(draft.move.map((m) => m.dayOfWeek)).size
    const mealDays = new Set(draft.eat.map((m) => m.dayOfWeek)).size || 1
    const limits = [...draft.move, ...draft.recover].map((m) => m.painLimit).filter((n): n is number => typeof n === 'number')
    return {
      trainingDays,
      kcal: Math.round(sum(draft.eat.map((m) => m.kcal)) / mealDays),
      protein: Math.round(sum(draft.eat.map((m) => m.proteinG)) / mealDays),
      ceiling: limits.length ? Math.min(...limits) : null,
    }
  }, [draft])

  const mealLabel = (type: string) => t(`ai.meal_${type}`, type)
  const areaLabel = (a: string) => t(`ai.area_${a}`, a.replace('_', ' '))
  const adjustedCount = draft ? (draft.adjustments?.removedMoves.length ?? 0) + (draft.adjustments?.replacedMeals.length ?? 0) : 0
  const dayNum = Number(selDay)

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-line pb-6">
        <div>
          <p className="inline-flex items-center gap-1.5 text-[15px] font-semibold text-ink-2 mb-1">
            <Sparkles size={15} aria-hidden /> {t('ai.badge', 'AI-assisted drafting')}
          </p>
          <h2 className="h-display text-[20px] sm:text-[22px] text-ink leading-tight">
            {t('ai.title', 'AI Protocol Co-Pilot')}
          </h2>
          <p className="text-sm text-ink-2 max-w-2xl mt-1">
            {t('ai.subtitle', 'Generate an evidence-based, synchronized training, nutrition, and joint-protection protocol in seconds. Automatically routed to your care team for clinical sign-off.')}
          </p>
        </div>
      </div>

      <div className="grid lg:grid-cols-[380px_1fr] gap-6 items-start">
        {/* Controls Panel (Left) */}
        <Card className="p-6 bg-white border border-line space-y-5">
          <div className="flex items-center gap-2 pb-3 border-b border-line">
            <BrainCircuit size={18} className="text-ink-2" aria-hidden />
            <h2 className="font-bold text-[17px] text-ink">{t('ai.parameters', 'Protocol Parameters')}</h2>
          </div>

          {/* Goal Selector */}
          <div>
            <label className="text-[14px] font-semibold text-ink-2 block mb-2">
              {t('ai.primary_goal', 'Primary Objective')}
            </label>
            <div className="grid grid-cols-1 gap-2">
              {goalItems.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setGoal(g.id)}
                  className={`p-3 rounded-xl border transition cursor-pointer ${isRtl ? 'text-right' : 'text-left'} ${
                    goal === g.id
                      ? 'bg-ink text-white border-ink'
                      : 'bg-white border-line hover:border-ink/30 text-ink'
                  }`}
                >
                  <p className="font-bold text-sm">{g.label}</p>
                  <p className={`text-xs mt-0.5 ${goal === g.id ? 'text-white/80' : 'text-ink-2'}`}>
                    {g.desc}
                  </p>
                </button>
              ))}
            </div>
          </div>

          {/* Days Per Week */}
          <div>
            <label className="text-[14px] font-semibold text-ink-2 block mb-2">
              {t('ai.sessions_per_week', 'Weekly Training Sessions')}
            </label>
            <Segment
              label={t('ai.sessions_per_week', 'Weekly Training Sessions')}
              options={['3', '4', '5', '6']}
              value={days}
              onChange={setDays}
            />
          </div>

          {/* Injury / Constraints */}
          <Field
            label={t('ai.injuries_label', 'Clinical Limitations & Injury Notes')}
            helper={t('ai.injuries_helper', 'Passed directly to your physical therapist for verification')}
          >
            {(p) => (
              <input
                {...p}
                className={inputCls}
                maxLength={300}
                placeholder={t('ai.injuries_ph', 'e.g. Knee rehab, squats limited to 60 degrees')}
                value={injury}
                onChange={(e) => setInjury(e.target.value)}
              />
            )}
          </Field>

          {/* Equipment Chips */}
          <div>
            <label className="text-[14px] font-semibold text-ink-2 block mb-2" id="eq-lbl">
              {t('ai.equipment', 'Equipment Access')}
            </label>
            <div role="group" aria-labelledby="eq-lbl" className="flex flex-wrap gap-2">
              {equipmentOpts.map((e) => (
                <Chip key={e} selected={equip.includes(e)} onClick={() => toggle(e)}>
                  {equipmentMap[e] ?? e}
                </Chip>
              ))}
            </div>
            {err && <p role="alert" className="text-bad font-semibold text-xs mt-2">{err}</p>}
          </div>

          {/* Diet Preferences */}
          <div>
            <label className="text-[14px] font-semibold text-ink-2 block mb-2">
              {t('ai.diet_pref', 'Dietary Preference')}
            </label>
            <Segment
              label={t('ai.diet_pref', 'Dietary Preference')}
              options={dietOptions}
              value={diet}
              onChange={setDiet}
            />
          </div>

          {/* Action Button */}
          <Btn
            className="w-full gap-2 !h-12 text-sm font-bold"
            onClick={generate}
            disabled={phase === 'loading'}
          >
            <Sparkles size={16} aria-hidden />
            {phase === 'done' ? t('ai.btn_regenerate', 'Re-Synthesize Protocol') : t('ai.btn_generate', 'Generate Weekly Blueprint')}
          </Btn>
        </Card>

        {/* Live Preview Canvas (Right) */}
        <div className="space-y-4">
          {/* Disclaimer Ribbon */}
          <div className="rounded-2xl border border-line bg-sand/30 p-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="size-9 rounded-xl bg-ink text-white grid place-items-center shrink-0">
                <ShieldCheck size={18} aria-hidden />
              </span>
              <div>
                <p className="font-bold text-sm text-ink">{t('ai_plan.safeguard_title', 'Human-in-the-Loop Clinical Safeguard')}</p>
                <p className="text-xs text-ink-2">{t('ai_plan.safeguard_sub', 'AI generates the draft; your dedicated specialists review and approve it before execution.')}</p>
              </div>
            </div>
            {phase === 'done' && (
              <span className="text-xs font-bold text-ok bg-ok-tint px-3 py-1 rounded-full shrink-0">
                {source === 'ai' ? t('ai.source_ai', 'AI-generated') : t('ai.source_rules', 'Rule-based draft')}
              </span>
            )}
          </div>

          {genErr && (
            <div role="alert" className="rounded-xl bg-bad-tint border border-bad/30 p-4 text-xs font-bold text-[#a02a2a]">
              {genErr}
            </div>
          )}

          {/* State: Idle */}
          {phase === 'idle' && (
            <Card className="p-12 text-center bg-white border border-line">
              <div className="size-16 rounded-2xl bg-sand/60 text-ink grid place-items-center mx-auto mb-4">
                <BrainCircuit size={28} aria-hidden />
              </div>
              <h3 className="h-display text-[22px] font-bold text-ink">
                {t('ai.ready_idle_title', 'Ready to Synthesize Your Plan')}
              </h3>
              <p className="text-ink-2 text-sm max-w-md mx-auto mt-2 leading-relaxed">
                {t('ai.ready_idle_sub', 'Configure your training parameters on the left and click Generate. Our clinical AI model will balance volume, joint shear limits, and recovery nutrition into a weekly blueprint.')}
              </p>
            </Card>
          )}

          {/* State: Loading */}
          {phase === 'loading' && (
            <Card className="p-8 bg-white border border-line space-y-6">
              <div className="flex items-center gap-3">
                <div className="size-6 rounded-full border-2 border-line border-t-ink animate-spin shrink-0" />
                <h3 className="font-bold text-base text-ink">
                  {t('ai.engine_working', 'Building your draft')}
                </h3>
              </div>

              <div className="space-y-3">
                {[
                  t('ai.step_1', 'Synthesizing physiological baseline & training volume...'),
                  t('ai.step_2', 'Applying your injury limits and pain ceilings...'),
                  t('ai.step_3', 'Balancing macro-nutrient targets with scheduled metabolic demand...'),
                ].map((txt, idx) => (
                  <div key={idx} className="flex items-center gap-3 text-xs">
                    <span className={`size-5 rounded-full grid place-items-center shrink-0 text-white ${
                      loadingStep >= idx ? 'bg-ink' : 'bg-line text-ink-2'
                    }`}>
                      {loadingStep >= idx ? <Check size={11} strokeWidth={3} /> : idx + 1}
                    </span>
                    <span className={loadingStep >= idx ? 'font-semibold text-ink' : 'text-ink-2'}>
                      {txt}
                    </span>
                  </div>
                ))}
              </div>

              <div className="grid md:grid-cols-3 gap-3 pt-4 border-t border-line">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="p-4 rounded-xl border border-line/60 bg-paper/40 space-y-2">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-8 w-full" />
                    <Skeleton className="h-4 w-1/2" />
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* State: Done */}
          {phase === 'done' && draft && stats && (
            <div className="space-y-5">
              {draft.needsReview && (
                <SafetyCallout title={t('ai.review_flag_title', 'Your specialist will look at this first')}>
                  {t('ai.review_flag_body', 'You reported high pain, or your food limits left few safe options. Heavy work is paused and a specialist checks this draft before anything starts.')}
                </SafetyCallout>
              )}

              {draft.injuryAreas.length > 0 && (
                <SafetyCallout title={t('ai.injury_applied_title', 'Injury protection applied')}>
                  {t('ai.injury_applied_body', 'Movements that load these areas were removed or limited, and every item stops at a pain level of 4/10:')}{' '}
                  {draft.injuryAreas.map(areaLabel).join(isAr ? '، ' : ', ')}
                </SafetyCallout>
              )}

              {draft.summary && <p className="text-sm text-ink leading-relaxed">{draft.summary}</p>}

              {/* Executive Metrics Overview */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-4 rounded-xl border border-line bg-white">
                  <div className="flex items-center gap-2 text-xs font-semibold text-ink-2">
                    <Dumbbell size={14} aria-hidden /> {t('ai.metric_training_vol', 'Training Volume')}
                  </div>
                  <p className="num font-bold text-2xl text-ink mt-1">
                    {stats.trainingDays} <span className="text-base font-bold">{t('ai.days_per_wk', 'Days / Week')}</span>
                  </p>
                  <p className="text-xs text-ink-2 mt-0.5">{t('ai.metric_vol_sub', 'Strength & joint stabilization')}</p>
                </div>

                <div className="p-4 rounded-xl border border-line bg-white">
                  <div className="flex items-center gap-2 text-xs font-semibold text-ink-2">
                    <Utensils size={14} aria-hidden /> {t('ai.metric_nutrition_target', 'Nutrition Target')}
                  </div>
                  <p className="num font-bold text-2xl text-ink mt-1">
                    {stats.kcal.toLocaleString('en-US')} <span className="text-xs font-normal text-ink-2">{t('common.kcal', 'kcal')}</span>
                  </p>
                  <p className="text-xs text-ink-2 mt-0.5">
                    {stats.protein}g {t('ai.protein_daily', 'protein daily')}
                  </p>
                </div>

                <div className="p-4 rounded-xl border border-line bg-white">
                  <div className="flex items-center gap-2 text-xs font-semibold text-ink-2">
                    <HeartPulse size={14} aria-hidden /> {t('ai.metric_clinical_guard', 'Clinical Guard')}
                  </div>
                  <p className="num font-bold text-2xl text-ink mt-1">
                    {stats.ceiling ?? '—'} / 10 <span className="text-xs font-normal text-ink-2">{t('ai.ceiling', 'ceiling')}</span>
                  </p>
                  <p className="text-xs text-ink-2 mt-0.5">{t('ai.metric_ceiling_sub', 'Stop an exercise above this pain level')}</p>
                </div>
              </div>

              {adjustedCount > 0 && (
                <p className="text-xs text-ink-2">
                  {adjustedCount} {t('ai.adjusted_items', 'items were changed by safety checks (injuries, allergies, food limits).')}
                </p>
              )}

              {/* Day picker */}
              <Segment
                label={t('ai.day_picker', 'Day of the week')}
                options={dayOptions}
                value={selDay}
                onChange={setSelDay}
              />

              {/* Protocol Pillars: Move, Eat, Recover */}
              <div className="grid md:grid-cols-3 gap-4">
                {(['move', 'eat', 'recover'] as Svc[]).map((s) => {
                  const S = SVC[s]
                  const I = S.Icon
                  const pillarLabel = s === 'move' ? t('pillar.move', 'Move') : s === 'eat' ? t('pillar.eat', 'Eat') : t('pillar.recover', 'Recover')
                  const items = (draft[s] as (AiDraftItem | AiDraftMeal)[]).filter((x) => x.dayOfWeek === dayNum)
                  return (
                    <Card key={s} className="p-5 bg-white border border-line flex flex-col justify-between">
                      <div>
                        <div className="flex items-center gap-2.5 pb-3 border-b border-line mb-3">
                          <span className={`size-8 rounded-xl ${S.bg} text-white grid place-items-center shrink-0`}>
                            <I size={16} aria-hidden />
                          </span>
                          <h3 className="font-bold text-sm text-ink">{pillarLabel}</h3>
                        </div>

                        {items.length === 0 ? (
                          <p className="text-xs text-ink-2 p-3">
                            {s === 'move' ? t('ai.rest_day', 'Rest day: no training scheduled.') : t('ai.nothing_today', 'Nothing scheduled.')}
                          </p>
                        ) : (
                          <ul className="space-y-2.5">
                            {items.map((r, rIdx) => (
                              <li key={rIdx} className="p-3 rounded-xl bg-paper/50 border border-line/60">
                                {s === 'eat' ? (
                                  <MealRow meal={r as AiDraftMeal} label={mealLabel((r as AiDraftMeal).mealType)} kcalLabel={t('common.kcal', 'kcal')} />
                                ) : (
                                  <ExerciseRow item={r as AiDraftItem} painLabel={t('ai.pain_limit', 'Pain limit')} minLabel={t('ai.min', 'min')} />
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </Card>
                  )
                })}
              </div>

              {/* Handoff CTA Bar */}
              <div className="rounded-2xl border border-line bg-white p-5 flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-4 overflow-hidden">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="size-10 grid place-items-center text-ok shrink-0">
                    <CircleCheck size={20} aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <p className="font-bold text-sm text-ink">{t('ai.ready_verification_title', 'Ready for Specialist Verification')}</p>
                    <p className="text-xs text-ink-2 leading-relaxed mt-0.5">{t('ai.ready_verification_desc', 'Your care team will review and adjust this draft before it becomes your plan.')}</p>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full xl:w-auto shrink-0">
                  <Btn variant="secondary" className="gap-2 !min-h-11 !px-4 text-sm justify-center" onClick={generate}>
                    <RefreshCw size={14} aria-hidden /> {t('ai.btn_regenerate_short', 'Regenerate')}
                  </Btn>
                  <Btn
                    className="gap-2 !min-h-11 !px-4 text-sm justify-center text-center"
                    onClick={sendToSpecialist}
                    disabled={sent || sending || !requestId}
                  >
                    <Send size={14} aria-hidden />
                    {sending ? t('ai.dispatching', 'Dispatching...') : sent ? t('ai.transmitted', 'Transmitted to Care Team') : t('ai.submit_review', 'Submit for Clinical Review')}
                  </Btn>
                </div>
              </div>

              {sent && (
                <div role="status" className="rounded-xl bg-ok-tint border border-ok/30 p-4 flex items-center gap-3 text-xs font-bold text-[#1d6b3d]">
                  <CircleCheck size={18} className="shrink-0" />
                  {t('ai.sent_success_generic', 'Sent to your care team. They will review it and publish the final version.')}
                </div>
              )}
              {sendErr && (
                <div role="alert" className="rounded-xl bg-bad-tint border border-bad/30 p-4 text-xs font-bold text-[#a02a2a]">
                  {sendErr}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function ExerciseRow({ item, painLabel, minLabel }: { item: AiDraftItem; painLabel: string; minLabel: string }) {
  const detail = [
    item.sets && item.reps ? `${item.sets} × ${item.reps}` : item.reps ? String(item.reps) : null,
    item.tempo || null,
    item.durationMin ? `${item.durationMin} ${minLabel}` : null,
    typeof item.painLimit === 'number' ? `${painLabel} ${item.painLimit}/10` : null,
  ].filter(Boolean)
  return (
    <>
      <span className="text-[12px] font-bold text-ink-2 block">{item.title}</span>
      {detail.length > 0 && <p className="text-xs font-medium text-ink mt-0.5 leading-snug">{detail.join(' · ')}</p>}
      {item.safetyNote && <p className="text-[11px] text-ink-2 mt-1 leading-snug">{item.safetyNote}</p>}
    </>
  )
}

function MealRow({ meal, label, kcalLabel }: { meal: AiDraftMeal; label: string; kcalLabel: string }) {
  const macros = [
    meal.proteinG ? `P ${meal.proteinG}g` : null,
    meal.carbsG ? `C ${meal.carbsG}g` : null,
    meal.fatG ? `F ${meal.fatG}g` : null,
  ].filter(Boolean)
  return (
    <>
      <span className="text-[12px] font-bold text-ink-2 block">{label}</span>
      <p className="text-xs font-medium text-ink mt-0.5 leading-snug">{meal.title}</p>
      <p className="num text-[11px] text-ink-2 mt-1">
        {meal.kcal} {kcalLabel}
        {macros.length > 0 && ` · ${macros.join(' · ')}`}
      </p>
    </>
  )
}
