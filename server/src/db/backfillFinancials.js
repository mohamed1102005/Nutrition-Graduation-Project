// backfillFinancials.js — gives seeded data the money records the live app now writes.
//
// The seeds insert bookings, memberships and organizations directly. Call this at the end of
// a seed run so those rows have matching payments, membership expiry dates and org invoices,
// exactly as if they had gone through the real booking / checkout / billing flows.
// It only touches rows that are still missing their records, so it is safe to run twice.

import { addDays, previousMonthPeriod } from '../utils/time.js'
import { computeSeatBilling } from '../services/seatDays.js'

const METHODS = ['card', 'instapay', 'vodafone_cash', 'fawry']

export function backfillFinancials(db) {
  const today = new Date().toISOString().slice(0, 10)
  const inThirtyDays = new Date(Date.now() + 30 * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z')

  // 0. "Last active" for seeded clients who have check-ins, so activity stats are not all zero.
  db.prepare(
    `UPDATE users SET last_active_at = (
       SELECT MAX(date) || 'T12:00:00Z' FROM item_completions c WHERE c.client_id = users.id
     )
     WHERE role = 'client' AND last_active_at IS NULL
       AND EXISTS (SELECT 1 FROM item_completions c WHERE c.client_id = users.id)`
  ).run()

  // 1. Paid memberships that are still active last 30 days from now (so the demo stays usable).
  db.prepare(
    `UPDATE subscriptions SET expires_at = ?
     WHERE status = 'active' AND source = 'self' AND expires_at IS NULL`
  ).run(inThirtyDays)

  // 2. A payment for every self-paid booking (org members' sessions are covered by their org).
  const missing = db
    .prepare(
      `SELECT b.id, b.client_id, b.specialist_id, b.price_egp, b.status, b.created_at, b.cancelled_at
       FROM bookings b
       JOIN users u ON u.id = b.client_id
       JOIN specialists s ON s.user_id = b.specialist_id
       WHERE u.organization_id IS NULL AND s.organization_id IS NULL AND b.price_egp > 0
         AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = b.id)`
    )
    .all()
  const insertPayment = db.prepare(
    `INSERT INTO payments (client_id, specialist_id, kind, booking_id, amount_egp, method, status, reference, refunded_at, created_at)
     VALUES (?, ?, 'session', ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const b of missing) {
    const refunded = b.status === 'cancelled'
    insertPayment.run(
      b.client_id,
      b.specialist_id,
      b.id,
      b.price_egp,
      METHODS[b.id % METHODS.length],
      refunded ? 'refunded' : 'paid',
      `SES-${String(b.id).padStart(6, '0')}`,
      refunded ? b.cancelled_at || b.created_at : null,
      b.created_at
    )
  }

  // 3. Monthly seat invoices for the last two full months, for organizations that had members.
  const orgs = db.prepare('SELECT id, seat_price_egp FROM organizations').all()
  const hasInvoice = db.prepare('SELECT 1 FROM org_invoices WHERE organization_id = ? AND period_start = ?')
  const insertInvoice = db.prepare(
    `INSERT INTO org_invoices
       (organization_id, period_start, period_end, seats_billed, seat_price_egp, amount_egp, status, reference, issued_at, paid_at,
        seat_days, days_in_period)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const lastMonth = previousMonthPeriod(today)
  const monthBefore = previousMonthPeriod(lastMonth.start)
  for (const org of orgs) {
    // The older invoice is paid. Last month's is still open for every second organization,
    // so the demo shows both a paid and an unpaid state.
    for (const [period, paid] of [[monthBefore, true], [lastMonth, org.id % 2 === 0]]) {
      if (hasInvoice.get(org.id, period.start)) continue
      // Billed per seat-day from the org_memberships history (see services/orgBilling.js).
      const calc = computeSeatBilling(db, org.id, period, org.seat_price_egp)
      if (calc.seatDays === 0) continue
      insertInvoice.run(
        org.id,
        period.start,
        period.end,
        calc.seatsBilled,
        org.seat_price_egp,
        calc.amountEgp,
        paid ? 'paid' : 'issued',
        `INV-${org.id}-${period.start.slice(0, 7).replace('-', '')}`,
        `${addDays(period.end, 1)}T08:00:00Z`,
        paid ? `${addDays(period.end, 3)}T09:00:00Z` : null,
        calc.seatDays,
        calc.daysInPeriod
      )
    }
  }
}
