// checkout.js — Mock checkout and subscription route.
//
// In this demo, no real payment processor (e.g. Stripe or Paymob) is used.
// Clients select a plan name ('Starter', 'Plus', 'Full Team') and a payment method.
// The price is securely determined on the server — never trusted from the client.
// An active subscription record is created with a unique reference code (e.g. DEMO-8F2K41XA).
//
// Endpoints:
//   GET  /api/checkout/plans    prices, discounts and policy numbers the app displays
//   POST /api/checkout/quote    what a membership and/or a session would cost this client
//   POST /api/checkout          buy a membership, optionally booking the first session in the same step
//   GET  /api/checkout/current  the client's live membership
//   POST /api/checkout/cancel   end a self-paid membership

import { Router } from 'express'
import { z } from 'zod'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { idempotent } from '../middleware/idempotency.js'
import { getActiveSubscription, membershipExpiry, MEMBERSHIP_DAYS } from '../services/subscriptions.js'
import { assignCareTeam, FIELD_BY_TYPE } from '../services/careTeam.js'
import { PAYMENT_METHODS } from '../services/payments.js'
import {
  MEMBERSHIP_PLANS,
  PLAN_NAMES,
  CHAT_SESSION_FACTOR,
  CANCEL_WINDOW_HOURS,
  getPlan,
} from '../services/pricing.js'
import {
  createBooking,
  getBookingView,
  getBookableSpecialist,
  priceSession,
  normalizeSessionType,
  fail,
} from '../services/booking.js'
import { uniqueReference } from '../utils/reference.js'
import { notify } from '../services/notify.js'

const router = Router()

const planNameSchema = z.enum(PLAN_NAMES, {
  errorMap: () => ({ message: `planName must be one of: ${PLAN_NAMES.join(', ')}` }),
})

const bookingPartSchema = z.object({
  specialistId: z.coerce.number().int().positive('A valid specialist is required.'),
  slotId: z.coerce.number().int().positive('Slot ID is required.'),
  sessionType: z.string().transform(normalizeSessionType),
  packageId: z.coerce.number().int().positive().optional(),
  notes: z.string().max(500).optional(),
})

const checkoutSchema = z.object({
  planName: planNameSchema,
  method: z.enum(PAYMENT_METHODS, {
    errorMap: () => ({ message: `method must be one of: ${PAYMENT_METHODS.join(', ')}` }),
  }),
  // The client's own picks, { move: 12, eat: 15 }. Fields left out get the platform's suggestion.
  choices: z
    .record(z.enum(['move', 'eat', 'recover']), z.coerce.number().int().positive())
    .optional()
    .default({}),
  // The first session, booked in the same step. All or nothing: if the session cannot be booked
  // the membership is not bought either.
  booking: bookingPartSchema.optional(),
})

const quoteSchema = z.object({
  planName: planNameSchema.optional(),
  booking: bookingPartSchema.pick({ specialistId: true, sessionType: true, packageId: true }).optional(),
})

function formatSubscription(subscription, organizationName = null) {
  return {
    id: subscription.id,
    clientId: subscription.client_id,
    planName: subscription.plan_name,
    priceEgp: subscription.price_egp,
    method: subscription.method,
    status: subscription.status,
    source: subscription.source || 'self',
    organizationName,
    reference: subscription.reference,
    expiresAt: subscription.expires_at,
    createdAt: subscription.created_at,
  }
}

/**
 * GET /api/checkout/plans
 * Every price, discount and policy number the app shows. The app never hard-codes these.
 */
router.get('/plans', requireAuth, (_req, res) => {
  res.json({
    data: {
      currency: 'EGP',
      plans: MEMBERSHIP_PLANS,
      paymentMethods: PAYMENT_METHODS,
      membershipDays: MEMBERSHIP_DAYS,
      chatSessionFactor: CHAT_SESSION_FACTOR,
      cancelWindowHours: CANCEL_WINDOW_HOURS,
    },
  })
})

