import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Mic, MicOff, Video, VideoOff, MonitorUp, MessageSquare, PhoneOff, Clock, ArrowLeft, Send, NotebookPen, CircleCheck } from 'lucide-react'
import { Wordmark, SVC, inputCls, Btn, EmptyState, Skeleton } from '../../ui'
import { useLanguage } from '../../context/LanguageContext'
import { api, getStoredUser, ApiError } from '../../api'
import type { SessionEntry, SessionInfo, SessionSnapshot } from '../../api/client'

type Svc = 'move' | 'eat' | 'recover'

const typeSvc = (type?: string): Svc => (type === 'trainer' ? 'move' : type === 'nutritionist' ? 'eat' : 'recover')
const initials = (name = '') =>
  name.replace(/^(Dr\.|Coach)\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'
const pad = (n: number) => String(n).padStart(2, '0')
const clockText = (sec: number) => `${sec < 0 ? '-' : ''}${pad(Math.floor(Math.abs(sec) / 60))}:${pad(Math.abs(sec) % 60)}`
const fill = (text: string, vars: Record<string, string | number>) =>
  Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), text)

const HEARTBEAT_MS = 4000

// ─── Local camera, microphone and screen share ──────────────────────────────

type MediaProblem = 'denied' | 'nodevice' | 'unsupported' | 'busy' | null

function useLocalMedia() {
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [screen, setScreen] = useState<MediaStream | null>(null)
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const [problem, setProblem] = useState<MediaProblem>(null)
  const [screenProblem, setScreenProblem] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)
  const screenRef = useRef<MediaStream | null>(null)
  const runId = useRef(0) // lets a late getUserMedia answer be dropped after stop()

  const stopScreen = useCallback(() => {
    screenRef.current?.getTracks().forEach((tr) => tr.stop())
    screenRef.current = null
    setScreen(null)
  }, [])

  const stop = useCallback(() => {
    runId.current++
    streamRef.current?.getTracks().forEach((tr) => tr.stop())
    streamRef.current = null
    setStream(null)
    stopScreen()
  }, [stopScreen])

  const start = useCallback(async () => {
    if (streamRef.current) return
    const id = ++runId.current
    if (!navigator.mediaDevices?.getUserMedia) {
      setProblem('unsupported')
      return
    }
    const attempt = async (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c)
    let s: MediaStream | null = null
    let why: MediaProblem = null
    for (const c of [{ video: true, audio: true }, { video: true }, { audio: true }]) {
      try {
        s = await attempt(c)
        break
      } catch (e: any) {
        if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') {
          why = 'denied'
          break
        }
        why = e?.name === 'NotReadableError' || e?.name === 'AbortError' ? 'busy' : 'nodevice'
      }
    }
    if (id !== runId.current) {
      s?.getTracks().forEach((tr) => tr.stop())
      return
    }
    if (!s) {
      setProblem(why ?? 'nodevice')
      return
    }
    streamRef.current = s
    setStream(s)
    setProblem(null)
    setMicOn(s.getAudioTracks().length > 0)
    setCamOn(s.getVideoTracks().length > 0)
  }, [])

  const toggleMic = () => {
    const tracks = streamRef.current?.getAudioTracks() ?? []
    if (!tracks.length) return
    const next = !tracks[0].enabled
    tracks.forEach((tr) => (tr.enabled = next))
    setMicOn(next)
  }
  const toggleCam = () => {
    const tracks = streamRef.current?.getVideoTracks() ?? []
    if (!tracks.length) return
    const next = !tracks[0].enabled
    tracks.forEach((tr) => (tr.enabled = next))
    setCamOn(next)
  }
  const toggleScreen = async () => {
    if (screenRef.current) {
      stopScreen()
      return
    }
    setScreenProblem(false)
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setScreenProblem(true)
      return
    }
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: true })
      s.getVideoTracks()[0]?.addEventListener('ended', stopScreen)
      screenRef.current = s
      setScreen(s)
    } catch (e: any) {
      // Closing the browser's picker (or saying no) is not an error worth showing.
      if (e?.name !== 'NotAllowedError' && e?.name !== 'AbortError') setScreenProblem(true)
    }
  }

  useEffect(() => stop, [stop]) // stop every track when the page goes away

  return {
    stream,
    screen,
    micOn: micOn && !!stream?.getAudioTracks().length,
    camOn: camOn && !!stream?.getVideoTracks().length,
    hasMic: !!stream?.getAudioTracks().length,
    hasCam: !!stream?.getVideoTracks().length,
    problem,
    screenProblem,
    start,
    stop,
    toggleMic,
    toggleCam,
    toggleScreen,
  }
}

