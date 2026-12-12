import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { ArrowLeft, ArrowRight, CircleCheck, TriangleAlert, OctagonAlert, Dumbbell, Utensils, HeartPulse, Scale, Flame, Bone, Sparkles } from 'lucide-react'
import { Btn, Chip, Field, inputCls, SafetyCallout, Wordmark, Card, SVC, LanguageToggle } from '../ui'
import { api, getStoredUser } from '../api'
import { useLanguage } from '../context/LanguageContext'
import { useAuth } from '../components/auth/AuthContext'

const goalMap: Record<string, string> = {
  'Lose fat': 'lose_fat',
  'Build muscle': 'build_muscle',
  'Recover from injury': 'recover_injury',
  'Stay healthy': 'stay_healthy',
}

const actMap: Record<string, string> = {
  'Mostly sitting': 'sedentary',
  'Lightly active': 'light',
  'Active': 'moderate',
  'Very active': 'active',
}

const areaMap: Record<string, string> = {
  'Neck': 'neck',
  'Shoulder': 'shoulder',
  'Upper back': 'upper_back',
  'Lower back': 'lower_back',
  'Elbow or wrist': 'elbow_wrist',
  'Hip': 'hip',
  'Knee': 'knee',
  'Ankle or foot': 'ankle_foot',
}

// The dropdown options and what the API stores. Every option must be listed, otherwise it is
// silently saved as 'weeks'.
const durationMap: Record<string, string> = {
  'Less than 2 weeks': 'days',
  '2 to 6 weeks': 'weeks',
  '2 to 6 months': 'months',
  'More than 6 months': 'years',
}

const dietMap: Record<string, string> = {
  'No preference': 'no_preference',
  'High protein': 'high_protein',
  'Vegetarian': 'vegetarian',
  'Pescatarian': 'pescatarian',
  'Low carb': 'low_carb',
}

const goalsList = [
  ['Lose fat', Flame, 'onboarding.goal_lose_fat'],
  ['Build muscle', Dumbbell, 'onboarding.goal_build_muscle'],
  ['Recover from injury', Bone, 'onboarding.goal_recover_injury'],
  ['Stay healthy', Sparkles, 'onboarding.goal_stay_healthy'],
] as const

const areas = [
  ['Neck', 'onboarding.area_neck'],
  ['Shoulder', 'onboarding.area_shoulder'],
  ['Upper back', 'onboarding.area_upper_back'],
  ['Lower back', 'onboarding.area_lower_back'],
  ['Elbow or wrist', 'onboarding.area_elbow_wrist'],
  ['Hip', 'onboarding.area_hip'],
  ['Knee', 'onboarding.area_knee'],
  ['Ankle or foot', 'onboarding.area_ankle_foot'],
  ['Nothing hurts', 'onboarding.area_nothing_hurts'],
] as const

const activity = [
  ['Mostly sitting', 'onboarding.act_sitting', 'Desk or study, little exercise', 'onboarding.act_sitting_desc'],
  ['Lightly active', 'onboarding.act_light', 'Walks, 1 to 2 workouts a week', 'onboarding.act_light_desc'],
  ['Active', 'onboarding.act_active', '3 to 4 workouts a week', 'onboarding.act_active_desc'],
  ['Very active', 'onboarding.act_very_active', '5 or more workouts a week', 'onboarding.act_very_active_desc'],
] as const

const durationOptions = [
  { val: 'Less than 2 weeks', labelKey: 'onboarding.dur_less_2w', fb: 'Less than 2 weeks' },
  { val: '2 to 6 weeks', labelKey: 'onboarding.dur_2_6w', fb: '2 to 6 weeks' },
  { val: '2 to 6 months', labelKey: 'onboarding.dur_2_6m', fb: '2 to 6 months' },
  { val: 'More than 6 months', labelKey: 'onboarding.dur_over_6m', fb: 'More than 6 months' },
]

const dietOptions = [
  { val: 'No preference', labelKey: 'onboarding.diet_no_pref', fb: 'No preference' },
  { val: 'Vegetarian', labelKey: 'onboarding.diet_vegetarian', fb: 'Vegetarian' },
  { val: 'Pescatarian', labelKey: 'onboarding.diet_pescatarian', fb: 'Pescatarian' },
  { val: 'High protein', labelKey: 'onboarding.diet_high_protein', fb: 'High protein' },
]

