import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { ArrowLeft, Building2, Check, FilePlus2, ShieldCheck } from 'lucide-react'
import { Btn, Card, EmptyState, Field, Gate, Skeleton, inputCls, type DemoState } from '../../ui'
import { api, type OrgInvoice } from '../../api'
import MarkInvoicePaidDialog from '../../components/MarkInvoicePaidDialog'
import { useLanguage } from '../../context/LanguageContext'

type Detail = Awaited<ReturnType<typeof api.getAdminOrg>>

/**
 * Admin > Organization (/app/orgs/:id)
 *
 * One organization's seats, price, engagement counts, specialists and invoices, plus the
 * controls a platform admin has: seat limit, seat price, suspend, and invoicing.
 * Counts only: no member names or health data.
 */
export default function AdminOrgDetail() {
  const { id } = useParams()
  const { t, lang } = useLanguage()
  const [state, setState] = useState<DemoState>('loading')
  const [data, setData] = useState<Detail | null>(null)
  const [seatLimit, setSeatLimit] = useState('')
  const [seatPrice, setSeatPrice] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [rejectNote, setRejectNote] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const [payInvoice, setPayInvoice] = useState<OrgInvoice | null>(null)

  const load = () => {
    if (!id) return
    api
      .getAdminOrg(id)
      .then((res) => {
        setData(res)
        setSeatLimit(String(res.organization.seatLimit))
        setSeatPrice(String(res.organization.seatPriceEgp))
        setState('loaded')
      })
      .catch(() => setState('error'))
  }
  useEffect(load, [id])

  const cur = lang === 'ar' ? 'ج.م' : 'EGP'
  const money = (n: number) => `${n.toLocaleString('en-US')} ${cur}`
  const day = (s: string | null) => (s ? new Date(s).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-')

  const run = async (fn: () => Promise<unknown>, okText: string) => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
      setMsg({ ok: true, text: okText })
      load()
    } catch (err: any) {
      setMsg({ ok: false, text: err?.message || t('orgs.action_failed', 'That did not work. Please try again.') })
    } finally {
      setBusy(false)
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    if (!id || !data) return
    run(
      () => api.updateAdminOrg(id, { seatLimit: Number(seatLimit), seatPriceEgp: Number(seatPrice) }),
      t('orgs.saved', 'Saved.')
    )
  }

  const org = data?.organization
  // Counts for fewer than 5 members come back as null (MIN_COHORT), the same rule org admins get.
  const shown = (n: number | null) => (n === null ? '\u2014' : n)
  const hiddenTitle = t('orgp.hidden_small', 'Hidden when fewer than 5 members are involved, to protect their privacy.')

  return (
    <div className="space-y-6">
      <Link to="/app/orgs" className="inline-flex items-center gap-2 min-h-11 font-semibold">
        <ArrowLeft size={18} aria-hidden className="rtl:rotate-180" /> {t('orgs.back', 'All organizations')}
      </Link>

      <Gate
        state={state}
        retry={load}
        skeleton={<Skeleton className="h-96" />}
        empty={<Card><EmptyState title={t('orgs.not_found', 'Organization not found')} text="" /></Card>}
      >
        {org && data && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="p-2.5 rounded-2xl bg-sand"><Building2 size={24} aria-hidden /></span>
                <div>
                  <h2 className="h-display text-[22px] sm:text-[24px]">{org.name}</h2>
                  <p className="text-sm text-ink-2">
                    <span className="capitalize">{org.type}</span> · {org.adminName} · {org.adminEmail}
                  </p>
                </div>
              </div>
              {org.approvalStatus === 'approved' && (
              <Btn
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  run(
                    () => api.updateAdminOrg(org.id, { status: org.status === 'active' ? 'suspended' : 'active' }),
                    org.status === 'active' ? t('orgs.suspended_msg', 'Organization suspended. It accepts no new members.') : t('orgs.reactivated_msg', 'Organization reactivated.')
                  )
                }
              >
                {org.status === 'active' ? t('orgs.suspend', 'Suspend organization') : t('orgs.reactivate', 'Reactivate organization')}
              </Btn>
              )}
            </div>

            {org.approvalStatus !== 'approved' && (
              <Card className="p-6 border-warn/40" data-testid="org-approval">
                <h3 className="font-bold text-[18px]">
                  {org.approvalStatus === 'pending'
                    ? t('orgp.approval_pending_title', 'Waiting for your approval')
                    : t('orgp.approval_rejected_title', 'Registration rejected')}
                </h3>
                <p className="text-[14px] text-ink-2 mt-1">
                  {org.approvalStatus === 'pending'
                    ? t('orgp.approval_pending_body', 'This organization registered itself. Until you approve it, its invite code does not work, nobody can join and nothing is sponsored. Check that it is a real organization first.')
                    : `${t('orgp.approval_rejected_body', 'This organization stays closed. You can still approve it if this was a mistake.')}${org.reviewNote ? ` ${org.reviewNote}` : ''}`}
                </p>
                {rejecting && (
                  <div className="mt-4 max-w-md">
                    <Field label={t('orgp.reject_reason', 'Reason (the organization admin sees this)')}>
                      {(p) => <input {...p} className={inputCls} maxLength={500} value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} />}
                    </Field>
                  </div>
                )}
                <div className="flex flex-wrap gap-3 mt-4">
                  <Btn
                    disabled={busy}
                    onClick={() => run(() => api.approveAdminOrg(org.id), t('orgp.approved_msg', 'Organization approved. Its invite code now works.'))}
                  >
                    <Check size={16} aria-hidden /> {t('orgp.approve', 'Approve')}
                  </Btn>
                  {org.approvalStatus === 'pending' &&
                    (rejecting ? (
                      <>
                        <Btn
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              await api.rejectAdminOrg(org.id, rejectNote.trim() || undefined)
                              setRejecting(false)
                              setRejectNote('')
                            }, t('orgp.rejected_msg', 'Organization rejected.'))
                          }
                        >
                          {t('orgp.confirm_reject', 'Confirm rejection')}
                        </Btn>
                        <Btn variant="secondary" disabled={busy} onClick={() => setRejecting(false)}>{t('common.cancel', 'Cancel')}</Btn>
                      </>
                    ) : (
                      <Btn variant="secondary" disabled={busy} onClick={() => setRejecting(true)}>{t('orgp.reject', 'Reject')}</Btn>
                    ))}
                </div>
              </Card>
            )}

            {msg && (
              <p role="status" className={`rounded-xl px-4 py-3 font-semibold ${msg.ok ? 'bg-sand' : 'bg-bad-tint text-bad'}`}>{msg.text}</p>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Card className="p-5">
                <span className="label text-ink-2">{t('orgs.seats', 'Seats')}</span>
                <p className="num text-[30px] leading-none mt-3">{org.seatsUsed}<span className="text-[16px] text-ink-2"> / {org.seatLimit}</span></p>
              </Card>
              <Card className="p-5">
                <span className="label text-ink-2">{t('orgs.th_monthly', 'Per month')}</span>
                <p className="num text-[26px] leading-none mt-3">{money(org.monthlyRunRateEgp)}</p>
                <p className="text-[13px] text-ink-2 mt-2">{money(org.seatPriceEgp)} {t('orgs.per_seat', 'per seat')}</p>
              </Card>
              <Card className="p-5">
                <span className="label text-ink-2">{t('orgs.invoiced', 'Invoiced so far')}</span>
                <p className="num text-[26px] leading-none mt-3">{money(org.invoicedEgp)}</p>
              </Card>
              <Card className="p-5">
                <span className="label text-ink-2">{t('orgs.th_unpaid', 'Unpaid')}</span>
                <p className={`num text-[26px] leading-none mt-3 ${org.unpaidEgp > 0 ? 'text-warn' : ''}`}>{money(org.unpaidEgp)}</p>
              </Card>
            </div>

            <div className="grid lg:grid-cols-2 gap-6">
              <Card className="p-6">
                <h3 className="font-bold text-[18px]">{t('orgs.engagement', 'Engagement')}</h3>
                <p className="text-[13px] text-ink-2 flex items-center gap-1.5 mt-1">
                  <ShieldCheck size={14} aria-hidden /> {t('orgs.counts_only', 'Counts only. Member health data is never shown here.')}
                </p>
                <dl className="mt-4 space-y-3 text-[15px]">
                  <div className="flex justify-between"><dt className="text-ink-2">{t('orgs.with_specialist', 'Members with a specialist')}</dt><dd className="num font-bold" title={org.suppressed ? hiddenTitle : undefined}>{shown(org.membersWithSpecialist)}</dd></div>
                  <div className="flex justify-between"><dt className="text-ink-2">{t('orgs.without_specialist', 'Members still waiting')}</dt><dd className="num font-bold" title={org.suppressed ? hiddenTitle : undefined}>{shown(org.membersWithoutSpecialist)}</dd></div>
                  <div className="flex justify-between"><dt className="text-ink-2">{t('orgs.active_7d', 'Active in the last 7 days')}</dt><dd className="num font-bold" title={org.suppressed ? hiddenTitle : undefined}>{shown(org.activeMembersLast7Days)}</dd></div>
                  <div className="flex justify-between"><dt className="text-ink-2">{t('orgs.sessions_done', 'Sessions delivered')}</dt><dd className="num font-bold">{org.sessionsDelivered}</dd></div>
                  <div className="flex justify-between"><dt className="text-ink-2">{t('orgs.sessions_next', 'Sessions coming up')}</dt><dd className="num font-bold">{org.sessionsUpcoming}</dd></div>
                </dl>
              </Card>

              <Card className="p-6">
                <h3 className="font-bold text-[18px] mb-4">{t('orgs.terms', 'Seats and price')}</h3>
                <form onSubmit={save} className="space-y-4">
                  <Field label={t('orgs.seat_limit', 'Seat limit')} helper={t('orgs.seat_limit_help', 'Cannot go below the {n} seats already in use.').replace('{n}', String(org.seatsUsed))}>
                    {(p) => <input {...p} type="number" min={Math.max(1, org.seatsUsed)} className={inputCls} value={seatLimit} onChange={(e) => setSeatLimit(e.target.value)} />}
                  </Field>
                  <Field label={t('orgs.seat_price', 'Monthly price per seat (EGP)')}>
                    {(p) => <input {...p} type="number" min={0} className={inputCls} value={seatPrice} onChange={(e) => setSeatPrice(e.target.value)} />}
                  </Field>
                  <Btn type="submit" disabled={busy}><Check size={16} aria-hidden /> {t('orgs.save', 'Save changes')}</Btn>
                </form>
              </Card>
            </div>

            <Card className="p-6">
              <h3 className="font-bold text-[18px] mb-4">{t('orgs.specialists', 'Organization specialists')}</h3>
              {data.specialists.length === 0 ? (
                <p className="text-ink-2">{t('orgs.no_specialists', 'This organization has not added any specialists yet.')}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {data.specialists.map((s) => (
                    <li key={s.specialistId} className="py-3 flex items-center justify-between">
                      <span className="font-semibold">{s.name} <span className="text-ink-2 font-normal">· {s.field}</span></span>
                      <span className="num text-ink-2">{s.activeClientCount} {t('orgs.clients', 'clients')}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <h3 className="font-bold text-[18px]">{t('orgs.invoices', 'Invoices')}</h3>
                <Btn
                  variant="secondary"
                  disabled={busy || org.approvalStatus !== 'approved'}
                  onClick={() => run(() => api.createOrgInvoice(org.id), t('orgs.invoice_issued', 'Last month was invoiced.'))}
                >
                  <FilePlus2 size={16} aria-hidden /> {t('orgs.invoice_last_month', 'Invoice last month')}
                </Btn>
              </div>
              {data.invoices.length === 0 ? (
                <p className="text-ink-2">{t('orgs.no_invoices', 'No invoices yet.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[14px]">
                    <thead className="text-[12px] text-ink-2 border-b border-line">
                      <tr>
                        <th className="pb-3 font-semibold text-start">{t('orgs.th_period', 'Period')}</th>
                        <th className="pb-3 font-semibold text-end">{t('orgp.th_calc', 'Calculation')}</th>
                        <th className="pb-3 font-semibold text-end">{t('orgs.th_amount', 'Amount')}</th>
                        <th className="pb-3 font-semibold text-start ps-6">{t('orgs.th_status', 'Status')}</th>
                        <th className="pb-3" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.invoices.map((i: OrgInvoice) => (
                        <tr key={i.id}>
                          <td className="py-3 num">{day(i.periodStart)} - {day(i.periodEnd)}<p className="text-[12px] text-ink-2">{i.reference}</p></td>
                          <td className="py-3 text-end num">
                            {i.seatDays != null && i.daysInPeriod != null
                              ? `${i.seatDays} ${t('orgp.seat_days', 'seat-days')} × ${money(i.seatPriceEgp)} ÷ ${i.daysInPeriod}`
                              : `${i.seatsBilled} × ${money(i.seatPriceEgp)}`}
                          </td>
                          <td className="py-3 text-end num font-bold">{money(i.amountEgp)}</td>
                          <td className="py-3 ps-6">
                            <span className={`px-2 py-0.5 rounded text-[12px] font-bold ${i.status === 'paid' ? 'bg-ok-tint text-ok' : 'bg-warn-tint text-warn'}`}>
                              {i.status === 'paid' ? t('orgs.paid', 'Paid') : t('orgs.issued', 'Unpaid')}
                            </span>
                          </td>
                          <td className="py-3 text-end">
                            {i.status === 'issued' && (
                              <Btn variant="secondary" disabled={busy} onClick={() => setPayInvoice(i)}>
                                {t('orgs.mark_paid', 'Mark paid')}
                              </Btn>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </>
        )}
      </Gate>
      <MarkInvoicePaidDialog
        invoice={payInvoice && data ? { id: payInvoice.id, orgName: data.organization.name, amountEgp: payInvoice.amountEgp, period: `${day(payInvoice.periodStart)} - ${day(payInvoice.periodEnd)}` } : null}
        onClose={() => setPayInvoice(null)}
        onDone={(text) => { setPayInvoice(null); setMsg({ ok: true, text }); load() }}
      />
    </div>
  )
}
