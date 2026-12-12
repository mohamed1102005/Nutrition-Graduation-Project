// booking.js — the one place that decides whether a session can be booked and what it costs.
//
// Used by POST /api/bookings (a client with a membership) and by POST /api/checkout (a client who
// buys a membership and books in the same request). Both go through createBooking(), and the
// price of a session comes from priceSession(), which the quote endpoint also uses, so the
// number the app shows is the number that is charged.
//
// createBooking() writes several rows. Call it inside a transaction when it is one step of a
// bigger purchase: the checkout route wraps the subscription, the care team and the booking in one.

import db from '../db/connection.js'
import { hasActiveSubscription } from './subscriptions.js'
import {
  splitSession,
  chargeSession,
  findOpenPackagePurchase,
  buyPackage,
  packageSessionPrice,
  spendPackageCredit,
} from './payments.js'
import { singleSessionPrice, isChangeable, changeDeadline } from './pricing.js'

/** 'Video call', 'video', 'Chat check-in' ... -> 'video' | 'chat'. Anything that is not chat is video. */
export function normalizeSessionType(value) {
  return String(value).toLowerCase().includes('chat') ? 'chat' : 'video'
}

export function fail(status, code, message) {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}

// ── Reading bookings ────────────────────────────────────────────────────────

export const BOOKING_SELECT = `
  SELECT
    b.*,
    s.starts_at,
    s.ends_at,
    u.name AS specialist_name,
    sp.type AS specialist_type,
    sp.photo_url AS specialist_photo_url,
    sp.rate_egp AS specialist_rate_egp,
    sp.credentials AS specialist_credentials,
    pkg.name AS package_name,
    pkg.sessions_count AS package_sessions_count,
    COALESCE(
      (SELECT reference FROM payments p WHERE p.booking_id = b.id ORDER BY p.id LIMIT 1),
      (SELECT reference FROM payments p WHERE p.package_purchase_id = b.package_purchase_id ORDER BY p.id LIMIT 1)
    ) AS payment_reference
  FROM bookings b
  JOIN availability_slots s ON s.id = b.slot_id
  JOIN users u ON u.id = b.specialist_id
  JOIN specialists sp ON sp.user_id = b.specialist_id
  LEFT JOIN specialist_packages pkg ON pkg.id = b.package_id`

export function formatBooking(row) {
  const confirmed = row.status === 'confirmed'
  const changeable = confirmed && isChangeable(row.starts_at)
  return {
    id: row.id,
    sessionType: row.session_type,
    status: row.status,
    priceEgp: row.price_egp,
    paidWithPackageCredit: Boolean(row.package_purchase_id),
    reference: row.payment_reference || `RB-${row.id}`,
    notes: row.notes || '',
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
    // What the client may still do, decided here so the app never repeats the 12-hour rule.
    canCancel: changeable,
    canReschedule: changeable,
    changeDeadline: confirmed ? changeDeadline(row.starts_at) : null,
    slot: {
      id: row.slot_id,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
    },
    specialist: {
      id: row.specialist_id,
      name: row.specialist_name,
      type: row.specialist_type,
      photoUrl: row.specialist_photo_url,
      rateEgp: row.specialist_rate_egp,
      credentials: row.specialist_credentials,
    },
    package: row.package_id
      ? {
          id: row.package_id,
          name: row.package_name,
          sessionsCount: row.package_sessions_count,
        }
      : null,
  }
}

export function getBookingView(bookingId) {
  const row = db.prepare(`${BOOKING_SELECT} WHERE b.id = ?`).get(bookingId)
  return row ? formatBooking(row) : null
}

// ── Pricing ─────────────────────────────────────────────────────────────────

/** An approved, active specialist as the booking rules see them, or undefined. */
export function getBookableSpecialist(specialistId) {
  return db
    .prepare(
      `SELECT s.user_id, s.organization_id, s.rate_egp, s.type
       FROM specialists s JOIN users u ON u.id = s.user_id
       WHERE s.user_id = ? AND s.approval_status = 'approved' AND u.status = 'active'`
    )
    .get(specialistId)
}

/**
 * What one session costs this client, and what is charged right now.
 *  kind 'sponsored' : an organization specialist, nothing to pay
 *  kind 'credit'    : a package the client already bought, a credit is spent
 *  kind 'package'   : the first session of a package, the whole package is bought now
 *  kind 'session'   : a single session paid on its own
 * `priceEgp` is the value of the session itself, `chargeEgp` is what leaves the client's pocket now.
 */
export function priceSession({ clientId, specialist, sessionType, packageId }) {
  if (specialist.organization_id) {
    return { kind: 'sponsored', priceEgp: 0, chargeEgp: 0, pkg: null, credit: null }
  }
  if (packageId) {
    const pkg = db
      .prepare('SELECT id, name, sessions_count, price_egp FROM specialist_packages WHERE id = ? AND specialist_id = ?')
      .get(packageId, specialist.user_id)
    if (!pkg) throw fail(400, 'INVALID_PACKAGE', 'Selected package does not belong to this specialist.')
    if (!(pkg.price_egp > 0)) throw fail(409, 'PACKAGE_PRICE_NOT_SET', 'This package has no valid price, so it cannot be bought.')
    const credit = findOpenPackagePurchase(clientId, specialist.user_id, packageId)
    return {
      kind: credit ? 'credit' : 'package',
      priceEgp: packageSessionPrice(pkg),
      chargeEgp: credit ? 0 : pkg.price_egp,
      pkg,
      credit: credit ?? null,
    }
  }
  const price = singleSessionPrice(specialist.rate_egp, sessionType)
  return { kind: 'session', priceEgp: price, chargeEgp: price, pkg: null, credit: null }
}

