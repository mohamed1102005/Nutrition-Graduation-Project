// orgBilling.js — what an organization owes the platform.
//
// Organizations pay a flat fee per used seat, per calendar month (Cairo time):
//   amount = seats billed x seat_price_egp
// Members' sessions are covered by this fee; org specialists are paid by the organization
// itself, so they never appear in platform revenue or payouts.

import db from '../db/connection.js'

/** Clients of the org who held a seat at the end of the period. */
export function seatsUsedAt(orgId, periodEnd) {
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM users
       WHERE organization_id = ? AND role = 'client' AND date(created_at) <= ?`
    )
    .get(orgId, periodEnd).c
}

/**
 * Issue the invoice for one month. Safe to call twice: the second call returns the
 * existing invoice. Returns null when the org had no members (nothing to bill).
 */
export function generateOrgInvoice(orgId, period, { status = 'issued' } = {}) {
  const org = db.prepare('SELECT id, seat_price_egp FROM organizations WHERE id = ?').get(orgId)
  if (!org) return null

  const existing = db
    .prepare('SELECT * FROM org_invoices WHERE organization_id = ? AND period_start = ?')
    .get(orgId, period.start)
  if (existing) return existing

  const seats = seatsUsedAt(orgId, period.end)
  if (seats === 0) return null

  const amount = seats * org.seat_price_egp
  const reference = `INV-${orgId}-${period.start.slice(0, 7).replace('-', '')}`
  const info = db
    .prepare(
      `INSERT INTO org_invoices
         (organization_id, period_start, period_end, seats_billed, seat_price_egp, amount_egp, status, reference, paid_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      orgId,
      period.start,
      period.end,
      seats,
      org.seat_price_egp,
      amount,
      status,
      reference,
      status === 'paid' ? new Date().toISOString() : null
    )
  return db.prepare('SELECT * FROM org_invoices WHERE id = ?').get(info.lastInsertRowid)
}

export function listOrgInvoices(orgId) {
  return db
    .prepare(
      `SELECT id, period_start, period_end, seats_billed, seat_price_egp, amount_egp, status, reference, issued_at, paid_at
       FROM org_invoices WHERE organization_id = ? ORDER BY period_start DESC`
    )
    .all(orgId)
}
