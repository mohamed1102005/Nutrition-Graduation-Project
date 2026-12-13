import { useState } from 'react'
import { Btn, Dialog, Field, inputCls } from '../ui'
import { api } from '../api'
import { useLanguage } from '../context/LanguageContext'

/** Confirms an organization's transfer: shows who and how much, and records the payment reference. */
export default function MarkInvoicePaidDialog({
  invoice,
  onClose,
  onDone,
}: {
  invoice: { id: number; orgName: string; amountEgp: number; period: string } | null
  onClose: () => void
  onDone: (message: string) => void
}) {
  const { t } = useLanguage()
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const close = () => {
    setReference('')
    setError('')
    onClose()
  }

  const confirm = async () => {
    if (!invoice) return
    setBusy(true)
    setError('')
    try {
      await api.markOrgInvoicePaid(invoice.id, reference.trim() || undefined)
      const done = t('qaa.invoice_paid_done', '{org}: invoice marked as paid.').replace('{org}', invoice.orgName)
      setReference('')
      onDone(done)
    } catch (err: any) {
      setError(err?.message || t('qaa.invoice_paid_failed', 'Could not mark this invoice as paid.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={Boolean(invoice)} onClose={close} title={t('qaa.invoice_paid_title', 'Mark invoice as paid')}>
      {invoice && (
        <div className="space-y-4">
          <p className="text-[14px] text-ink-2">
            {t('qaa.invoice_paid_desc', 'Confirm that {org} transferred {amount} EGP for {period}.')
              .replace('{org}', invoice.orgName)
              .replace('{amount}', invoice.amountEgp.toLocaleString('en-US'))
              .replace('{period}', invoice.period)}
          </p>
          <Field
            label={t('qaa.invoice_ref_label', 'Payment reference')}
            helper={t('qaa.invoice_ref_helper', 'Bank transfer or receipt number. Left empty, one is generated.')}
          >
            <input className={inputCls} maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
          {error && <p role="alert" className="rounded-xl bg-bad-tint text-bad font-semibold px-4 py-3">{error}</p>}
          <div className="flex justify-end gap-3 pt-2">
            <Btn variant="secondary" onClick={close}>{t('common.cancel', 'Cancel')}</Btn>
            <Btn onClick={confirm} disabled={busy}>
              {busy ? t('common.processing', 'Processing...') : t('qaa.invoice_paid_confirm', 'Confirm payment received')}
            </Btn>
          </div>
        </div>
      )}
    </Dialog>
  )
}
