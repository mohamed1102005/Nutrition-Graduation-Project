import { useEffect, useState, type FormEvent } from 'react'
import { Btn, Card, Field, PageHead, PasswordInput, inputCls } from '../ui'
import { api, getStoredUser } from '../api'
import { useLanguage } from '../context/LanguageContext'

// One account page for every role: profile, password, and (by role) specialist
// profile or subscription.

type Status = { kind: 'ok' | 'err'; text: string } | null

function StatusLine({ s }: { s: Status }) {
  if (!s) return null
  return (
    <p role="status" className={`mt-4 rounded-xl px-4 py-3 font-semibold ${s.kind === 'ok' ? 'bg-ok-tint' : 'bg-bad/10 text-bad'}`}>
      {s.text}
    </p>
  )
}

type SpForm = { bio: string; city: string; rateEgp: string; yearsExperience: string; languages: string; focusTags: string }

const tags = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean)

// A rate of 0 means "never set": show an empty field so the specialist has to type a real one.
const toForm = (s: any): SpForm => ({
  bio: s.bio || '',
  city: s.city || '',
  rateEgp: s.rateEgp > 0 ? String(s.rateEgp) : '',
  yearsExperience: String(s.yearsExperience ?? 0),
  languages: s.languages || '',
  focusTags: (s.focusTags || []).join(', '),
})

