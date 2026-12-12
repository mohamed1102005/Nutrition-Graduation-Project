import { useState, useEffect } from 'react'
import {
  Users,
  UserPlus,
  Plus,
  AlertCircle,
  CheckCircle2,
  Mail,
  Dumbbell,
  Apple,
  HeartPulse,
  Lock,
  RefreshCw,
  Copy,
  Check,
} from 'lucide-react'
import { Card, PageHead, Btn, Dialog, Field, inputCls, Skeleton, EmptyState } from '../../ui'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

interface OrgSpecialist {
  specialistId: number
  name: string
  email: string
  type: string
  field: 'Move' | 'Eat' | 'Recover'
  bio?: string
  credentials?: string
  active?: boolean
  suspendedByPlatform?: boolean
  pendingFirstLogin?: boolean
  activeClientCount: number
}

/**
 * Org Specialists Roster (/app/org/specialists)
 *
 * Provides organization administrators with specialist oversight:
 * - View existing internal organization specialists (trainers, dietitians, therapists)
 * - Monitor active client caseload per specialist
 * - Add a new specialist; the server makes a one-time temporary password (the admin never
 *   chooses one), and the specialist must replace it at first sign-in
 */
export default function OrgSpecialists() {
  const { t } = useLanguage()
  const [specialists, setSpecialists] = useState<OrgSpecialist[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Add Specialist Modal State
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [type, setType] = useState<'trainer' | 'nutritionist' | 'physical_therapist'>('trainer')
  const [bio, setBio] = useState('')
  const [credentials, setCredentials] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  // Created Specialist Confirmation Dialog State
  const [createdSpecInfo, setCreatedSpecInfo] = useState<{
    name: string
    email: string
    password: string
    field: string
    reset?: boolean
  } | null>(null)
  const [copiedPass, setCopiedPass] = useState(false)
  const [copyError, setCopyError] = useState(false)

  // Success Toast
  const [successToast, setSuccessToast] = useState<string | null>(null)

  const showToast = (msg: string) => {
    setSuccessToast(msg)
    setTimeout(() => setSuccessToast(null), 3500)
  }

  const loadSpecialists = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.getOrgSpecialists()
      setSpecialists(res?.specialists || [])
    } catch (err: any) {
      console.error('Failed to load organization specialists:', err)
      setError(err?.message || 'Could not load organization specialists.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadSpecialists()
  }, [])

  // Deactivating cancels the specialist's upcoming sessions and ends their assignments,
  // so it asks first; reactivating is harmless and does not.
  const [togglingId, setTogglingId] = useState<number | null>(null)
  const toggleActive = async (sp: OrgSpecialist) => {
    const turnOff = sp.active !== false
    if (
      turnOff &&
      !window.confirm(
        t('org.deactivate_confirm', 'Deactivate {name}? Their upcoming sessions are cancelled and their members are unassigned.').replace('{name}', sp.name)
      )
    ) {
      return
    }
    setTogglingId(sp.specialistId)
    try {
      const res = await api.setOrgSpecialistActive(sp.specialistId, !turnOff)
      showToast(
        turnOff
          ? t('org.deactivated_toast', '{name} was deactivated. {n} session(s) cancelled.').replace('{name}', sp.name).replace('{n}', String(res.cancelledSessions))
          : t('org.reactivated_toast', '{name} is available again.').replace('{name}', sp.name)
      )
      loadSpecialists()
    } catch (err: any) {
      setError(err?.message || t('org.toggle_failed', 'Could not change this specialist.'))
    } finally {
      setTogglingId(null)
    }
  }

  const handleCreateSpecialist = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreateError(null)

    if (!name.trim() || !email.trim()) {
      setCreateError(t('orgp.fill_required', 'Please fill out all required fields.'))
      return
    }

    setCreating(true)
    try {
      const created = await api.createOrgSpecialist({
        name: name.trim(),
        email: email.trim(),
        type,
        bio: bio.trim() || undefined,
        credentials: credentials.trim() || undefined,
      })

      // Store created info to present the credentials confirmation dialog
      const fieldName =
        type === 'trainer' ? 'Move' : type === 'nutritionist' ? 'Eat' : 'Recover'

      setCreatedSpecInfo({
        name: name.trim(),
        email: email.trim(),
        password: created.temporaryPassword,
        field: fieldName,
      })
      setCopyError(false)

      // Reset form fields
      setName('')
      setEmail('')
      setType('trainer')
      setBio('')
      setCredentials('')
      setCreateOpen(false)

      showToast(t('orgp.created_toast', 'Specialist created successfully and auto-approved.'))
      loadSpecialists()
    } catch (err: any) {
      setCreateError(err?.message || t('orgp.create_failed', 'Failed to create specialist.'))
    } finally {
      setCreating(false)
    }
  }

  const copyPassword = async () => {
    if (!createdSpecInfo?.password) return
    try {
      await navigator.clipboard.writeText(createdSpecInfo.password)
      setCopyError(false)
      setCopiedPass(true)
      setTimeout(() => setCopiedPass(false), 2500)
    } catch {
      // Blocked clipboard: say so. The password is on screen and can be selected by hand.
      setCopiedPass(false)
      setCopyError(true)
    }
  }

  // A forgotten password: a new one-time password, same rules (the server refuses while members are assigned).
  const resetPassword = async (sp: OrgSpecialist) => {
    if (!window.confirm(t('orgp.reset_confirm', 'Reset the password for {name}? They must choose a new one the next time they sign in.').replace('{name}', sp.name))) return
    setTogglingId(sp.specialistId)
    try {
      const res = await api.resetOrgSpecialistPassword(sp.specialistId)
      setCopyError(false)
      setCreatedSpecInfo({ name: sp.name, email: sp.email, password: res.temporaryPassword, field: sp.field, reset: true })
      loadSpecialists()
    } catch (err: any) {
      setError(err?.message || t('orgp.reset_failed', 'Could not reset the password.'))
    } finally {
      setTogglingId(null)
    }
  }

  const getPillarIcon = (field: string) => {
    switch (field) {
      case 'Move':
        return <Dumbbell size={18} />
      case 'Eat':
        return <Apple size={18} />
      case 'Recover':
        return <HeartPulse size={18} />
      default:
        return <Users size={18} />
    }
  }

  const getPillarBadge = (field: string) => {
    switch (field) {
      case 'Move':
        return 'bg-move-tint text-move border-move/20'
      case 'Eat':
        return 'bg-eat-tint text-eat border-eat/20'
      case 'Recover':
        return 'bg-recover-tint text-recover border-recover/20'
      default:
        return 'bg-sand text-ink border-line'
    }
  }

  const getRoleLabel = (type: string) => {
    switch (type) {
      case 'trainer':
        return 'Personal Trainer & Coach'
      case 'nutritionist':
        return 'Dietitian & Nutritionist'
      case 'physical_therapist':
        return 'Physical Therapist'
      default:
        return type
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="h-display text-[22px] sm:text-[24px] text-ink">
            {t('org.specialists_title', 'Organization Specialists')}
          </h2>
          <p className="text-sm text-ink-2 mt-1">
            {t('org.specialists_sub', 'Dedicated trainers, nutritionists, and physical therapists affiliated with your organization.')}
          </p>
        </div>

        <Btn
          onClick={() => {
            setCreateError(null)
            setCreateOpen(true)
          }}
          className="gap-2 self-start sm:self-auto shrink-0"
        >
          <Plus size={18} /> {t('org.add_specialist', 'Add Specialist')}
        </Btn>
      </div>

      {/* Success Toast */}
      {successToast && (
        <div className="p-3.5 rounded-xl bg-ok/10 border border-ok/20 text-ok text-sm font-semibold flex items-center gap-2 animate-in fade-in">
          <CheckCircle2 size={18} className="shrink-0" />
          <span>{successToast}</span>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle size={18} className="shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
          <Btn variant="secondary" onClick={loadSpecialists} className="text-xs h-8">
            Retry
          </Btn>
        </div>
      )}

      {/* Specialists Grid */}
      {loading ? (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-5">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-56 rounded-2xl" />
          ))}
        </div>
      ) : specialists.length === 0 ? (
        <Card className="p-10 text-center">
          <EmptyState
            title="No organization specialists yet"
            text="Add your internal personal trainers, clinical dietitians, or physical therapists to start assigning them to your members."
          />
          <Btn
            onClick={() => setCreateOpen(true)}
            className="mt-6 gap-2"
          >
            <Plus size={18} /> Add First Specialist
          </Btn>
        </Card>
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-5">
          {specialists.map((sp) => (
            <Card key={sp.specialistId} className="p-6 flex flex-col justify-between transition-colors">
              <div>
                {/* Pillar Tag & Caseload */}
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border ${getPillarBadge(
                      sp.field
                    )}`}
                  >
                    {getPillarIcon(sp.field)}
                    <span>{sp.field}</span>
                  </span>

                  <span className="text-xs font-semibold text-ink-2 bg-sand px-2.5 py-1 rounded-full">
                    {sp.activeClientCount}{' '}
                    {sp.activeClientCount === 1 ? 'client' : 'clients'}
                  </span>
                </div>

                {/* Name & Title */}
                <h2 className="text-lg font-bold text-ink leading-tight">{sp.name}</h2>
                <p className="text-xs font-medium text-ink-2 mt-0.5">
                  {getRoleLabel(sp.type)}
                </p>

                {/* Email */}
                <div className="flex items-center gap-1.5 text-xs text-ink-2 mt-3 pt-3 border-t border-line">
                  <Mail size={14} className="shrink-0" />
                  <span className="truncate">{sp.email}</span>
                </div>

                {/* Bio / Credentials Preview */}
                {sp.bio && (
                  <p className="text-xs text-ink-2 mt-2.5 line-clamp-3 leading-relaxed">
                    {sp.bio}
                  </p>
                )}
              </div>

              {/* Status footer */}
              <div className="mt-5 pt-3 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs">
                {sp.suspendedByPlatform ? (
                  <span className="inline-flex flex-col text-bad font-semibold">
                    {t('orgp.platform_suspended', 'Suspended by Rebound')}
                    <span className="font-normal text-ink-2">{t('orgp.platform_suspended_note', 'Only the Rebound team can lift this. Contact support.')}</span>
                  </span>
                ) : sp.active === false ? (
                  <span className="inline-flex items-center gap-1 text-bad font-semibold">{t('org.spec_inactive', 'Deactivated')}</span>
                ) : sp.pendingFirstLogin ? (
                  <span className="inline-flex items-center gap-1 text-warn font-semibold">{t('orgp.pending_first_login', 'Waiting for first sign-in')}</span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-ok font-semibold">
                    <CheckCircle2 size={14} /> {t('org.spec_active', 'Available for booking')}
                  </span>
                )}
                <div className="flex items-center gap-2">
                  <Btn
                    variant="secondary"
                    className="text-xs h-8 px-3"
                    disabled={togglingId === sp.specialistId || Boolean(sp.suspendedByPlatform)}
                    onClick={() => resetPassword(sp)}
                  >
                    {t('orgp.reset_password', 'Reset password')}
                  </Btn>
                  <Btn
                    variant="secondary"
                    className="text-xs h-8 px-3"
                    disabled={togglingId === sp.specialistId || Boolean(sp.suspendedByPlatform)}
                    onClick={() => toggleActive(sp)}
                  >
                    {sp.active === false ? t('org.spec_activate', 'Reactivate') : t('org.spec_deactivate', 'Deactivate')}
                  </Btn>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Add Specialist Modal */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('org.add_spec_title', 'Add Organization Specialist')}
      >
        <form onSubmit={handleCreateSpecialist} className="space-y-4 pt-1">
          <p className="text-sm text-ink-2">
            {t('org.add_spec_desc', 'Register a coach or clinician affiliated with your organization. They are automatically approved and receive upcoming schedule booking slots immediately.')}
          </p>

          {createError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
              <AlertCircle size={16} className="shrink-0 mt-0.5 text-red-600" />
              <span>{createError}</span>
            </div>
          )}

          <Field label={t('org.legal_name_label', 'Full Legal Name')}>
            {(p) => (
              <input
                {...p}
                className={inputCls}
                placeholder={t('org.legal_name_ph', 'e.g. Dr. Tarek Mansour')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            )}
          </Field>

          <Field
            label={t('org.spec_email_label', 'Specialist Email')}
            helper={t('orgp.email_helper', 'Their own email address. You cannot use your own.')}
          >
            {(p) => (
              <input
                {...p}
                type="email"
                className={inputCls}
                placeholder="specialist@apex.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            )}
          </Field>

          <p className="text-xs text-ink-2 p-3 rounded-xl bg-sand/60 border border-line leading-relaxed">
            {t('orgp.no_password_note', 'You do not choose a password. Rebound makes a one-time temporary password and shows it once; the specialist must replace it the first time they sign in.')}
          </p>

          <Field label={t('org.pillar_label', 'Pillar & Discipline')}>
            {(p) => (
              <select
                {...p}
                className={inputCls}
                value={type}
                onChange={(e) =>
                  setType(e.target.value as 'trainer' | 'nutritionist' | 'physical_therapist')
                }
              >
                <option value="trainer">{t('org.pillar_trainer', 'Move: Personal Trainer & Coach')}</option>
                <option value="nutritionist">{t('org.pillar_nutritionist', 'Eat: Dietitian & Nutritionist')}</option>
                <option value="physical_therapist">{t('org.pillar_pt', 'Recover: Physical Therapist')}</option>
              </select>
            )}
          </Field>

          <Field label={t('org.creds_label', 'Credentials & Licensure (Optional)')}>
            {(p) => (
              <input
                {...p}
                className={inputCls}
                placeholder={t('org.creds_ph', 'e.g. BSc Physiotherapy, CSCS Certified')}
                value={credentials}
                onChange={(e) => setCredentials(e.target.value)}
              />
            )}
          </Field>

          <Field label={t('org.bio_label', 'Professional Bio (Optional)')}>
            {(p) => (
              <textarea
                {...p}
                rows={2}
                className={`${inputCls} h-auto py-2`}
                placeholder={t('org.bio_ph', 'Brief introduction or coaching philosophy...')}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
              />
            )}
          </Field>

          <div className="flex justify-end gap-2.5 pt-3">
            <Btn
              type="button"
              variant="secondary"
              onClick={() => setCreateOpen(false)}
              disabled={creating}
            >
              {t('common.cancel', 'Cancel')}
            </Btn>
            <Btn type="submit" disabled={creating}>
              {creating ? t('org.creating_spec_btn', 'Creating Specialist...') : t('org.create_spec_btn', 'Create Specialist')}
            </Btn>
          </div>
        </form>
      </Dialog>

      {/* Post-Creation Temporary Password Confirmation Dialog */}
      <Dialog
        open={Boolean(createdSpecInfo)}
        onClose={() => setCreatedSpecInfo(null)}
        title={createdSpecInfo?.reset ? t('orgp.reset_title', 'New temporary password') : t('org.created_title', 'Specialist Created Successfully')}
      >
        <div className="space-y-4 pt-1">
          <div className="size-12 rounded-2xl bg-ok/10 text-ok flex items-center justify-center mx-auto mb-2">
            <CheckCircle2 size={28} />
          </div>

          <p className="text-center text-sm text-ink-2">
            {createdSpecInfo?.reset
              ? t('orgp.reset_desc', 'A new one-time password was made for {name}.').replace('{name}', createdSpecInfo?.name ?? '')
              : t('org.created_desc', '{name} has been added as a {field} specialist under your organization.')
                  .replace('{name}', createdSpecInfo?.name ?? '')
                  .replace('{field}', createdSpecInfo?.field ?? '')}
          </p>

          <div className="p-4 rounded-xl bg-paper border border-line space-y-3">
            <div>
              <span className="text-[12px] font-bold text-ink-2 block">
                {t('org.login_email_label', 'Login Email')}
              </span>
              <span className="text-sm font-semibold text-ink select-all">
                {createdSpecInfo?.email}
              </span>
            </div>

            <div>
              <span className="text-[12px] font-bold text-ink-2 block mb-1">
                {t('orgp.one_time_label', 'One-time temporary password')}
              </span>
              <div className="flex items-center justify-between gap-2 bg-white p-2.5 rounded-lg border border-line">
                <span className="font-mono text-sm font-bold text-ink select-all">
                  {createdSpecInfo?.password}
                </span>
                <button
                  type="button"
                  onClick={copyPassword}
                  className="p-1 text-ink-2 hover:text-ink text-xs font-semibold inline-flex items-center gap-1"
                >
                  {copiedPass ? (
                    <>
                      <Check size={14} className="text-ok" /> {t('common.copied', 'Copied')}
                    </>
                  ) : (
                    <>
                      <Copy size={14} /> {t('common.copy', 'Copy')}
                    </>
                  )}
                </button>
              </div>
              {copyError && (
                <p role="alert" className="text-xs font-semibold text-bad mt-1.5">
                  {t('orgp.copy_failed', 'Could not copy automatically. Select the password and copy it by hand.')}
                </p>
              )}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs leading-relaxed flex items-start gap-2">
            <Lock size={16} className="shrink-0 mt-0.5" />
            <span>
              {t('orgp.creds_notice', 'This password is shown once and cannot be looked up again. Give it to the specialist privately. They must replace it the first time they sign in, so you will never know their real password. You can assign members to them once they have.')}
            </span>
          </div>

          <div className="pt-2">
            <Btn
              onClick={() => setCreatedSpecInfo(null)}
              className="w-full"
            >
              {t('common.done', 'Done')}
            </Btn>
          </div>
        </div>
      </Dialog>
    </div>
  )
}

