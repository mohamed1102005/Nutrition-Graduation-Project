// payments.js — the only place that moves money in the (mock) checkout.
//
// Pay-per-booking model:
//   * a single session is charged when it is booked (one `payments` row, kind 'session');
//   * a package is charged once, when its first session is booked (kind 'package'),
//     and every later session of that package spends a prepaid credit instead;
//   * cancelling refunds the single-session payment, or hands the package credit back;
//   * the platform keeps PLATFORM_COMMISSION of every session, the specialist gets the rest.
//
// Nothing here talks to a real payment provider. It just keeps an honest ledger.

import db from '../db/connection.js'

export const PLATFORM_COMMISSION = 0.2
export const PAYMENT_METHODS = ['card', 'fawry', 'vodafone_cash', 'instapay']

/** Split a session price into the platform's cut and the specialist's net (whole EGP). */
export function splitSession(priceEgp) {
  const fee = Math.round(priceEgp * PLATFORM_COMMISSION)
  return { fee, net: priceEgp - fee }
}

function reference(prefix) {
  return `${prefix}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`
}

/** Record the payment for one single session. Call inside the booking transaction. */
export function chargeSession({ clientId, specialistId, bookingId, amountEgp, method }) {
  return db
    .prepare(
      `INSERT INTO payments (client_id, specialist_id, kind, booking_id, amount_egp, method, reference)
       VALUES (?, ?, 'session', ?, ?, ?, ?)`
    )
    .run(clientId, specialistId, bookingId, amountEgp, method, reference('SES')).lastInsertRowid
}

/** A package credit the client can still spend with this specialist, or undefined. */
export function findOpenPackagePurchase(clientId, specialistId, packageId) {
  return db
    .prepare(
      `SELECT * FROM package_purchases
       WHERE client_id = ? AND specialist_id = ? AND package_id = ? AND sessions_used < sessions_total
       ORDER BY id ASC LIMIT 1`
    )
    .get(clientId, specialistId, packageId)
}

/** Buy a package (charges its full price once) and return the new purchase row. */
export function buyPackage({ clientId, specialistId, pkg, method }) {
  const purchaseId = db
    .prepare(
      `INSERT INTO package_purchases (client_id, specialist_id, package_id, sessions_total, price_egp)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(clientId, specialistId, pkg.id, pkg.sessions_count, pkg.price_egp).lastInsertRowid
  db.prepare(
    `INSERT INTO payments (client_id, specialist_id, kind, package_purchase_id, amount_egp, method, reference)
     VALUES (?, ?, 'package', ?, ?, ?, ?)`
  ).run(clientId, specialistId, purchaseId, pkg.price_egp, method, reference('PKG'))
  return db.prepare('SELECT * FROM package_purchases WHERE id = ?').get(purchaseId)
}

/** Each session of a package is worth an equal share of the package price. */
export function packageSessionPrice(pkg) {
  return Math.round(pkg.price_egp / pkg.sessions_count)
}

export function spendPackageCredit(purchaseId) {
  db.prepare('UPDATE package_purchases SET sessions_used = sessions_used + 1 WHERE id = ?').run(purchaseId)
}

/**
 * Undo the payment for a cancelled booking. A single session is marked refunded;
 * a package session gives its credit back (the package itself stays paid).
 * Returns what happened, for the caller's response / notification text.
 */
export function refundBooking(bookingId) {
  const booking = db.prepare('SELECT id, package_purchase_id FROM bookings WHERE id = ?').get(bookingId)
  if (!booking) return { refunded: false, amountEgp: 0 }

  if (booking.package_purchase_id) {
    db.prepare(
      'UPDATE package_purchases SET sessions_used = MAX(0, sessions_used - 1) WHERE id = ?'
    ).run(booking.package_purchase_id)
    return { refunded: true, amountEgp: 0, creditReturned: true }
  }

  const payment = db
    .prepare("SELECT id, amount_egp FROM payments WHERE booking_id = ? AND status = 'paid'")
    .get(bookingId)
  if (!payment) return { refunded: false, amountEgp: 0 }

  db.prepare(
    "UPDATE payments SET status = 'refunded', refunded_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
  ).run(payment.id)
  return { refunded: true, amountEgp: payment.amount_egp }
}

/**
 * Cancel a booking, free its slot and refund it, all at once. Shared by the client,
 * the specialist, the admin and the suspension flow so the rules live in one place.
 * Returns false when the booking is not in a cancellable state.
 */
export function cancelBookingWithRefund(bookingId) {
  return db.transaction(() => {
    const booking = db.prepare('SELECT id, slot_id, status FROM bookings WHERE id = ?').get(bookingId)
    if (!booking || booking.status !== 'confirmed') return false
    db.prepare(
      "UPDATE bookings SET status = 'cancelled', cancelled_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
    ).run(bookingId)
    db.prepare('UPDATE availability_slots SET is_booked = 0 WHERE id = ?').run(booking.slot_id)
    refundBooking(bookingId)
    return true
  })()
}

/**
 * When an individual client's last live booking with a specialist is gone, the specialist
 * must stop seeing that client's clinical data. Org assignments are managed by the org.
 */
export function endCareTeamIfNoBookings(clientId, specialistId) {
  const client = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(clientId)
  if (client?.organization_id) return
  const live = db
    .prepare(
      `SELECT 1 FROM bookings
       WHERE client_id = ? AND specialist_id = ? AND status IN ('confirmed', 'completed', 'no_show') LIMIT 1`
    )
    .get(clientId, specialistId)
  if (live) return
  db.prepare(
    `UPDATE care_team SET status = 'ended', ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE client_id = ? AND specialist_id = ? AND status = 'active'`
  ).run(clientId, specialistId)
}
