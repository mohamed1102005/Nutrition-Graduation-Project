// bookings.js — Booking creation, listing, cancellation, and rescheduling.
//
// Endpoints:
// - POST  /api/bookings               (client only) -> creates booking in a transaction with slot locking
// - GET   /api/bookings               (client only) -> list upcoming or past bookings
// - PATCH /api/bookings/:id/cancel    (client only) -> cancel booking (enforces >= 12h cancellation rule)
// - PATCH /api/bookings/:id/reschedule(client only) -> reschedule to new slot in one transaction
// - GET   /api/bookings/:id/session   (client/specialist) -> session mock data

import { Router } from 'express'
import { z } from 'zod'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { toCamelCase } from '../utils/case.js'
import { notify } from '../services/notify.js'
import { hasActiveSubscription } from '../services/subscriptions.js'
import {
  PAYMENT_METHODS,
  splitSession,
  chargeSession,
  findOpenPackagePurchase,
  buyPackage,
  packageSessionPrice,
  spendPackageCredit,
  cancelBookingWithRefund,
  endCareTeamIfNoBookings,
} from '../services/payments.js'

const router = Router()

// ── Validation schemas ───────────────────────────────────────────────────────

const createBookingSchema = z.object({
  specialistId: z.coerce.number().int().positive('A valid specialist is required.'),
  slotId: z.coerce.number().int().positive('Slot ID is required.'),
  sessionType: z.string().transform((v) => {
    const s = String(v).toLowerCase()
    return s.includes('chat') ? 'chat' : 'video'
  }),
  packageId: z.coerce.number().int().positive().optional(),
  // How the client pays for this session (or the package it starts). Mock checkout:
  // the method is recorded, nothing is really charged. Defaults to card.
  paymentMethod: z.enum(PAYMENT_METHODS).optional().default('card'),
  notes: z.string().optional(),
})

const rescheduleSchema = z.object({
  slotId: z.coerce.number().int().positive('Target slot ID is required.'),
})

// ── Helper to format booking response ───────────────────────────────────────

