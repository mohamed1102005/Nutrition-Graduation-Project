import { useEffect, useState, type FormEvent } from 'react'
import { FileText, Check, X, Eye, CircleCheck, Ban } from 'lucide-react'
import { Avatar, Btn, Card, Dialog, EmptyState, Field, Gate, inputCls, PageHead, Skeleton, StateSwitcher, Tabs, Tag, type DemoState } from '../../ui'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

type Svc = 'move' | 'eat' | 'recover'
type A = {
  id: number
  name: string
  initials: string
  svc: Svc
  role: string
  city: string
  years: number | null
  applied: string | null
  docs: { name: string; size: string | null }[]
  outcome?: 'Approved' | 'Rejected'
  reason?: string
  nationalId?: string | null
  syndicateId?: string | null
  rateEgp?: number
}

function getSvc(type?: string): Svc {
  if (!type) return 'recover'
  const t = type.toLowerCase()
  if (t.includes('trainer') || t.includes('move')) return 'move'
  if (t.includes('nutrition') || t.includes('eat') || t.includes('diet')) return 'eat'
  return 'recover'
}

function getRoleLabel(type?: string): string {
  if (!type) return 'Physical therapist'
  const t = type.toLowerCase()
  if (t.includes('trainer') || t.includes('move')) return 'Personal trainer'
  if (t.includes('nutrition') || t.includes('eat') || t.includes('diet')) return 'Dietitian'
  return 'Physical therapist'
}