function VideoEl({ stream, mirror = false, className = '' }: { stream: MediaStream; mirror?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream
  }, [stream])
  return <video ref={ref} autoPlay muted playsInline className={`${className} ${mirror ? '-scale-x-100' : ''}`} />
}

// ─── Page ───────────────────────────────────────────────────────────────────

type Load =
  | { kind: 'loading' }
  | { kind: 'none'; next: { bookingId: number; startsAt: string } | null }
  | { kind: 'error'; code: 'NOT_FOUND' | 'FORBIDDEN' | 'NETWORK' | 'OTHER' }
  | { kind: 'ready'; session: SessionInfo }

export default function Session() {
  const { t, lang } = useLanguage()
  const [params] = useSearchParams()
  const bookingParam = params.get('booking')
  const me = getStoredUser()
  const isSpecialist = me?.role === 'specialist'

  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setLoad({ kind: 'loading' })
    ;(async () => {
      try {
        let id: string | number | null = bookingParam
        if (!id) {
          const cur = await api.getCurrentSession()
          if (!active) return
          if (!cur.bookingId) {
            setLoad({ kind: 'none', next: cur.next })
            return
          }
          id = cur.bookingId
        }
        const res = await api.getBookingSession(id)
        if (active) setLoad({ kind: 'ready', session: res.session })
      } catch (e) {
        if (!active) return
        const status = e instanceof ApiError ? e.status : 0
        setLoad({
          kind: 'error',
          code: status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : status === 0 ? 'NETWORK' : 'OTHER',
        })
      }
    })()
    return () => {
      active = false
    }
  }, [bookingParam, attempt])

  const home = isSpecialist ? '/app/schedule' : '/app/today'
  const homeLabel = isSpecialist ? t('session.back_schedule', 'Back to Schedule') : t('session.back_today', 'Back to Today')
  const back = <Btn to={home}>{homeLabel}</Btn>

  if (load.kind === 'loading') {
    return (
      <div className="min-h-screen bg-paper p-6" aria-busy="true">
        <Skeleton className="h-[420px]" />
      </div>
    )
  }

  if (load.kind === 'none') {
    return (
      <Centered>
        <EmptyState
          title={t('session.none_title', 'No upcoming session')}
          text={
            load.next
              ? fill(t('session.none_next', 'Your next session is on {when}. You can join from 10 minutes before.'), { when: whenText(load.next.startsAt, lang) })
              : isSpecialist
                ? t('session.none_text_specialist', 'There is no confirmed session to join right now.')
                : t('session.none_text', 'Book a session to join a call with your specialist.')
          }
          action={
            <span className="flex flex-wrap gap-3 justify-center">
              {load.next && <Btn variant="secondary" to={`/session?booking=${load.next.bookingId}`}>{t('session.open_next', 'Open that session')}</Btn>}
              {back}
            </span>
          }
        />
      </Centered>
    )
  }

  if (load.kind === 'error') {
    const copy = {
      NOT_FOUND: [t('session.err_notfound_title', 'Session not found'), t('session.err_notfound_text', 'This booking does not exist, or the link is wrong.')],
      FORBIDDEN: [t('session.err_forbidden_title', 'This session is not yours'), t('session.err_forbidden_text', 'Only the client and the specialist of a booking can open its session.')],
      NETWORK: [t('session.err_network_title', 'No connection'), t('session.err_network_text', 'We could not reach the server. Check your internet and try again.')],
      OTHER: [t('session.err_other_title', 'Something went wrong'), t('session.err_other_text', 'We could not load this session. Try again in a moment.')],
    }[load.code]
    const retryable = load.code === 'NETWORK' || load.code === 'OTHER'
    return (
      <Centered>
        <EmptyState
          title={copy[0]}
          text={copy[1]}
          action={
            <span className="flex flex-wrap gap-3 justify-center">
              {retryable && <Btn onClick={() => setAttempt((n) => n + 1)}>{t('common.try_again', 'Try again')}</Btn>}
              {retryable ? <Btn variant="secondary" to={home}>{homeLabel}</Btn> : back}
            </span>
          }
        />
      </Centered>
    )
  }

  return <Room key={load.session.bookingId} initial={load.session} reload={() => setAttempt((n) => n + 1)} />
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-paper grid place-items-center p-6">{children}</div>
}

const whenText = (iso: string, lang: string) => {
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', {
    timeZone: 'Africa/Cairo',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso))
}

// ─── One session: waiting states, lobby, room and the screens after it ──────

type Stage = 'lobby' | 'room' | 'left'