function formatBooking(row) {
  return {
    id: row.id,
    sessionType: row.session_type,
    status: row.status,
    priceEgp: row.price_egp,
    paidWithPackageCredit: Boolean(row.package_purchase_id),
    notes: row.notes || '',
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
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

// ── Routes ──────────────────────────────────────────────────────────────────

/**
 * POST /api/bookings
 * Client books an appointment with an approved specialist.
 * Handled in an atomic transaction:
 * - Slot must be open and in the future.
 * - Slot is set to is_booked = 1.
 * - Price computed server-side.
 * - Adds to care_team.
 * - Returns 409 SLOT_TAKEN on conflict.
 */
router.post('/', requireAuth, requireRole('client'), validate(createBookingSchema), (req, res) => {
  const clientId = req.user.id
  const { specialistId, slotId, sessionType, packageId, notes, paymentMethod } = req.body

  const resolvedSpecialistId = specialistId

  try {
    const bookTransaction = db.transaction(() => {
      // 1. Fetch and validate slot
      const slot = db.prepare('SELECT * FROM availability_slots WHERE id = ?').get(slotId)
      if (!slot) {
        const err = new Error('Slot does not exist.')
        err.status = 404
        err.code = 'SLOT_NOT_FOUND'
        throw err
      }

      if (slot.specialist_id !== resolvedSpecialistId) {
        const err = new Error('Slot does not belong to the selected specialist.')
        err.status = 400
        err.code = 'INVALID_SLOT'
        throw err
      }

      // Check slot is in the future
      if (new Date(slot.starts_at).getTime() <= Date.now()) {
        const err = new Error('Cannot book an appointment in the past.')
        err.status = 400
        err.code = 'PAST_SLOT'
        throw err
      }

      // Check slot is not booked
      if (slot.is_booked === 1) {
        const err = new Error('This time slot is already booked.')
        err.status = 409
        err.code = 'SLOT_TAKEN'
        throw err
      }

      // 2. Fetch and validate approved specialist
      const clientUser = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(clientId)

      // Booking needs an active subscription (self-paid, or sponsored by the organization).
      if (!hasActiveSubscription(clientId)) {
        const err = new Error('You need an active subscription before booking a session.')
        err.status = 402
        err.code = 'SUBSCRIPTION_REQUIRED'
        throw err
      }

      const specialist = db
        .prepare(
          `SELECT s.user_id, s.organization_id, s.rate_egp, s.approval_status
           FROM specialists s JOIN users u ON u.id = s.user_id
           WHERE s.user_id = ? AND s.approval_status = 'approved' AND u.status = 'active'`
        )
        .get(resolvedSpecialistId)
      if (!specialist) {
        const err = new Error('Specialist is not available for booking.')
        err.status = 400
        err.code = 'SPECIALIST_UNAVAILABLE'
        throw err
      }

      // Visibility guard: org member can only book specialists of their own org;
      // individual can only book platform specialists (organization_id IS NULL)
      if (clientUser?.organization_id) {
        if (specialist.organization_id !== clientUser.organization_id) {
          const err = new Error('You may only book specialists belonging to your organization.')
          err.status = 403
          err.code = 'FORBIDDEN'
          throw err
        }

        // For org members, require an existing ACTIVE care_team row before booking
        const activeAssignment = db
          .prepare("SELECT 1 FROM care_team WHERE client_id = ? AND specialist_id = ? AND status = 'active'")
          .get(clientId, resolvedSpecialistId)
        if (!activeAssignment) {
          const err = new Error('You must have an active assignment with this specialist before booking.')
          err.status = 403
          err.code = 'FORBIDDEN'
          throw err
        }
      } else {
        if (specialist.organization_id !== null && specialist.organization_id !== undefined) {
          const err = new Error('Individual members may only book platform specialists.')
          err.status = 403
          err.code = 'FORBIDDEN'
          throw err
        }
      }

      // 3. Compute price server-side. Organization members never pay per session:
      // their organization covers them, and org specialists are not paid by the platform.
      const isOrgBooking = Boolean(specialist.organization_id)
      let priceEgp = 0
      let packagePurchase = null

      if (!isOrgBooking) {
        if (packageId) {
          const pkg = db
            .prepare('SELECT id, sessions_count, price_egp FROM specialist_packages WHERE id = ? AND specialist_id = ?')
            .get(packageId, resolvedSpecialistId)
          if (!pkg) {
            const err = new Error('Selected package does not belong to this specialist.')
            err.status = 400
            err.code = 'INVALID_PACKAGE'
            throw err
          }
          // Spend a credit from a package the client already paid for, or buy the package now.
          packagePurchase = findOpenPackagePurchase(clientId, resolvedSpecialistId, packageId)
          if (!packagePurchase) {
            packagePurchase = buyPackage({ clientId, specialistId: resolvedSpecialistId, pkg, method: paymentMethod })
          }
          priceEgp = packageSessionPrice(pkg)
        } else {
          priceEgp = specialist.rate_egp
          // Chat sessions are 40% cheaper
          if (sessionType === 'chat') priceEgp = Math.round(specialist.rate_egp * 0.6)
        }
      }

      // 4. Atomic slot lock
      const updateSlot = db.prepare('UPDATE availability_slots SET is_booked = 1 WHERE id = ? AND is_booked = 0').run(slotId)
      if (updateSlot.changes === 0) {
        const err = new Error('This time slot is already booked.')
        err.status = 409
        err.code = 'SLOT_TAKEN'
        throw err
      }

      // 5. Insert booking with the money split snapshotted, then record the payment.
      const { fee, net } = splitSession(priceEgp)
      const insertBooking = db.prepare(
        `INSERT INTO bookings
           (client_id, specialist_id, slot_id, package_id, package_purchase_id, session_type,
            price_egp, platform_fee_egp, specialist_net_egp, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?)`
      ).run(
        clientId,
        resolvedSpecialistId,
        slotId,
        packageId || null,
        packagePurchase?.id ?? null,
        sessionType,
        priceEgp,
        isOrgBooking ? 0 : fee,
        isOrgBooking ? 0 : net,
        notes || null
      )

      const newBookingId = Number(insertBooking.lastInsertRowid)

      if (packagePurchase) {
        spendPackageCredit(packagePurchase.id)
      } else if (priceEgp > 0) {
        chargeSession({
          clientId,
          specialistId: resolvedSpecialistId,
          bookingId: newBookingId,
          amountEgp: priceEgp,
          method: paymentMethod,
        })
      }

      // 6. Ensure care team connection (for individual members only; org members require pre-assigned care team).
      // One active specialist per field: booking a new trainer replaces the old trainer,
      // unless the old one still has an upcoming session with this client.
      if (!clientUser?.organization_id) {
        const sameField = db
          .prepare(
            `SELECT ct.specialist_id, u.name
             FROM care_team ct
             JOIN specialists s ON s.user_id = ct.specialist_id
             JOIN users u ON u.id = ct.specialist_id
             WHERE ct.client_id = ? AND ct.status = 'active' AND ct.specialist_id != ?
               AND s.type = (SELECT type FROM specialists WHERE user_id = ?)`
          )
          .all(clientId, resolvedSpecialistId, resolvedSpecialistId)
        for (const old of sameField) {
          const upcoming = db
            .prepare(
              `SELECT 1 FROM bookings WHERE client_id = ? AND specialist_id = ? AND status = 'confirmed' AND id != ? LIMIT 1`
            )
            .get(clientId, old.specialist_id, newBookingId)
          if (upcoming) {
            const err = new Error(`You still have an upcoming session with ${old.name}, who covers the same area. Finish or cancel it before switching.`)
            err.status = 409
            err.code = 'FIELD_ALREADY_ASSIGNED'
            throw err
          }
          db.prepare(
            `UPDATE care_team SET status = 'ended', ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
             WHERE client_id = ? AND specialist_id = ?`
          ).run(clientId, old.specialist_id)
        }
        db.prepare(`
          INSERT INTO care_team (client_id, specialist_id, status) VALUES (?, ?, 'active')
          ON CONFLICT(client_id, specialist_id) DO UPDATE SET status = 'active', ended_at = NULL
        `).run(clientId, resolvedSpecialistId)
      }

      return newBookingId
    })

    const bookingId = bookTransaction()
    notify(resolvedSpecialistId, 'booking_created', 'New booking', `${req.user.name} booked a session with you.`, '/app/schedule')

    // Fetch full booking record
    const row = db
      .prepare(
        `SELECT 
          b.*,
          s.starts_at,
          s.ends_at,
          u.name AS specialist_name,
          sp.type AS specialist_type,
          sp.photo_url AS specialist_photo_url,
          sp.rate_egp AS specialist_rate_egp,
          sp.credentials AS specialist_credentials,
          pkg.name AS package_name,
          pkg.sessions_count AS package_sessions_count
        FROM bookings b
        JOIN availability_slots s ON s.id = b.slot_id
        JOIN users u ON u.id = b.specialist_id
        JOIN specialists sp ON sp.user_id = b.specialist_id
        LEFT JOIN specialist_packages pkg ON pkg.id = b.package_id
        WHERE b.id = ?`
      )
      .get(bookingId)

    res.status(201).json({
      data: {
        booking: formatBooking(row),
      },
    })
  } catch (err) {
    if (err.message?.includes('UNIQUE') || err.code === 'SLOT_TAKEN') {
      return res.status(409).json({
        error: { code: 'SLOT_TAKEN', message: 'This time slot is already booked.' },
      })
    }
    throw err
  }
})

/**
 * GET /api/bookings
 * Returns the authenticated client's bookings.
 * Query params: ?tab=upcoming|past (or ?tab=up)
 */
router.get('/', requireAuth, requireRole('client'), (req, res) => {
  const clientId = req.user.id
  const { tab } = req.query

  let query = `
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
      pkg.sessions_count AS package_sessions_count
    FROM bookings b
    JOIN availability_slots s ON s.id = b.slot_id
    JOIN users u ON u.id = b.specialist_id
    JOIN specialists sp ON sp.user_id = b.specialist_id
    LEFT JOIN specialist_packages pkg ON pkg.id = b.package_id
    WHERE b.client_id = ?
  `
  const params = [clientId]

  if (tab === 'upcoming' || tab === 'up') {
    query += ` AND b.status = 'confirmed' AND s.starts_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ORDER BY s.starts_at ASC`
  } else if (tab === 'past') {
    query += ` AND (b.status IN ('completed', 'cancelled') OR (b.status = 'confirmed' AND s.starts_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))) ORDER BY s.starts_at DESC`
  } else {
    query += ` ORDER BY s.starts_at DESC`
  }

  query += ` LIMIT 100`

  const rows = db.prepare(query).all(...params)
  const bookings = rows.map(formatBooking)

  res.json({
    data: {
      bookings,
    },
  })
})

/**
 * PATCH /api/bookings/:id/cancel
 * Client cancels a booking. Enforces the >= 12h rule.
 * Frees the availability slot in the same transaction.
 */
router.patch('/:id/cancel', requireAuth, requireRole('client'), (req, res) => {
  const clientId = req.user.id
  const bookingId = Number(req.params.id)

  if (Number.isNaN(bookingId)) {
    return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid booking ID.' } })
  }

  const booking = db
    .prepare(
      `SELECT b.*, s.starts_at 
       FROM bookings b 
       JOIN availability_slots s ON s.id = b.slot_id 
       WHERE b.id = ?`
    )
    .get(bookingId)

  if (!booking) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Booking not found.' } })
  }

  if (booking.client_id !== clientId) {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You can only cancel your own bookings.' } })
  }

  if (booking.status !== 'confirmed') {
    return res.status(400).json({
      error: { code: 'INVALID_STATUS', message: `Cannot cancel a booking with status "${booking.status}".` },
    })
  }

  // 12-hour rule check
  const startsAtMs = new Date(booking.starts_at).getTime()
  const nowMs = Date.now()
  const hoursUntil = (startsAtMs - nowMs) / (1000 * 60 * 60)

  if (hoursUntil < 12) {
    return res.status(409).json({
      error: {
        code: 'TOO_LATE_TO_CANCEL',
        message: 'Sessions cannot be cancelled less than 12 hours before the start time.',
      },
    })
  }

  // Cancel booking, free the slot and refund the payment (or hand the package credit back).
  cancelBookingWithRefund(bookingId)
  endCareTeamIfNoBookings(clientId, booking.specialist_id)
  notify(booking.specialist_id, 'booking_cancelled', 'Booking cancelled', `${req.user.name} cancelled their session.`, '/app/schedule')

  res.json({
    data: {
      success: true,
      booking: {
        id: bookingId,
        status: 'cancelled',
        slotId: booking.slot_id,
      },
    },
  })
})

/**
 * GET /api/bookings/package-credits?specialistId=
 * Prepaid package sessions the client can still spend. Lets the booking screen
 * show "2 sessions left, nothing to pay" instead of charging the package again.
 */
router.get('/package-credits', requireAuth, requireRole('client'), (req, res) => {
  const specialistId = Number(req.query.specialistId)
  const rows = db
    .prepare(
      `SELECT pp.id, pp.package_id, pp.sessions_total, pp.sessions_used, sp.name
       FROM package_purchases pp
       JOIN specialist_packages sp ON sp.id = pp.package_id
       WHERE pp.client_id = ? AND pp.sessions_used < pp.sessions_total
         ${specialistId ? 'AND pp.specialist_id = ?' : ''}
       ORDER BY pp.id ASC`
    )
    .all(...(specialistId ? [req.user.id, specialistId] : [req.user.id]))

  res.json({
    data: {
      credits: rows.map((r) => ({
        purchaseId: r.id,
        packageId: r.package_id,
        packageName: r.name,
        sessionsLeft: r.sessions_total - r.sessions_used,
        sessionsTotal: r.sessions_total,
      })),
    },
  })
})

/**
 * PATCH /api/bookings/:id/reschedule
 * Replaces a booking's slot with a new one in a single transaction.
 */
router.patch('/:id/reschedule', requireAuth, requireRole('client'), validate(rescheduleSchema), (req, res) => {
  const clientId = req.user.id
  const bookingId = Number(req.params.id)
  const { slotId: newSlotId } = req.body

  if (Number.isNaN(bookingId)) {
    return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid booking ID.' } })
  }

  const booking = db
    .prepare(
      `SELECT b.*, s.starts_at 
       FROM bookings b 
       JOIN availability_slots s ON s.id = b.slot_id 
       WHERE b.id = ?`
    )
    .get(bookingId)

  if (!booking) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Booking not found.' } })
  }

  if (booking.client_id !== clientId) {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You can only reschedule your own bookings.' } })
  }

  if (booking.status !== 'confirmed') {
    return res.status(400).json({
      error: { code: 'INVALID_STATUS', message: 'Only confirmed bookings can be rescheduled.' },
    })
  }

  // Check 12-hour rule on current booking
  const startsAtMs = new Date(booking.starts_at).getTime()
  const hoursUntil = (startsAtMs - Date.now()) / (1000 * 60 * 60)
  if (hoursUntil < 12) {
    return res.status(409).json({
      error: {
        code: 'TOO_LATE_TO_CANCEL',
        message: 'Sessions cannot be rescheduled less than 12 hours before start time.',
      },
    })
  }

  // The specialist must still be approved and visible to this client (same rule as booking).
  const clientUser = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(clientId)
  const specialistRow = db
    .prepare("SELECT organization_id FROM specialists WHERE user_id = ? AND approval_status = 'approved'")
    .get(booking.specialist_id)
  if (!specialistRow) {
    return res.status(400).json({
      error: { code: 'SPECIALIST_UNAVAILABLE', message: 'This specialist is no longer available for booking.' },
    })
  }
  if ((clientUser?.organization_id ?? null) !== (specialistRow.organization_id ?? null)) {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'You can no longer book this specialist.' },
    })
  }

  // Check target slot
  const newSlot = db.prepare('SELECT * FROM availability_slots WHERE id = ?').get(newSlotId)
  if (!newSlot) {
    return res.status(404).json({ error: { code: 'SLOT_NOT_FOUND', message: 'New slot does not exist.' } })
  }

  if (newSlot.specialist_id !== booking.specialist_id) {
    return res.status(400).json({ error: { code: 'INVALID_SLOT', message: 'Slot must belong to the same specialist.' } })
  }

  if (new Date(newSlot.starts_at).getTime() <= Date.now()) {
    return res.status(400).json({ error: { code: 'PAST_SLOT', message: 'Cannot reschedule into the past.' } })
  }

  if (newSlot.is_booked === 1) {
    return res.status(409).json({ error: { code: 'SLOT_TAKEN', message: 'Target time slot is already booked.' } })
  }

  try {
    const rescheduleTransaction = db.transaction(() => {
      // 1. Free old slot
      db.prepare('UPDATE availability_slots SET is_booked = 0 WHERE id = ?').run(booking.slot_id)

      // 2. Lock new slot
      const updateResult = db.prepare('UPDATE availability_slots SET is_booked = 1 WHERE id = ? AND is_booked = 0').run(newSlotId)
      if (updateResult.changes === 0) {
        throw new Error('SLOT_TAKEN')
      }

      // 3. Update booking
      db.prepare('UPDATE bookings SET slot_id = ? WHERE id = ?').run(newSlotId, bookingId)
    })

    rescheduleTransaction()
    notify(booking.specialist_id, 'booking_rescheduled', 'Booking rescheduled', `${req.user.name} moved their session to a new time.`, '/app/schedule')

    res.json({
      data: {
        success: true,
        booking: {
          id: bookingId,
          oldSlotId: booking.slot_id,
          newSlotId,
        },
      },
    })
  } catch (err) {
    if (err.message === 'SLOT_TAKEN') {
      return res.status(409).json({ error: { code: 'SLOT_TAKEN', message: 'Target time slot was just booked.' } })
    }
    throw err
  }
})