// Display copy of the server's price list (checkout.js decides the real price).
const planOptions = [
  {
    id: 'Starter',
    price: 399,
    nameKey: 'lp.plan_starter',
    blurbKey: 'lp.blurb_starter',
    blurb: 'One specialist, one focus.',
    feats: [
      ['pricing.starter_f1', 'Plan from a trainer or dietitian'],
      ['pricing.starter_f2', 'Weekly plan updates'],
      ['pricing.starter_f3', 'In-app messages, replies within 48 h'],
    ],
  },
  {
    id: 'Plus',
    price: 899,
    nameKey: 'lp.plan_plus',
    blurbKey: 'lp.blurb_plus',
    blurb: 'Training and food together.',
    feats: [
      ['pricing.plus_f1', 'Trainer and dietitian on your plan'],
      ['pricing.plus_f2', 'Meals from Egyptian staples'],
      ['pricing.plus_f3', 'Messages, replies within 24 h'],
      ['pricing.plus_f4', '2 video sessions a month'],
    ],
  },
  {
    id: 'Full Team',
    price: 1499,
    nameKey: 'lp.plan_full',
    blurbKey: 'onboarding.plan_blurb_full',
    blurb: 'Move, Eat and Recover specialists together.',
    feats: [
      ['pricing.full_team_f1', 'All three specialists share one plan'],
      ['pricing.full_team_f2', 'Pain check-ins reviewed within 24 h'],
      ['pricing.full_team_f3', 'Rehab routines with video demos'],
      ['pricing.full_team_f4', '4 video sessions a month'],
      ['pricing.full_team_f5', 'Change specialists whenever you like'],
    ],
  },
] as const

type PlanId = (typeof planOptions)[number]['id']

type Pain = { level: number; time: string; doctor: string }

function painInfo(n: number, t: (k: string, fb: string) => string) {
  if (n <= 3) return { Icon: CircleCheck, text: t('onboarding.pain_mild', 'Mild'), cls: 'bg-ok-tint text-[#1d6b3d]' }
  if (n <= 6) return { Icon: TriangleAlert, text: t('onboarding.pain_moderate', 'Moderate'), cls: 'bg-warn-tint text-[#7a5200]' }
  return { Icon: OctagonAlert, text: t('onboarding.pain_severe', 'Severe'), cls: 'bg-bad-tint text-[#a02a2a]' }
}

type SegmentOption = string | { val: string; label: string }

