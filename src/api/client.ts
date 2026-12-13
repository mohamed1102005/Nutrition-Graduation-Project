// client.ts — Frontend API client for Rebound Express backend.
//
// Handles baseURL resolution from VITE_API_URL, attaches Bearer token,
// and reports a rejected session (401) and an unreachable API to the app
// through window events (see SESSION_EXPIRED_EVENT / NETWORK_ERROR_EVENT).

// In dev with no VITE_API_URL, call the API on the same host the page was opened from (port 4000,
// or VITE_API_PORT), so the app also works when opened through a LAN IP instead of localhost.
// In a production build with no VITE_API_URL there is no backend to call. Never fall back to the
// visitor's own localhost, so the demo-mode fallbacks take over instead.
const devApiBase = () =>
  `${window.location.protocol}//${window.location.hostname}:${import.meta.env.VITE_API_PORT || 4000}/api`
const API_BASE = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? devApiBase() : '/__no-api__')
export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true'

export class ApiError extends Error {
  code: string
  status: number
  constructor(message: string, code = 'API_ERROR', status = 500) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

export type SessionPhase = 'early' | 'open' | 'ended' | 'cancelled' | 'pending'

export interface SessionInfo {
  bookingId: number
  status: 'pending' | 'confirmed' | 'completed' | 'cancelled' | 'no_show'
  phase: SessionPhase
  startsAt: string
  endsAt: string
  joinableFrom: string
  sessionType: 'video' | 'chat'
  topic: string
  specialist: { id: number; name: string; type: string }
  client: { id: number; name: string }
}

export interface SessionEntry {
  id: number
  authorId: number
  authorName: string
  authorRole: 'client' | 'specialist'
  body: string
  createdAt: string
  mine: boolean
}

export interface SessionPresence {
  here: boolean
  joinedAt: string | null
  leftAt: string | null
}

export interface SessionSnapshot {
  session: SessionInfo
  presence: { client: SessionPresence; specialist: SessionPresence }
  notes: SessionEntry[]
  messages: SessionEntry[]
  serverTime: string
}

export type UserRole = 'client' | 'specialist' | 'admin' | 'finance' | 'org_admin'

export interface OrganizationInfo {
  id: number
  name: string
  type: 'company' | 'university' | 'gym' | 'other'
  logoUrl?: string | null
  inviteCode?: string | null
  approvalStatus?: OrgApprovalStatus
  reviewNote?: string | null
  seatLimit?: number
  seatsUsed?: number
  seatsRemaining?: number
  sponsored?: boolean
}

export type OrgApprovalStatus = 'pending' | 'approved' | 'rejected'

export interface User {
  id: number
  name: string
  email: string
  role: UserRole
  status?: 'active' | 'suspended'
  organizationId?: number | null
  organization?: OrganizationInfo | null
  onboardingCompleted?: boolean
  approvalStatus?: 'pending' | 'approved' | 'rejected'
  photoUrl?: string | null
  phone?: string | null
}

export interface SpecialistEarnings {
  paidByPlatform: boolean
  commissionRate: number
  totals: {
    sessions: number
    gross: number
    commission: number
    net: number
    paid: number
    owed: number
    lastPaidAt: string | null
    upcomingSessions: number
    upcomingNet: number
  }
  weekly: { weekLabel: string; date: string; net: number; sessions: number }[]
  sessions: {
    id: number
    status: 'completed' | 'no_show'
    sessionType: string
    startsAt: string
    clientName: string
    gross: number
    commission: number
    net: number
  }[]
  payouts: {
    id: number
    amountEgp: number
    platformCutEgp: number
    netPayoutEgp: number
    periodStart: string
    periodEnd: string
    reference: string | null
    paidAt: string | null
  }[]
}

export interface AdminOrgSummary {
  id: number
  name: string
  type: string
  status: 'active' | 'suspended'
  approvalStatus: OrgApprovalStatus
  reviewedAt?: string | null
  reviewNote?: string | null
  seatLimit: number
  seatsUsed: number
  seatPriceEgp: number
  specialistCount: number
  invoicedEgp: number
  unpaidEgp: number
  monthlyRunRateEgp: number
  adminName: string | null
  adminEmail: string | null
  createdAt: string
}

export interface AiDraftItem {
  dayOfWeek: number
  title: string
  instructions?: string | null
  sets?: number | null
  reps?: string | null
  tempo?: string | null
  restSec?: number | null
  durationMin?: number | null
  painLimit?: number | null
  safetyNote?: string | null
}

export interface AiDraftMeal {
  dayOfWeek: number
  mealType: string
  title: string
  kcal: number
  proteinG?: number | null
  carbsG?: number | null
  fatG?: number | null
}

/** Why a draft was flagged for a specialist. `items` names what was not understood (an allergy, a diet, a body area). */
export interface AiReviewReason {
  code: string
  items?: string[]
}

/** Why the rule-based generator answered instead of the AI model. */
export type AiFallbackReason = 'no_key' | 'unsupported_provider' | 'timeout' | 'provider_error' | 'invalid_output'

/** The plan draft the server builds, from the AI model or the rule-based generator. */
export interface AiPlanDraft {
  summary: string
  disclaimer: string
  needsReview: boolean
  reviewReasons: AiReviewReason[]
  /** Inputs the generator could not apply (goal, equipment, daysPerWeek, diet, diet_preference). */
  notApplied: string[]
  injuryNotes: string | null
  injuryAreas: string[]
  adjustments?: { removedMoves: string[]; replacedMeals: string[] }
  move: AiDraftItem[]
  eat: AiDraftMeal[]
  recover: AiDraftItem[]
}

export interface AiPlanRequest {
  /** lose_fat | build_muscle | recover_injury | stay_healthy (the profile values). */
  goal?: string
  daysPerWeek?: number
  injuries?: { bodyArea: string; painLevel: number }[]
  injuryNotes?: string
  equipment?: string[]
  diet?: string
  /** true once the client ticks the AI notice; the server stores it. */
  consent?: boolean
}

export type AiField = 'move' | 'eat' | 'recover'

export interface AiStatus {
  consent: { accepted: boolean; version: number; acceptedAt: string | null }
  /** true: the request goes to an outside AI provider. false: only our rule-based generator runs. */
  externalProvider: boolean
  usage: { used: number; max: number; remaining: number }
  fieldsWithoutSpecialist: AiField[]
  profileGoal: string | null
  profileDiet: string | null
}

export type CareField = 'move' | 'eat' | 'recover'

/** One specialist a client can pick at checkout. */
export interface CareTeamOption {
  id: number
  name: string
  photoUrl: string | null
  credentials: string
  bio: string | null
  rateEgp: number
  yearsExperience: number
  openSlots: number
  rating: number
  reviewsCount: number
  /** The platform's suggestion: the client's current specialist, else the best match. */
  suggested: boolean
}

export interface CareTeamOptions {
  /** Starter covers one specialist: the client picks a trainer or a dietitian. */
  pickOne: boolean
  fields: Array<{ field: CareField; currentId: number | null; suggestedId: number | null; specialists: CareTeamOption[] }>
  /** The platform's suggestion per field. */
  defaultChoices: Partial<Record<CareField, number>>
}

export type PaymentMethodId = 'card' | 'fawry' | 'vodafone_cash' | 'instapay'
export type PlanName = 'Starter' | 'Plus' | 'Full Team'

/** Prices and policy numbers. The server owns them (GET /checkout/plans); the app only displays them. */
export interface CheckoutConfig {
  currency: 'EGP'
  plans: Array<{ name: PlanName; priceEgp: number; specialists: number; fields: CareField[]; pickOne: boolean }>
  paymentMethods: PaymentMethodId[]
  membershipDays: number
  /** A chat check-in costs this share of a video session (single sessions only). */
  chatSessionFactor: number
  /** Free cancellation and rescheduling end this many hours before a session. */
  cancelWindowHours: number
}

export type SessionChargeKind = 'sponsored' | 'credit' | 'package' | 'session'

export interface CheckoutQuote {
  currency: 'EGP'
  sponsored: boolean
  hasMembership: boolean
  membership: { planName: PlanName; priceEgp: number } | null
  session: {
    kind: SessionChargeKind
    priceEgp: number
    chargeEgp: number
    packageName: string | null
    packageSessions: number | null
    creditsLeft: number | null
  } | null
  totalEgp: number
}

/** What the server actually charged, line by line. */
export interface Receipt {
  method: PaymentMethodId
  lines: Array<{ kind: 'membership' | 'package' | 'session' | 'credit' | 'sponsored'; amountEgp: number; reference: string | null }>
  totalEgp: number
}

export interface BookingRequest {
  specialistId: number
  slotId: number
  sessionType: 'video' | 'chat'
  packageId?: number
  notes?: string
}

/** A booking as GET /bookings returns it. */
export interface BookingView {
  id: number
  sessionType: 'video' | 'chat'
  status: 'pending' | 'confirmed' | 'completed' | 'cancelled' | 'no_show'
  priceEgp: number
  paidWithPackageCredit: boolean
  reference: string
  notes: string
  /** Decided by the server (the 12-hour rule), so the app never repeats it. */
  canCancel: boolean
  canReschedule: boolean
  changeDeadline: string | null
  slot: { id: number; startsAt: string; endsAt: string }
  specialist: { id: number; name: string; type: string; photoUrl: string | null; rateEgp: number; credentials: string }
  package: { id: number; name: string; sessionsCount: number } | null
}

export interface OrgInvoice {
  id: number
  periodStart: string
  periodEnd: string
  seatsBilled: number
  /** Seat-days used in the month and the days in it (null on invoices from before seat-day billing). */
  seatDays?: number | null
  daysInPeriod?: number | null
  seatPriceEgp: number
  amountEgp: number
  status: 'issued' | 'paid'
  reference: string
  issuedAt: string
  paidAt: string | null
}

export interface OrgBilling {
  organizationName: string
  status: 'active' | 'suspended'
  approvalStatus?: OrgApprovalStatus
  seatPriceEgp: number
  seatLimit: number
  seatsUsed: number
  calculation?: {
    method: 'seat_days'
    currentMonth: {
      periodStart: string
      periodEnd: string
      daysInPeriod: number
      daysElapsed: number
      accruedSeatDays: number
      projectedSeatDays: number
      accruedEgp: number
      projectedEgp: number
    }
  }
  monthlyRunRateEgp: number
  maxMonthlyEgp: number
  totals: { invoicedEgp: number; paidEgp: number; unpaidEgp: number }
  usage: {
    activeMembersLast7Days: number | null
    sessionsDelivered: number
    sessionsUpcoming: number
    costPerActiveMemberEgp: number | null
    suppressed: boolean
  }
  invoices: OrgInvoice[]
}

// Storage can be unavailable (private mode, blocked cookies): treat that as "signed out".
export function getToken(): string | null {
  try {
    return localStorage.getItem('rebound_token')
  } catch {
    return null
  }
}

export function setToken(token: string) {
  localStorage.setItem('rebound_token', token)
}

export function removeToken() {
  try {
    localStorage.removeItem('rebound_token')
    localStorage.removeItem('rebound_user')
  } catch {
    /* nothing stored, nothing to remove */
  }
}

export function getStoredUser(): any | null {
  try {
    const u = localStorage.getItem('rebound_user')
    return u ? JSON.parse(u) : null
  } catch {
    return null
  }
}

export function setStoredUser(user: any) {
  localStorage.setItem('rebound_user', JSON.stringify(user))
}

/** Fired once when the server rejects the stored token (the token is already cleared). */
export const SESSION_EXPIRED_EVENT = 'rebound:session-expired'
/** Fired when the API can't be reached (restarting, offline) or answers 502/503/504. */
export const NETWORK_ERROR_EVENT = 'rebound:network-error'

/** True for failures that go away on their own: the API is down or busy, not "your request is wrong". */
export function isTransientError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false
  return err.code === 'NETWORK_ERROR' || err.status === 0 || err.status === 429 || err.status >= 500
}

