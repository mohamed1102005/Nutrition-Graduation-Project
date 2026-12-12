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
  // The live application (status, the reviewer's reason, what blocks approval). The `user` prop is only
  // what was true when the page opened, so everything that can change comes from here.
  const [app, setApp] = useState<any>(null)
  const [resubmitting, setResubmitting] = useState(false)

  const status: string = app?.approvalStatus ?? user?.approvalStatus ?? 'pending'
  const isRejected = status === 'rejected'

  const refresh = async () => {
    const res = await api.getSpecialistApplication()
    setApp(res.application)
    if (res.application.approvalStatus === 'approved') {
      if (onApproved) onApproved()
      else window.location.reload()
    }
    return res.application
  }

  // Check quietly every 15 seconds so the page follows the review: approved opens the workspace,
  // rejected shows the reason.
  useEffect(() => {
    refresh().catch(() => {})
    const timer = setInterval(() => { refresh().catch(() => {}) }, 15000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const checkStatus = async () => {
    setChecking(true)
    setStatusMsg(null)
    try {
      const a = await refresh()
      if (a.approvalStatus === 'approved') setStatusMsg(t('qas.wa_msg_approved', 'Your account has been approved.'))
      else if (a.approvalStatus === 'rejected') setStatusMsg(t('qas.wa_msg_rejected', 'Your application was not approved. The reason is below.'))
      else setStatusMsg(t('qas.wa_msg_review', 'Your application is still in review.'))
    } catch {
      setStatusMsg(t('qas.wa_msg_failed', 'Unable to refresh status right now. Please try again.'))
    } finally {
      setChecking(false)
    }
  }

  const resubmit = async () => {
    setResubmitting(true)
    setStatusMsg(null)
    try {
      const res = await api.resubmitSpecialistApplication()
      setApp(res.application)
      setStatusMsg(t('qas.wa_resubmitted', 'Sent for review again.'))
    } catch (err: any) {
      setStatusMsg(err?.message || t('qas.wa_resubmit_failed', 'Could not send your application again. Please try again.'))
    } finally {
      setResubmitting(false)
    }
  }

  const handleLogout = () => {
    removeToken()
    window.location.href = routeUrl('/login')
  }

  const roleLabel =
    user?.type === 'physical_therapist'
      ? t('qas.role_pt', 'Physical Therapist')
      : user?.type === 'nutritionist'
      ? t('qas.role_rd', 'Clinical Dietitian')
      : t('qas.role_trainer', 'Personal Trainer')

  const svcType =
    user?.type === 'physical_therapist'
      ? 'recover'
      : user?.type === 'nutritionist'
      ? 'eat'
      : 'move'

  // Only what the applicant really submitted: no invented files.
  const docs: any[] = Array.isArray(app?.documents) ? app.documents : Array.isArray(user?.documents) ? user.documents : []
  const [savedRate, setSavedRate] = useState<number | null>(null)
  const [rateInput, setRateInput] = useState('')
  const [rateErr, setRateErr] = useState('')
  const rate = savedRate ?? (Number(app?.rateEgp ?? user?.rateEgp) || 0)
  const years = Number(user?.yearsExperience) || 0
  const needsRate = app ? Boolean(app.needsRate) && rate <= 0 : rate <= 0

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
            ? t('qas.wa_desc_rejected', 'The review team did not approve your application. Read the reason below, fix what it asks for, then send it for review again.')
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
                <p className="text-[14px] font-bold text-ink">{t('qas.wa_step1', 'Application submitted')}</p>
                <p className="text-[13px] text-ink-2">
                  {t('qas.wa_step1_body', 'We received your details and credentials.')}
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
                  {isRejected ? t('qas.wa_step2_rejected', 'Review finished: not approved') : t('qas.wa_step2', 'Credential review (in progress)')}
                </p>
                <p className="text-[13px] text-ink-2">
                  {isRejected
                    ? t('qas.wa_step2_rejected_body', 'The reviewer\'s reason is shown below.')
                    : t('qas.wa_step2_body', 'The review team is checking your identity and credentials. This page updates by itself when there is a decision.')}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 opacity-60">
              <div className="size-5 rounded-full border-2 border-line bg-paper flex items-center justify-center shrink-0 mt-0.5" />
              <div>
                <p className="text-[14px] font-bold text-ink">{t('qas.wa_step3', 'Workspace opens')}</p>
                <p className="text-[13px] text-ink-2">
                  {t('qas.wa_step3_body', 'Your clients, session rooms and schedule become available as soon as you are approved.')}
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

        {isRejected && (
          <div role="alert" className="mb-6 rounded-2xl border border-[#a02a2a]/30 bg-bad-tint p-5">
            <p className="font-bold text-[14px] text-[#a02a2a] flex items-center gap-2">
              <ShieldAlert size={16} aria-hidden /> {t('qas.wa_reason_title', 'Reason from the review team')}
            </p>
            <p className="text-[14px] text-ink mt-1 whitespace-pre-line">{app?.rejectionReason || t('qas.wa_reason_none', 'No reason was written. Contact the review team below.')}</p>
          </div>
        )}

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-3 pt-2">
          {isRejected && !app?.organizationSpecialist && (
            <Btn onClick={resubmit} disabled={resubmitting || needsRate}>
              {resubmitting ? t('qas.wa_resubmitting', 'Sending...') : t('qas.wa_resubmit', 'Send for review again')}
            </Btn>
          )}
          <Btn onClick={checkStatus} disabled={checking}>
            <RefreshCw size={18} className={checking ? 'animate-spin' : ''} />
            {checking ? t('qas.wa_checking', 'Checking...') : t('qas.wa_check', 'Check approval status')}
          </Btn>
          <Btn variant="secondary" onClick={handleLogout}>
            <LogOut size={18} /> {t('qas.wa_logout', 'Log out')}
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
          {t('qas.wa_dossier', 'Your application')}
        </h2>

        <div className="grid sm:grid-cols-2 gap-4 pb-5 border-b border-line text-[14px]">
          <div>
            <p className="text-ink-2 text-xs font-semibold">{t('qas.wa_name', 'Name')}</p>
            <p className="font-bold text-ink text-[16px] mt-0.5">{user?.name || '—'}</p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">{t('qas.wa_email', 'Account email')}</p>
            <p className="font-medium text-ink mt-0.5">{user?.email || '—'}</p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">{t('qas.wa_national', 'National ID / Passport')}</p>
            <p className="font-mono font-medium text-ink mt-0.5">{user?.nationalId || t('wpc.wa_not_provided', 'Not provided')}</p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">{t('qas.wa_syndicate', 'Syndicate license ID')}</p>
            <p className="font-mono font-medium text-ink mt-0.5">{user?.syndicateId || t('wpc.wa_not_provided', 'Not provided')}</p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">{t('qas.wa_city_exp', 'City and experience')}</p>
            <p className="font-medium text-ink mt-0.5">
              {[user?.city, years > 0 ? t('wpc.wa_years', '{n} years experience').replace('{n}', String(years)) : ''].filter(Boolean).join(' · ') || t('wpc.wa_not_provided', 'Not provided')}
            </p>
          </div>
          <div>
            <p className="text-ink-2 text-xs font-semibold">{t('qas.wa_rate_title', 'Session rate')}</p>
            <p className="font-bold text-ink mt-0.5">
              {rate > 0 ? t('wpc.wa_rate', '{rate} EGP / session').replace('{rate}', String(rate)) : t('wpc.wa_not_set', 'Not set yet')}
            </p>
          </div>
        </div>

        {/* Attached Documents */}
        <div className="pt-4">
          <p className="text-ink-2 text-xs font-semibold mb-3">{t('qas.wa_docs', 'Documents')}</p>
          {docs.length === 0 && <p className="text-[13px] text-ink-2">{t('wpc.wa_no_docs', 'No documents on file')}</p>}
          <div className="grid sm:grid-cols-2 gap-2.5">
            {docs.map((doc: any, i: number) => (
              <div
                key={i}
                className="flex items-center gap-3 p-3 rounded-xl border border-line bg-paper"
              >
                <FileText size={18} className="text-ink-2 shrink-0" />
                <div className="overflow-hidden">
                  <p className="font-semibold text-[13px] text-ink truncate">{doc.name || t('qas.wa_doc', 'Document')}</p>
                  <p className="text-[11px] text-ink-2">{doc.size ? `${doc.size} · ` : ''}{isRejected ? t('qas.wa_doc_reviewed', 'Reviewed') : t('qas.wa_doc_review', 'Under review')}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Clinical compliance contact prompt */}
        <div className="mt-6 pt-4 border-t border-line flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-[13px] text-ink-2">
          <span>{t('qas.wa_help', 'Need to update your documents or have questions?')}</span>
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
