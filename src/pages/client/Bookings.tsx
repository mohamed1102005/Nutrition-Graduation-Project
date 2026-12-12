import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { CalendarPlus, Video, MessageSquare, Lock } from 'lucide-react'
import { Avatar, Btn, Card, Dialog, EmptyState, Gate, PageHead, Skeleton, StatusBadge, Tabs, type DemoState } from '../../ui'
import { api, type BookingView } from '../../api'
import { useLanguage } from '../../context/LanguageContext'
import { bookingErrorMessage, cairoSlot, fieldOfType, fmt, initialsOf, money } from '../../components/care/bookingUtils'

type Status = 'Confirmed' | 'Completed' | 'Cancelled' | 'Missed'

// What the server says about each booking is the rule: the 12-hour window is never recomputed here.
function statusOf(b: BookingView): Status {
  const ended = new Date(b.slot.endsAt).getTime() < Date.now()
  if (b.status === 'cancelled') return 'Cancelled'
  if (b.status === 'no_show') return 'Missed'
  if (b.status === 'completed' || (b.status === 'confirmed' && ended)) return 'Completed'
  return 'Confirmed'
}

export default function MyBookings() {
  const { t, lang } = useLanguage()
  const nav = useNavigate()
  const loc = useLocation()
  const [tab, setTab] = useState<'up' | 'past'>('up')
  const [rows, setRows] = useState<BookingView[]>([])
  const [windowHours, setWindowHours] = useState(12)
  const [target, setTarget] = useState<BookingView | null>(null)
  const [state, setState] = useState<DemoState>('loading')
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(
    (loc.state as { notice?: string } | null)?.notice === 'rescheduled'
      ? { text: t('bookings.rescheduled_msg', 'Session moved to the new time.'), tone: 'ok' }
      : null,
  )
  const [cancelling, setCancelling] = useState(false)
  const cancelling_ = useRef(false)

  const loadBookings = () => {
    setState('loading')
    api
      .getBookings()
      .then((res) => {
        setRows(res.bookings || [])
        setWindowHours(res.policy?.cancelWindowHours ?? 12)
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

  const upcoming = rows.filter((r) => statusOf(r) === 'Confirmed')
  const list = tab === 'up' ? upcoming.slice().sort((a, b) => a.slot.startsAt.localeCompare(b.slot.startsAt)) : rows.filter((r) => statusOf(r) !== 'Confirmed')
  const statusLabel: Record<Status, string> = {
    Confirmed: t('bookings.status_confirmed', 'Confirmed'),
    Completed: t('bookings.status_completed', 'Completed'),
    Cancelled: t('bookings.status_cancelled', 'Cancelled'),
    Missed: t('bookings.status_missed', 'Missed'),
  }
  const empty =
    tab === 'up' ? (
      <EmptyState
        title={t('bookings.empty_upcoming_title', 'No upcoming sessions')}
        text={t('bookings.empty_upcoming_sub', 'Book a session with a trainer, dietitian, or PT to get personalized guidance.')}
        action={<Btn to="/app/my-specialists"><CalendarPlus size={18} aria-hidden /> {t('bookings.book_session', 'Book a session')}</Btn>}
      />
    ) : (
      <EmptyState title={t('bookings.empty_past_title', 'No past sessions yet')} text={t('bookings.empty_past_sub', 'Completed and cancelled sessions show up here.')} />
    )

  // What the client gets back, from the same fields the server uses to refund.
  const refundText = (b: BookingView) =>
    b.paidWithPackageCredit
      ? t('bookings.refund_credit', 'The session goes back to your package.')
      : b.priceEgp > 0
        ? fmt(t('bookings.refund_money', 'You get {amount} back.'), { amount: money(b.priceEgp, lang) })
        : ''

  const doCancel = async () => {
    if (!target || cancelling_.current) return
    cancelling_.current = true
    setCancelling(true)
    try {
      const res = await api.cancelBooking(target.id)
      setMsg({
        text: res.refund.creditReturned
          ? t('bookings.cancelled_credit', 'Session cancelled. The session went back to your package.')
          : res.refund.refunded && res.refund.amountEgp > 0
            ? fmt(t('bookings.cancelled_refund', 'Session cancelled. {amount} is on its way back to you.'), { amount: money(res.refund.amountEgp, lang) })
            : t('bookings.cancelled_msg', 'Session cancelled. It moved to Past.'),
        tone: 'ok',
      })
    } catch (err) {
      console.error('Cancel failed:', err)
      setMsg({ text: bookingErrorMessage(err, t), tone: 'bad' })
    } finally {
      cancelling_.current = false
      setCancelling(false)
      setTarget(null)
      // Show what the server says now, whichever way it went (a cancelled, or a refused, booking).
      loadBookings()
    }
  }

  return (
    <div>
      <PageHead
        title={t('bookings.title', 'My bookings')}
        sub={fmt(t('bookings.sub_hours', 'Free cancellation up to {h} hours before a session.'), { h: windowHours })}
        action={<Btn to="/app/my-specialists">{t('bookings.book_session', 'Book a session')}</Btn>}
      />
      {msg && (
        <p role="status" className={`mb-4 rounded-xl font-semibold px-4 py-3 ${msg.tone === 'ok' ? 'bg-sand' : 'bg-bad-tint text-bad'}`}>
          {msg.text}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-4 mb-5">
        <Tabs
          label={t('bookings.title', 'My bookings')}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'up', label: `${t('bookings.tab_upcoming', 'Upcoming')} (${upcoming.length})` },
            { id: 'past', label: t('bookings.tab_past', 'Past') },
          ]}
        />
      </div>
      <Gate state={state} retry={loadBookings} skeleton={<div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div>} empty={<Card>{empty}</Card>}>
        {list.length === 0 ? (
          <Card>{empty}</Card>
        ) : (
          <ul className="space-y-3">
            {list.map((b) => {
              const status = statusOf(b)
              const TypeIcon = b.sessionType === 'video' ? Video : MessageSquare
              const when = cairoSlot(b.slot.startsAt, lang).label
              return (
                <li key={b.id}>
                  <Card className="p-5 flex flex-col lg:flex-row lg:items-center gap-4">
                    <div className="flex items-center gap-4 flex-1 min-w-0">
                      <Avatar initials={initialsOf(b.specialist.name)} svc={fieldOfType(b.specialist.type)} />
                      <div className="min-w-0">
                        <p className="font-bold">{b.specialist.name}</p>
                        <p className="text-[15px]">{when}</p>
                        <p className="text-[14px] text-ink-2 flex items-center gap-1.5">
                          <TypeIcon size={14} aria-hidden /> {b.sessionType === 'video' ? t('booking.video_call', 'Video call') : t('booking.chat_checkin', 'Chat check-in')}
                          {b.package ? ` · ${b.package.name}` : ''}
                          {b.reference ? ` · ${b.reference}` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 lg:justify-end">
                      <StatusBadge status={status} label={statusLabel[status]} />
                      {status === 'Confirmed' && (
                        <>
                          <Btn className="min-h-11 h-11 px-4" to={`/session?booking=${b.id}`}>{t('bookings.join', 'Join')}</Btn>
                          {b.canReschedule && (
                            <Btn variant="secondary" className="min-h-11 h-11 px-4" onClick={() => nav(`/app/specialists/${b.specialist.id}/book?reschedule=1&bookingId=${b.id}`)}>
                              {t('bookings.reschedule', 'Reschedule')}
                            </Btn>
                          )}
                          {b.canCancel && (
                            <Btn variant="ghost" className="min-h-11 h-11 px-4 underline" onClick={() => setTarget(b)}>
                              {t('bookings.cancel', 'Cancel')}
                            </Btn>
                          )}
                          {!b.canCancel && !b.canReschedule && (
                            <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-2 max-w-[220px]">
                              <Lock size={14} aria-hidden className="shrink-0" />
                              {fmt(t('bookings.locked', 'Changes closed {h} hours before the session.'), { h: windowHours })}
                            </span>
                          )}
                        </>
                      )}
                      {status === 'Completed' && (
                        <Btn variant="ghost" className="min-h-11 h-11 px-4 underline" to={`/app/specialists/${b.specialist.id}/book`}>
                          {t('bookings.book_again', 'Book again')}
                        </Btn>
                      )}
                    </div>
                  </Card>
                </li>
              )
            })}
          </ul>
        )}
      </Gate>

      <Dialog open={!!target} onClose={() => !cancelling && setTarget(null)} title={t('bookings.cancel_title', 'Cancel this session?')}>
        {target && (
          <>
            <p className="text-ink-2">
              {target.specialist.name}, {cairoSlot(target.slot.startsAt, lang).label}. {t('bookings.cancel_desc', "They will be told right away. This can't be undone, but you can book a new time.")}
            </p>
            {refundText(target) && <p className="mt-3 font-semibold">{refundText(target)}</p>}
            <div className="flex flex-col-reverse sm:flex-row gap-3 mt-6 sm:justify-end">
              <Btn variant="secondary" disabled={cancelling} onClick={() => setTarget(null)}>{t('bookings.keep_session', 'Keep session')}</Btn>
              <Btn className="!bg-bad hover:!bg-bad/90" disabled={cancelling} onClick={doCancel}>
                {cancelling ? t('bookings.cancelling', 'Cancelling...') : t('bookings.confirm_cancel', 'Yes, cancel session')}
              </Btn>
            </div>
          </>
        )}
      </Dialog>
    </div>
  )
}
