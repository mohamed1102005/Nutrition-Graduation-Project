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
import { idempotent } from '../middleware/idempotency.js'
import { notify } from '../services/notify.js'
import { PAYMENT_METHODS, cancelBookingWithRefund } from '../services/payments.js'
import { CANCEL_WINDOW_HOURS, isChangeable } from '../services/pricing.js'
import { BOOKING_SELECT, createBooking, formatBooking, getBookingView, normalizeSessionType } from '../services/booking.js'

const router = Router()

// ── Validation schemas ───────────────────────────────────────────────────────

const createBookingSchema = z.object({
  specialistId: z.coerce.number().int().positive('A valid specialist is required.'),
  slotId: z.coerce.number().int().positive('Slot ID is required.'),
  sessionType: z.string().transform(normalizeSessionType),
  packageId: z.coerce.number().int().positive().optional(),
  // How the client pays for this session (or the package it starts). Mock checkout:
  // the method is recorded, nothing is really charged. Defaults to card.
  paymentMethod: z.enum(PAYMENT_METHODS).optional().default('card'),
  notes: z.string().max(500).optional(),
})

const rescheduleSchema = z.object({
  slotId: z.coerce.number().int().positive('Target slot ID is required.'),
})

// ── Routes ──────────────────────────────────────────────────────────────────

/**
 * POST /api/bookings
 * Client books an appointment with an approved specialist on their care team.
 * The rules and the price live in services/booking.js; this is one atomic transaction:
 * - Slot must be open and in the future, and is locked with an atomic UPDATE.
 * - Price computed server-side (single session, package purchase or package credit).
 * - Returns 409 SLOT_TAKEN on conflict.
 * Send an Idempotency-Key header and a retry or double click returns the first answer.
 * The response has the booking and a `receipt` with exactly what was charged.
 */
router.post('/', requireAuth, requireRole('client'), validate(createBookingSchema), idempotent('bookings.create'), (req, res) => {
  let booked
  try {
    booked = createBooking(req.user.id, req.body)
  } catch (err) {
    // The partial unique index on bookings.slot_id is the last line of defence against a double booking.
    if (String(err.message).includes('bookings.slot_id')) {
      return res.status(409).json({ error: { code: 'SLOT_TAKEN', message: 'This time slot is already booked.' } })
    }
    throw err
  }

  notify(booked.specialistId, 'booking_created', 'New booking', `${req.user.name} booked a session with you.`, '/app/schedule')

  res.status(201).json({
    data: {
      booking: getBookingView(booked.bookingId),
      receipt: {
        method: req.body.paymentMethod,
        lines: booked.charges,
        totalEgp: booked.charges.reduce((sum, c) => sum + c.amountEgp, 0),
      },
    },
  })
})

/**
 * GET /api/bookings
 * Returns the authenticated client's bookings.
 * Query params: ?tab=upcoming|past (or ?tab=up)
 */
router.get('/', requireAuth, requireRole('client'), (req, res) => {
  const clientId = req.user.id
  const { tab } = req.query

  let query = `${BOOKING_SELECT} WHERE b.client_id = ?`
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
      policy: { cancelWindowHours: CANCEL_WINDOW_HOURS },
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

  // 12-hour rule check (the same rule decides `canCancel` on every booking the list returns)
  if (!isChangeable(booking.starts_at)) {
    return res.status(409).json({
      error: {
        code: 'TOO_LATE_TO_CANCEL',
        message: `Sessions cannot be cancelled less than ${CANCEL_WINDOW_HOURS} hours before the start time.`,
      },
    })
  }

  // Cancel booking, free the slot and refund the payment (or hand the package credit back).
  // The status check inside the transaction settles a double click: the second call finds it cancelled.
  const outcome = cancelBookingWithRefund(bookingId)
  if (!outcome) {
    return res.status(409).json({ error: { code: 'INVALID_STATUS', message: 'This booking is no longer confirmed.' } })
  }
  notify(booking.specialist_id, 'booking_cancelled', 'Booking cancelled', `${req.user.name} cancelled their session.`, '/app/schedule')

  res.json({
    data: {
      success: true,
      refund: { refunded: outcome.refunded, amountEgp: outcome.amountEgp, creditReturned: Boolean(outcome.creditReturned) },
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

  // Same 12-hour rule as cancelling
  if (!isChangeable(booking.starts_at)) {
    return res.status(409).json({
      error: {
        code: 'TOO_LATE_TO_RESCHEDULE',
        message: `Sessions cannot be rescheduled less than ${CANCEL_WINDOW_HOURS} hours before start time.`,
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
