import { useEffect, useState } from 'react'
import {
  Clock,
  ShieldCheck,
  ShieldAlert,
  FileText,
  CheckCircle2,
  RefreshCw,
  LogOut,
  Mail,
  Building2,
  Calendar,
  AlertTriangle,
} from 'lucide-react'
import { Btn, Card, Tag } from '../../ui'
import { api, removeToken } from '../../api'
import { useLanguage } from '../../context/LanguageContext'
import { routeUrl } from '../../basePath'

interface WaitingForApprovalProps {
  user: any
  onApproved?: () => void
}

export default function WaitingForApproval({ user, onApproved }: WaitingForApprovalProps) {
  const { t } = useLanguage()
  const [checking, setChecking] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)

  const isRejected = user?.approvalStatus === 'rejected'

  // Check quietly every 15 seconds so the page opens by itself once an admin approves.
  useEffect(() => {
    if (isRejected) return
    const timer = setInterval(() => {
      api.getMe().then((u) => { if (u?.approvalStatus === 'approved') onApproved?.() }).catch(() => {})
    }, 15000)
    return () => clearInterval(timer)
  }, [isRejected, onApproved])

  const checkStatus = async () => {
    setChecking(true)
    setStatusMsg(null)
    try {
      const refreshedUser = await api.getMe()
      if (refreshedUser?.approvalStatus === 'approved') {
        setStatusMsg('Congratulations! Your account has been approved.')
        if (onApproved) {
          onApproved()
        } else {
          window.location.reload()
        }
      } else if (refreshedUser?.approvalStatus === 'rejected') {
        setStatusMsg('Application status: Rejected. Please contact compliance.')
      } else {
        setStatusMsg('Application is still in review by the medical compliance team.')
      }
    } catch {
      setStatusMsg('Unable to refresh status right now. Please try again.')
    } finally {
      setChecking(false)
    }
  }

  const handleLogout = () => {
    removeToken()
    window.location.href = routeUrl('/login')
  }

  const roleLabel =
    user?.type === 'physical_therapist'
      ? 'Physical Therapist'
      : user?.type === 'nutritionist'
      ? 'Clinical Dietitian'
      : 'Personal Trainer'

  const svcType =
    user?.type === 'physical_therapist'
      ? 'recover'
      : user?.type === 'nutritionist'
      ? 'eat'
      : 'move'

  // Only what the applicant really submitted: no invented files.
  const docs: any[] = Array.isArray(user?.documents) ? user.documents : []
  const [savedRate, setSavedRate] = useState<number | null>(null)
  const [rateInput, setRateInput] = useState('')
  const [rateErr, setRateErr] = useState('')
  const rate = savedRate ?? (Number(user?.rateEgp) || 0)
  const years = Number(user?.yearsExperience) || 0
  const needsRate = !isRejected && rate <= 0

  return (
    <div className="max-w-3xl mx-auto py-8 px-4 sm:px-6">
      {/* Top Status Header */}
      <Card className="p-6 sm:p-8 mb-6 border-line relative overflow-hidden">
        <div
          className={`absolute top-0 left-0 right-0 h-1.5 ${
            isRejected ? 'bg-[#a02a2a]' : 'bg-[#e07a38]'
          }`}
        />

        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-3">
            <div
              className={`size-12 rounded-2xl flex items-center justify-center shrink-0 ${
                isRejected
                  ? 'bg-bad-tint text-[#a02a2a]'
                  : 'bg-warn-tint text-[#8c4e00]'
              }`}
            >
              {isRejected ? <ShieldAlert size={26} /> : <Clock size={26} />}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] font-bold capitalize ${
                    isRejected
                      ? 'bg-bad-tint text-[#a02a2a] border border-[#a02a2a]/20'
                      : 'bg-warn-tint text-[#8c4e00] border border-[#8c4e00]/20'
                  }`}
                >
                  {isRejected ? t('waiting_approval.badge_revision', 'Needs Revision') : t('waiting_approval.badge_waiting', 'Waiting for Approval')}
                </span>
                <Tag svc={svcType}>{roleLabel}</Tag>
              </div>
              <h2 className="h-display text-[22px] sm:text-[24px] mt-1 text-ink">
                {isRejected ? t('waiting_approval.title_rejected', 'Application Not Approved') : t('waiting_approval.title_pending', 'Your account is under review')}
              </h2>
            </div>
          </div>
        </div>

        <p className="text-ink-2 text-[15px] sm:text-[16px] leading-relaxed mb-6">
          {isRejected
            ? t('waiting_approval.desc_rejected', 'Our clinical compliance team reviewed your submitted documents and could not verify your syndicate registration or credentials. Please review the details below or contact our team.')
            : t('waiting_approval.desc_pending', 'Thank you for applying to join Rebound. We verify the identity, medical syndicate license, and degree qualifications of every practitioner before granting access to patient charts and booking tools.')}
        </p>

        {/* Verification Progress Tracker */}
        <div className="bg-sand/60 border border-line rounded-2xl p-5 mb-6">
          <p className="font-bold text-[14px] text-ink mb-3 text-xs">
            {t('waiting_approval.timeline_title', 'Licensing & Review Timeline')}
          </p>
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 size={20} className="text-[#1d6b3d] shrink-0 mt-0.5" />
              <div>
                <p className="text-[14px] font-bold text-ink">Application & Credentials Submitted</p>
                <p className="text-[13px] text-ink-2">
                  Dossier received with legal identification and credentials.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div
                className={`size-5 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                  isRejected ? 'bg-[#a02a2a] text-white' : 'bg-[#e07a38] text-white'
                }`}
              >
                {isRejected ? <AlertTriangle size={12} /> : <div className="size-2 bg-white rounded-full" />}
              </div>
              <div>
                <p className="text-[14px] font-bold text-ink">
                  {isRejected ? 'Compliance Verification Flagged' : 'Medical Board Verification (In Progress)'}
                </p>
                <p className="text-[13px] text-ink-2">
                  {isRejected
                    ? 'Our compliance director flagged issues with the credentials. See email for feedback.'
                    : 'Our clinical team is checking your Syndicate registration and practice certificates against Egyptian official health registries (typically 24–48 hours).'}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 opacity-60">
              <div className="size-5 rounded-full border-2 border-line bg-paper flex items-center justify-center shrink-0 mt-0.5" />
              <div>
                <p className="text-[14px] font-bold text-ink">Clinical Workspace Activation</p>
                <p className="text-[13px] text-ink-2">
                  Patient care roster, video consultation rooms, and calendar slots become available automatically once approved.
                </p>
              </div>
            </div>
          </div>
        </div>

        {needsRate && (
          <div role="alert" className="mb-6 rounded-2xl border border-[#8c4e00]/30 bg-warn-tint p-5">
            <p className="font-bold text-[14px] text-[#7a5200] flex items-center gap-2">
              <AlertTriangle size={16} aria-hidden /> {t('wpc.wa_blocker_title', 'Set your session rate to be approved')}
            </p>
            <p className="text-[13px] text-[#7a5200] mt-1">{t('wpc.wa_blocker_body', 'Your session rate is not set. We cannot approve an account that clients could book for free. Add your rate in Account, then your application can move forward.')}</p>
            <form
              className="mt-3 flex flex-wrap items-end gap-2"
              onSubmit={async (e) => {
                e.preventDefault()
                const n = Number(rateInput)
                if (!Number.isInteger(n) || n < 1) return setRateErr(t('wpc.wa_rate_invalid', 'Enter a whole number of EGP, 1 or more.'))
                setRateErr('')
                try {
                  await api.updateSpecialistProfile({ rateEgp: n })
                  setSavedRate(n)
                } catch (err: any) {
                  setRateErr(err?.message || t('wpc.wa_rate_failed', 'Could not save your rate. Please try again.'))
                }
              }}
            >
              <label className="text-[12px] font-semibold text-[#7a5200]">
                {t('wpc.wa_rate_label', 'Session rate (EGP)')}
                <input inputMode="numeric" className="block mt-1 h-11 w-36 rounded-xl border border-line bg-white px-3 text-[15px] text-ink num" value={rateInput} onChange={(e) => setRateInput(e.target.value.replace(/\D/g, '').slice(0, 6))} />
              </label>
              <Btn type="submit">{t('wpc.wa_blocker_link', 'Save rate')}</Btn>
              {rateErr && <p role="alert" className="basis-full text-[12px] font-semibold text-bad">{rateErr}</p>}
            </form>
          </div>
        )}

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Btn onClick={checkStatus} disabled={checking}>
            <RefreshCw size={18} className={checking ? 'animate-spin' : ''} />
            {checking ? 'Checking Status...' : 'Check Approval Status'}
          </Btn>
          <Btn variant="secondary" onClick={handleLogout}>
            <LogOut size={18} /> Log out
          </Btn>
        </div>

        {statusMsg && (
          <div className="mt-4 p-3 rounded-xl bg-paper border border-line text-[14px] font-medium text-ink flex items-center gap-2">
            <span className="size-2 rounded-full bg-ink" aria-hidden />
            {statusMsg}
          </div>
        )}
      </Card>

      {/* Submitted Dossier Details Card */}
      <Card className="p-6 sm:p-7 border-line">
        <h2 className="font-bold text-[18px] text-ink mb-4 flex items-center gap-2">
          <FileText size={20} className="text-ink-2" />
          Submitted Application Dossier
        </h2>

        <div className="grid sm:grid-cols-2 gap-4 pb-5 border-b border-line text-[14px]">
          <div>
            <p className="text-ink-2 text-xs font-semibold">Practitioner Name</p>
            <p className="font-bold text-ink text-[16px] mt-0.5">{user?.name || 'Dr. Specialist'}</p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">Account Email</p>
            <p className="font-medium text-ink mt-0.5">{user?.email || 'N/A'}</p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">National ID / Passport</p>
            <p className="font-mono font-medium text-ink mt-0.5">{user?.nationalId || t('wpc.wa_not_provided', 'Not provided')}</p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">Syndicate License ID</p>
            <p className="font-mono font-medium text-ink mt-0.5">{user?.syndicateId || t('wpc.wa_not_provided', 'Not provided')}</p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">Practice City & Experience</p>
            <p className="font-medium text-ink mt-0.5">
              {[user?.city, years > 0 ? t('wpc.wa_years', '{n} years experience').replace('{n}', String(years)) : ''].filter(Boolean).join(' · ') || t('wpc.wa_not_provided', 'Not provided')}
            </p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">Standard Session Rate</p>
            <p className="font-bold text-ink mt-0.5">
              {rate > 0 ? t('wpc.wa_rate', '{rate} EGP / session').replace('{rate}', String(rate)) : t('wpc.wa_not_set', 'Not set yet')}
            </p>
          </div>
        </div>

        {/* Attached Documents */}
        <div className="pt-4">
          <p className="text-ink-2 text-xs font-semibold mb-3">Submitted Legal Documents</p>
          {docs.length === 0 && <p className="text-[13px] text-ink-2">{t('wpc.wa_no_docs', 'No documents on file')}</p>}
          <div className="grid sm:grid-cols-2 gap-2.5">
            {docs.map((doc: any, i: number) => (
              <div
                key={i}
                className="flex items-center gap-3 p-3 rounded-xl border border-line bg-paper"
              >
                <FileText size={18} className="text-ink-2 shrink-0" />
                <div className="overflow-hidden">
                  <p className="font-semibold text-[13px] text-ink truncate">{doc.name || 'Document'}</p>
                  <p className="text-[11px] text-ink-2">{doc.size ? `${doc.size} · ` : ''}Under Review</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Clinical compliance contact prompt */}
        <div className="mt-6 pt-4 border-t border-line flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-[13px] text-ink-2">
          <span>Need to update your license documents or have questions?</span>
          <a
            href="mailto:compliance@rebound.eg?subject=Specialist%20Verification%20Inquiry"
            className="inline-flex items-center gap-1.5 font-bold text-ink hover:underline underline-offset-4"
          >
            <Mail size={15} /> compliance@rebound.eg
          </a>
        </div>
      </Card>
    </div>
  )
}