// Requests that carry credentials in the body: a 401 there means "wrong password", not "session expired".
const isCredentialRequest = (endpoint: string) => /^\/?auth\/(login|register|forgot|reset)/.test(endpoint)

export async function apiFetch<T = any>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = `${API_BASE}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`
  const credentialRequest = isCredentialRequest(endpoint)
  // The token this request is sent with. A 401 only concerns the session if it is still the current one.
  const token = credentialRequest ? null : getToken()

  const headers = new Headers(options.headers || {})
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  let res: Response
  try {
    res = await fetch(url, {
      ...options,
      headers,
    })
  } catch (err: any) {
    // An aborted request is the caller's own doing, not a connection problem.
    if (err?.name !== 'AbortError') window.dispatchEvent(new Event(NETWORK_ERROR_EVENT))
    throw new ApiError(err?.message || 'Network error occurred.', 'NETWORK_ERROR', 0)
  }

  if (res.status === 502 || res.status === 503 || res.status === 504) {
    window.dispatchEvent(new Event(NETWORK_ERROR_EVENT))
  }

  // A 401 on a request made with the current token means the session is over. Clear it once and tell the
  // app (RequireAuth sends the user to /login and brings them back afterwards). Concurrent requests that
  // fail the same way find the token already gone, so they don't clear or redirect again. The wrong-password
  // 401 of the login form is not a session problem and never gets here (no token is sent).
  if (res.status === 401 && token && getToken() === token) {
    removeToken()
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
  }

  let data: any = null
  const text = await res.text()
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { raw: text }
    }
  }

  if (!res.ok) {
    const errorObj = data?.error
    let message = errorObj?.message || `Request failed with status ${res.status}`
    const code = errorObj?.code || 'REQUEST_FAILED'

    // Translate common backend domain error codes to friendly messages for the UI
    if (code === 'SEATS_FULL') {
      message = errorObj?.message || 'This organization has reached its seat limit. Contact your organization administrator.'
    } else if (code === 'FIELD_ALREADY_ASSIGNED') {
      message = errorObj?.message || 'This member already has an active specialist for this field. End that assignment first.'
    } else if (code === 'ALREADY_SPONSORED') {
      message = 'Your membership is sponsored by your organization. No checkout required.'
    } else if (code === 'ORGANIZATION_NOT_FOUND') {
      message = 'Organization invite code not found. Please verify the code and try again.'
    } else if (code === 'EMAIL_IN_USE') {
      message = 'An account with this email already exists. Please log in instead.'
    }

    throw new ApiError(message, code, res.status)
  }

  return data?.data as T
}