/**
 * POST /api/checkout/quote   { planName?, booking?: { specialistId, sessionType, packageId? } }
 * What this client would pay right now. Nothing is written. A membership line appears only when
 * the client has no live membership; an organization member (or a package they already paid for)
 * costs nothing.
 */
router.post('/quote', requireAuth, requireRole('client'), validate(quoteSchema), (req, res) => {
  const clientId = req.user.id
  const { planName, booking } = req.body
  const user = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(clientId)
  const sub = getActiveSubscription(clientId)
  const sponsored = Boolean(user?.organization_id) || sub?.source === 'organization'

  const plan = planName ? getPlan(planName) : null
  const membership = !sub && !sponsored && plan ? { planName: plan.name, priceEgp: plan.priceEgp } : null

  let session = null
  if (booking) {
    const specialist = getBookableSpecialist(booking.specialistId)
    if (!specialist) throw fail(400, 'SPECIALIST_UNAVAILABLE', 'Specialist is not available for booking.')
    const q = priceSession({ clientId, specialist, sessionType: booking.sessionType, packageId: booking.packageId })
    session = {
      kind: q.kind,
      priceEgp: q.priceEgp,
      chargeEgp: q.chargeEgp,
      packageName: q.pkg?.name ?? null,
      packageSessions: q.pkg?.sessions_count ?? null,
      creditsLeft: q.credit ? q.credit.sessions_total - q.credit.sessions_used : null,
    }
  }

  res.json({
    data: {
      currency: 'EGP',
      sponsored,
      hasMembership: Boolean(sub),
      membership,
      session,
      totalEgp: (membership?.priceEgp ?? 0) + (session?.chargeEgp ?? 0),
    },
  })
})

/**
 * What the booked specialist means for the client's care-team picks. The specialist being booked
 * must be the one chosen for their field: when the client picked nobody there, the booked
 * specialist becomes the pick; when they picked someone else, nothing is bought.
 */
function choicesForBooking(plan, choices, specialist) {
  const field = FIELD_BY_TYPE[specialist.type]
  if (!plan.fields.includes(field)) {
    throw fail(409, 'BOOKING_SPECIALIST_NOT_IN_PLAN', `The ${plan.name} plan does not include this specialist's field.`)
  }
  const picked = Object.entries(choices)
  if (picked.some(([f, id]) => f === field && Number(id) !== specialist.user_id)) {
    throw fail(409, 'BOOKING_SPECIALIST_NOT_CHOSEN', 'You chose a different specialist for this field than the one you are booking.')
  }
  // A one-specialist plan has room for only the specialist being booked.
  if (plan.pickOne && picked.some(([f]) => f !== field)) {
    throw fail(409, 'BOOKING_SPECIALIST_NOT_CHOSEN', 'Your plan includes one specialist, and it must be the one you are booking.')
  }
  return { ...choices, [field]: specialist.user_id }
}

/**
 * POST /api/checkout
 * Buys a membership and sets up the client's care team for the plan: the specialists they picked
 * (`choices`), plus the platform's suggestion for the rest. This is the one place a client chooses
 * or changes specialists (first purchase and renewal).
 *
 * With `booking`, the first session is booked in the same step: the membership, the care team and
 * the booking are written in one transaction, so a taken slot, a past time or a specialist the
 * client did not choose cancels everything and nobody is charged. Send an `Idempotency-Key`
 * header and a retry returns the first answer instead of paying again.
 */
