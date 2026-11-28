// subscriptions.js — one place that answers "does this client have access?".
// Org-sponsored members get an 'organization' subscription row, so the same
// check works for individuals and org members.
//
// Paid memberships last MEMBERSHIP_DAYS and then lapse (expires_at). Sponsored
// memberships have no expiry: they end when the organization removes the member.

import db from '../db/connection.js'

export const MEMBERSHIP_DAYS = 30

/** ISO timestamp MEMBERSHIP_DAYS from now, for a new paid membership. */
export function membershipExpiry(from = new Date()) {
  const d = new Date(from.getTime() + MEMBERSHIP_DAYS * 86400000)
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

// SQL fragment: "this subscription row is currently usable".
export const LIVE_SUBSCRIPTION = `status = 'active' AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`

export function getActiveSubscription(clientId) {
  return db
    .prepare(
      `SELECT * FROM subscriptions
       WHERE client_id = ? AND ${LIVE_SUBSCRIPTION}
       ORDER BY created_at DESC, id DESC
       LIMIT 1`
    )
    .get(clientId)
}

export function hasActiveSubscription(clientId) {
  return Boolean(getActiveSubscription(clientId))
}