// ---------------------------------------------------------------------------
// Typed API Services
// ---------------------------------------------------------------------------

export const api = {
  // --- Auth ---
  async login(email: string, password: string) {
    const data = await apiFetch<{ token: string; user: any }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    })
    setToken(data.token)
    setStoredUser(data.user)
    return data
  },

  async register(body: {
    name: string
    email: string
    password: string
    role?: string
    type?: string
    credentials?: string
    city?: string
    bio?: string
    rateEgp?: number
    yearsExperience?: number
    languages?: string
    focusTags?: string | string[]
    nationalId?: string
    syndicateId?: string
    credentialDoc?: string
    documents?: { name: string; size?: string; type?: string; url?: string }[]
    packages?: { name: string; description?: string; sessionsCount: number; priceEgp: number }[]
  }) {
    const data = await apiFetch<{ token: string; user: any }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    setToken(data.token)
    setStoredUser(data.user)
    return data
  },

  async getMe() {
    const data = await apiFetch<{ user: any }>('/auth/me')
    setStoredUser(data.user)
    return data.user
  },

  logout() {
    removeToken()
  },

  // --- Profile & Onboarding ---
  async getProfile() {
    return apiFetch<{ profile: any; injuries: any[] }>('/profile')
  },

  async updateProfile(body: any) {
    return apiFetch<{ profile: any; injuries: any[] }>('/profile', {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },

  async completeOnboarding() {
    return apiFetch<{ profile: any }>('/profile/complete', {
      method: 'POST',
    })
  },

  // --- Specialists ---
  async getSpecialists(params: { type?: string; q?: string; sort?: string } = {}) {
    const qs = new URLSearchParams()
    if (params.type && params.type !== 'all') qs.set('type', params.type)
    if (params.q) qs.set('q', params.q)
    if (params.sort) qs.set('sort', params.sort)
    const query = qs.toString() ? `?${qs.toString()}` : ''
    return apiFetch<{ specialists: any[] }>(`/specialists${query}`)
  },

  async getSpecialist(id: string | number) {
    return apiFetch<{ specialist: any }>(`/specialists/${id}`)
  },

  async getSpecialistSlots(id: string | number, params: { from?: string; to?: string } = {}) {
    const qs = new URLSearchParams()
    if (params.from) qs.set('from', params.from)
    if (params.to) qs.set('to', params.to)
    const query = qs.toString() ? `?${qs.toString()}` : ''
    return apiFetch<{ slots: any[] }>(`/specialists/${id}/slots${query}`)
  },

  async getSpecialistReviews(id: string | number) {
    return apiFetch<{
      summary: {
        averageRating: number | null
        totalReviews: number
        breakdown: Record<string, number>
        clientsCount: number
      }
      reviews: Array<{
        id: number
        rating: number
        comment: string
        createdAt: string
        client: { name: string }
      }>
      eligibility: {
        canReview: boolean
        alreadyReviewed: boolean
        userReview?: { id: number; rating: number; comment: string; createdAt: string }
        reason?: string | null
      }
    }>(`/specialists/${id}/reviews`)
  },

  async submitSpecialistReview(id: string | number, body: { rating: number; comment?: string }) {
    return apiFetch<{ review: any }>(`/specialists/${id}/reviews`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  // --- Bookings ---
  // `idempotencyKey`: keep the same key while the user retries; a double click or a retry then
  // returns the first answer instead of booking (and charging) twice.
  async createBooking(
    body: BookingRequest & { paymentMethod?: PaymentMethodId },
    idempotencyKey?: string,
  ) {
    return apiFetch<{ booking: BookingView; receipt: Receipt }>('/bookings', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    })
  },

  // Prepaid package sessions the client can still use (so they are not charged again)
  async getPackageCredits(specialistId: number | string) {
    return apiFetch<{
      credits: { purchaseId: number; packageId: number; packageName: string; sessionsLeft: number; sessionsTotal: number }[]
    }>(`/bookings/package-credits?specialistId=${specialistId}`)
  },

  async getBookings(tab?: 'upcoming' | 'past' | 'up') {
    const query = tab ? `?tab=${tab}` : ''
    return apiFetch<{ bookings: BookingView[]; policy: { cancelWindowHours: number } }>(`/bookings${query}`)
  },

  async cancelBooking(id: number | string) {
    return apiFetch<{
      booking: { id: number; status: 'cancelled'; slotId: number }
      refund: { refunded: boolean; amountEgp: number; creditReturned: boolean }
    }>(`/bookings/${id}/cancel`, {
      method: 'PATCH',
    })
  },

  async rescheduleBooking(id: number | string, newSlotId: number) {
    return apiFetch<{ booking: any }>(`/bookings/${id}/reschedule`, {
      method: 'PATCH',
      body: JSON.stringify({ slotId: newSlotId }),
    })
  },

  async getBookingSession(id: number | string) {
    return apiFetch<{ session: SessionInfo }>(`/bookings/${id}/session`)
  },

  // --- Session room (mock video / chat) ---
  async getCurrentSession() {
    return apiFetch<{ bookingId: number | null; next: { bookingId: number; startsAt: string; joinableFrom: string } | null }>('/sessions/current')
  },
  async getSessionStatus(bookingId: number | string) {
    return apiFetch<SessionSnapshot>(`/sessions/${bookingId}/status`)
  },
  async joinSession(bookingId: number | string) {
    return apiFetch<SessionSnapshot>(`/sessions/${bookingId}/join`, { method: 'POST', body: JSON.stringify({}) })
  },
  async sessionHeartbeat(bookingId: number | string) {
    return apiFetch<SessionSnapshot>(`/sessions/${bookingId}/heartbeat`, { method: 'POST', body: JSON.stringify({}) })
  },
  async leaveSession(bookingId: number | string) {
    return apiFetch<{ success: boolean }>(`/sessions/${bookingId}/leave`, { method: 'POST', body: JSON.stringify({}), keepalive: true })
  },
  async postSessionNote(bookingId: number | string, body: string, kind: 'note' | 'chat' = 'note') {
    return apiFetch<SessionSnapshot>(`/sessions/${bookingId}/notes`, { method: 'POST', body: JSON.stringify({ body, kind }) })
  },

  // --- Dashboard & Today ---
  async getTodayDashboard() {
    return apiFetch<{
      date?: string
      user?: { name: string }
      weekOfProgram?: { current: number; total: number }
      summary: any
      plan: any[]
      nextSession: any
      latestNote: { from: string; body: string; createdAt: string } | null
      careTeam: { id: number; name: string; type: string; field: 'move' | 'eat' | 'recover' | string }[]
      nextWorkout: { dayOfWeek: number; title: string } | null
    }>('/dashboard/today')
  },

  async setCompletion(planItemId: number, date: string, status: 'done' | 'skipped' | 'pending') {
    return apiFetch<{ completion: any }>('/completions', {
      method: 'PUT',
      body: JSON.stringify({ planItemId, date, status }),
    })
  },

  // --- Plans ---
  async getPlans(service?: string) {
    const query = service ? `?service=${service}` : ''
    return apiFetch<{ plans: any[]; plan?: any }>(`/plans${query}`)
  },

  // --- Progress ---
  async getProgress(range: string = '8w') {
    return apiFetch<{
      range?: string
      safeLimit: number | null
      weight: { date: string; value: number }[]
      pain: { date: string; value: number }[]
      workoutsPerWeek: { weekStart: string; count: number }[]
    }>(`/progress?range=${range}`)
  },

  async logProgress(body: { date?: string; weightKg?: number; workoutDone?: boolean; painLevel?: number; note?: string }) {
    return apiFetch<{ progress: any }>('/progress', {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },

  // --- AI Planner ---
  async generateAiPlan(body: AiPlanRequest) {
    return apiFetch<{
      requestId: number
      source: 'ai' | 'fallback'
      provider: string
      fallbackReason: AiFallbackReason | null
      draft: AiPlanDraft
      fieldsWithoutSpecialist: AiField[]
      usage: AiStatus['usage']
    }>('/ai/plan', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async sendAiPlan(requestId: number) {
    return apiFetch<{ success: boolean; requestId: number; planIds: number[]; sentFields: AiField[]; skippedFields: AiField[] }>(`/ai/plan/${requestId}/send`, {
      method: 'POST',
    })
  },

  async getAiStatus() {
    return apiFetch<AiStatus>('/ai/status')
  },

  // --- Checkout ---
  // Prices, payment methods, the chat discount and the cancellation window.
  async getCheckoutConfig() {
    return apiFetch<CheckoutConfig>('/checkout/plans')
  },

  // What this client would pay right now (membership and/or one session). Nothing is written.
  async quoteCheckout(body: { planName?: PlanName; booking?: Pick<BookingRequest, 'specialistId' | 'sessionType' | 'packageId'> }) {
    return apiFetch<CheckoutQuote>('/checkout/quote', { method: 'POST', body: JSON.stringify(body) })
  },

  // Buy a membership. With `booking` the first session is booked in the same transaction: if it
  // cannot be booked, nothing is bought.
  // choices: the specialists the client picked, { move: 12, eat: 15 }. Fields left out get the platform's suggestion.
  async checkout(
    body: {
      planName: PlanName
      method: PaymentMethodId
      choices?: Partial<Record<CareField, number>>
      booking?: BookingRequest
    },
    idempotencyKey?: string,
  ) {
    return apiFetch<{
      subscription: any
      careTeam: { specialists: any[]; unfilled: string[] }
      booking: BookingView | null
      receipt: Receipt
    }>('/checkout', {
      method: 'POST',
      body: JSON.stringify({ ...body, choices: body.choices ?? {} }),
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    })
  },

  async getCareTeamOptions(plan: PlanName) {
    return apiFetch<CareTeamOptions>(`/my/care-team/options?plan=${encodeURIComponent(plan)}`)
  },

  async getCurrentSubscription() {
    return apiFetch<{ subscription: any }>('/checkout/current')
  },

  // --- Specialist Portal ---
  async getSpecialistClients(q?: string) {
    const query = q ? `?q=${encodeURIComponent(q)}` : ''
    return apiFetch<{ clients: any[] }>(`/specialist/clients${query}`)
  },

  async getSpecialistClient(clientId: number | string) {
    return apiFetch<{ client: any; injuries: any[]; careTeam: any[]; plans: any[]; progress: any; notes: any[] }>(`/specialist/clients/${clientId}`)
  },

  async updateSpecialistPlan(clientId: number | string, service: string, body: any) {
    return apiFetch<{ plan: any }>(`/specialist/clients/${clientId}/plans/${service}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },

  async addSpecialistNote(clientId: number | string, body: { body: string; visibleToClient?: boolean }) {
    return apiFetch<{ note: any }>(`/specialist/clients/${clientId}/notes`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async getSpecialistSchedule(params: { from?: string; to?: string } = {}) {
    const qs = new URLSearchParams()
    if (params.from) qs.set('from', params.from)
    if (params.to) qs.set('to', params.to)
    const query = qs.toString() ? `?${qs.toString()}` : ''
    return apiFetch<{ slots: any[] }>(`/specialist/schedule${query}`)
  },

  // Availability: open a 30-minute slot / block (remove) a free one
  async openSlot(startsAt: string) {
    return apiFetch<{ slot: { id: number; startsAt: string; endsAt: string; isBooked: boolean } }>('/specialist/schedule/slots', {
      method: 'POST',
      body: JSON.stringify({ startsAt }),
    })
  },

  async blockSlot(slotId: number) {
    return apiFetch<{ success: boolean; id: number }>(`/specialist/schedule/slots/${slotId}`, { method: 'DELETE' })
  },

  // Booking lifecycle (specialist side)
  async completeBooking(bookingId: number | string) {
    return apiFetch<{ success: boolean }>(`/specialist/bookings/${bookingId}/complete`, { method: 'PATCH' })
  },

  async specialistCancelBooking(bookingId: number | string) {
    return apiFetch<{ success: boolean }>(`/specialist/bookings/${bookingId}/cancel`, { method: 'PATCH' })
  },

  async specialistNoShowBooking(bookingId: number | string) {
    return apiFetch<{ success: boolean }>(`/specialist/bookings/${bookingId}/no-show`, { method: 'PATCH' })
  },

  // What the specialist has earned from the platform
  async getSpecialistEarnings() {
    return apiFetch<SpecialistEarnings>('/specialist/earnings')
  },

  // --- Subscription ---
  async cancelSubscription() {
    return apiFetch<{ success: boolean }>('/checkout/cancel', { method: 'POST' })
  },

  // --- Notifications ---
  async getNotifications() {
    return apiFetch<{ unreadCount: number; notifications: any[] }>('/notifications')
  },

  async markNotificationRead(id: number) {
    return apiFetch<{ success: boolean }>(`/notifications/${id}/read`, { method: 'PATCH' })
  },

  async markAllNotificationsRead() {
    return apiFetch<{ success: boolean }>('/notifications/read-all', { method: 'POST' })
  },

  // --- Account ---
  async getAccount() {
    return apiFetch<{ user: any; specialist: any | null }>('/account')
  },

  // A new email needs the current password (`currentPassword`); a name change does not.
  async updateAccount(body: { name?: string; email?: string; currentPassword?: string }) {
    const data = await apiFetch<{ user: any }>('/account', { method: 'PUT', body: JSON.stringify(body) })
    const stored = getStoredUser()
    if (stored) setStoredUser({ ...stored, name: data.user.name, email: data.user.email })
    return data
  },

  async changePassword(currentPassword: string, newPassword: string) {
    const data = await apiFetch<{ success: boolean; token: string; mustChangePassword: boolean }>('/account/password', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword }),
    })
    // The change ends every older token, this session's included: keep the fresh one the server returns.
    if (data.token) setToken(data.token)
    const stored = getStoredUser()
    if (stored) setStoredUser({ ...stored, mustChangePassword: false })
    return data
  },

  async updateSpecialistProfile(body: {
    bio?: string
    city?: string
    rateEgp?: number
    yearsExperience?: number
    languages?: string
    focusTags?: string[]
  }) {
    return apiFetch<{ specialist: any }>('/account/specialist-profile', { method: 'PUT', body: JSON.stringify(body) })
  },

  async forgotPassword(email: string) {
    return apiFetch<{ message: string; resetToken?: string }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    })
  },

  async resetPassword(token: string, newPassword: string) {
    return apiFetch<{ success: boolean }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword }),
    })
  },

  // --- Admin Portal ---
  async getAdminOverview() {
    return apiFetch<{
      counts: any
      finance: {
        grossRevenue: number
        netPlatformProfit: number
        mrr: number
        organizationRevenue: number
        organizationUnpaid: number
        specialistPending: number
        specialistDisbursed: number
      }
      recentActivity: any[]
    }>('/admin/overview')
  },

  // Organizations (platform admin)
  async getAdminOrgs(q?: string) {
    const query = q ? `?q=${encodeURIComponent(q)}` : ''
    return apiFetch<{
      organizations: AdminOrgSummary[]
      totals: { organizations: number; pending?: number; seatsUsed: number; seatLimit: number; monthlyRunRateEgp: number; invoicedEgp: number; unpaidEgp: number }
    }>(`/admin/orgs${query}`)
  },

  async getAdminOrg(id: number | string) {
    return apiFetch<{
      organization: AdminOrgSummary & {
        inviteCode: string
        membersWithSpecialist: number | null
        membersWithoutSpecialist: number | null
        activeMembersLast7Days: number | null
        suppressed?: boolean
        sessionsDelivered: number
        sessionsUpcoming: number
      }
      specialists: { specialistId: number; name: string; type: string; field: string; activeClientCount: number }[]
      invoices: OrgInvoice[]
    }>(`/admin/orgs/${id}`)
  },

  async updateAdminOrg(id: number | string, body: { seatLimit?: number; seatPriceEgp?: number; status?: 'active' | 'suspended' }) {
    return apiFetch<{ organization: AdminOrgSummary }>(`/admin/orgs/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
  },

  async approveAdminOrg(id: number | string, note?: string) {
    return apiFetch<{ organization: AdminOrgSummary }>(`/admin/orgs/${id}/approve`, { method: 'POST', body: JSON.stringify({ note }) })
  },

  async rejectAdminOrg(id: number | string, note?: string) {
    return apiFetch<{ organization: AdminOrgSummary }>(`/admin/orgs/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) })
  },

  async createOrgInvoice(organizationId: number, periodStart?: string) {
    return apiFetch<{ invoice: any }>('/finance/org-invoices', {
      method: 'POST',
      body: JSON.stringify({ organizationId, periodStart }),
    })
  },

  async getFinanceOrgInvoices() {
    return apiFetch<{
      invoices: {
        id: number
        organization_id: number
        organization_name: string
        period_start: string
        period_end: string
        seats_billed: number
        seat_days: number | null
        days_in_period: number | null
        seat_price_egp: number
        amount_egp: number
        status: 'issued' | 'paid'
        reference: string
        issued_at: string
        paid_at: string | null
        paid_reference: string | null
      }[]
    }>('/finance/org-invoices')
  },

  async markOrgInvoicePaid(invoiceId: number, reference?: string) {
    return apiFetch<{ invoice: any }>(`/finance/org-invoices/${invoiceId}/pay`, {
      method: 'PATCH',
      body: JSON.stringify({ reference }),
    })
  },

  // Engagement analytics (platform: all/b2c/b2b/organization, org admin: own organization)
  async getAnalytics(params: { range?: '7d' | '30d' | '90d'; scope?: string; orgId?: number } = {}) {
    const qs = new URLSearchParams()
    if (params.range) qs.set('range', params.range)
    if (params.scope) qs.set('scope', params.scope)
    if (params.orgId) qs.set('orgId', String(params.orgId))
    const query = qs.toString() ? `?${qs.toString()}` : ''
    return apiFetch<any>(`/analytics${query}`)
  },

  async getAdminUsers(params: { q?: string; role?: string; status?: string; orgId?: number | 'none' } = {}) {
    const qs = new URLSearchParams()
    if (params.q) qs.set('q', params.q)
    if (params.role) qs.set('role', params.role)
    if (params.status) qs.set('status', params.status)
    if (params.orgId) qs.set('orgId', String(params.orgId))
    const query = qs.toString() ? `?${qs.toString()}` : ''
    return apiFetch<{ users: any[] }>(`/admin/users${query}`)
  },

  async updateUserStatus(userId: number | string, status: 'active' | 'suspended') {
    return apiFetch<{ user: any }>(`/admin/users/${userId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    })
  },

  async getAdminSpecialists(status?: string) {
    const query = status ? `?status=${status}` : ''
    return apiFetch<{ specialists: any[] }>(`/admin/specialists${query}`)
  },

  async updateSpecialistApproval(
    specialistId: number | string,
    status: 'approved' | 'rejected',
    opts: { reason?: string; reviewedDocuments?: string[]; acknowledgeNoDocuments?: boolean } = {},
  ) {
    return apiFetch<{ specialist: any }>(`/admin/specialists/${specialistId}/approval`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...opts }),
    })
  },

  async revealSpecialistIds(specialistId: number | string) {
    return apiFetch<{ nationalId: string | null; syndicateId: string | null }>(`/admin/specialists/${specialistId}/identifiers`)
  },

  async getAdminAudit(params: { limit?: number; offset?: number; action?: string; q?: string } = {}) {
    const qs = new URLSearchParams()
    if (params.limit) qs.set('limit', String(params.limit))
    if (params.offset) qs.set('offset', String(params.offset))
    if (params.action && params.action !== 'all') qs.set('action', params.action)
    if (params.q) qs.set('q', params.q)
    const query = qs.toString() ? `?${qs.toString()}` : ''
    return apiFetch<{
      total: number
      entries: {
        id: number
        actorName: string | null
        actorRole: string | null
        action: string
        targetType: string | null
        targetId: number | null
        details: Record<string, unknown> | null
        createdAt: string
      }[]
    }>(`/admin/audit${query}`)
  },

  // A specialist's own application: status, the admin's rejection reason, and re-submit.
  async getSpecialistApplication() {
    return apiFetch<{
      application: {
        approvalStatus: 'pending' | 'approved' | 'rejected'
        rejectionReason: string | null
        reviewedAt: string | null
        rateEgp: number
        needsRate: boolean
        documents: { name: string; size: string | null }[]
      }
    }>('/specialist-application')
  },

  async resubmitSpecialistApplication() {
    return apiFetch<{ application: any }>('/specialist-application/resubmit', { method: 'POST' })
  },

  async adminCreateUser(body: {
    name: string
    email: string
    password: string
    role: 'client' | 'specialist' | 'admin' | 'finance'
    // specialists only
    type?: 'trainer' | 'nutritionist' | 'physical_therapist'
    credentials?: string
    rateEgp?: number
    city?: string
  }) {
    return apiFetch<{ user: any }>('/admin/users', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async adminUpdateUserRole(userId: number | string, role: 'client' | 'admin' | 'finance') {
    return apiFetch<{ user: any }>(`/admin/users/${userId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    })
  },

  // --- Finance Portal ---
  async getFinanceOverview() {
    return apiFetch<{
      metrics: {
        grossRevenue: number
        mrr: number
        subscriptionRevenue: number
        sessionRevenue: number
        organizationRevenue: number
        organizationUnpaid: number
        sessionCashHeld: number
        commissionEarned: number
        commissionRate: number
        specialistDisbursed: number
        specialistPending: number
        netPlatformProfit: number
        activeSubscribers: number
        completedSessions: number
        arpu: number
      }
      weeklyTrend: { weekLabel: string; date: string; revenue: number; subscriptions: number; sessions: number; organizations: number }[]
      revenueStreams: {
        subscriptions: { amount: number; percentage: number }
        sessions: { amount: number; percentage: number }
        organizations: { amount: number; percentage: number }
      }
      paymentMethods: Record<string, { count: number; total: number }>
      recentTransactions: any[]
    }>('/finance/overview')
  },

  async getFinanceTransactions(params: { method?: string; type?: string; q?: string; page?: number; pageSize?: number } = {}) {
    const qs = new URLSearchParams()
    if (params.page) qs.set('page', String(params.page))
    if (params.pageSize) qs.set('pageSize', String(params.pageSize))
    if (params.method) qs.set('method', params.method)
    if (params.type) qs.set('type', params.type)
    if (params.q) qs.set('q', params.q)
    const query = qs.toString() ? `?${qs.toString()}` : ''
    return apiFetch<{ totalCount: number; page: number; pageSize: number; pageCount: number; transactions: any[] }>(`/finance/transactions${query}`)
  },

  async getFinancePayouts() {
    return apiFetch<{ commissionRate: number; specialists: any[]; history: any[] }>('/finance/payouts')
  },

  async settleFinancePayout(body: {
    specialistId: number
    expectedAmount: number // what the officer was shown; the server answers 409 if it changed
    reference?: string // amounts are computed by the server
  }) {
    return apiFetch<{ payout: any }>('/finance/payouts/settle', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async getFinanceSubscriptions() {
    return apiFetch<{
      mrr: number
      totalActive: number
      tiers: Record<string, { count: number; price: number; revenue: number }>
      other: { count: number; revenue: number; plans: string[] }
      totalSubscribers: number
      subscribers: any[]
    }>('/finance/subscriptions')
  },

  // --- Customer Support & Reporting ---
  async createSupportTicket(body: {
    category: string
    priority?: string
    subject: string
    description: string
    bookingId?: number | null
    targetUserId?: number | null
  }) {
    return apiFetch<{ ticket: any }>('/support/tickets', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async getMySupportTickets() {
    return apiFetch<{ tickets: any[] }>('/support/tickets/my')
  },

  async getSupportTicket(id: number | string) {
    return apiFetch<{ ticket: any; messages: any[] }>(`/support/tickets/${id}`)
  },

  async sendTicketMessage(id: number | string, message: string, isInternal = false) {
    return apiFetch<{ message: any }>(`/support/tickets/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ message, isInternal }),
    })
  },

  async getAdminSupportTickets(params: { status?: string; category?: string; priority?: string; q?: string } = {}) {
    const qs = new URLSearchParams()
    if (params.status && params.status !== 'all') qs.set('status', params.status)
    if (params.category && params.category !== 'all') qs.set('category', params.category)
    if (params.priority && params.priority !== 'all') qs.set('priority', params.priority)
    if (params.q) qs.set('q', params.q)
    const query = qs.toString() ? `?${qs.toString()}` : ''
    return apiFetch<{
      metrics: {
        totalOpen: number
        urgentCount: number
        inProgressCount: number
        resolvedCount: number
        disputesCount: number
      }
      tickets: any[]
    }>(`/support/admin/tickets${query}`)
  },

  async updateAdminSupportTicket(id: number | string, body: {
    status?: string
    priority?: string
    assignedTo?: number | null
    resolutionNote?: string | null
  }) {
    return apiFetch<{ ticket: any }>(`/support/admin/tickets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
  },

  async executeAdminTicketAction(id: number | string, action: 'suspend_user' | 'cancel_booking' | 'flag_refund' | 'reassign_specialist', reason?: string) {
    return apiFetch<{ success: boolean; actionTaken: string; actionMessage: string }>(`/support/admin/tickets/${id}/action`, {
      method: 'POST',
      body: JSON.stringify({ action, reason }),
    })
  },

  // --- B2B Organization & Member Additions ---
  async registerOrg(body: {
    organizationName: string
    type: 'company' | 'university' | 'gym' | 'other' | string
    seatLimit: number
    adminName: string
    email: string
    password: string
  }) {
    const data = await apiFetch<{ token: string; user: User; organization: OrganizationInfo }>('/auth/register-org', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    setToken(data.token)
    setStoredUser(data.user)
    return data
  },

  async joinOrg(body: {
    inviteCode: string
    name: string
    email: string
    password: string
  }) {
    const data = await apiFetch<{ token: string; user: User; organization: OrganizationInfo }>('/auth/join', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    setToken(data.token)
    setStoredUser(data.user)
    return data
  },

  async getOrgInfo() {
    return apiFetch<OrganizationInfo & { organization: OrganizationInfo }>('/org/info')
  },

  async getOrgMembers(q?: string) {
    const query = q ? `?q=${encodeURIComponent(q)}` : ''
    return apiFetch<{ members: any[] }>(`/org/members${query}`)
  },

  async getOrgSpecialists() {
    return apiFetch<{ specialists: any[] }>('/org/specialists')
  },

  // No password: the server makes a one-time temporary one and returns it once.
  async createOrgSpecialist(body: {
    name: string
    email: string
    type: 'trainer' | 'nutritionist' | 'physical_therapist' | string
    bio?: string
    credentials?: string
  }) {
    return apiFetch<{ specialist: any; temporaryPassword: string; mustChangePassword: boolean }>('/org/specialists', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async resetOrgSpecialistPassword(specialistId: number) {
    return apiFetch<{ specialistId: number; temporaryPassword: string; mustChangePassword: boolean }>(
      `/org/specialists/${specialistId}/reset-password`,
      { method: 'POST' }
    )
  },

  async assignOrgMember(memberId: number, specialistId: number) {
    return apiFetch<{ assignment: any }>('/org/assignments', {
      method: 'POST',
      body: JSON.stringify({ memberId, specialistId }),
    })
  },

  async endOrgAssignment(clientId: number, specialistId: number) {
    return apiFetch<{ assignment: any }>(`/org/assignments/${clientId}/${specialistId}/end`, {
      method: 'PATCH',
    })
  },

  async getOrgBilling() {
    return apiFetch<OrgBilling>('/org/billing')
  },

  async removeOrgMember(memberId: number) {
    return apiFetch<{ removed: boolean; cancelledSessions: number }>(`/org/members/${memberId}/remove`, { method: 'POST' })
  },

  async rotateOrgInviteCode() {
    return apiFetch<{ inviteCode: string }>('/org/invite-code/rotate', { method: 'POST' })
  },

  async requestOrgSeats(seats: number, note?: string) {
    return apiFetch<{ requested: boolean }>('/org/seat-request', { method: 'POST', body: JSON.stringify({ seats, note }) })
  },

  async setOrgSpecialistActive(specialistId: number, active: boolean) {
    return apiFetch<{ specialistId: number; active: boolean; cancelledSessions: number }>(
      `/org/specialists/${specialistId}/${active ? 'activate' : 'deactivate'}`,
      { method: 'POST' }
    )
  },

  async getOrgStats() {
    return apiFetch<{
      totalMembers: number
      seatsUsed: number
      seatLimit: number
      seatsRemaining: number
      // null = hidden because the group is under 5 people (see MIN_COHORT)
      membersWithAssignment: number | null
      membersWithoutAssignment: number | null
      activeMembersLast7Days: number | null
      plansUpdatedLast7Days: number | null
      assignmentsByField: { move: number | null; eat: number | null; recover: number | null }
      suppressed?: boolean
      minCohort?: number
      stats: any
    }>('/org/stats')
  },

  async getMySpecialists() {
    return apiFetch<{ specialists: any[]; hasMembership: boolean; planName: string | null }>('/my/specialists')
  },
}
