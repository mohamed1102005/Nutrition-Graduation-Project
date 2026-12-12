import { useEffect, useState } from 'react'
import { Coins, CheckCircle2, AlertCircle, Clock, ArrowRight, ShieldCheck, UserCheck } from 'lucide-react'
import { Card, PageHead, Skeleton, Gate, Btn, Dialog, Field, inputCls, type DemoState } from '../../ui'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

export default function FinancePayouts() {
  const { t } = useLanguage()
  const [state, setState] = useState<DemoState>('loading')
  const [specialists, setSpecialists] = useState<any[]>([])
  const [history, setHistory] = useState<any[]>([])
  // The commission rate comes from the server (one source of truth), never typed into the page.
  const [rate, setRate] = useState<number | null>(null)
  const [selectedSpecialist, setSelectedSpecialist] = useState<any | null>(null)
  const [payoutRef, setPayoutRef] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [toastMsg, setToastMsg] = useState('')
  const [toastBad, setToastBad] = useState(false)

  const loadData = () => {
    setState('loading')
    api.getFinancePayouts()
      .then((res) => {
        setSpecialists(res.specialists || [])
        setHistory(res.history || [])
        setRate(typeof res.commissionRate === 'number' ? res.commissionRate : null)
        setState('loaded')
      })
      .catch((err) => {
        console.error('Failed to load payouts:', err)
        setState('error')
      })
  }

  useEffect(() => {
    loadData()
  }, [])

  const totalDisbursed = history
    .filter((h) => h.status === 'paid')
    .reduce((sum, h) => sum + (h.net_payout_egp || 0), 0)

  const typeLabel = (type: string) =>
    type === 'trainer' ? t('users.type_trainer', 'Personal trainer (Move)')
    : type === 'nutritionist' ? t('users.type_nutritionist', 'Dietitian (Eat)')
    : type === 'physical_therapist' ? t('users.type_pt', 'Physical therapist (Recover)')
    : type
  const pct = rate == null ? '—' : `${Math.round(rate * 100)}%`
  const totalDebit = specialists.reduce((sum, s) => sum + (s.debitAmount || 0), 0)
  const totalPending = specialists.reduce((sum, s) => sum + (s.pendingAmount || 0), 0)

  const handleSettle = async () => {
    if (!selectedSpecialist) return
    setIsSubmitting(true)
    try {
      // The server works out the amount owed. We send what we SHOWED so it can refuse (409)
      // if the balance moved since this screen was loaded.
      await api.settleFinancePayout({
        specialistId: selectedSpecialist.id,
        expectedAmount: selectedSpecialist.pendingAmount ?? 0,
        reference: payoutRef.trim() || undefined,
      })
      setToastBad(false)
      setToastMsg(t('wpe.payout_settled', 'Disbursement settled for {name}').replace('{name}', selectedSpecialist.name))
      setSelectedSpecialist(null)
      setPayoutRef('')
      loadData()
    } catch (err: any) {
      setToastBad(true)
      setToastMsg(err?.message || t('wpe.payout_failed', 'Could not settle this payout.'))
      window.scrollTo({ top: 0, behavior: 'smooth' })
      if (err?.code === 'AMOUNT_CHANGED' || err?.code === 'NOTHING_TO_SETTLE') {
        // Show the fresh balance and let the officer confirm again.
        setSelectedSpecialist(null)
        loadData()
      }
    } finally {
      setIsSubmitting(false)
      setTimeout(() => setToastMsg(''), 4000)
    }
  }

  return (
    <div>
      <PageHead
        title={t('finance.payouts_title', 'Specialist Payouts')}
        sub={t('wpe.payouts_sub', 'Manage provider compensation, platform fee deductions and disbursements.')}
      />

      {toastMsg && (
        <div role={toastBad ? 'alert' : 'status'} className={`mb-5 p-4 rounded-xl border text-ink font-semibold flex items-center gap-2 ${toastBad ? 'bg-bad-tint border-bad/30' : 'bg-ok-tint border-ok/20'}`}>
          {toastBad ? <AlertCircle size={18} className="text-bad" aria-hidden /> : <CheckCircle2 size={18} className="text-ok" aria-hidden />}
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <div className="bg-sand rounded-2xl p-5 sm:p-6">
          <p className="label text-ink-2">{t('finance.total_settled', 'Total Settled')}</p>
          <p className="num text-[36px] sm:text-[40px] leading-none mt-2">
            {totalDisbursed.toLocaleString('en-US')} <span className="text-[14px] font-normal font-sans">EGP</span>
          </p>
          <p className="text-[12px] text-ink-2 mt-2">{t('finance.total_settled_sub', 'Historical disbursements paid to providers')}</p>
        </div>

        <div className="bg-recover-tint rounded-2xl p-5 sm:p-6">
          <p className="label text-ink-2">{t('finance.pending_balance', 'Pending Balance')}</p>
          <p className="num text-[36px] sm:text-[40px] leading-none mt-2 text-recover">
            {totalPending.toLocaleString('en-US')} <span className="text-[14px] font-normal font-sans">EGP</span>
          </p>
          <p className="text-[12px] text-ink-2 mt-2">{t('finance.pending_balance_sub', 'Earned revenue awaiting disbursement')}</p>
        </div>

        <div className="bg-paper border border-line rounded-2xl p-5 sm:p-6">
          <p className="label text-ink-2">{t('wpe.platform_fee', 'Platform fee')}</p>
          <p className="num text-[36px] sm:text-[40px] leading-none mt-2">
            {pct} <span className="text-[14px] font-normal font-sans text-ink-2">{t('wpe.commission', 'Commission')}</span>
          </p>
          <p className="text-[12px] text-ink-2 mt-2">{t('finance.platform_cut_sub', 'Retained technology & clinical coordination fee')}</p>
        </div>
      </div>

      <Gate
        state={state}
        retry={loadData}
        skeleton={
          <div className="space-y-4">
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
          </div>
        }
        empty={<Card className="p-8 text-center text-ink-2">{t('wpe.no_specialists', 'No specialist accounts found.')}</Card>}
      >
        {/* Specialists Payout Table */}
        <Card className="mb-8 overflow-x-auto">
          <div className="p-5 border-b border-line flex justify-between items-center">
            <div>
              <p className="font-bold text-[18px]">{t('wpe.provider_earnings', 'Provider Earnings & Payout Status')}</p>
              <p className="text-[13px] text-ink-2">{t('wpe.provider_earnings_sub', 'Calculated from verified completed sessions')}</p>
              {totalDebit > 0 && <p className="text-[13px] text-warn font-semibold mt-1">{t('wpe.debit_note', 'Refunded sessions that were already paid out: {n} EGP is netted against the next earnings.').replace('{n}', totalDebit.toLocaleString('en-US'))}</p>}
            </div>
          </div>

          <table className="w-full text-left text-[14px]">
            <thead className="bg-paper border-b border-line text-[12px] text-ink-2">
              <tr>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_specialist', 'Specialist')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_role', 'Role')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_sessions', 'Sessions')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_gross', 'Gross Earned')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_cut', 'Platform Cut ({pct})').replace('{pct}', pct)}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_net', 'Net Payable')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_pending', 'Pending')}</th>
                <th className="py-3 px-5 font-semibold text-end">{t('wpe.th_action', 'Action')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {specialists.map((sp) => (
                <tr key={sp.id} className="hover:bg-paper/30 transition">
                  <td className="py-3.5 px-5">
                    <p className="font-semibold text-ink">{sp.name}</p>
                    <p className="text-[12px] text-ink-2">{sp.email}</p>
                    {sp.approvalStatus !== 'approved' && (
                      <span className="inline-block mt-1 text-[11px] font-bold px-2 py-0.5 rounded bg-warn-tint text-warn">
                        {sp.approvalStatus === 'rejected' ? t('wpe.status_rejected', 'Rejected') : t('wpe.status_pending_approval', 'Not approved')}
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 px-5 capitalize text-ink-2">
                    {typeLabel(sp.type)}
                  </td>
                  <td className="py-3.5 px-5 font-semibold">
                    {sp.completedSessions}
                  </td>
                  <td className="py-3.5 px-5 font-semibold">
                    {(sp.grossEarned ?? 0).toLocaleString('en-US')} EGP
                  </td>
                  <td className="py-3.5 px-5 text-ink-2">
                    {(sp.platformFee ?? 0).toLocaleString('en-US')} EGP
                  </td>
                  <td className="py-3.5 px-5 font-bold text-ink">
                    {(sp.netOwed ?? 0).toLocaleString('en-US')} EGP
                  </td>
                  <td className="py-3.5 px-5">
                    {(sp.pendingAmount ?? 0) > 0 ? (
                      <span className="font-bold text-recover">
                        {(sp.pendingAmount ?? 0).toLocaleString('en-US')} EGP
                      </span>
                    ) : (sp.debitAmount ?? 0) > 0 ? (
                      <span className="text-[12px] font-semibold text-warn bg-warn-tint px-2 py-0.5 rounded">
                        {t('wpe.debit_label', 'Debit {n} EGP').replace('{n}', (sp.debitAmount ?? 0).toLocaleString('en-US'))}
                      </span>
                    ) : (
                      <span className="text-[12px] font-semibold text-ok bg-ok-tint px-2 py-0.5 rounded">
                        {t('wpe.settled', 'Settled')}
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 px-5 text-end">
                    <Btn
                      variant={sp.pendingAmount > 0 ? 'primary' : 'secondary'}
                      className="text-[13px] py-1.5 px-3 min-h-9"
                      disabled={!(sp.pendingAmount > 0)}
                      onClick={() => {
                        setSelectedSpecialist(sp)
                        setPayoutRef('')
                      }}
                    >
                      {t('wpe.settle_payout', 'Settle payout')}
                    </Btn>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        {/* Historical Disbursements Table */}
        <Card className="overflow-x-auto">
          <div className="p-5 border-b border-line">
            <p className="font-bold text-[18px]">{t('wpe.history_title', 'Settled Disbursement History')}</p>
            <p className="text-[13px] text-ink-2">{t('wpe.history_sub', 'Historical bank / wallet transfers approved by Finance')}</p>
          </div>

          <table className="w-full text-left text-[14px]">
            <thead className="bg-paper border-b border-line text-[12px] text-ink-2">
              <tr>
                <th className="py-3 px-5 font-semibold">{t('finance.th_ref', 'Reference')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_provider', 'Provider')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_gross_short', 'Gross')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_fee', 'Platform Fee')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_disbursed', 'Disbursed (Net)')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_status', 'Status')}</th>
                <th className="py-3 px-5 font-semibold">{t('wpe.th_settled_date', 'Settled Date')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {history.map((h) => (
                <tr key={h.id} className="hover:bg-paper/30 transition">
                  <td className="py-3.5 px-5 num font-sans text-[12px] font-bold text-ink">
                    {h.reference || `PAY-${h.id}`}
                  </td>
                  <td className="py-3.5 px-5 font-semibold text-ink">
                    {h.specialist_name}
                  </td>
                  <td className="py-3.5 px-5 text-ink-2">
                    {(h.amount_egp ?? 0).toLocaleString('en-US')} EGP
                  </td>
                  <td className="py-3.5 px-5 text-ink-2">
                    {(h.platform_cut_egp ?? 0).toLocaleString('en-US')} EGP
                  </td>
                  <td className="py-3.5 px-5 font-bold text-ink">
                    {(h.net_payout_egp ?? 0).toLocaleString('en-US')} EGP
                  </td>
                  <td className="py-3.5 px-5">
                    <span className={`px-2 py-0.5 rounded text-[12px] font-bold ${h.status === 'paid' ? 'bg-ok-tint text-ok' : 'bg-sand text-ink'}`}>
                      {h.status === 'paid' ? t('wpe.paid', 'Paid') : t('wpe.pending', 'Pending')}
                    </span>
                  </td>
                  <td className="py-3.5 px-5 text-ink-2 text-[13px]">
                    {h.paid_at ? new Date(h.paid_at).toLocaleDateString('en-GB') : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </Gate>

      {/* Settle Payout Modal Dialog */}
      <Dialog
        open={Boolean(selectedSpecialist)}
        onClose={() => setSelectedSpecialist(null)}
        title={t('finance.settle_modal_title', 'Settle Specialist Disbursement')}
      >
        {selectedSpecialist && (
          <div className="space-y-4">
            <p className="text-[14px] text-ink-2">
              {t('finance.settle_desc', 'Transfer settlement for {name} ({type}).')
                .replace('{name}', selectedSpecialist.name)
                .replace('{type}', typeLabel(selectedSpecialist.type))}
            </p>

            <div className="bg-paper p-4 rounded-xl space-y-2 text-[14px]">
              <div className="flex justify-between">
                <span className="text-ink-2">{t('finance.completed_sessions', 'Completed Sessions:')}</span>
                <span className="font-bold">{selectedSpecialist.completedSessions}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-2">{t('finance.gross_billings', 'Gross Billings:')}</span>
                <span className="font-bold">{(selectedSpecialist.grossEarned ?? 0).toLocaleString('en-US')} EGP</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-2">{t('wpe.settle_platform_cut', 'Platform Cut ({pct}):').replace('{pct}', pct)}</span>
                <span className="font-bold text-ink-2">-{(selectedSpecialist.platformFee ?? 0).toLocaleString('en-US')} EGP</span>
              </div>
              {(selectedSpecialist.paidAmount ?? 0) > 0 && (
                <div className="flex justify-between">
                  <span className="text-ink-2">{t('qaa.settle_already_paid', 'Already paid out before:')}</span>
                  <span className="font-bold text-ink-2">-{(selectedSpecialist.paidAmount ?? 0).toLocaleString('en-US')} EGP</span>
                </div>
              )}
              <div className="pt-2 border-t border-line flex justify-between text-[16px]">
                <span className="font-bold">{t('finance.net_payout', 'Net Payout to Specialist:')}</span>
                <span className="font-bold text-recover">
                  {(selectedSpecialist.pendingAmount ?? 0).toLocaleString('en-US')} EGP
                </span>
              </div>
            </div>

            <Field
              label={t('finance.settle_ref_label', 'Settlement Reference / Transfer ID')}
              helper={t('finance.settle_ref_helper', 'E.g. Bank wire ref, InstaPay reference, or internal check number.')}
            >
              <input
                className={inputCls}
                maxLength={60}
                placeholder={t('wpe.settle_ref_ph', 'Optional: generated if left empty')}
                value={payoutRef}
                onChange={(e) => setPayoutRef(e.target.value)}
              />
            </Field>

            <div className="flex justify-end gap-3 pt-3">
              <Btn variant="secondary" onClick={() => setSelectedSpecialist(null)}>
                {t('common.cancel', 'Cancel')}
              </Btn>
              <Btn onClick={handleSettle} disabled={isSubmitting || !(selectedSpecialist.pendingAmount > 0)}>
                {isSubmitting ? t('common.processing', 'Processing...') : t('finance.confirm_paid_btn', 'Confirm & Mark as Paid')}
              </Btn>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  )
}

