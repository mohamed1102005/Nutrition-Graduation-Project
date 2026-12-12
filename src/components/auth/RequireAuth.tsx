import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { WifiOff } from 'lucide-react'
import { api, getToken, IS_DEMO_MODE, isTransientError, NETWORK_ERROR_EVENT, SESSION_EXPIRED_EVENT } from '../../api'
import { useLanguage } from '../../context/LanguageContext'
import { AuthContext } from './AuthContext'

// The user the server confirmed for a token. Kept for the page's lifetime so moving between /app,
// /session and /onboarding does not re-check the session each time.
let verified: { token: string; user: any } | null = null
const cachedUser = () => {
  const token = getToken()
  return token && verified?.token === token ? verified.user : null
}

// Loaded only for the rare user who must replace a temporary password.
const ForcedPasswordChange = lazy(() => import('../../pages/Auth').then((m) => ({ default: m.ForcedPasswordChange })))

const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 10000]

/**
 * Guards every signed-in page (/app, /session, /onboarding).
 *
 * - No token: go to /login and come back to this page afterwards. In demo builds only, a visit with no
 *   token at all starts as the demo client. A token is never replaced with another account.
 * - Token: ask the server who it belongs to before showing anything. If the API is unreachable (it is
 *   restarting, or the network dropped) keep the token, show "Reconnecting..." and retry with backoff.
 *   Only a real rejection (401, suspended account) ends the session.
 * - Once the API answers again the page below is remounted, so whatever failed meanwhile loads again.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const location = useLocation()
  const { t } = useLanguage()
  const [user, setUserState] = useState<any>(cachedUser)
  const [status, setStatus] = useState<'checking' | 'ready' | 'reconnecting'>(() => (cachedUser() ? 'ready' : 'checking'))
  const [reloadKey, setReloadKey] = useState(0)
  const [expired, setExpired] = useState(false)
  // Decided once on arrival. Later token removals are either a rejected session (the event below) or the
  // user signing out, which navigates by itself: neither should bounce back to the page being left.
  const [arrivedSignedOut] = useState(() => !getToken() && !IS_DEMO_MODE)

  const alive = useRef(true)
  const reconnecting = useRef(false)
  const attempt = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const retryNow = useRef<() => void>(() => {})

  const accept = useCallback((next: any) => {
    const token = getToken()
    if (token) {
      // A different account means different data everywhere: remount the pages below.
      if (verified?.user?.id !== next?.id) setReloadKey((k) => k + 1)
      verified = { token, user: next }
    }
    setUserState(next)
    setStatus('ready')
  }, [])

  // Ask the server who the token belongs to. With no token at all, demo builds start as the demo client.
  const fetchUser = useCallback(async () => {
    if (getToken()) return api.getMe()
    return (await api.login('sara@demo.com', 'demo1234')).user
  }, [])

  const startReconnect = useCallback(() => {
    if (reconnecting.current || !alive.current) return
    reconnecting.current = true
    attempt.current = 0
    setStatus('reconnecting')
    const tick = async () => {
      clearTimeout(timer.current)
      try {
        const next = await fetchUser()
        if (!alive.current) return
        reconnecting.current = false
        accept(next)
        setReloadKey((k) => k + 1)
      } catch (err) {
        if (!alive.current) return
        if (isTransientError(err)) {
          const delay = RETRY_DELAYS_MS[Math.min(attempt.current++, RETRY_DELAYS_MS.length - 1)]
          timer.current = setTimeout(tick, delay)
        } else {
          reconnecting.current = false
          setExpired(true)
        }
      }
    }
    retryNow.current = tick
    timer.current = setTimeout(tick, RETRY_DELAYS_MS[0])
  }, [accept, fetchUser])

  useEffect(() => {
    alive.current = true
    const onExpired = () => setExpired(true)
    const onNetwork = () => startReconnect()
    const onOnline = () => (reconnecting.current ? retryNow.current() : undefined)
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    window.addEventListener(NETWORK_ERROR_EVENT, onNetwork)
    window.addEventListener('online', onOnline)

    if (!cachedUser() && (getToken() || IS_DEMO_MODE)) {
      fetchUser()
        .then((next) => alive.current && accept(next))
        .catch((err) => {
          if (!alive.current) return
          if (isTransientError(err)) startReconnect()
          else {
            // Rejected for real (expired token, suspended account): drop it and ask for a login.
            api.logout()
            setExpired(true)
          }
        })
    }

    return () => {
      alive.current = false
      reconnecting.current = false
      clearTimeout(timer.current)
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
      window.removeEventListener(NETWORK_ERROR_EVENT, onNetwork)
      window.removeEventListener('online', onOnline)
    }
  }, [accept, fetchUser, startReconnect])

  const ctx = useMemo(() => ({ user, setUser: accept }), [user, accept])

  const back = `${location.pathname}${location.search}${location.hash}`
  if (expired || arrivedSignedOut) {
    return <Navigate to="/login" state={{ from: back }} replace />
  }
  if (!user) {
    return (
      <div className="min-h-screen bg-paper grid place-items-center p-6 text-center">
        <div role="status" className="max-w-sm">
          <div className="size-8 rounded-full border-2 border-line border-t-ink animate-spin mx-auto" aria-hidden />
          <p className="mt-4 font-bold">
            {status === 'reconnecting' ? t('auth.reconnecting', 'Reconnecting...') : t('auth.checking', 'Checking your session...')}
          </p>
          {status === 'reconnecting' && (
            <>
              <p className="mt-1 text-[15px] text-ink-2">
                {t('auth.reconnecting_sub', 'We cannot reach the server right now. You are still signed in. We will keep trying.')}
              </p>
              <button type="button" onClick={() => retryNow.current()} className="mt-4 min-h-11 px-5 rounded-full border border-ink/20 font-bold cursor-pointer hover:border-ink">
                {t('auth.retry_now', 'Try now')}
              </button>
            </>
          )}
        </div>
      </div>
    )
  }
  if (user.mustChangePassword) {
    // A temporary password (set by someone else) must be replaced before anything else loads. The server enforces it too.
    return (
      <Suspense fallback={null}>
        <ForcedPasswordChange onDone={() => accept({ ...user, mustChangePassword: false })} />
      </Suspense>
    )
  }
  if (user.role === 'client' && user.onboardingCompleted === false && location.pathname.startsWith('/app')) {
    // A client who has not finished onboarding has no profile for specialists to work with.
    return <Navigate to="/onboarding" replace />
  }

  return (
    <AuthContext.Provider value={ctx}>
      {status === 'reconnecting' && (
        <div role="status" className="fixed top-[72px] inset-x-0 z-[60] flex justify-center pointer-events-none">
          <span className="pointer-events-auto inline-flex items-center gap-2 rounded-full bg-ink text-white text-[14px] font-semibold px-4 h-10 shadow-[0_12px_32px_rgba(20,22,26,0.25)]">
            <WifiOff size={16} aria-hidden />
            {t('auth.reconnecting', 'Reconnecting...')}
          </span>
        </div>
      )}
      <Fragment key={reloadKey}>{children}</Fragment>
    </AuthContext.Provider>
  )
}