function Room({ initial, reload }: { initial: SessionInfo; reload: () => void }) {
  const { t, lang } = useLanguage()
  const nav = useNavigate()
  const me = getStoredUser()
  const isSpecialist = me?.role === 'specialist'
  const media = useLocalMedia()

  const [info, setInfo] = useState<SessionInfo>(initial)
  const [snap, setSnap] = useState<SessionSnapshot | null>(null)
  const [stage, setStage] = useState<Stage>('lobby')
  const [now, setNow] = useState(Date.now())
  const [joinError, setJoinError] = useState('')
  const [joining, setJoining] = useState(false)
  const [offline, setOffline] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [ending, setEnding] = useState(false)
  const [endError, setEndError] = useState('')
  const [panel, setPanel] = useState<'notes' | 'chat'>('notes')
  const joinedRef = useRef(false)
  const bookingId = info.bookingId

  // One-second clock for the countdown and the session timer.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  // When the session is too early, wake up at the moment it opens.
  const phaseNow = (() => {
    if (info.status === 'cancelled') return 'cancelled'
    if (info.status === 'pending') return 'pending'
    if (info.status === 'completed' || info.status === 'no_show') return 'ended'
    if (now < Date.parse(info.joinableFrom)) return 'early'
    if (now > Date.parse(info.endsAt)) return 'ended'
    return 'open'
  })()

  // Lobby: ask for the camera as soon as the person can join, so they see themselves first.
  useEffect(() => {
    if (phaseNow === 'open' && stage === 'lobby' && info.sessionType === 'video') void media.start()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phaseNow === 'open', stage, info.sessionType])

  // Presence and notes: one heartbeat poll while in the room.
  useEffect(() => {
    if (stage !== 'room') return
    let active = true
    const tick = async () => {
      try {
        const s = await api.sessionHeartbeat(bookingId)
        if (!active) return
        setSnap(s)
        setInfo(s.session)
        setOffline(false)
      } catch (e) {
        if (!active) return
        if (e instanceof ApiError && e.status !== 0) {
          // The server answered with an error (for example the booking was cancelled): reload the real state.
          reload()
        } else setOffline(true)
      }
    }
    const timer = setInterval(tick, HEARTBEAT_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [stage, bookingId, reload])

  // The session ended (time is up, or the specialist ended it): let go of the camera.
  useEffect(() => {
    if (phaseNow === 'ended' || phaseNow === 'cancelled') media.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phaseNow])

  // Closing the tab counts as leaving.
  useEffect(() => {
    const onHide = () => {
      if (joinedRef.current) void api.leaveSession(bookingId).catch(() => {})
    }
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      onHide()
    }
  }, [bookingId])

  const join = async () => {
    setJoining(true)
    setJoinError('')
    try {
      const s = await api.joinSession(bookingId)
      joinedRef.current = true
      setSnap(s)
      setInfo(s.session)
      setStage('room')
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'TOO_EARLY' || e.code === 'SESSION_ENDED' || e.code === 'SESSION_CANCELLED')) reload()
      else setJoinError(e instanceof ApiError && e.status === 0 ? t('session.err_network_text', 'We could not reach the server. Check your internet and try again.') : (e as Error).message)
    } finally {
      setJoining(false)
    }
  }

  const leave = async (then: 'left' | 'home') => {
    setConfirmLeave(false)
    media.stop()
    joinedRef.current = false
    try {
      await api.leaveSession(bookingId)
    } catch {
      // The server also drops us after a few seconds without a heartbeat.
    }
    if (then === 'home') nav(isSpecialist ? '/app/schedule' : '/app/today')
    else setStage('left')
  }

  const endSession = async () => {
    setEnding(true)
    setEndError('')
    try {
      await api.completeBooking(bookingId)
      joinedRef.current = false
      media.stop()
      void api.leaveSession(bookingId).catch(() => {})
      setInfo({ ...info, status: 'completed', phase: 'ended' })
      setConfirmLeave(false)
    } catch (e) {
      setEndError((e as Error).message)
    } finally {
      setEnding(false)
    }
  }

  const other = isSpecialist ? info.client : info.specialist
  const otherName = other.name
  const otherSvc = typeSvc(info.specialist.type)
  const startMs = Date.parse(info.startsAt)
  const durationSec = Math.max(60, Math.round((Date.parse(info.endsAt) - startMs) / 1000))
  const sec = Math.floor((now - startMs) / 1000)
  const started = sec >= 0
  const isChat = info.sessionType === 'chat'
  const otherHere = !!snap && (isSpecialist ? snap.presence.client.here : snap.presence.specialist.here)

  // ── Screens that are not the room ──
  if (phaseNow === 'early') {
    const ms = Date.parse(info.joinableFrom) - now
    const mins = Math.ceil(ms / 60000)
    const left = mins >= 120 ? fill(t('session.in_hours', '{n} hours'), { n: Math.floor(mins / 60) }) : mins >= 60 ? fill(t('session.in_hour_min', '1 hour {n} min'), { n: mins - 60 }) : fill(t('session.in_min', '{n} min'), { n: mins })
    return (
      <Centered>
        <EmptyState
          title={t('session.early_title', 'Too early to join')}
          text={`${fill(t('session.early_text', 'Your session with {name} starts on {when}. You can join from 10 minutes before.'), { name: otherName, when: whenText(info.startsAt, lang) })} ${fill(t('session.early_in', 'Joining opens in {left}.'), { left })}`}
          action={<Btn to={isSpecialist ? '/app/schedule' : '/app/bookings'}>{isSpecialist ? t('session.back_schedule', 'Back to Schedule') : t('session.my_bookings', 'My bookings')}</Btn>}
        />
      </Centered>
    )
  }

  if (phaseNow === 'cancelled' || phaseNow === 'pending') {
    return (
      <Centered>
        <EmptyState
          title={phaseNow === 'cancelled' ? t('session.cancelled_title', 'This session was cancelled') : t('session.pending_title', 'This booking is not confirmed yet')}
          text={phaseNow === 'cancelled' ? t('session.cancelled_text', 'There is nothing to join. You can book another time from your specialists.') : t('session.pending_text', 'You can join once the booking is confirmed.')}
          action={<Btn to={isSpecialist ? '/app/schedule' : '/app/bookings'}>{isSpecialist ? t('session.back_schedule', 'Back to Schedule') : t('session.my_bookings', 'My bookings')}</Btn>}
        />
      </Centered>
    )
  }

  if (phaseNow === 'ended' || stage === 'left') {
    const done = info.status === 'completed'
    const over = phaseNow === 'ended'
    return (
      <Centered>
        <div className="bg-white border border-line rounded-[28px] p-8 max-w-md w-full text-center">
          <div className={`mx-auto size-16 rounded-2xl ${SVC[otherSvc].bg} grid place-items-center`}>
            {done ? <CircleCheck size={30} aria-hidden /> : <Clock size={30} aria-hidden />}
          </div>
          <h1 className="h-display text-[26px] mt-5" style={{ letterSpacing: '-0.02em' }}>
            {done
              ? isSpecialist
                ? t('session.done_title_specialist', 'Session completed')
                : t('session.done_title', 'Session complete')
              : over
                ? t('session.over_title', 'This session has ended')
                : t('session.left_title', 'You left the session')}
          </h1>
          <p className="text-ink-2 mt-2 text-[16px]">
            {done
              ? isSpecialist
                ? fill(t('session.done_text_specialist', 'The session with {name} is marked as completed.'), { name: otherName })
                : fill(t('session.done_text', 'Thanks for meeting {name}. Their notes are in your plan, and your next steps are on Today.'), { name: otherName })
              : over
                ? isSpecialist
                  ? t('session.over_text_specialist', 'The time is up. Mark it as completed so it counts.')
                  : t('session.over_text', 'The time for this session is up.')
                : t('session.left_text', 'You can rejoin until the session time is up.')}
          </p>
          {endError && <p role="alert" className="text-bad text-[15px] mt-3">{endError}</p>}
          <div className="flex flex-wrap gap-3 justify-center mt-6">
            {stage === 'left' && !over && (
              <Btn
                onClick={() => {
                  setStage('lobby')
                  setConfirmLeave(false)
                }}
              >
                {t('session.rejoin', 'Rejoin')}
              </Btn>
            )}
            {isSpecialist && info.status === 'confirmed' && over && (
              <Btn disabled={ending} onClick={endSession}>{ending ? t('session.saving', 'Saving…') : t('session.mark_completed', 'Mark as completed')}</Btn>
            )}
            {!isSpecialist && done && <Btn to="/app/bookings">{t('session.my_bookings', 'My bookings')}</Btn>}
            <Btn variant={stage === 'left' && !over ? 'secondary' : done && !isSpecialist ? 'secondary' : 'primary'} to={isSpecialist ? '/app/schedule' : '/app/today'}>
              {isSpecialist ? t('session.back_schedule', 'Back to Schedule') : t('session.back_today', 'Back to Today')}
            </Btn>
          </div>
        </div>
      </Centered>
    )
  }

  // ── Lobby ──
  if (stage === 'lobby') {
    const problemText = {
      denied: t('session.media_denied', 'Camera or microphone access is blocked. Allow it in your browser settings, or join without them.'),
      nodevice: t('session.media_nodevice', 'No camera or microphone was found. You can still join and use the chat.'),
      busy: t('session.media_busy', 'Your camera or microphone is being used by another app. Close it, or join without them.'),
      unsupported: t('session.media_unsupported', 'This browser cannot use a camera or microphone here. You can still join and use the chat.'),
    }
    return (
      <div className="min-h-screen bg-paper flex flex-col">
        <Header title={`${otherName} · ${isChat ? t('session.kind_chat', 'Chat') : t('session.kind_video', 'Video call')}`} home={isSpecialist ? '/app/schedule' : '/app/today'} t={t} />
        <main className="flex-1 grid place-items-center p-5">
          <div className="w-full max-w-3xl grid md:grid-cols-[1.3fr_1fr] gap-5 items-stretch">
            {!isChat && (
              <div className="relative rounded-[28px] bg-ink text-white aspect-[4/3] md:aspect-auto md:min-h-[320px] overflow-hidden grid place-items-center" aria-label={t('session.preview', 'Your camera preview')}>
                {media.stream && media.camOn ? (
                  <VideoEl stream={media.stream} mirror className="absolute inset-0 size-full object-cover" />
                ) : (
                  <span className={`size-24 rounded-[28px] ${SVC.move.bg} grid place-items-center h-display text-[36px] text-ink`}>{initials(me?.name)}</span>
                )}
                <div className="absolute bottom-4 inset-x-0 flex justify-center gap-3">
                  <RoundBtn on={media.micOn} disabled={!media.hasMic} onClick={media.toggleMic} label={media.micOn ? t('session.mute', 'Mute microphone') : t('session.unmute', 'Unmute microphone')}>{media.micOn ? <Mic size={20} /> : <MicOff size={20} />}</RoundBtn>
                  <RoundBtn on={media.camOn} disabled={!media.hasCam} onClick={media.toggleCam} label={media.camOn ? t('session.cam_off', 'Turn camera off') : t('session.cam_on', 'Turn camera on')}>{media.camOn ? <Video size={20} /> : <VideoOff size={20} />}</RoundBtn>
                </div>
              </div>
            )}
            <div className="bg-white border border-line rounded-[28px] p-6 flex flex-col justify-center">
              <p className="label">{whenText(info.startsAt, lang)}</p>
              <h1 className="h-display text-[26px] mt-1" style={{ letterSpacing: '-0.02em' }}>
                {fill(t('session.ready_title', 'Ready to meet {name}?'), { name: otherName })}
              </h1>
              {info.topic && <p className="text-ink-2 mt-2">{info.topic}</p>}
              {media.problem && !isChat && <p role="status" className="text-[15px] text-ink-2 mt-3 rounded-xl bg-warn/15 p-3">{problemText[media.problem]}</p>}
              {joinError && <p role="alert" className="text-bad text-[15px] mt-3">{joinError}</p>}
              <div className="mt-5 flex flex-wrap gap-3">
                <Btn disabled={joining} onClick={join}>{joining ? t('session.joining', 'Joining…') : t('session.join', 'Join now')}</Btn>
                <Btn variant="secondary" to={isSpecialist ? '/app/schedule' : '/app/today'}>{t('common.cancel', 'Cancel')}</Btn>
              </div>
            </div>
          </div>
        </main>
      </div>
    )
  }

  // ── Room ──
  const clock = clockText(sec)
  const remainingSec = Math.max(0, durationSec - Math.max(sec, 0))
  const statusText = otherHere
    ? t('session.connected', 'Connected')
    : started
      ? t('session.waiting_short', 'Waiting')
      : t('session.waiting_start', 'Waiting to start')
  const others = snap?.presence
  const stageTitle = otherHere ? fill(t('session.is_here', '{name} is here'), { name: otherName }) : fill(t('session.waiting_for', 'Waiting for {name} to join'), { name: otherName })
  const sharing = !!media.screen

  const notesPanel = (
    <NotesPanel
      entries={snap?.notes ?? []}
      kind="note"
      bookingId={bookingId}
      onSnap={setSnap}
      info={info}
      t={t}
      placeholder={t('session.note_placeholder', 'Add a note for your team')}
      empty={t('session.no_notes', 'No notes for this session yet.')}
      send={t('session.add_note', 'Add note')}
    />
  )
  const chatPanel = (
    <NotesPanel
      entries={snap?.messages ?? []}
      kind="chat"
      bookingId={bookingId}
      onSnap={setSnap}
      info={info}
      t={t}
      placeholder={t('session.chat_placeholder', 'Write a message')}
      empty={fill(t('session.no_messages', 'Say hello to {name}.'), { name: otherName })}
      send={t('session.send', 'Send')}
      bubbles
    />
  )

  return (
    <div className="min-h-screen bg-paper lg:h-[100dvh] lg:overflow-hidden flex flex-col">
      <Header title={`${otherName} · ${isChat ? t('session.kind_chat', 'Chat') : t('session.kind_video', 'Video call')}`} home={isSpecialist ? '/app/schedule' : '/app/today'} t={t} />
      {offline && <p role="status" className="bg-warn/20 text-[14px] px-5 py-2 text-center">{t('session.offline', 'Connection lost. Trying to reconnect…')}</p>}

      <div className="flex-1 min-h-0 grid lg:grid-cols-[1fr_380px] gap-5 p-5 lg:p-6">
        <section aria-label={isChat ? t('session.kind_chat', 'Chat') : t('session.kind_video', 'Video call')} className="relative rounded-[28px] bg-ink text-white min-h-[420px] lg:min-h-0 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between p-5 gap-3">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 h-8 text-[14px] font-semibold" role="status">
              <span className={`size-2 rounded-full ${otherHere ? 'bg-ok' : 'bg-warn'}`} aria-hidden /> {statusText}
            </span>
            <span className="inline-flex items-center gap-2 text-[14px] font-semibold"><Clock size={16} aria-hidden /> <span className="num" dir="ltr">{clock}</span></span>
          </div>

          {isChat ? (
            <div className="flex-1 min-h-0 flex flex-col bg-white text-ink mx-5 mb-5 rounded-2xl p-4">
              <p className="text-[14px] text-ink-2 mb-2" role="status">{stageTitle}</p>
              {chatPanel}
            </div>
          ) : (
            <>
              <div className="flex-1 grid place-items-center px-4">
                <div className="text-center">
                  <div className={`relative mx-auto size-32 sm:size-40 rounded-[36px] ${SVC[otherSvc].bg} grid place-items-center h-display text-[48px] sm:text-[60px] text-ink transition ${otherHere ? '' : 'opacity-40'}`}>
                    {initials(otherName)}
                    {otherHere && <span className="absolute -bottom-1 -end-1 size-5 rounded-full bg-ok border-4 border-ink" aria-hidden />}
                  </div>
                  <p className="h-display text-[24px] mt-5" style={{ letterSpacing: '-0.02em' }}>{otherName}</p>
                  <p className="text-white/70 text-[15px]" role="status">{stageTitle}</p>
                  {sharing && media.screen && (
                    <div className="mt-4 mx-auto w-56 sm:w-72 rounded-xl overflow-hidden border border-white/20">
                      <VideoEl stream={media.screen} className="w-full aspect-video bg-black object-contain" />
                      <p className="text-[13px] bg-white/10 py-1">{t('session.sharing', 'You are sharing your screen')}</p>
                    </div>
                  )}
                </div>
              </div>
              <div className={`absolute end-4 top-16 w-28 sm:w-40 aspect-[4/3] rounded-2xl bg-[#2a2e35] border border-white/15 overflow-hidden grid place-items-center`}>
                {media.stream && media.camOn ? (
                  <VideoEl stream={media.stream} mirror className="absolute inset-0 size-full object-cover" />
                ) : (
                  <span className="text-[13px] text-white/80 flex flex-col items-center gap-1 px-2 text-center">
                    <span className={`size-10 rounded-xl ${SVC.move.bg} grid place-items-center font-display font-extrabold text-ink`}>{initials(me?.name)}</span>
                    {media.problem ? t('session.no_camera', 'No camera') : <span className="inline-flex items-center gap-1"><VideoOff size={14} aria-hidden /> {t('session.camera_off', 'Camera off')}</span>}
                  </span>
                )}
                <span className="absolute bottom-1.5 start-2 text-[13px] font-semibold drop-shadow">{t('session.you', 'You')}</span>
              </div>
              {(media.problem || media.screenProblem) && (
                <p role="status" className="mx-5 mb-2 text-[14px] bg-white/10 rounded-xl p-3">
                  {media.screenProblem ? t('session.screen_failed', 'Screen sharing is not available in this browser.') : t('session.media_denied_short', 'Camera or microphone is unavailable. The other person can still see you are here.')}
                </p>
              )}
            </>
          )}

          <div className="p-5 flex flex-wrap justify-center items-center gap-3 sm:gap-4">
            {!isChat && (
              <>
                <RoundBtn on={media.micOn} disabled={!media.hasMic} pressed={!media.micOn} onClick={media.toggleMic} label={media.micOn ? t('session.mute', 'Mute microphone') : t('session.unmute', 'Unmute microphone')} big>{media.micOn ? <Mic size={22} /> : <MicOff size={22} />}</RoundBtn>
                <RoundBtn on={media.camOn} disabled={!media.hasCam} pressed={!media.camOn} onClick={media.toggleCam} label={media.camOn ? t('session.cam_off', 'Turn camera off') : t('session.cam_on', 'Turn camera on')} big>{media.camOn ? <Video size={22} /> : <VideoOff size={22} />}</RoundBtn>
                <RoundBtn on={!sharing} pressed={sharing} onClick={media.toggleScreen} label={sharing ? t('session.stop_share', 'Stop sharing screen') : t('session.share', 'Share screen')} big><MonitorUp size={22} /></RoundBtn>
                <RoundBtn on pressed={panel === 'chat'} onClick={() => setPanel(panel === 'chat' ? 'notes' : 'chat')} label={t('session.open_chat', 'Open chat')} big className="lg:hidden"><MessageSquare size={22} /></RoundBtn>
              </>
            )}
            <RoundBtn danger onClick={() => setConfirmLeave(true)} label={t('session.leave', 'Leave session')} big><PhoneOff size={22} /></RoundBtn>
          </div>

          {confirmLeave && (
            <div role="alertdialog" aria-modal="true" aria-label={t('session.leave', 'Leave session')} className="absolute inset-0 bg-ink/80 grid place-items-center p-5 z-10">
              <div className="bg-white text-ink rounded-2xl p-6 max-w-sm w-full">
                <p className="h-display text-[22px]">{t('session.leave_q', 'Leave the session?')}</p>
                <p className="text-ink-2 mt-2">{t('session.leave_text', 'You can rejoin until the session time is up.')}</p>
                {endError && <p role="alert" className="text-bad text-[15px] mt-2">{endError}</p>}
                <div className="flex flex-wrap gap-3 mt-5 justify-end">
                  <Btn variant="secondary" onClick={() => setConfirmLeave(false)}>{t('session.stay', 'Stay')}</Btn>
                  {isSpecialist && (
                    <Btn variant="secondary" disabled={ending || !started} onClick={endSession} title={!started ? t('session.end_after_start', 'You can end the session once it has started.') : undefined}>
                      {ending ? t('session.saving', 'Saving…') : t('session.end', 'End session')}
                    </Btn>
                  )}
                  <Btn onClick={() => leave(isSpecialist ? 'home' : 'left')}>{t('session.leave_btn', 'Leave')}</Btn>
                </div>
                {isSpecialist && <p className="text-[13px] text-ink-2 mt-3">{t('session.end_hint', 'Ending marks the session as completed for both of you.')}</p>}
              </div>
            </div>
          )}
        </section>

        <aside className="bg-white border border-line rounded-[28px] p-5 flex flex-col min-h-[360px] lg:min-h-0">
          <div className={`${SVC[otherSvc].tint} rounded-2xl p-4 flex items-baseline justify-between`}>
            <div>
              <p className="label">{started ? t('session.time', 'Session time') : t('session.starts_in', 'Starts in')}</p>
              <p className="num text-[36px] leading-none mt-1" dir="ltr">{clock}</p>
            </div>
            <p className="text-[14px] font-semibold">{t('session.left', 'left')} <span className="num" dir="ltr">{clockText(remainingSec)}</span></p>
          </div>

          <ul className="mt-4 flex flex-wrap gap-2 text-[14px]" aria-label={t('session.who_is_here', 'Who is here')}>
            <Who name={t('session.you', 'You')} mark={initials(me?.name)} here svc="move" />
            <Who name={otherName} here={otherHere} svc={otherSvc} />
          </ul>
          {others && !otherHere && others[isSpecialist ? 'client' : 'specialist'].leftAt && (
            <p className="text-[14px] text-ink-2 mt-2">{fill(t('session.left_room', '{name} left the room.'), { name: otherName })}</p>
          )}

          {!isChat && (
            <div role="tablist" className="mt-4 grid grid-cols-2 gap-1 bg-ink/5 rounded-xl p-1">
              {(['notes', 'chat'] as const).map((k) => (
                <button key={k} role="tab" aria-selected={panel === k} onClick={() => setPanel(k)} className={`h-10 rounded-lg text-[15px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer ${panel === k ? 'bg-white shadow-sm' : 'text-ink-2'}`}>
                  {k === 'notes' ? <NotebookPen size={16} aria-hidden /> : <MessageSquare size={16} aria-hidden />}
                  {k === 'notes' ? t('session.tab_notes', 'Notes') : t('session.tab_chat', 'Chat')}
                </button>
              ))}
            </div>
          )}
          {isChat && <h2 className="h-display text-[20px] mt-5" style={{ letterSpacing: '-0.02em' }}>{t('session.shared_notes', 'Shared plan notes')}</h2>}
          <div className="flex-1 min-h-0 flex flex-col mt-3">{isChat || panel === 'notes' ? notesPanel : chatPanel}</div>
        </aside>
      </div>
    </div>
  )
}