export default function Approvals() {
  const { t, lang } = useLanguage()
  const [rows, setRows] = useState<A[]>([])
  const [tab, setTab] = useState<'pending' | 'reviewed'>('pending')
  const [state, setState] = useState<DemoState>('loading')
  const [doc, setDoc] = useState<{ who: string; name: string } | null>(null)
  const [ok, setOk] = useState<A | null>(null)
  // What the admin has ticked in the approve dialog: each submitted document, or "none submitted".
  const [ticked, setTicked] = useState<string[]>([])
  const [noDocsAck, setNoDocsAck] = useState(false)
  const [revealing, setRevealing] = useState<number | null>(null)
  const [no, setNo] = useState<A | null>(null)
  const [reason, setReason] = useState('')
  const [rErr, setRErr] = useState('')
  const [msg, setMsg] = useState('')

  const load = () => {
    let active = true
    setState('loading')
    api.getAdminSpecialists()
      .then((data) => {
        if (!active) return
        {
          const mapped: A[] = data.specialists.map((s: any) => ({
            id: s.id,
            name: s.name,
            initials: s.name.replace(/^(Dr\.|Coach)\s+/i, '').split(/\s+/).slice(0, 2).map((w: string) => w[0]?.toUpperCase()).join('') || 'SP',
            svc: getSvc(s.type),
            role: getRoleLabel(s.type),
            city: s.city || 'Cairo',
            years: typeof s.years === 'number' ? s.years : null,
            applied: s.applied
              ? new Date(s.applied).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short' })
              : null,
            docs: Array.isArray(s.docs) ? s.docs : [],
            outcome: s.approvalStatus === 'approved' ? 'Approved' : s.approvalStatus === 'rejected' ? 'Rejected' : undefined,
            reason: s.rejectionReason || undefined,
            // Lists carry masked IDs only; "Show full IDs" fetches the real ones (and is audited).
            nationalId: s.nationalIdMasked,
            syndicateId: s.syndicateIdMasked,
            rateEgp: s.rateEgp,
          }))
          setRows(mapped)
          setState('loaded')
        }
      })
      .catch((err) => {
        console.error('Failed to load specialists for approval:', err)
        if (active) setState('error')
      })
    return () => { active = false }
  }

  useEffect(load, [])

  const pending = rows.filter((r) => !r.outcome)
  const reviewed = rows.filter((r) => r.outcome)
  const list = tab === 'pending' ? pending : reviewed

  const openApprove = (a: A) => {
    setTicked([])
    setNoDocsAck(false)
    setOk(a)
  }

  const approve = async (specialist: A) => {
    try {
      await api.updateSpecialistApproval(specialist.id, 'approved', {
        reviewedDocuments: ticked,
        acknowledgeNoDocuments: specialist.docs.length === 0 ? noDocsAck : undefined,
      })
      setRows((prev) => prev.map((r) => (r.id === specialist.id ? { ...r, outcome: 'Approved' } : r)))
      setMsg(t('wpe.approved_msg', '{name} is approved and can take bookings.').replace('{name}', specialist.name))
    } catch (err: any) {
      // Never pretend it worked: the specialist stays pending until the server says so.
      setMsg(err?.message || t('wpe.approve_failed', 'Could not approve {name}. Please try again.').replace('{name}', specialist.name))
    } finally {
      setOk(null)
    }
  }

  const reject = async (e: FormEvent) => {
    e.preventDefault()
    if (reason.trim().length < 5) return setRErr(t('wpe.reject_reason_short', 'Tell the applicant why, in at least a few words.'))
    try {
      await api.updateSpecialistApproval(no!.id, 'rejected', { reason: reason.trim() })
      setRows((prev) => prev.map((r) => (r.id === no!.id ? { ...r, outcome: 'Rejected', reason: reason.trim() } : r)))
      setMsg(t('wpe.rejected_msg', '{name} was rejected. They can read your reason on their application page and apply again.').replace('{name}', no!.name))
    } catch (err: any) {
      setMsg(err?.message || t('wpe.reject_failed', 'Could not reject {name}. Please try again.').replace('{name}', no!.name))
    } finally {
      setNo(null)
      setReason('')
      setRErr('')
    }
  }

  const revealIds = async (a: A) => {
    setRevealing(a.id)
    try {
      const ids = await api.revealSpecialistIds(a.id)
      setRows((prev) => prev.map((r) => (r.id === a.id ? { ...r, nationalId: ids.nationalId, syndicateId: ids.syndicateId } : r)))
    } catch (err: any) {
      setMsg(err?.message || t('wpe.reveal_failed', 'Could not load the IDs.'))
    } finally {
      setRevealing(null)
    }
  }

  const docsReady = ok ? (ok.docs.length === 0 ? noDocsAck : ok.docs.every((d) => ticked.includes(d.name))) : false

  return (
    <div>
      <PageHead
        title={t('approvals.title', 'Specialist approvals')}
        sub={t('approvals.sub', '{n} waiting. Check each licence before approving.').replace('{n}', String(pending.length))}
      />
      {msg && <p role="status" className="mb-4 rounded-xl bg-sand font-semibold px-4 py-3">{msg}</p>}
      <div className="flex flex-wrap items-center gap-4 mb-5">
        <Tabs
          label={t('approvals.title', 'Specialist approvals')}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'pending', label: `${t('approvals.tab_pending', 'Pending')} (${pending.length})` },
            { id: 'reviewed', label: `${t('approvals.tab_reviewed', 'Reviewed')} (${reviewed.length})` },
          ]}
        />
        {/* <StateSwitcher value={state} onChange={setState} /> */}
      </div>
      <Gate
        state={state}
        retry={load}
        skeleton={<div className="space-y-4">{[0, 1].map((i) => <Skeleton key={i} className="h-48" />)}</div>}
        empty={<Card><EmptyState title={t('approvals.empty_title', 'Nothing to review')} text={t('approvals.empty_text', 'New specialist applications show up here.')} /></Card>}
      >
        {list.length === 0 ? (
          <Card>
            <EmptyState
              title={tab === 'pending' ? t('approvals.caught_up_title', "You're all caught up") : t('approvals.reviewed_empty_title', 'Nothing reviewed yet')}
              text={tab === 'pending' ? t('approvals.caught_up_text', 'No specialists are waiting for approval.') : t('approvals.reviewed_empty_text', 'Approved and rejected applications are listed here.')}
            />
          </Card>
        ) : (
          <ul className="space-y-4">
            {list.map((a) => (
              <li key={a.id}>
                <Card className="p-5 sm:p-6">
                  <div className="flex flex-wrap items-center gap-4">
                    <Avatar initials={a.initials} svc={a.svc} />
                    <div className="flex-1 min-w-[200px]">
                      <p className="font-bold text-[18px]">{a.name}</p>
                      <p className="text-[14px] text-ink-2">
                        {[
                          a.city,
                          a.years != null ? t('wpe.years_exp', '{n} years experience').replace('{n}', String(a.years)) : null,
                          a.applied ? t('wpe.applied_on', 'applied {date}').replace('{date}', a.applied) : null,
                          a.rateEgp ? `${a.rateEgp} ${t('wpe.egp_per_session', 'EGP/session')}` : null,
                        ].filter(Boolean).join(' · ')}
                      </p>
                      {(a.nationalId || a.syndicateId) && (
                        <p className="text-[12px] text-ink-2 num font-sans mt-0.5">
                          {a.nationalId ? `${t('wpe.national_id', 'National ID')}: ${a.nationalId}` : ''} {a.nationalId && a.syndicateId ? '· ' : ''} {a.syndicateId ? `${t('wpe.syndicate_id', 'Syndicate')}: ${a.syndicateId}` : ''}
                          {(a.nationalId?.startsWith('••') || a.syndicateId?.startsWith('••')) && (
                            <button type="button" onClick={() => revealIds(a)} disabled={revealing === a.id} className="ms-3 underline font-semibold cursor-pointer disabled:opacity-50">
                              {t('wpe.show_ids', 'Show full IDs (logged)')}
                            </button>
                          )}
                        </p>
                      )}
                    </div>
                    <Tag svc={a.svc}>{a.role}</Tag>
                  </div>
                  <div className="mt-4">
                    <p className="label text-ink-2 mb-2">{t('approvals.credentials', 'Credential documents')}</p>
                    {a.docs.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-line px-4 py-3 text-[14px] text-ink-2">
                        {t('wpe.no_documents', 'No documents submitted')}
                      </p>
                    ) : (
                      <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {a.docs.map((d) => (
                          <li key={d.name}>
                            <button onClick={() => setDoc({ who: a.name, name: d.name })} className="w-full min-h-14 text-start rounded-xl border border-line bg-paper hover:border-ink px-3 flex items-center gap-3 cursor-pointer" aria-label={t('wpe.doc_details_aria', 'Details of {name} for {who}').replace('{name}', d.name).replace('{who}', a.name)}>
                              <FileText size={20} aria-hidden />
                              <span className="flex-1"><span className="font-semibold block leading-5 break-all">{d.name}</span>{d.size && <span className="text-[13px] text-ink-2">{d.size}</span>}</span>
                              <Eye size={18} aria-hidden />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  {a.outcome ? (
                    <div className="mt-4">
                      <span className={`inline-flex items-center gap-1.5 rounded-full px-3 h-8 font-bold text-[14px] ${a.outcome === 'Approved' ? 'bg-ok-tint text-[#1d6b3d]' : 'bg-bad-tint text-[#a02a2a]'}`}>
                        {a.outcome === 'Approved' ? <CircleCheck size={16} aria-hidden /> : <Ban size={16} aria-hidden />} {a.outcome === 'Approved' ? t('wpe.outcome_approved', 'Approved') : t('wpe.outcome_rejected', 'Rejected')}
                      </span>
                      {a.reason && <p className="text-[15px] text-ink-2 mt-2">{t('approvals.reason', 'Reason')}: {a.reason}</p>}
                    </div>
                  ) : (
                    <div className="mt-5 flex flex-col sm:flex-row gap-3">
                      <Btn onClick={() => openApprove(a)}><Check size={18} aria-hidden /> {t('approvals.approve_btn', 'Approve')}</Btn>
                      <Btn variant="secondary" onClick={() => setNo(a)}><X size={18} aria-hidden /> {t('approvals.reject_btn', 'Reject')}</Btn>
                    </div>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </Gate>

      <Dialog open={!!doc} onClose={() => setDoc(null)} title={doc?.name ?? ''}>
        <p className="text-[14px] text-ink-2 mb-3">
          {t('wpe.doc_submitted_by', 'Submitted by {who}. Only the file name was submitted: the file itself is not stored yet, so there is nothing to preview.').replace('{who}', doc?.who ?? '')}
        </p>
        <div className="mt-5 flex justify-end">
          <Btn variant="secondary" onClick={() => setDoc(null)}>{t('common.close', 'Close')}</Btn>
        </div>
      </Dialog>

      <Dialog open={!!ok} onClose={() => setOk(null)} title={t('approvals.dialog_approve_title', 'Approve this specialist?')}>
        <p className="text-ink-2">{ok?.name} {t('approvals.dialog_approve_text', 'will appear in the specialists list and clients can book them straight away.')}</p>
        <fieldset className="mt-4 space-y-2">
          <legend className="label text-ink-2 mb-1">{t('wpe.confirm_reviewed', 'Confirm what you reviewed')}</legend>
          {ok && ok.docs.length === 0 ? (
            <label className="flex items-start gap-2 text-[14px] cursor-pointer">
              <input type="checkbox" className="mt-1" checked={noDocsAck} onChange={(e) => setNoDocsAck(e.target.checked)} />
              <span>{t('wpe.ack_no_docs', 'This applicant submitted no documents, and I am approving without any.')}</span>
            </label>
          ) : (
            ok?.docs.map((d) => (
              <label key={d.name} className="flex items-start gap-2 text-[14px] cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={ticked.includes(d.name)}
                  onChange={(e) => setTicked((prev) => (e.target.checked ? [...prev, d.name] : prev.filter((n) => n !== d.name)))}
                />
                <span>{t('wpe.i_reviewed', 'I reviewed')} <span className="font-semibold break-all">{d.name}</span></span>
              </label>
            ))
          )}
        </fieldset>
        <div className="flex flex-col-reverse sm:flex-row gap-3 mt-6 sm:justify-end">
          <Btn variant="secondary" onClick={() => setOk(null)}>{t('approvals.not_yet', 'Not yet')}</Btn>
          <Btn onClick={() => approve(ok!)} disabled={!docsReady}>{t('approvals.yes_approve', 'Yes, approve')}</Btn>
        </div>
      </Dialog>

      <Dialog open={!!no} onClose={() => { setNo(null); setRErr('') }} title={t('approvals.dialog_reject_title', 'Reject this application?')}>
        <form onSubmit={reject} noValidate className="space-y-4">
          <p className="text-ink-2">{no?.name} {t('wpe.dialog_reject_text', 'will see your reason on their application page and can send the application again.')}</p>
          <Field label={t('approvals.reason', 'Reason')} error={rErr}>{(p) => <textarea {...p} rows={3} className={`${inputCls} h-auto py-3`} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          <div className="flex flex-col-reverse sm:flex-row gap-3 sm:justify-end">
            <Btn type="button" variant="secondary" onClick={() => { setNo(null); setRErr('') }}>{t('approvals.cancel', 'Cancel')}</Btn>
            <Btn type="submit" className="!bg-[#a02a2a]">{t('approvals.reject_application', 'Reject application')}</Btn>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
