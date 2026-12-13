import { useEffect, useState } from 'react'
import { ScrollText } from 'lucide-react'
import { Btn, Card, inputCls } from '../../ui'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

type Entry = Awaited<ReturnType<typeof api.getAdminAudit>>['entries'][number]

const PAGE = 15
// Known actions get a translated label; anything else (a route nobody labelled yet) shows its raw name.
const KNOWN = [
  'user.suspended', 'user.reactivated', 'user.role_changed', 'user.created',
  'specialist.approved', 'specialist.rejected', 'specialist.ids_revealed', 'specialist.resubmitted',
  'support.action_suspend_user', 'support.action_cancel_booking', 'support.action_flag_refund', 'support.action_reassign_specialist',
  'support.ticket_updated', 'support.reply_sent', 'support.note_added',
  'finance.payout_settled', 'finance.invoice_issued', 'finance.invoice_paid',
  'org.approved', 'org.rejected', 'org.updated',
]

/** Read-only trail of what staff did: who, what, to whom, when. */
export default function AuditLog() {
  const { t, lang } = useLanguage()
  const [entries, setEntries] = useState<Entry[]>([])
  const [total, setTotal] = useState(0)
  const [group, setGroup] = useState('all')
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const load = (offset: number) => {
    setLoading(true)
    setFailed(false)
    api.getAdminAudit({ limit: PAGE, offset, action: group, q: q.trim() || undefined })
      .then((res) => {
        setEntries((prev) => (offset === 0 ? res.entries : [...prev, ...res.entries]))
        setTotal(res.total)
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    const h = setTimeout(() => load(0), 250)
    return () => clearTimeout(h)
  }, [group, q])

  const label = (action: string) =>
    KNOWN.includes(action) ? t(`${action.startsWith('org.') ? 'qaa' : 'wpe'}.audit_${action.replace('.', '_')}`, action) : action
  const when = (iso: string) =>
    new Date(iso).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const detail = (d: Entry['details']) =>
    d
      ? Object.entries(d)
          .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
          .map(([k, v]) => `${k}: ${String(v).slice(0, 80)}`)
          .join(' · ')
      : ''

  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <h2 className="text-[18px] font-bold text-ink flex items-center gap-2"><ScrollText size={18} aria-hidden /> {t('wpe.audit_title', 'Audit trail')}</h2>
          <p className="text-xs text-ink-2 mt-0.5">{t('wpe.audit_sub', 'Every admin, finance and support action: who did what, and to whom.')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select aria-label={t('wpe.audit_filter', 'Filter by area')} value={group} onChange={(e) => setGroup(e.target.value)} className={`${inputCls} w-auto text-[13px] font-semibold`}>
            <option value="all">{t('wpe.audit_all', 'All areas')}</option>
            <option value="user.">{t('wpe.audit_area_users', 'Users')}</option>
            <option value="specialist.">{t('wpe.audit_area_specialists', 'Specialists')}</option>
            <option value="support.">{t('wpe.audit_area_support', 'Support')}</option>
            <option value="finance.">{t('wpe.audit_area_finance', 'Finance')}</option>
            <option value="org.">{t('qaa.audit_area_orgs', 'Organizations')}</option>
          </select>
          <input
            type="search"
            aria-label={t('wpe.audit_search', 'Search the audit trail')}
            placeholder={t('wpe.audit_search', 'Search the audit trail')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className={`${inputCls} w-48 text-[13px]`}
          />
        </div>
      </div>

      {failed ? (
        <p role="alert" className="text-bad text-[14px] font-semibold">{t('wpe.audit_failed', 'Could not load the audit trail.')}</p>
      ) : entries.length === 0 && !loading ? (
        <p className="text-ink-2 text-[14px]">{t('wpe.audit_empty', 'Nothing recorded yet.')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {entries.map((e) => (
            <li key={e.id} className="py-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-ink">{label(e.action)}</p>
                <p className="text-[12px] text-ink-2">
                  {e.actorName ?? t('wpe.audit_system', 'System')}{e.actorRole ? ` (${e.actorRole})` : ''}
                  {e.targetType ? ` → ${e.targetType} #${e.targetId ?? '-'}` : ''}
                </p>
                {detail(e.details) && <p className="text-[12px] text-ink-2 break-words mt-0.5">{detail(e.details)}</p>}
              </div>
              <span className="text-[12px] text-ink-2 whitespace-nowrap num">{when(e.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}

      {entries.length < total && (
        <div className="mt-4">
          <Btn variant="secondary" disabled={loading} onClick={() => load(entries.length)}>
            {loading ? t('common.loading', 'Loading...') : t('wpe.audit_more', 'Show older')}
          </Btn>
        </div>
      )}
    </Card>
  )
}