export default function Account() {
  const { t } = useLanguage()
  const role = getStoredUser()?.role as string | undefined
  const isSpecialist = role === 'specialist'
  const isClient = role === 'client'

  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [emailPw, setEmailPw] = useState('')
  const [profileMsg, setProfileMsg] = useState<Status>(null)

  const [pw, setPw] = useState({ current: '', next: '' })
  const [pwMsg, setPwMsg] = useState<Status>(null)

  // The rate starts empty, not 0: a rate that was never set must not be written back as 0 by a save.
  const [sp, setSp] = useState<SpForm>({ bio: '', city: '', rateEgp: '', yearsExperience: '', languages: '', focusTags: '' })
  const [spMsg, setSpMsg] = useState<Status>(null)

  // What the server last gave us. Only fields that differ from it are sent on save.
  const [saved, setSaved] = useState<{ name: string; email: string; sp: SpForm | null; isOrg: boolean } | null>(null)
  const [load, setLoad] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)

  const [sub, setSub] = useState<any>(null)
  const [subMsg, setSubMsg] = useState<Status>(null)

  useEffect(() => {
    let alive = true
    setLoad('loading')
    api
      .getAccount()
      .then((res) => {
        if (!alive) return
        const form = res.specialist ? toForm(res.specialist) : null
        setName(res.user.name)
        setEmail(res.user.email)
        if (form) setSp(form)
        setSaved({ name: res.user.name, email: res.user.email, sp: form, isOrg: Boolean(res.user.organizationId) })
        setLoad('ready')
      })
      .catch(() => alive && setLoad('error'))
    if (isClient) api.getCurrentSubscription().then((r) => alive && setSub(r.subscription)).catch(() => {})
    return () => {
      alive = false
    }
  }, [isClient, attempt])

  const disabled = load !== 'ready'
  const isOrgSpecialist = Boolean(saved?.isOrg)
  const emailChanged = saved !== null && email.trim().toLowerCase() !== saved.email.toLowerCase()

  const fail = (err: any): Status => {
    const code = err?.code
    const text =
      code === 'WRONG_PASSWORD'
        ? t('sec.wrong_pw', 'Your current password is incorrect.')
        : code === 'PASSWORD_REQUIRED'
          ? t('sec.email_pw_required', 'Enter your current password to change your email.')
          : code === 'SAME_PASSWORD'
            ? t('sec.same_pw', 'Choose a password different from the current one.')
            : code === 'TOO_MANY_ATTEMPTS'
              ? t('sec.too_many', 'Too many attempts. Try again in a few minutes.')
              : err?.message || t('account.error', 'Something went wrong. Please try again.')
    return { kind: 'err', text }
  }

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault()
    if (!saved) return
    const body: { name?: string; email?: string; currentPassword?: string } = {}
    if (name.trim() && name.trim() !== saved.name) body.name = name.trim()
    if (emailChanged) {
      if (!emailPw) return setProfileMsg({ kind: 'err', text: t('sec.email_pw_required', 'Enter your current password to change your email.') })
      body.email = email.trim()
      body.currentPassword = emailPw
    }
    if (Object.keys(body).length === 0) return setProfileMsg({ kind: 'err', text: t('sec.nothing_changed', 'Nothing to save: you have not changed anything.') })
    try {
      const res = await api.updateAccount(body)
      setSaved({ ...saved, name: res.user.name, email: res.user.email })
      setName(res.user.name)
      setEmail(res.user.email)
      setEmailPw('')
      setProfileMsg({ kind: 'ok', text: t('account.saved', 'Saved.') })
    } catch (err) {
      setProfileMsg(fail(err))
    }
  }

  const savePassword = async (e: FormEvent) => {
    e.preventDefault()
    if (pw.next.length < 8) return setPwMsg({ kind: 'err', text: t('account.pw_short', 'New password must be at least 8 characters.') })
    try {
      await api.changePassword(pw.current, pw.next)
      setPw({ current: '', next: '' })
      setPwMsg({ kind: 'ok', text: t('sec.pw_changed_all', 'Password changed. Your other devices were signed out.') })
    } catch (err) {
      setPwMsg(fail(err))
    }
  }

  const saveSpecialist = async (e: FormEvent) => {
    e.preventDefault()
    if (!saved?.sp) return
    const was = saved.sp
    const body: Record<string, unknown> = {}
    if (sp.bio !== was.bio) body.bio = sp.bio
    if (sp.city !== was.city) body.city = sp.city
    if (sp.languages !== was.languages) body.languages = sp.languages
    if (tags(sp.focusTags).join(',') !== tags(was.focusTags).join(',')) body.focusTags = tags(sp.focusTags)

    if (sp.yearsExperience.trim() !== was.yearsExperience.trim()) {
      const years = Number(sp.yearsExperience)
      if (sp.yearsExperience.trim() === '' || !Number.isInteger(years) || years < 0 || years > 70) {
        return setSpMsg({ kind: 'err', text: t('sec.years_range', 'Years of experience must be a whole number from 0 to 70.') })
      }
      body.yearsExperience = years
    }

    // Organization specialists are paid by their organization: the rate is not theirs to send.
    if (!isOrgSpecialist && sp.rateEgp.trim() !== was.rateEgp.trim()) {
      const rate = Number(sp.rateEgp)
      if (sp.rateEgp.trim() === '' || !Number.isInteger(rate) || rate < 1) {
        return setSpMsg({ kind: 'err', text: t('sec.rate_min', 'Enter a session rate of at least 1 EGP.') })
      }
      body.rateEgp = rate
    }

    if (Object.keys(body).length === 0) return setSpMsg({ kind: 'err', text: t('sec.nothing_changed', 'Nothing to save: you have not changed anything.') })
    try {
      const res = await api.updateSpecialistProfile(body)
      const form = toForm(res.specialist)
      setSp(form)
      setSaved({ ...saved, sp: form })
      setSpMsg({ kind: 'ok', text: t('account.saved', 'Saved.') })
    } catch (err) {
      setSpMsg(fail(err))
    }
  }

  const cancelSub = async () => {
    try {
      await api.cancelSubscription()
      setSub(null)
      setSubMsg({ kind: 'ok', text: t('account.sub_cancelled', 'Subscription cancelled.') })
    } catch (err) {
      setSubMsg(fail(err))
    }
  }

  return (
    <div className="max-w-2xl">
      <PageHead title={t('account.title', 'Account')} sub={t('account.sub', 'Manage your details and security.')} />

      {load === 'error' && (
        <div role="alert" className="mb-6 rounded-2xl bg-bad/10 text-bad px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <p className="font-semibold">{t('sec.load_failed', 'We could not load your account. Check your connection and try again.')}</p>
          <Btn variant="secondary" onClick={() => setAttempt((n) => n + 1)}>{t('sec.retry', 'Try again')}</Btn>
        </div>
      )}

      <Card className="p-6 mb-6">
        <h2 className="h-display text-[20px] mb-4">{t('account.profile', 'Profile')}</h2>
        <form onSubmit={saveProfile} className="space-y-4">
         <fieldset disabled={disabled} className="space-y-4 min-w-0 border-0 p-0 m-0">
          <Field label={t('account.name', 'Full name')}>
            {(p) => <input {...p} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label={t('auth.email', 'Email')}>
            {(p) => <input {...p} type="email" className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          {emailChanged && (
            <Field label={t('sec.email_pw', 'Current password (needed to change your email)')}>
              {(p) => <PasswordInput {...p} autoComplete="current-password" value={emailPw} onChange={(e) => setEmailPw(e.target.value)} />}
            </Field>
          )}
          <Btn type="submit" disabled={disabled}>{t('account.save', 'Save changes')}</Btn>
         </fieldset>
          <StatusLine s={profileMsg} />
        </form>
      </Card>

      <Card className="p-6 mb-6">
        <h2 className="h-display text-[20px] mb-4">{t('account.password', 'Change password')}</h2>
        <form onSubmit={savePassword} className="space-y-4">
         <fieldset disabled={disabled} className="space-y-4 min-w-0 border-0 p-0 m-0">
          <Field label={t('account.current_pw', 'Current password')}>
            {(p) => <PasswordInput {...p} autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />}
          </Field>
          <Field label={t('account.new_pw', 'New password')}>
            {(p) => <PasswordInput {...p} autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />}
          </Field>
          <Btn type="submit" disabled={disabled}>{t('account.update_pw', 'Update password')}</Btn>
         </fieldset>
          <StatusLine s={pwMsg} />
        </form>
      </Card>

      {isSpecialist && (
        <Card className="p-6 mb-6">
          <h2 className="h-display text-[20px] mb-4">{t('account.specialist', 'Public profile')}</h2>
          <form onSubmit={saveSpecialist} className="space-y-4">
           <fieldset disabled={disabled} className="space-y-4 min-w-0 border-0 p-0 m-0">
            <Field label={t('account.bio', 'Bio')}>
              {(p) => <textarea {...p} rows={4} className={`${inputCls} h-auto py-3`} value={sp.bio} onChange={(e) => setSp({ ...sp, bio: e.target.value })} />}
            </Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label={t('account.city', 'City')}>
                {(p) => <input {...p} className={inputCls} value={sp.city} onChange={(e) => setSp({ ...sp, city: e.target.value })} />}
              </Field>
              {isOrgSpecialist ? (
                <div>
                  <p className="font-semibold mb-1.5">{t('account.rate', 'Session rate (EGP)')}</p>
                  <p className="text-ink-2 text-[15px]">{t('sec.rate_org', 'Your organization pays you, so you do not set a session rate.')}</p>
                </div>
              ) : (
                <Field label={t('account.rate', 'Session rate (EGP)')}>
                  {(p) => <input {...p} type="number" min={1} step={1} inputMode="numeric" className={inputCls} value={sp.rateEgp} onChange={(e) => setSp({ ...sp, rateEgp: e.target.value })} />}
                </Field>
              )}
              <Field label={t('account.years', 'Years of experience')}>
                {(p) => <input {...p} type="number" min={0} className={inputCls} value={sp.yearsExperience} onChange={(e) => setSp({ ...sp, yearsExperience: e.target.value })} />}
              </Field>
              <Field label={t('account.languages', 'Languages')}>
                {(p) => <input {...p} className={inputCls} value={sp.languages} onChange={(e) => setSp({ ...sp, languages: e.target.value })} />}
              </Field>
            </div>
            <Field label={t('account.focus', 'Focus areas (comma separated)')}>
              {(p) => <input {...p} className={inputCls} value={sp.focusTags} onChange={(e) => setSp({ ...sp, focusTags: e.target.value })} />}
            </Field>
            {!isOrgSpecialist && saved?.sp && saved.sp.rateEgp === '' && (
              <p className="text-ink-2 text-[15px]">{t('sec.rate_unset', 'You have not set a rate yet. Clients cannot book you until you do.')}</p>
            )}
            <Btn type="submit" disabled={disabled}>{t('account.save', 'Save changes')}</Btn>
           </fieldset>
            <StatusLine s={spMsg} />
          </form>
        </Card>
      )}

      {isClient && (
        <Card className="p-6">
          <h2 className="h-display text-[20px] mb-2">{t('account.subscription', 'Subscription')}</h2>
          {sub ? (
            <>
              <p className="text-ink-2">
                {sub.planName} · {sub.priceEgp} EGP
                {sub.source === 'organization' && sub.organizationName ? ` · ${t('account.sponsored_by', 'Sponsored by')} ${sub.organizationName}` : ''}
              </p>
              {sub.source !== 'organization' && (
                <Btn variant="secondary" className="mt-4" onClick={cancelSub}>{t('account.cancel_sub', 'Cancel subscription')}</Btn>
              )}
            </>
          ) : (
            <>
              <p className="text-ink-2">{t('account.no_sub', 'You have no active subscription. You need one to book sessions.')}</p>
              <Btn className="mt-4" to="/app/bookings/checkout">{t('account.choose_plan', 'Choose a plan')}</Btn>
            </>
          )}
          <StatusLine s={subMsg} />
        </Card>
      )}
    </div>
  )
}
