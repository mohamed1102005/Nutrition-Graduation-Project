// pricing.js — every price, discount and policy number the checkout and booking screens show.
//
// The server is the only place these live. The app reads them from GET /api/checkout/plans and
// POST /api/checkout/quote, so a price change here changes what is shown and what is charged.

import { FIELDS } from './careTeam.js'

export const MEMBERSHIP_PLANS = [
  { name: 'Starter', priceEgp: 399, specialists: 1, fields: ['move', 'eat'], pickOne: true },
  { name: 'Plus', priceEgp: 899, specialists: 2, fields: ['move', 'eat'], pickOne: false },
  { name: 'Full Team', priceEgp: 1499, specialists: 3, fields: [...FIELDS], pickOne: false },
]

export const PLAN_NAMES = MEMBERSHIP_PLANS.map((p) => p.name)

export function getPlan(name) {
  return MEMBERSHIP_PLANS.find((p) => p.name === name) ?? null
}

/** A chat check-in costs this share of a video session (single sessions only). */
export const CHAT_SESSION_FACTOR = 0.6

/** Free cancellation and rescheduling stop this many hours before a session starts. */
export const CANCEL_WINDOW_HOURS = 12

/** Price of one session paid on its own (a package session is worth an equal share of the package). */
export function singleSessionPrice(rateEgp, sessionType) {
  return sessionType === 'chat' ? Math.round(rateEgp * CHAT_SESSION_FACTOR) : rateEgp
}

/** Can a booking that starts at `startsAt` still be cancelled or rescheduled by the client? */
export function isChangeable(startsAt, now = Date.now()) {
  return (new Date(startsAt).getTime() - now) / 3600000 >= CANCEL_WINDOW_HOURS
}

/** The moment the free-change window closes for a session starting at `startsAt`. */
export function changeDeadline(startsAt) {
  return new Date(new Date(startsAt).getTime() - CANCEL_WINDOW_HOURS * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}