/**
 * GET /api/bookings/:id/session
 * Session room details for client or specialist (mock video room).
 */
router.get('/:id/session', requireAuth, (req, res) => {
  const userId = req.user.id
  const bookingId = Number(req.params.id)

  const booking = db
    .prepare(
      `SELECT 
        b.id,
        b.client_id,
        b.specialist_id,
        b.session_type,
        b.notes,
        s.starts_at,
        s.ends_at,
        cu.name AS client_name,
        su.name AS specialist_name,
        sp.type AS specialist_type
      FROM bookings b
      JOIN availability_slots s ON s.id = b.slot_id
      JOIN users cu ON cu.id = b.client_id
      JOIN users su ON su.id = b.specialist_id
      JOIN specialists sp ON sp.user_id = b.specialist_id
      WHERE b.id = ?`
    )
    .get(bookingId)

  if (!booking) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Booking not found.' } })
  }

  // Requester must be either the client or the specialist
  if (booking.client_id !== userId && booking.specialist_id !== userId && req.user.role !== 'admin') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Access to this session is restricted.' } })
  }

  res.json({
    data: {
      session: {
        bookingId: booking.id,
        startsAt: booking.starts_at,
        endsAt: booking.ends_at,
        sessionType: booking.session_type,
        roomUrl: `https://meet.rebound.internal/room-${booking.id}`,
        specialist: {
          id: booking.specialist_id,
          name: booking.specialist_name,
          type: booking.specialist_type,
        },
        client: {
          id: booking.client_id,
          name: booking.client_name,
        },
        notes: booking.notes || '',
      },
    },
  })
})

export default router