// ── Booking ─────────────────────────────────────────────────────────────────

/**
 * Book one session for a client. Throws an error with status and code (SLOT_TAKEN, PAST_SLOT,
 * NOT_ON_CARE_TEAM, SUBSCRIPTION_REQUIRED ...) before anything is written, and rolls back everything
 * it wrote if a later step fails.
 * Returns { bookingId, specialistId, charges } where `charges` is every payment recorded, for the receipt.
 */
export const createBooking = db.transaction((clientId, input) => {
  const { specialistId, slotId, sessionType, packageId, notes, paymentMethod } = input

  // 1. The slot: it exists, is this specialist's, is in the future and is still open.
  const slot = db.prepare('SELECT * FROM availability_slots WHERE id = ?').get(slotId)
  if (!slot) throw fail(404, 'SLOT_NOT_FOUND', 'Slot does not exist.')
  if (slot.specialist_id !== specialistId) throw fail(400, 'INVALID_SLOT', 'Slot does not belong to the selected specialist.')
  if (new Date(slot.starts_at).getTime() <= Date.now()) throw fail(400, 'PAST_SLOT', 'Cannot book an appointment in the past.')
  if (slot.is_booked === 1) throw fail(409, 'SLOT_TAKEN', 'This time slot is already booked.')

  // 2. The client: a membership (self-paid, or sponsored by their organization).
  const clientUser = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(clientId)
  if (!hasActiveSubscription(clientId)) {
    throw fail(402, 'SUBSCRIPTION_REQUIRED', 'You need an active subscription before booking a session.')
  }

  // 3. The specialist: approved, active, and visible to this client.
  const specialist = getBookableSpecialist(specialistId)
  if (!specialist) throw fail(400, 'SPECIALIST_UNAVAILABLE', 'Specialist is not available for booking.')
  if (clientUser?.organization_id) {
    if (specialist.organization_id !== clientUser.organization_id) {
      throw fail(403, 'FORBIDDEN', 'You may only book specialists belonging to your organization.')
    }
  } else if (specialist.organization_id !== null && specialist.organization_id !== undefined) {
    throw fail(403, 'FORBIDDEN', 'Individual members may only book platform specialists.')
  }

  // A platform specialist must have a price. A rate of 0 (set after approval, or legacy data) would sell sessions for free.
  if (!specialist.organization_id && !(specialist.rate_egp > 0)) {
    throw fail(409, 'SPECIALIST_RATE_NOT_SET', 'This specialist has not set a session rate yet, so they cannot be booked right now.')
  }

  // Nobody books outside their care team: org admins assign for members, and individuals
  // confirm their team at checkout.
  const onTeam = db
    .prepare("SELECT 1 FROM care_team WHERE client_id = ? AND specialist_id = ? AND status = 'active'")
    .get(clientId, specialistId)
  if (!onTeam) throw fail(403, 'NOT_ON_CARE_TEAM', 'You can only book specialists on your care team.')

  // 4. The price, and (for a package) the purchase that pays for it.
  const quote = priceSession({ clientId, specialist, sessionType, packageId })
  const charges = []
  let packagePurchase = quote.credit
  if (quote.kind === 'package') {
    packagePurchase = buyPackage({ clientId, specialistId, pkg: quote.pkg, method: paymentMethod })
    charges.push({ kind: 'package', amountEgp: quote.pkg.price_egp, reference: packagePurchase.payment.reference })
  }

  // 5. Lock the slot atomically, then record the booking with the money split snapshotted.
  const lock = db.prepare('UPDATE availability_slots SET is_booked = 1 WHERE id = ? AND is_booked = 0').run(slotId)
  if (lock.changes === 0) throw fail(409, 'SLOT_TAKEN', 'This time slot is already booked.')

  const isOrgBooking = quote.kind === 'sponsored'
  const { fee, net } = splitSession(quote.priceEgp)
  const bookingId = Number(
    db
      .prepare(
        `INSERT INTO bookings
           (client_id, specialist_id, slot_id, package_id, package_purchase_id, session_type,
            price_egp, platform_fee_egp, specialist_net_egp, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?)`
      )
      .run(
        clientId,
        specialistId,
        slotId,
        packageId || null,
        packagePurchase?.id ?? null,
        sessionType,
        quote.priceEgp,
        isOrgBooking ? 0 : fee,
        isOrgBooking ? 0 : net,
        notes || null
      ).lastInsertRowid
  )

  // 6. Pay for it: spend the package credit, or charge the single session.
  if (packagePurchase) {
    spendPackageCredit(packagePurchase.id)
    if (quote.kind === 'credit') charges.push({ kind: 'credit', amountEgp: 0, reference: null })
  } else if (quote.priceEgp > 0) {
    const payment = chargeSession({ clientId, specialistId, bookingId, amountEgp: quote.priceEgp, method: paymentMethod })
    charges.push({ kind: 'session', amountEgp: payment.amountEgp, reference: payment.reference })
  } else {
    charges.push({ kind: 'sponsored', amountEgp: 0, reference: null })
  }

  return { bookingId, specialistId, charges }
})
