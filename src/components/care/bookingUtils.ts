// bookingUtils.ts — small helpers shared by the booking, checkout and bookings screens.
//
// Nothing here knows a price or a policy number: those come from the server
// (GET /checkout/plans, POST /checkout/quote, and the flags on every booking).

import type { CareField } from '../../api'

export const CAIRO_TZ = 'Africa/Cairo'

type T = (key: string, fallback?: string) => string

/** Replace {name} placeholders in a translated string. */
export function fmt(text: string, vars: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''))
}

// ── Cairo time ───────────────────────────────────────────────────────────────
// Slots are stored as UTC instants. Every screen shows them on Cairo clocks, whatever the
// visitor's own time zone is, and in the language the visitor chose.

const locale = (lang: string) => (lang === 'ar' ? 'ar-EG' : 'en-GB')

export function cairoSlot(iso: string, lang: string) {
  const d = new Date(iso)
  const part = (o: Intl.DateTimeFormatOptions, l = locale(lang)) => new Intl.DateTimeFormat(l, { timeZone: CAIRO_TZ, ...o }).format(d)
  // The day key is always Latin digits so it can group slots and compare dates.
  const [dd, mm, yyyy] = new Intl.DateTimeFormat('en-GB', { timeZone: CAIRO_TZ, day: '2-digit', month: '2-digit', year: 'numeric' })
    .format(d)
    .split('/')
  const time = part({ hour: 'numeric', minute: '2-digit', hour12: true }, lang === 'ar' ? 'ar-EG' : 'en-US')
  const weekday = part({ weekday: 'short' })
  const day = part({ day: 'numeric' })
  const month = part({ month: 'short' })
  return { key: `${yyyy}-${mm}-${dd}`, weekday, day, month, time, label: `${weekday} ${day} ${month}, ${time}` }
}

// ── Money ────────────────────────────────────────────────────────────────────

export function money(amount: number, lang: string) {
  return lang === 'ar' ? `${amount.toLocaleString('ar-EG')} ج.م` : `EGP ${amount.toLocaleString('en-US')}`
}

// ── Specialists ──────────────────────────────────────────────────────────────

export function fieldOfType(type?: string): CareField {
  return type === 'physical_therapist' ? 'recover' : type === 'nutritionist' ? 'eat' : 'move'
}

export function initialsOf(name = '') {
  return (
    name
      .replace(/^(Dr\.|Coach)\s+/i, '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join('') || 'SP'
  )
}

// ── Idempotency ──────────────────────────────────────────────────────────────
// One key per purchase attempt. It is kept in sessionStorage so a refresh or a retry after a
// timeout sends the same key and gets the first answer back instead of paying twice.

const KEY_PREFIX = 'rebound_idem:'

function randomId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function idempotencyKeyFor(fingerprint: string): string {
  try {
    const stored = sessionStorage.getItem(KEY_PREFIX + fingerprint)
    if (stored) return stored
    const fresh = `rb-${randomId()}`
    sessionStorage.setItem(KEY_PREFIX + fingerprint, fresh)
    return fresh
  } catch {
    return `rb-${randomId()}` // storage blocked: the key still protects against a double click
  }
}

export function forgetIdempotencyKey(fingerprint: string) {
  try {
    sessionStorage.removeItem(KEY_PREFIX + fingerprint)
  } catch {
    /* nothing stored */
  }
}

// ── Errors ───────────────────────────────────────────────────────────────────
// Every error code the checkout and booking endpoints can return, with its translation key.
// English fallbacks live here; both languages are in LanguageContext.

const ERRORS: Record<string, [key: string, fallback: string]> = {
  SLOT_TAKEN: ['booking_err.slot_taken', 'Someone just booked this time. Please choose another time.'],
  PAST_SLOT: ['booking_err.past_slot', 'This time has already passed. Please choose another time.'],
  SLOT_NOT_FOUND: ['booking_err.slot_not_found', 'This time is no longer available. Please choose another time.'],
  INVALID_SLOT: ['booking_err.slot_not_found', 'This time is no longer available. Please choose another time.'],
  NOT_ON_CARE_TEAM: ['booking_err.not_on_team', 'You can only book specialists on your care team.'],
  BOOKING_SPECIALIST_NOT_CHOSEN: ['booking_err.not_chosen', 'You chose a different specialist for this field than the one you are booking. Pick the same specialist, or go back and book the one you chose.'],
  BOOKING_SPECIALIST_NOT_IN_PLAN: ['booking_err.not_in_plan', 'This plan does not include this specialist. Choose a plan that covers their field.'],
  SPECIALIST_UNAVAILABLE: ['booking_err.specialist_unavailable', 'This specialist is not available right now. Please pick someone else.'],
  SUBSCRIPTION_REQUIRED: ['booking_err.subscription_required', 'You need an active membership before booking a session.'],
  ALREADY_SUBSCRIBED: ['booking_err.already_subscribed', 'You already have an active membership. Nothing was charged.'],
  ALREADY_SPONSORED: ['booking_err.already_sponsored', 'Your membership is sponsored by your organization. No payment is needed.'],
  TOO_LATE_TO_CANCEL: ['booking_err.too_late_cancel', 'Free cancellation has ended for this session.'],
  TOO_LATE_TO_RESCHEDULE: ['booking_err.too_late_resched', 'Free rescheduling has ended for this session.'],
  INVALID_STATUS: ['booking_err.invalid_status', 'This booking has already changed. Refresh to see its latest state.'],
  INVALID_PACKAGE: ['booking_err.invalid_package', 'This package is not available. Please choose another option.'],
  UPCOMING_SESSION: ['booking_err.upcoming_session', 'You still have an upcoming session with your current specialist. Finish or cancel it before changing specialist.'],
  INVALID_CHOICE: ['booking_err.invalid_choice', 'One of your specialist choices is not valid for this plan.'],
  FORBIDDEN: ['booking_err.forbidden', 'You cannot book this specialist.'],
  IDEMPOTENCY_KEY_REUSED: ['booking_err.key_reused', 'Something changed since you pressed pay. Please review and try again.'],
  INVALID_IDEMPOTENCY_KEY: ['booking_err.generic', 'Something went wrong. Nothing was charged. Please try again.'],
  VALIDATION_ERROR: ['booking_err.validation', 'Some details are not valid. Please check them and try again.'],
  NETWORK_ERROR: ['booking_err.network', 'We could not reach the server. Nothing was charged. Check your connection and try again.'],
}

/** A clear, translated message for any error from the checkout, booking or care-team endpoints. */
export function bookingErrorMessage(err: unknown, t: T): string {
  const code = (err as { code?: string } | null)?.code ?? ''
  const hit = ERRORS[code]
  if (hit) return t(hit[0], hit[1])
  return t('booking_err.generic', 'Something went wrong. Nothing was charged. Please try again.')
}

/** Errors that mean "pick another time": the screen offers a way back to the calendar. */
export const SLOT_ERRORS = new Set(['SLOT_TAKEN', 'PAST_SLOT', 'SLOT_NOT_FOUND', 'INVALID_SLOT'])