// ─── Small pieces ───────────────────────────────────────────────────────────

function Header({ title, home, t }: { title: string; home: string; t: (k: string, f?: string) => string }) {
  return (
    <header className="h-16 shrink-0 px-5 lg:px-8 flex items-center justify-between border-b border-line bg-paper gap-3">
      <div className="flex items-center gap-4">
        <Link to={home} className="size-11 grid place-items-center rounded-xl hover:bg-ink/5 rtl:rotate-180" aria-label={t('session.back', 'Back')}><ArrowLeft size={20} /></Link>
        <Wordmark className="hidden sm:inline-flex" />
      </div>
      <p className="text-[14px] text-ink-2 truncate">{title}</p>
    </header>
  )
}

function RoundBtn({ on = true, pressed, danger, big, disabled, onClick, label, children, className = '' }: {
  on?: boolean; pressed?: boolean; danger?: boolean; big?: boolean; disabled?: boolean; onClick: () => void; label: string; children: React.ReactNode; className?: string
}) {
  const size = big ? 'size-14' : 'size-12'
  const tone = danger ? 'bg-[#a02a2a] text-white' : on ? 'bg-white/15 text-white hover:bg-white/25' : 'bg-white text-ink'
  return (
    <button type="button" className={`${size} rounded-full grid place-items-center cursor-pointer transition disabled:opacity-40 disabled:cursor-not-allowed ${tone} ${className}`} aria-pressed={pressed} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}

function Who({ name, mark, here, svc }: { name: string; mark?: string; here: boolean; svc: Svc }) {
  return (
    <li className={`inline-flex items-center gap-2 rounded-full pe-3 ps-1 h-8 ${here ? SVC[svc].tint : 'bg-ink/5 text-ink-2'}`}>
      <span className={`size-6 rounded-full grid place-items-center text-[11px] font-bold ${here ? SVC[svc].bg + ' text-ink' : 'bg-ink/10'}`} aria-hidden>{mark ?? initials(name)}</span>
      <span className="truncate max-w-[9rem]">{name}</span>
      <span className={`size-2 rounded-full ${here ? 'bg-ok' : 'bg-ink/25'}`} aria-hidden />
    </li>
  )
}

/** Notes or chat: a list plus a one-line form. Both are saved on the server. */
function NotesPanel({ entries, kind, bookingId, onSnap, info, t, placeholder, empty, send, bubbles }: {
  entries: SessionEntry[]; kind: 'note' | 'chat'; bookingId: number; onSnap: (s: SessionSnapshot) => void; info: SessionInfo
  t: (k: string, f?: string) => string; placeholder: string; empty: string; send: string; bubbles?: boolean
}) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [entries.length])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const body = draft.trim()
    if (!body || busy) return
    setBusy(true)
    setError('')
    try {
      onSnap(await api.postSessionNote(bookingId, body, kind))
      setDraft('')
    } catch (err) {
      setError((err as Error).message || t('session.note_failed', 'Could not save. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <ul ref={listRef} className="space-y-2 flex-1 overflow-y-auto min-h-[140px]" aria-label={kind === 'note' ? t('session.tab_notes', 'Notes') : t('session.tab_chat', 'Chat')}>
        {entries.length === 0 && <li className="text-ink-2 text-[15px]">{empty}</li>}
        {entries.map((n) => {
          const svc: Svc = n.authorRole === 'specialist' ? typeSvc(info.specialist.type) : 'move'
          const who = n.mine ? t('session.you', 'You') : n.authorName
          const role = n.authorRole === 'specialist' ? t('session.role_specialist', 'Specialist') : t('session.role_client', 'Client')
          return (
            <li key={n.id} className={`${SVC[svc].tint} rounded-xl p-3 ${bubbles && n.mine ? 'ms-8' : ''} ${bubbles && !n.mine ? 'me-8' : ''}`}>
              <p className="label">{who} · {role}</p>
              <p className="text-[15px] leading-6 whitespace-pre-wrap break-words">{n.body}</p>
            </li>
          )
        })}
      </ul>
      {error && <p role="alert" className="text-bad text-[14px] mt-2">{error}</p>}
      <form className="mt-3 flex gap-2" onSubmit={submit}>
        <input aria-label={placeholder} placeholder={placeholder} maxLength={2000} className={inputCls} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button disabled={busy || !draft.trim()} className="size-12 shrink-0 rounded-xl bg-ink text-white grid place-items-center cursor-pointer disabled:opacity-40" aria-label={send} title={send}><Send size={18} className="rtl:-scale-x-100" /></button>
      </form>
    </>
  )
}
