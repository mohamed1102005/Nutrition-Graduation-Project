import { useEffect, useState } from 'react'
import { Card, PageHead, Skeleton, Gate, Btn, EmptyState, Tabs, type DemoState } from '../../ui'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'
import MarkInvoicePaidDialog from '../../components/MarkInvoicePaidDialog'

type Inv = Awaited<ReturnType<typeof api.getFinanceOrgInvoices>>['invoices'][number]

/** Seat invoices issued to organizations: what is unpaid, what was received and under which reference. */
export default function FinanceInvoices() {
  const { t, lang } = useLanguage()
  const [rows, setRows] = useState<Inv[]>([])
  const [state, setState] = useState<DemoState>('loading')
  const [tab, setTab] = useState<'issued' | 'paid'>('issued')
  const [target, setTarget] = useState<Inv | null>(null)
  const [msg, setMsg] = useState('')

  const load = () => {
    setState('loading')
    api.getFinanceOrgInvoices()
      .then((res) => {
        setRows(res.invoices)
        setState('loaded')
      })
      .catch(() => setState('error'))
  }
  useEffect(load, [])

  const fmt = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
  const money = (n: number) => `${n.toLocaleString('en-US')} EGP`
  const unpaid = rows.filter((r) => r.status === 'issued')
  const paid = rows.filter((r) => r.status === 'paid')
  const shown = tab === 'issued' ? unpaid : paid
  const sum = (list: Inv[]) => list.reduce((a, r) => a + r.amount_egp, 0)

  return (
    <div>
      <PageHead
        title={t('qaa.invoices_title', 'Organization invoices')}
        sub={t('qaa.invoices_sub', 'Seat invoices sent to organizations. Only paid invoices count as cash in.')}
      />
      {msg && <p role="status" className="mb-4 rounded-xl bg-ok-tint font-semibold px-4 py-3">{msg}</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5">
        <Card className="p-5">
          <p className="label text-ink-2">{t('qaa.invoices_unpaid', 'Waiting for payment')}</p>
          <p className="num text-[32px] leading-none mt-2">{money(sum(unpaid))}</p>
          <p className="text-[12px] text-ink-2 mt-2">{unpaid.length} {t('qaa.invoices_count', 'invoices')}</p>
        </Card>
        <Card className="p-5">
          <p className="label text-ink-2">{t('qaa.invoices_received', 'Received')}</p>
          <p className="num text-[32px] leading-none mt-2">{money(sum(paid))}</p>
          <p className="text-[12px] text-ink-2 mt-2">{paid.length} {t('qaa.invoices_count', 'invoices')}</p>
        </Card>
      </div>
      <div className="mb-4">
        <Tabs
          label={t('qaa.invoices_title', 'Organization invoices')}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'issued', label: `${t('qaa.invoices_tab_unpaid', 'Unpaid')} (${unpaid.length})` },
            { id: 'paid', label: `${t('qaa.invoices_tab_paid', 'Paid')} (${paid.length})` },
          ]}
        />
      </div>
      <Gate
        state={state}
        retry={load}
        skeleton={<Skeleton className="h-64" />}
        empty={<Card><EmptyState title={t('qaa.invoices_empty', 'No invoices yet')} text={t('qaa.invoices_empty_text', 'Invoices appear here after an organization is billed for a month.')} /></Card>}
      >
        {shown.length === 0 ? (
          <Card><EmptyState title={t('qaa.invoices_none_here', 'Nothing in this list')} text="" /></Card>
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-start">
              <thead>
                <tr className="text-[13px] text-ink-2 border-b border-line">
                  <th className="py-3 px-5 font-semibold text-start">{t('qaa.th_org', 'Organization')}</th>
                  <th className="py-3 px-5 font-semibold text-start">{t('qaa.th_period', 'Period')}</th>
                  <th className="py-3 px-5 font-semibold text-start">{t('qaa.th_invoice', 'Invoice')}</th>
                  <th className="py-3 px-5 font-semibold text-end">{t('qaa.th_amount', 'Amount')}</th>
                  <th className="py-3 px-5 font-semibold text-start">{tab === 'paid' ? t('qaa.th_received', 'Received') : t('qaa.th_issued', 'Issued')}</th>
                  <th className="py-3 px-5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((r) => (
                  <tr key={r.id} className="text-[14px]">
                    <td className="py-3.5 px-5 font-semibold">{r.organization_name}</td>
                    <td className="py-3.5 px-5 num">{fmt(r.period_start)} - {fmt(r.period_end)}</td>
                    <td className="py-3.5 px-5 num text-ink-2">
                      {r.reference}
                      {r.seat_days != null && r.days_in_period != null && (
                        <p className="text-[12px]">{r.seat_days} {t('orgp.seat_days', 'seat-days')} × {r.seat_price_egp} ÷ {r.days_in_period}</p>
                      )}
                    </td>
                    <td className="py-3.5 px-5 num font-bold text-end">{money(r.amount_egp)}</td>
                    <td className="py-3.5 px-5 num text-ink-2">
                      {fmt(tab === 'paid' ? r.paid_at : r.issued_at)}
                      {tab === 'paid' && r.paid_reference && <p className="text-[12px]">{r.paid_reference}</p>}
                    </td>
                    <td className="py-3.5 px-5 text-end">
                      {r.status === 'issued' && (
                        <Btn variant="secondary" onClick={() => setTarget(r)}>{t('orgs.mark_paid', 'Mark paid')}</Btn>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </Gate>
      <MarkInvoicePaidDialog
        invoice={target ? { id: target.id, orgName: target.organization_name, amountEgp: target.amount_egp, period: `${fmt(target.period_start)} - ${fmt(target.period_end)}` } : null}
        onClose={() => setTarget(null)}
        onDone={(m) => { setTarget(null); setMsg(m); load() }}
      />
    </div>
  )
}