function Segment({ options, value, onChange, label }: { options: SegmentOption[]; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((item) => {
        const o = typeof item === 'string' ? { val: item, label: item } : item
        return (
          <button
            key={o.val}
            type="button"
            role="radio"
            aria-checked={value === o.val}
            onClick={() => onChange(o.val)}
            className={`min-h-11 min-w-11 px-4 rounded-xl border font-semibold cursor-pointer ${value === o.val ? 'bg-ink text-white border-ink' : 'bg-white border-ink/25 hover:border-ink'}`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export default function Onboarding() {
  const nav = useNavigate()
  const { t } = useLanguage()
  const auth = useAuth()
  const [step, setStep] = useState(0)
  const [saved, setSaved] = useState(false)
  // Nothing is pre-filled: whatever lands in the profile is what the client actually answered.
  const [goals, setGoals] = useState<string[]>([])
  const [days, setDays] = useState('')
  const [about, setAbout] = useState({ age: '', height: '', weight: '', act: '' })
  const [err, setErr] = useState<Record<string, string>>({})
  const [sel, setSel] = useState<string[]>([])
  const [pain, setPain] = useState<Record<string, Pain>>({})
  const [food, setFood] = useState({ diet: '', allergies: [] as string[], meals: '', dislikes: '' })
  const [busy, setBusy] = useState(false)
  // Individuals pick a paid plan as the last step. Sponsored members and clients who already
  // have an active subscription skip it.
  const [plan, setPlan] = useState<PlanId | ''>('')
  const [hasSub, setHasSub] = useState(false)
  const isSponsored = Boolean(getStoredUser()?.organizationId)
  const needsPlan = !isSponsored && !hasSub

  const titles = [
    t('onboarding.step_goals', 'Goals'),
    t('onboarding.step_about', 'About you'),
    t('onboarding.step_injuries', 'Pain and injuries'),
    t('onboarding.step_food', 'Food'),
  ]

  useEffect(() => {
    const user = getStoredUser()
    if (user?.role === 'org_admin') {
      nav('/app/org', { replace: true })
      return
    }
    if (user?.role === 'specialist') {
      nav('/app/today', { replace: true })
      return
    }
    if (user?.role === 'admin') {
      nav('/app/overview', { replace: true })
      return
    }
    if (user?.role === 'finance') {
      nav('/app/finance/overview', { replace: true })
      return
    }

    api.getCurrentSubscription().then((r) => setHasSub(Boolean(r?.subscription))).catch(() => {})

    // Pick up where the client left off. The API answers in camelCase.
    const nameOf = (map: Record<string, string>, value?: string | null) =>
      Object.entries(map).find(([, v]) => v === value)?.[0]

    api.getProfile().then((res) => {
      const p = res?.profile
      const injuries: any[] = res?.injuries ?? []
      if (!p) return

      const goalNames = [p.goal, ...(p.secondaryGoals ?? [])].map((g: string) => nameOf(goalMap, g)).filter(Boolean) as string[]
      if (goalNames.length) setGoals(goalNames)
      if (p.daysPerWeek) setDays(String(p.daysPerWeek))
      setAbout({
        age: p.age ? String(p.age) : '',
        height: p.heightCm ? String(p.heightCm) : '',
        weight: p.weightKg ? String(p.weightKg) : '',
        act: nameOf(actMap, p.activityLevel) ?? '',
      })
      setFood({
        diet: nameOf(dietMap, p.dietStyle) ?? '',
        allergies: Array.isArray(p.allergies) ? p.allergies : [],
        meals: p.mealsPerDay ? String(p.mealsPerDay) : '',
        dislikes: Array.isArray(p.dislikedFoods) ? p.dislikedFoods.join(', ') : '',
      })

      const durationName: Record<string, string> = Object.fromEntries(Object.entries(durationMap).map(([label, v]) => [v, label]))
      if (injuries.length > 0) {
        const painObj: Record<string, Pain> = {}
        injuries.forEach((inj) => {
          const area = nameOf(areaMap, inj.bodyArea)
          if (!area) return
          painObj[area] = {
            level: inj.painLevel,
            time: durationName[inj.duration] ?? '2 to 6 weeks',
            doctor: inj.doctorSeen ? 'Yes' : 'No',
          }
        })
        setSel(Object.keys(painObj))
        setPain(painObj)
      }

      // Resume at the first step that is not saved yet.
      const goalsDone = Boolean(p.goal && p.daysPerWeek)
      const aboutDone = Boolean(p.age && p.heightCm && p.weightKg && p.activityLevel)
      const foodDone = Boolean(p.dietStyle && p.mealsPerDay)
      const painDone = injuries.length > 0 || foodDone
      if (injuries.length === 0 && painDone) setSel(['Nothing hurts'])
      setStep(!goalsDone ? 0 : !aboutDone ? 1 : !painDone ? 2 : !foodDone ? 3 : 4)
    }).catch(() => {})
  }, [nav])

  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])

  const toggleArea = (a: string) => {
    if (a === 'Nothing hurts') return setSel(sel.includes(a) ? [] : [a])
    const nextSel = toggle(sel.filter((x) => x !== 'Nothing hurts'), a)
    setSel(nextSel)
    if (!pain[a]) setPain({ ...pain, [a]: { level: 3, time: 'Less than 2 weeks', doctor: 'No' } })
  }

  // What is wrong with a step's answers right now (empty object = fine to save).
  const validateStep = (s: number) => {
    const e: Record<string, string> = {}
    if (s === 0) {
      if (goals.length === 0) e.goals = t('onboarding.choose_goal_err', 'Choose at least one goal.')
      if (!days) e.days = t('onboarding.days_err', 'Choose how many days a week you can train.')
    }
    if (s === 1) {
      const a = +about.age, h = +about.height, w = +about.weight
      if (!(a >= 16 && a <= 80)) e.age = t('onboarding.age_err', 'Enter an age between 16 and 80.')
      if (!(h >= 120 && h <= 220)) e.height = t('onboarding.height_err', 'Enter your height in cm, between 120 and 220.')
      if (!(w >= 35 && w <= 250)) e.weight = t('onboarding.weight_err', 'Enter your weight in kg, between 35 and 250.')
      if (!about.act) e.act = t('onboarding.activity_err', 'Choose how active you are now.')
    }
    if (s === 2 && sel.length === 0) e.pain = t('onboarding.pain_err', 'Choose an area, or tap "Nothing hurts".')
    if (s === 3) {
      if (!food.diet) e.diet = t('onboarding.diet_err', 'Choose how you eat.')
      if (!food.meals) e.meals = t('onboarding.meals_err', 'Choose how many meals a day.')
    }
    return e
  }

  // Saves one step. Returns an error message, or null when it was saved. Nothing is swallowed:
  // moving on after a failed save is how answers used to get lost without anyone noticing.
  const saveCurrentStep = async (s = step): Promise<string | null> => {
    try {
      if (s === 0) {
        await api.updateProfile({ goals: goals.map((g) => goalMap[g]), daysPerWeek: Number(days) })
      } else if (s === 1) {
        await api.updateProfile({
          age: Number(about.age),
          heightCm: Number(about.height),
          weightKg: Number(about.weight),
          activityLevel: actMap[about.act],
        })
      } else if (s === 2) {
        const painAreas = sel.filter((x) => x !== 'Nothing hurts')
        const injuriesPayload = painAreas.map((area) => {
          const p = pain[area] ?? { level: 3, time: 'Less than 2 weeks', doctor: 'No' }
          return {
            bodyArea: areaMap[area],
            painLevel: Number(p.level),
            duration: durationMap[p.time],
            doctorSeen: p.doctor === 'Yes',
          }
        })
        await api.updateProfile({ injuries: injuriesPayload })
      } else if (s === 3) {
        await api.updateProfile({
          dietStyle: dietMap[food.diet],
          allergies: food.allergies,
          mealsPerDay: Number(food.meals),
          dislikedFoods: food.dislikes.split(',').map((x) => x.trim()).filter(Boolean),
        })
      }
      return null
    } catch (saveErr: any) {
      console.error('Error saving onboarding step:', saveErr)
      return saveErr?.message || t('onboarding.save_failed', 'We could not save your answers. Check your connection and try again.')
    }
  }

  const next = async () => {
    const e = validateStep(step)
    setErr(e)
    if (Object.keys(e).length > 0) return
    setBusy(true)
    const failed = await saveCurrentStep(step)
    setBusy(false)
    if (failed) return setErr({ general: failed })
    setStep(step + 1)
  }

  const handleSaveLater = async () => {
    // Save this step only if it is complete; earlier steps were already saved when the client moved on.
    if (Object.keys(validateStep(step)).length === 0 && step < 4) {
      setBusy(true)
      const failed = await saveCurrentStep(step)
      setBusy(false)
      if (failed) return setErr({ general: failed })
    }
    setErr({})
    setSaved(true)
  }

  // Saves the profile as complete, then leaves onboarding. A chosen plan goes straight to payment.
  const finish = async (chosenPlan?: PlanId) => {
    setBusy(true)
    try {
      await api.completeOnboarding()
    } catch (completionErr: any) {
      setBusy(false)
      // The server names what is missing; send the client back to fix it instead of hiding it.
      return setErr({ general: completionErr?.message || t('onboarding.finish_failed', 'We could not finish setting up your profile. Please try again.') })
    }
    setBusy(false)
    // The route guard keeps the user it verified; tell it onboarding is done or it bounces back here.
    auth.setUser({ ...auth.user, onboardingCompleted: true })
    if (chosenPlan) return nav('/app/bookings/checkout', { state: { plan: chosenPlan } })
    // Nobody browses for specialists: org members are assigned by their organization, everyone
    // else is matched by the platform once they have a plan.
    nav('/app/my-specialists')
  }

  // Review is the last profile step; the plan step only follows it when a plan is still needed.
  const onReviewContinue = () => (needsPlan ? (setErr({}), setStep(5)) : finish())

  const continueWithPlan = () => {
    if (!plan) return setErr({ plan: t('onboarding.plan_err', 'Choose a plan, or tap "Decide later".') })
    finish(plan)
  }

  const painAreas = sel.filter((s) => s !== 'Nothing hurts')
  const done = step >= 4
  const planStep = step === 5

  const areaLabel = (a: string) => {
    const entry = areas.find((item) => item[0] === a)
    return entry ? t(entry[1], a) : a
  }

  return (
    <div className="min-h-screen bg-paper">
      <header className="border-b border-line bg-paper sticky top-0 z-30">
        <div className="mx-auto max-w-[760px] px-5 h-[72px] flex items-center justify-between">
          <Link to="/" aria-label="Rebound home">
            <Wordmark />
          </Link>
          <div className="flex items-center gap-3">
            <LanguageToggle />
            <button
              onClick={handleSaveLater}
              className="min-h-11 px-3 font-semibold underline underline-offset-4 cursor-pointer"
            >
              {t('onboarding.save_later', 'Save and continue later')}
            </button>
          </div>
        </div>
      </header>
      {saved && (
        <div role="status" className="mx-auto max-w-[760px] px-5 mt-4">
          <div className="rounded-xl bg-ok-tint border border-ok/40 p-4 flex gap-3 items-center">
            <CircleCheck className="text-ok shrink-0" aria-hidden />
            <p className="font-semibold flex-1">
              {t('onboarding.saved_banner', 'Saved. Log in any time to pick up at step')} {Math.min(step + 1, 4)}.
            </p>
            <button className="min-h-11 px-3 font-bold underline cursor-pointer" onClick={() => setSaved(false)}>
              {t('onboarding.dismiss', 'Dismiss')}
            </button>
          </div>
        </div>
      )}
      <main className="mx-auto max-w-[760px] px-5 py-10 pb-40">
        {err.general && (
          <div role="alert" className="mb-6 rounded-xl bg-bad-tint border border-bad/30 p-4 flex gap-3 items-start">
            <OctagonAlert className="text-bad shrink-0 mt-0.5" size={20} aria-hidden />
            <p className="font-semibold text-[#a02a2a]">{err.general}</p>
          </div>
        )}
        {!done && (
          <div className="mb-10">
            <div className="flex justify-between font-semibold text-[15px]">
              <span>
                {t('onboarding.step_of', 'Step')} {step + 1} {t('onboarding.of', 'of')} 4: {titles[step]}
              </span>
              <span className="text-ink-2">{step * 25}% {t('onboarding.done', 'done')}</span>
            </div>
            <div
              className="mt-3 flex gap-2"
              role="progressbar"
              aria-valuemin={1}
              aria-valuemax={4}
              aria-valuenow={step + 1}
              aria-label={`Step ${step + 1} of 4`}
            >
              {titles.map((titleText, i) => (
                <span key={i} className={`h-2 flex-1 rounded-full ${i <= step ? 'bg-ink' : 'bg-line'}`} />
              ))}
            </div>
          </div>
        )}

        {step === 0 && (
          <Section
            title={t('onboarding.goal_training_for', 'What are you training for?')}
            sub={t('onboarding.goal_training_sub', 'Choose all that apply. You can change this later.')}
          >
            <div className="grid sm:grid-cols-2 gap-3" role="group" aria-label="Goals">
              {goalsList.map(([g, Icon, labelKey]) => {
                const on = goals.includes(g)
                return (
                  <button
                    key={g}
                    aria-pressed={on}
                    onClick={() => setGoals(toggle(goals, g))}
                    className={`text-left min-h-20 rounded-2xl p-5 flex items-center gap-4 border-2 cursor-pointer ${on ? 'border-ink bg-white' : 'border-line bg-white hover:border-ink/40'}`}
                  >
                    <span className={`size-12 rounded-xl grid place-items-center ${on ? 'bg-ink text-white' : 'bg-sand'}`}>
                      {on ? <CircleCheck size={24} aria-hidden /> : <Icon size={24} aria-hidden />}
                    </span>
                    <span className="font-bold text-[17px]">{t(labelKey, g)}</span>
                  </button>
                )
              })}
            </div>
            {err.goals && <p className="text-[#a02a2a] font-semibold text-[14px] mt-3">{err.goals}</p>}
            <div className="mt-8">
              <p className="text-[14px] font-semibold mb-2">{t('onboarding.days_title', 'Days per week you can train')}</p>
              <Segment label="Days per week" options={['1', '2', '3', '4', '5', '6']} value={days} onChange={setDays} />
              {err.days && <p className="text-[#a02a2a] font-semibold text-[14px] mt-2">{err.days}</p>}
              <p className="text-[14px] text-ink-2 mt-2">{t('onboarding.days_steady', 'Be honest. Three steady days beat five you skip.')}</p>
            </div>
          </Section>
        )}

        {step === 1 && (
          <Section
            title={t('onboarding.about_you_title', 'A little about you')}
            sub={t('onboarding.about_you_sub', 'This sets your starting loads and calories.')}
          >
            <div className="grid sm:grid-cols-3 gap-4">
              {(
                [
                  ['age', t('onboarding.age', 'Age'), t('onboarding.years', 'Years')],
                  ['height', t('onboarding.height', 'Height'), t('onboarding.in_cm', 'In cm')],
                  ['weight', t('onboarding.weight', 'Weight'), t('onboarding.in_kg', 'In kg')],
                ] as const
              ).map(([k, l, h]) => (
                <Field key={k} label={l} helper={h} error={err[k]}>
                  {(p) => <input {...p} inputMode="numeric" className={inputCls} value={about[k]} onChange={(e) => setAbout({ ...about, [k]: e.target.value.replace(/\D/g, '') })} />}
                </Field>
              ))}
            </div>
            <fieldset className="mt-8">
              <legend className="text-[14px] font-semibold mb-3">{t('onboarding.activity_title', 'How active are you now?')}</legend>
              <div className="grid gap-3">
                {activity.map(([a, titleKey, defDesc, descKey]) => (
                  <label
                    key={a}
                    className={`flex items-center gap-4 min-h-16 px-5 rounded-2xl border-2 cursor-pointer bg-white ${about.act === a ? 'border-ink' : 'border-line hover:border-ink/40'}`}
                  >
                    <input type="radio" name="act" className="size-5 accent-ink" checked={about.act === a} onChange={() => setAbout({ ...about, act: a })} />
                    <span>
                      <span className="font-bold block">{t(titleKey, a)}</span>
                      <span className="text-[14px] text-ink-2">{t(descKey, defDesc)}</span>
                    </span>
                  </label>
                ))}
              </div>
              {err.act && <p className="text-[#a02a2a] font-semibold text-[14px] mt-3">{err.act}</p>}
            </fieldset>
          </Section>
        )}

        {step === 2 && (
          <Section
            title={t('onboarding.where_hurt', 'Where does it hurt?')}
            sub={t('onboarding.where_hurt_sub', 'Choose every area that bothers you, even a little.')}
          >
            <div className="flex flex-wrap gap-2" role="group" aria-label="Pain areas">
              {areas.map(([a, key]) => (
                <Chip key={a} selected={sel.includes(a)} onClick={() => toggleArea(a)}>
                  {t(key, a)}
                </Chip>
              ))}
            </div>
            {err.pain && <p className="text-[#a02a2a] font-semibold text-[14px] mt-3">{err.pain}</p>}
            <div className="mt-6 space-y-4">
              {painAreas.map((a) => {
                const p = pain[a] ?? { level: 3, time: 'Less than 2 weeks', doctor: 'No' }
                const set = (x: Partial<Pain>) => setPain({ ...pain, [a]: { ...p, ...x } })
                const info = painInfo(p.level, t)
                return (
                  <Card key={a} className="p-6">
                    <h3 className="h-display text-[22px]" style={{ letterSpacing: '-0.02em' }}>
                      {areaLabel(a)}
                    </h3>
                    <div className="mt-5">
                      <label htmlFor={`pain-${a}`} className="text-[14px] font-semibold">
                        {t('onboarding.pain_level_now', 'Pain level right now')}
                      </label>
                      <div className="flex items-center gap-4 mt-2">
                        <input
                          id={`pain-${a}`}
                          type="range"
                          min={0}
                          max={10}
                          value={p.level}
                          onChange={(e) => set({ level: +e.target.value })}
                          className="flex-1 h-11 accent-ink cursor-pointer"
                          aria-valuetext={`${p.level} out of 10, ${info.text}`}
                        />
                        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 h-9 font-bold text-[14px] shrink-0 ${info.cls}`}>
                          <info.Icon size={16} aria-hidden />
                          <span className="num">{p.level}</span>/10 · {info.text}
                        </span>
                      </div>
                      <div className="flex justify-between text-[13px] text-ink-2 font-medium">
                        <span>{t('onboarding.pain_no', '0 No pain')}</span>
                        <span>{t('onboarding.pain_worst', '10 Worst pain')}</span>
                      </div>
                      {p.level >= 7 && (
                        <p className="mt-3 text-[14px] font-semibold text-[#a02a2a] flex gap-2">
                          <OctagonAlert size={18} className="shrink-0" aria-hidden /> {t('onboarding.pain_high_warning', 'Pain this high needs a doctor before you train this area. Your PT will help you plan that.')}
                        </p>
                      )}
                    </div>
                    <div className="grid sm:grid-cols-2 gap-4 mt-5">
                      <Field label={t('onboarding.pain_how_long', 'How long has it lasted?')}>
                        {(q) => (
                          <select {...q} className={inputCls} value={p.time} onChange={(e) => set({ time: e.target.value })}>
                            {durationOptions.map((o) => (
                              <option key={o.val} value={o.val}>
                                {t(o.labelKey, o.fb)}
                              </option>
                            ))}
                          </select>
                        )}
                      </Field>
                      <div>
                        <p className="text-[14px] font-semibold mb-2">{t('onboarding.doctor_seen_q', 'Has a doctor seen it?')}</p>
                        <Segment
                          label="Doctor seen"
                          options={[
                            { val: 'Yes', label: t('common.yes', 'Yes') },
                            { val: 'No', label: t('common.no', 'No') },
                          ]}
                          value={p.doctor}
                          onChange={(v) => set({ doctor: v })}
                        />
                      </div>
                    </div>
                  </Card>
                )
              })}
            </div>
            <SafetyCallout title={t('onboarding.safety_callout_title', "This isn't a diagnosis.")} className="mt-6">
              {t('onboarding.safety_callout_desc', 'Your physical therapist will review it. If you ever have sharp pain, numbness or swelling, stop and see a doctor.')}
            </SafetyCallout>
          </Section>
        )}

        {step === 3 && (
          <Section
            title={t('onboarding.food_question', 'How do you eat?')}
            sub={t('onboarding.food_sub_dietitian', 'Your dietitian builds around this.')}
          >
            <div className="space-y-7">
              <div>
                <p className="text-[14px] font-semibold mb-2">{t('onboarding.diet_style', 'Diet style')}</p>
                <Segment
                  label="Diet style"
                  options={dietOptions.map((d) => ({ val: d.val, label: t(d.labelKey, d.fb) }))}
                  value={food.diet}
                  onChange={(v) => setFood({ ...food, diet: v })}
                />
                {err.diet && <p className="text-[#a02a2a] font-semibold text-[14px] mt-2">{err.diet}</p>}
              </div>
              <div>
                <p className="text-[14px] font-semibold mb-2">{t('onboarding.allergies_label', 'Allergies')}</p>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Allergies">
                  {['Nuts', 'Dairy', 'Gluten', 'Eggs', 'Shellfish'].map((a) => (
                    <Chip key={a} selected={food.allergies.includes(a)} onClick={() => setFood({ ...food, allergies: toggle(food.allergies, a) })}>
                      {a}
                    </Chip>
                  ))}
                </div>
                <p className="text-[14px] text-ink-2 mt-2">{t('onboarding.allergies_empty', 'Leave empty if none.')}</p>
              </div>
              <div>
                <p className="text-[14px] font-semibold mb-2">{t('onboarding.meals_per_day', 'Meals per day')}</p>
                <Segment label="Meals per day" options={['2', '3', '4', '5']} value={food.meals} onChange={(v) => setFood({ ...food, meals: v })} />
                {err.meals && <p className="text-[#a02a2a] font-semibold text-[14px] mt-2">{err.meals}</p>}
              </div>
              <Field
                label={t('onboarding.dislikes_label', 'Foods you dislike')}
                helper={t('onboarding.dislikes_helper', 'Separate with commas, for example: okra, liver.')}
              >
                {(p) => <input {...p} className={inputCls} value={food.dislikes} onChange={(e) => setFood({ ...food, dislikes: e.target.value })} />}
              </Field>
            </div>
          </Section>
        )}

        {step === 4 && (
          <Section
            title={t('onboarding.review_title', 'Your starting profile')}
            sub={t('onboarding.review_sub', 'Here is what your specialists will see first. Check it looks right.')}
          >
            <div className="space-y-3">
              <Row
                svc="move"
                Icon={Dumbbell}
                head={t('landing.move_label', 'Move')}
                lines={[
                  goals.map((g) => {
                    const match = goalsList.find((x) => x[0] === g)
                    return match ? t(match[2], g) : g
                  }).join(', ') || t('onboarding.review_no_injuries', 'No goal chosen'),
                  `${days} ${t('landing.week_focus_move', 'training days a week')}`,
                ]}
              />
              <Row
                svc="eat"
                Icon={Utensils}
                head={t('landing.eat_label', 'Eat')}
                lines={[
                  `${food.diet}, ${food.meals} ${t('onboarding.review_meals_unit', 'meals a day')}`,
                  food.allergies.length ? `Allergies: ${food.allergies.join(', ')}` : t('onboarding.review_no_allergies', 'No allergies'),
                  food.dislikes ? `${t('onboarding.dislikes_label', 'Dislikes')}: ${food.dislikes}` : '',
                ]}
              />
              <Row
                svc="recover"
                Icon={HeartPulse}
                head={t('landing.recover_label', 'Recover')}
                lines={painAreas.length ? painAreas.map((a) => `${areaLabel(a)}: ${pain[a]?.level ?? 3}/10, ${pain[a]?.time ?? ''}`) : [t('onboarding.review_no_injuries', 'Nothing hurts right now')]}
              />
              <Card className="p-5 flex gap-4 items-center">
                <span className="size-12 rounded-xl bg-sand grid place-items-center">
                  <Scale size={22} aria-hidden />
                </span>
                <p className="text-[15px]">
                  <span className="num">{about.age}</span> {t('onboarding.years', 'years')} · <span className="num">{about.height}</span> cm · <span className="num">{about.weight}</span> kg · {about.act}
                </p>
              </Card>
            </div>
            {painAreas.length > 0 && (
              <SafetyCallout title={t('onboarding.review_pt_note', 'A physical therapist will review your pain answers.')} className="mt-6">
                {t('onboarding.review_pt_sub', "This isn't a diagnosis. Nothing in your plan that touches a sore area will start until they have looked.")}
              </SafetyCallout>
            )}
          </Section>
        )}

        {planStep && (
          <Section
            title={t('onboarding.plan_title', 'Choose your plan')}
            sub={t('onboarding.plan_sub', 'Pick the team you want around you. You pay in the next step and can cancel from your account.')}
          >
            <div role="radiogroup" aria-label={t('onboarding.plan_title', 'Choose your plan')} className="grid gap-3">
              {planOptions.map((p) => {
                const on = plan === p.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => { setPlan(p.id); setErr({}) }}
                    className={`text-left rtl:text-right rounded-2xl p-5 border-2 bg-white cursor-pointer ${on ? 'border-ink' : 'border-line hover:border-ink/40'}`}
                  >
                    <span className="flex items-start justify-between gap-4">
                      <span>
                        <span className="h-display text-[22px] block" style={{ letterSpacing: '-0.02em' }}>{t(p.nameKey, p.id)}</span>
                        <span className="text-[14px] text-ink-2">{t(p.blurbKey, p.blurb)}</span>
                      </span>
                      <span className="text-right rtl:text-left shrink-0">
                        <span className="num font-bold text-[20px] block">{p.price.toLocaleString('en-US')}</span>
                        <span className="text-[13px] text-ink-2">{t('onboarding.plan_per_month', 'EGP a month')}</span>
                      </span>
                    </span>
                    <span className="mt-4 grid gap-1.5 text-[14px]">
                      {p.feats.map(([key, fb]) => (
                        <span key={key} className="flex gap-2 items-start">
                          <CircleCheck size={16} className={`shrink-0 mt-0.5 ${on ? 'text-ok' : 'text-ink-2'}`} aria-hidden />
                          {t(key, fb)}
                        </span>
                      ))}
                    </span>
                  </button>
                )
              })}
            </div>
            {err.plan && <p className="text-[#a02a2a] font-semibold text-[14px] mt-3">{err.plan}</p>}
            <div className="mt-6 text-center">
              <button type="button" onClick={() => finish()} disabled={busy} className="min-h-11 px-3 font-semibold underline underline-offset-4 cursor-pointer">
                {t('onboarding.plan_later', 'Decide later')}
              </button>
              <p className="text-[14px] text-ink-2 mt-1">
                {t('onboarding.plan_later_note', 'You can pick a plan any time from your account. You need one before you book a session.')}
              </p>
            </div>
          </Section>
        )}
      </main>

      <div className="fixed bottom-0 inset-x-0 bg-paper border-t border-line z-30">
        <div className="mx-auto max-w-[760px] px-5 h-24 flex items-center justify-between">
          {step > 0 ? (
            <Btn variant="secondary" onClick={() => { setErr({}); setStep(step - 1) }}>
              <ArrowLeft size={18} aria-hidden /> {t('common.back', 'Back')}
            </Btn>
          ) : (
            <span />
          )}
          {planStep ? (
            <Btn onClick={continueWithPlan} disabled={busy}>
              {t('onboarding.plan_continue', 'Continue to payment')} <ArrowRight size={18} aria-hidden />
            </Btn>
          ) : done ? (
            <Btn onClick={onReviewContinue} disabled={busy}>
              {needsPlan
                ? t('onboarding.choose_plan', 'Choose my plan')
                : t('onboarding.go_my_specialists', 'See my specialists')} <ArrowRight size={18} aria-hidden />
            </Btn>
          ) : (
            <Btn onClick={next} disabled={busy}>
              {step === 3 ? t('onboarding.see_profile', 'See my profile') : t('onboarding.continue', 'Continue')} <ArrowRight size={18} aria-hidden />
            </Btn>
          )}
        </div>
      </div>
    </div>
  )
}

function Section({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <section>
      <h1 className="h-display text-[32px]">{title}</h1>
      <p className="text-ink-2 mt-2 mb-8">{sub}</p>
      {children}
    </section>
  )
}

function Row({ svc, Icon, head, lines }: { svc: 'move' | 'eat' | 'recover'; Icon: typeof Dumbbell; head: string; lines: string[] }) {
  const conf = (svc && SVC[svc]) || SVC.move
  return (
    <div className={`${conf.tint} rounded-2xl p-5 flex gap-4`}>
      <span className={`size-12 rounded-xl grid place-items-center shrink-0 ${conf.bg}`}>
        <Icon size={24} aria-hidden />
      </span>
      <div>
        <p className="label">{head}</p>
        {lines.filter(Boolean).map((l) => (
          <p key={l} className="font-semibold">
            {l}
          </p>
        ))}
      </div>
    </div>
  )
}