router.post('/', requireAuth, requireRole('client'), validate(checkoutSchema), idempotent('checkout'), (req, res) => {
  const clientId = req.user.id
  const { planName, method, choices, booking } = req.body

  // Check if member is part of an organization
  const user = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(clientId)
  if (user && user.organization_id !== null) {
    return res.status(409).json({
      error: {
        code: 'ALREADY_SPONSORED',
        message: 'Your membership is sponsored by your organization. No checkout required.',
      },
    })
  }

  // One active subscription at a time. Cancel first to switch plans.
  if (getActiveSubscription(clientId)) {
    return res.status(409).json({
      error: {
        code: 'ALREADY_SUBSCRIBED',
        message: 'You already have an active subscription. Cancel it first to choose a different plan.',
      },
    })
  }

  const plan = getPlan(planName)

  // Subscription, care team and (optionally) the first session are saved together: a pick that
  // cannot be honoured, or a session that cannot be booked, cancels the whole purchase.
  const done = db.transaction(() => {
    let teamChoices = choices
    if (booking) {
      const specialist = getBookableSpecialist(booking.specialistId)
      if (!specialist) throw fail(400, 'SPECIALIST_UNAVAILABLE', 'Specialist is not available for booking.')
      teamChoices = choicesForBooking(plan, choices, specialist)
    }

    const reference = uniqueReference('DEMO', 'subscriptions')
    const info = db
      .prepare(
        `INSERT INTO subscriptions (client_id, plan_name, price_egp, method, status, source, reference, expires_at)
         VALUES (?, ?, ?, ?, 'active', 'self', ?, ?)`
      )
      .run(clientId, plan.name, plan.priceEgp, method, reference, membershipExpiry())
    const subscription = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(info.lastInsertRowid)
    const careTeam = assignCareTeam(clientId, { planName: plan.name, choices: teamChoices })

    let booked = null
    if (booking) booked = createBooking(clientId, { ...booking, paymentMethod: method })
    return { subscription, careTeam, booked }
  })

  let result
  try {
    result = done()
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: { code: err.code, message: err.message } })
    throw err
  }

  const { subscription, careTeam, booked } = result
  const lines = [{ kind: 'membership', amountEgp: subscription.price_egp, reference: subscription.reference }]
  if (booked) lines.push(...booked.charges)
  if (booked) {
    notify(booked.specialistId, 'booking_created', 'New booking', `${req.user.name} booked a session with you.`, '/app/schedule')
  }

  res.status(201).json({
    data: {
      careTeam: { specialists: careTeam.team, unfilled: careTeam.unfilled },
      subscription: formatSubscription(subscription),
      booking: booked ? getBookingView(booked.bookingId) : null,
      receipt: {
        method,
        lines,
        totalEgp: lines.reduce((sum, l) => sum + l.amountEgp, 0),
      },
    },
  })
})

/**
 * GET /api/checkout/current
 * Returns the authenticated client's latest active subscription if any.
 */
router.get('/current', requireAuth, requireRole('client'), (req, res) => {
  const clientId = req.user.id

  const subscription = getActiveSubscription(clientId)

  if (!subscription) {
    return res.json({ data: { subscription: null } })
  }

  const user = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(clientId)
  let orgName = null
  if (user?.organization_id) {
    const org = db.prepare('SELECT name FROM organizations WHERE id = ?').get(user.organization_id)
    orgName = org?.name || null
  }

  res.json({
    data: {
      subscription: {
        id: subscription.id,
        clientId: subscription.client_id,
        planName: subscription.plan_name,
        priceEgp: subscription.price_egp,
        method: subscription.method,
        status: subscription.status,
        source: subscription.source || 'self',
        organizationName: subscription.source === 'organization' ? orgName : null,
        reference: subscription.reference,
        expiresAt: subscription.expires_at,
        createdAt: subscription.created_at,
      },
    },
  })
})

/**
 * POST /api/checkout/cancel
 * Cancels the client's own paid subscription. Sponsored memberships can only
 * be ended by the organization. Future bookings stay valid; new ones are blocked.
 */
router.post('/cancel', requireAuth, requireRole('client'), (req, res) => {
  const subscription = getActiveSubscription(req.user.id)
  if (!subscription) {
    return res.status(404).json({
      error: { code: 'NO_ACTIVE_SUBSCRIPTION', message: 'You have no active subscription.' },
    })
  }
  if (subscription.source === 'organization') {
    return res.status(409).json({
      error: {
        code: 'SPONSORED_SUBSCRIPTION',
        message: 'This membership is sponsored by your organization and cannot be cancelled here.',
      },
    })
  }

  db.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE id = ?").run(subscription.id)
  res.json({ data: { success: true, subscriptionId: subscription.id, status: 'cancelled' } })
})

export default router

