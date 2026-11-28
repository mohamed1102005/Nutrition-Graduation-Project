import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { CalendarPlus, Video, MessageSquare } from 'lucide-react'
import { Avatar, Btn, Card, Dialog, EmptyState, Gate, PageHead, Skeleton, StateSwitcher, StatusBadge, Tabs, type DemoState } from '../../ui'
import { api } from '../../api'
import { useLanguage } from '../../context/LanguageContext'

type Status = 'Confirmed' | 'Completed' | 'Cancelled' | 'Missed'
type B = {
  id: number
  sp: string
  spName: string
  spInitials: string
  spSvc: 'move' | 'eat' | 'recover'
  when: string
  type: string
  status: Status
  ref: string
  upcoming: boolean
}

function formatSlotWhen(startsAtStr?: string) {
  if (!startsAtStr) return 'Scheduled'
  const d = new Date(startsAtStr)
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', ...o }).format(d)
  const time = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit', hour12: true }).format(d)
  return `${f({ weekday: 'short' })} ${f({ day: 'numeric' })} ${f({ month: 'short' })}, ${time}`
}

export default function MyBookings() {
  const { t } = useLanguage()
  const nav = useNavigate()
  const [tab, setTab] = useState<'up' | 'past'>('up')
  const [rows, setRows] = useState<B[]>([])
  const [target, setTarget] = useState<B | null>(null)
  const [state, setState] = useState<DemoState>('loading')
  const [msg, setMsg] = useState('')

  const loadBookings = () => {
    setState('loading')
    api.getBookings()
      .then((res) => {
        const mapped: B[] = (res.bookings || []).map((b: any) => {
          // The API nests the specialist and the slot (see formatBooking on the server).
          const spName: string = b.specialist?.name || ''
          const initials =
            spName
              .replace(/^(Dr\.|Coach)\s+/i, '')
              .split(/\s+/)
              .slice(0, 2)
              .map((x: string) => x[0]?.toUpperCase())
              .join('') || 'SP'
          const spType = b.specialist?.type
          const spSvc = (spType === 'physical_therapist' ? 'recover' : spType === 'nutritionist' ? 'eat' : 'move') as any
          const ended = b.slot?.endsAt ? new Date(b.slot.endsAt).getTime() < Date.now() : false
          const status: Status =
            b.status === 'cancelled' ? 'Cancelled' : b.status === 'no_show' ? 'Missed' : b.status === 'completed' || (b.status === 'confirmed' && ended) ? 'Completed' : 'Confirmed'

          return {
            id: b.id,
            sp: String(b.specialist?.id),
            spName,
            spInitials: initials,
            spSvc,
            when: formatSlotWhen(b.slot?.startsAt),
            type: b.sessionType === 'chat' ? 'Chat check-in' : 'Video call',
            status,
            ref: b.notes || b.package?.name || '',
            upcoming: status === 'Confirmed',
          }
        })
        setRows(mapped)
        setState('loaded')
      })
      .catch((err) => {
        console.error('Failed to load bookings:', err)
        setState('error')
      })
  }

  useEffect(() => {
    loadBookings()
  }, [])

  const list = rows.filter((r) => (tab === 'up' ? r.status === 'Confirmed' : r.status !== 'Confirmed'))
  const empty =
    tab === 'up' ? (
      <EmptyState
        title={t('bookings.empty_upcoming_title', 'No upcoming sessions')}
        text={t('bookings.empty_upcoming_sub', 'Book a session with a trainer, dietitian, or PT to get personalized guidance.')}
        action={<Btn to="/app/my-specialists"><CalendarPlus size={18} aria-hidden /> {t('bookings.book_session', 'Book a session')}</Btn>}
      />
    ) : (
      <EmptyState
        title={t('bookings.empty_past_title', 'No past sessions yet')}
        text={t('bookings.empty_past_sub', 'Completed and cancelled sessions show up here.')}
      />
    )

  return (
    <div>
      <PageHead
        title={t('bookings.title', 'My bookings')}
        sub={t('bookings.sub', 'Free cancellation up to 12 hours before a session.')}
        action={<Btn to="/app/my-specialists">{t('bookings.book_session', 'Book a session')}</Btn>}
      />
      {msg && <p role="status" className="mb-4 rounded-xl bg-sand font-semibold px-4 py-3">{msg}</p>}
      <div className="flex flex-wrap items-center gap-4 mb-5">
        <Tabs
          label={t('bookings.title', 'My bookings')}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'up', label: `${t('bookings.tab_upcoming', 'Upcoming')} (${rows.filter((r) => r.status === 'Confirmed').length})` },
            { id: 'past', label: t('bookings.tab_past', 'Past') },
          ]}
        />
        {/* <StateSwitcher value={state} onChange={setState} /> */}
      </div>
      <Gate state={state} retry={loadBookings} skeleton={<div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div>} empty={<Card>{empty}</Card>}>
        {list.length === 0 ? (
          <Card>{empty}</Card>
        ) : (
          <ul className="space-y-3">
            {list.map((b) => {
              const TypeIcon = b.type === 'Video call' ? Video : MessageSquare
              return (
                <li key={b.id}>
                  <Card className="p-5 flex flex-col md:flex-row md:items-center gap-4">
                    <div className="flex items-center gap-4 flex-1 min-w-0">
                      <Avatar initials={b.spInitials} svc={b.spSvc} />
                      <div className="min-w-0">
                        <p className="font-bold">{b.spName}</p>
                        <p className="text-[15px]">{b.when}</p>
                        <p className="text-[14px] text-ink-2 flex items-center gap-1.5"><TypeIcon size={14} aria-hidden /> {b.type}{b.ref ? ` · ${b.ref}` : ''}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 md:justify-end">
                      <StatusBadge status={b.status} />
                      {b.status === 'Confirmed' && (
                        <>
                          <Btn className="min-h-11 h-11 px-4" to={`/session?booking=${b.id}`}>Join</Btn>
                          <Btn variant="secondary" className="min-h-11 h-11 px-4" onClick={() => nav(`/app/specialists/${b.sp}/book?reschedule=1&bookingId=${b.id}`)}>Reschedule</Btn>
                          <Btn variant="ghost" className="min-h-11 h-11 px-4 underline" onClick={() => setTarget(b)}>Cancel</Btn>
                        </>
                      )}
                      {b.status === 'Completed' && <Btn variant="ghost" className="min-h-11 h-11 px-4 underline" to={`/app/specialists/${b.sp}`}>Book again</Btn>}
                    </div>
                  </Card>
                </li>
              )
            })}
          </ul>
        )}
      </Gate>

      <Dialog open={!!target} onClose={() => setTarget(null)} title={t('bookings.cancel_title', 'Cancel this session?')}>
        {target && (
          <>
            <p className="text-ink-2">
              {target.spName}, {target.when}. {t('bookings.cancel_desc', "They will be told right away. This can't be undone, but you can book a new time.")}
            </p>
            <div className="flex flex-col-reverse sm:flex-row gap-3 mt-6 sm:justify-end">
              <Btn variant="secondary" onClick={() => setTarget(null)}>{t('bookings.keep_session', 'Keep session')}</Btn>
              <Btn
                className="!bg-[#a02a2a] hover:!bg-[#b93a3a]"
                onClick={async () => {
                  try {
                    await api.cancelBooking(target.id)
                    setRows((prev) => prev.map((r) => (r.id === target.id ? { ...r, status: 'Cancelled' } : r)))
                    setMsg(t('bookings.cancelled_msg', 'Session cancelled. It moved to Past.'))
                  } catch (err: any) {
                    if (err?.code === 'TOO_LATE_TO_CANCEL') {
                      setMsg(t('bookings.too_late_msg', 'Cannot cancel: Free cancellation is only allowed up to 12 hours before the session.'))
                    } else {
                      setMsg(err?.message || t('bookings.cancel_fail_msg', 'Failed to cancel session.'))
                    }
                  } finally {
                    setTarget(null)
                  }
                }}
              >
                {t('bookings.confirm_cancel', 'Yes, cancel session')}
              </Btn>
            </div>
          </>
        )}
      </Dialog>
    </div>
  )
}
