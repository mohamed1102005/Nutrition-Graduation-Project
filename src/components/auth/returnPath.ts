// Where to send someone after they log in: the page that sent them to /login, if there was one.
// RequireAuth passes it as router state ({ from: '/app/plan?x=1' }); `?next=` works the same way for links.

const AUTH_PAGES = /^\/(login|signup|forgot-password|join|register-org)(\/|\?|#|$)/

export function returnPath(state: unknown, search = ''): string | null {
  const raw = (state as { from?: unknown } | null)?.from ?? new URLSearchParams(search).get('next')
  const path =
    typeof raw === 'string'
      ? raw
      : raw && typeof (raw as any).pathname === 'string'
      ? `${(raw as any).pathname}${(raw as any).search ?? ''}${(raw as any).hash ?? ''}`
      : null
  // Only in-app paths: never a full URL, never "//host", never back to an auth page.
  if (!path || !path.startsWith('/') || path.startsWith('//') || AUTH_PAGES.test(path)) return null
  return path
}
