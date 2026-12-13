// support.js — Customer support tickets and incident reporting routes.
//
// Endpoints:
// - POST  /api/support/tickets               (Client/Specialist) -> Create a new support ticket or incident report
// - GET   /api/support/tickets/my            (Client/Specialist) -> List user's submitted tickets
// - GET   /api/support/tickets/:id           (Reporter or Admin) -> Get ticket details & message thread
// - POST  /api/support/tickets/:id/messages  (Reporter or Admin) -> Post reply message to thread
// - GET   /api/admin/support/tickets         (Admin only)        -> Overview, metrics, and filterable ticket queue
// - PATCH /api/admin/support/tickets/:id     (Admin only)        -> Update ticket status, priority, resolution
// - POST  /api/support/admin/tickets/:id/action (Admin only)     -> Quick moderation actions (suspend user, refund, cancel, reassign specialist)

import { Router } from 'express'
import { z } from 'zod'
import { randomInt } from 'node:crypto'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { toCamelCase } from '../utils/case.js'
import { cancelBookingWithRefund, refundBooking } from '../services/payments.js'
import { replaceSpecialist } from '../services/careTeam.js'
import { notify } from '../services/notify.js'
import { setUserStatus } from '../services/accountStatus.js'
import { audit } from '../services/adminAudit.js'
import { getSpecialistEarnings } from '../services/earnings.js'

const router = Router()

// ── Validation schemas ──────────────────────────────────────────────────────────

const createTicketSchema = z.object({
  category: z.enum([
    'session_dispute',
    'specialist_conduct',
    'client_conduct',
    'billing_refund',
    'technical_issue',
    'general_inquiry',
  ]),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
  subject: z.string().trim().min(3, 'Subject must be at least 3 characters.').max(200),
  description: z.string().trim().min(10, 'Description must be at least 10 characters.').max(3000),
  bookingId: z.coerce.number().int().positive().optional().nullable(),
  targetUserId: z.coerce.number().int().positive().optional().nullable(),
})

const createMessageSchema = z.object({
  message: z.string().trim().min(1, 'Message cannot be empty.').max(2000),
  isInternal: z.boolean().optional().default(false),
})

const updateTicketSchema = z.object({
  status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  assignedTo: z.number().int().positive().optional().nullable(),
  resolutionNote: z.string().trim().max(1000).optional().nullable(),
})

const ticketActionSchema = z.object({
  action: z.enum(['suspend_user', 'cancel_booking', 'flag_refund', 'reassign_specialist']),
  reason: z.string().trim().optional(),
})

// ── Helpers ────────────────────────────────────────────────────────────────────

/** A ticket number nobody else has: six random digits, retried if the UNIQUE index says it is taken. */
function insertTicketWithNumber(insert) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const ticketNumber = `TICK-${randomInt(100000, 1000000)}`
    try {
      return db.transaction(() => insert(ticketNumber))()
    } catch (err) {
      if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE' && /ticket_number/.test(err.message)) continue
      throw err
    }
  }
  throw new Error('Could not generate a unique ticket number')
}

/** Have these two people ever booked each other or been on the same care team? */
function areRelated(userA, userB) {
  const booked = db
    .prepare(
      `SELECT 1 FROM bookings
       WHERE (client_id = ? AND specialist_id = ?) OR (client_id = ? AND specialist_id = ?) LIMIT 1`
    )
    .get(userA, userB, userB, userA)
  if (booked) return true
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM care_team
         WHERE (client_id = ? AND specialist_id = ?) OR (client_id = ? AND specialist_id = ?) LIMIT 1`
      )
      .get(userA, userB, userB, userA)
  )
}

const badRef = (res, code, message) => res.status(400).json({ error: { code, message } })

// ── User Endpoints (Clients & Specialists) ────────────────────────────────────

/**
 * POST /api/support/tickets
 * Create a new ticket or incident report. A booking must be one of the reporter's own, and a
 * target user must be someone the reporter has actually dealt with (a booking or a care team):
 * the admin quick actions act on these ids, so they cannot be arbitrary.
 */
router.post('/tickets', requireAuth, validate(createTicketSchema), (req, res) => {
  const reporterId = req.user.id
  const { category, priority, subject, description, bookingId, targetUserId } = req.body

  let booking = null
  if (bookingId) {
    booking = db.prepare('SELECT id, client_id, specialist_id FROM bookings WHERE id = ?').get(bookingId)
    if (!booking || (booking.client_id !== reporterId && booking.specialist_id !== reporterId)) {
      return badRef(res, 'INVALID_BOOKING', 'That booking was not found among your sessions.')
    }
  }
  if (targetUserId) {
    if (targetUserId === reporterId) {
      return badRef(res, 'INVALID_TARGET', 'You cannot report your own account.')
    }
    const target = db.prepare('SELECT id FROM users WHERE id = ?').get(targetUserId)
    if (!target) return badRef(res, 'INVALID_TARGET', 'The person you are reporting was not found.')
    if (booking) {
      // With a session attached, the person reported has to be the other side of that session.
      const other = booking.client_id === reporterId ? booking.specialist_id : booking.client_id
      if (targetUserId !== other) {
        return badRef(res, 'INVALID_TARGET', 'The person you are reporting is not part of that session.')
      }
    } else if (!areRelated(reporterId, targetUserId)) {
      return badRef(res, 'INVALID_TARGET', 'You can only report someone you have had a session or a care team with.')
    }
  }

  const now = new Date().toISOString()

  const ticketId = insertTicketWithNumber((ticketNumber) => {
    const info = db
      .prepare(
        `INSERT INTO support_tickets 
         (ticket_number, reporter_id, category, priority, status, subject, description, booking_id, target_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ticketNumber,
        reporterId,
        category,
        priority,
        subject,
        description,
        bookingId || null,
        targetUserId || null,
        now,
        now
      )

    const id = info.lastInsertRowid

    // Insert original description as the first message in the thread
    db.prepare(
      `INSERT INTO ticket_messages (ticket_id, sender_id, message, is_internal, created_at)
       VALUES (?, ?, ?, 0, ?)`
    ).run(id, reporterId, description, now)

    return id
  })

  const ticket = db
    .prepare(
      `SELECT t.*, u.name AS reporter_name, u.email AS reporter_email, u.role AS reporter_role
       FROM support_tickets t
       JOIN users u ON u.id = t.reporter_id
       WHERE t.id = ?`
    )
    .get(ticketId)

  res.status(201).json({
    data: {
      ticket: toCamelCase(ticket),
    },
  })
})

/**
 * GET /api/support/tickets/my
 * Returns the authenticated user's submitted support tickets.
 */
router.get('/tickets/my', requireAuth, (req, res) => {
  const userId = req.user.id

  const rows = db
    .prepare(
      `SELECT 
         t.*,
         (SELECT COUNT(*) FROM ticket_messages WHERE ticket_id = t.id AND is_internal = 0) AS message_count,
         (SELECT message FROM ticket_messages WHERE ticket_id = t.id AND is_internal = 0 ORDER BY created_at DESC LIMIT 1) AS last_message,
         tu.name AS target_user_name
       FROM support_tickets t
       LEFT JOIN users tu ON tu.id = t.target_user_id
       WHERE t.reporter_id = ?
       ORDER BY t.updated_at DESC`
    )
    .all(userId)

  res.json({
    data: {
      tickets: rows.map(toCamelCase),
    },
  })
})

/**
 * GET /api/support/tickets/:id
 * Returns a single ticket with its conversation thread.
 * Accessible by ticket reporter OR admins.
 */
router.get('/tickets/:id', requireAuth, (req, res) => {
  const ticketId = Number(req.params.id)
  const user = req.user

  const ticket = db
    .prepare(
      `SELECT 
         t.*,
         ru.name AS reporter_name,
         ru.email AS reporter_email,
         ru.role AS reporter_role,
         tu.name AS target_user_name,
         tu.role AS target_user_role,
         au.name AS assignee_name,
         b.session_type AS booking_session_type,
         b.price_egp AS booking_price_egp
       FROM support_tickets t
       JOIN users ru ON ru.id = t.reporter_id
       LEFT JOIN users tu ON tu.id = t.target_user_id
       LEFT JOIN users au ON au.id = t.assigned_to
       LEFT JOIN bookings b ON b.id = t.booking_id
       WHERE t.id = ?`
    )
    .get(ticketId)

  if (!ticket) {
    return res.status(404).json({ error: { code: 'TICKET_NOT_FOUND', message: 'Ticket not found.' } })
  }

  // Permission check: only reporter or admin can view
  if (ticket.reporter_id !== user.id && user.role !== 'admin') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Access denied.' } })
  }

  // If user is not admin, filter out internal notes
  let messageQuery = `
    SELECT m.*, u.name AS sender_name, u.role AS sender_role
    FROM ticket_messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.ticket_id = ?
  `
  if (user.role !== 'admin') {
    messageQuery += ` AND m.is_internal = 0`
  }
  messageQuery += ` ORDER BY m.created_at ASC`

  const messages = db.prepare(messageQuery).all(ticketId)

  res.json({
    data: {
      ticket: toCamelCase(ticket),
      messages: messages.map(toCamelCase),
    },
  })
})

/**
 * POST /api/support/tickets/:id/messages
 * Appends a message to a ticket thread.
 * Reporters and Admins can post. Admins can mark isInternal=true for staff notes.
 */
router.post('/tickets/:id/messages', requireAuth, validate(createMessageSchema), (req, res) => {
  const ticketId = Number(req.params.id)
  const user = req.user
  const { message, isInternal } = req.body

  const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId)
  if (!ticket) {
    return res.status(404).json({ error: { code: 'TICKET_NOT_FOUND', message: 'Ticket not found.' } })
  }

  // Access check
  if (ticket.reporter_id !== user.id && user.role !== 'admin') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Access denied.' } })
  }

  // Non-admins cannot post internal notes
  const internalFlag = user.role === 'admin' && Boolean(isInternal) ? 1 : 0
  const now = new Date().toISOString()

  const insertMsg = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO ticket_messages (ticket_id, sender_id, message, is_internal, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(ticketId, user.id, message, internalFlag, now)

    // If ticket was resolved/closed and reporter replies, reopen it to in_progress
    let nextStatus = ticket.status
    if (user.role !== 'admin' && ['resolved', 'closed'].includes(ticket.status)) {
      nextStatus = 'in_progress'
    } else if (user.role === 'admin' && ticket.status === 'open' && !internalFlag) {
      nextStatus = 'in_progress'
    }

    db.prepare('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?').run(
      nextStatus,
      now,
      ticketId
    )

    return info.lastInsertRowid
  })

  const messageId = insertMsg()
  if (user.role === 'admin') {
    audit(req, res, internalFlag ? 'support.note_added' : 'support.reply_sent', { type: 'ticket', id: ticketId }, { ticketNumber: ticket.ticket_number })
  }

  const msgRow = db
    .prepare(
      `SELECT m.*, u.name AS sender_name, u.role AS sender_role
       FROM ticket_messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.id = ?`
    )
    .get(messageId)

  res.status(201).json({
    data: {
      message: toCamelCase(msgRow),
    },
  })
})

/** The booking on a ticket must involve the reporter or the person reported. */
function bookingBelongsToTicket(ticket) {
  const booking = db.prepare('SELECT client_id, specialist_id FROM bookings WHERE id = ?').get(ticket.booking_id)
  if (!booking) return false
  const parties = [ticket.reporter_id, ticket.target_user_id].filter(Boolean)
  return parties.includes(booking.client_id) || parties.includes(booking.specialist_id)
}

// ── Admin Endpoints ────────────────────────────────────────────────────────────

/**
 * GET /api/admin/support/tickets
 * Admin overview: returns triage metrics and filterable list of all platform tickets.
 */
router.get('/admin/tickets', requireAuth, requireRole('admin'), (req, res) => {
  const { status, category, priority, q } = req.query

  let query = `
    SELECT 
      t.*,
      ru.name AS reporter_name,
      ru.email AS reporter_email,
      ru.role AS reporter_role,
      tu.name AS target_user_name,
      au.name AS assignee_name,
      (SELECT COUNT(*) FROM ticket_messages WHERE ticket_id = t.id) AS message_count,
      (SELECT message FROM ticket_messages WHERE ticket_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_message
    FROM support_tickets t
    JOIN users ru ON ru.id = t.reporter_id
    LEFT JOIN users tu ON tu.id = t.target_user_id
    LEFT JOIN users au ON au.id = t.assigned_to
    WHERE 1=1
  `
  const params = []

  if (status && status !== 'all') {
    query += ` AND t.status = ?`
    params.push(status)
  }

  if (category && category !== 'all') {
    query += ` AND t.category = ?`
    params.push(category)
  }

  if (priority && priority !== 'all') {
    query += ` AND t.priority = ?`
    params.push(priority)
  }

  if (q && q.trim()) {
    query += ` AND (
      t.ticket_number LIKE ? OR
      t.subject LIKE ? OR
      t.description LIKE ? OR
      ru.name LIKE ? OR
      ru.email LIKE ?
    )`
    const term = `%${q.trim()}%`
    params.push(term, term, term, term, term)
  }

  query += ` ORDER BY 
    CASE t.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
    t.updated_at DESC LIMIT 100`

  const rows = db.prepare(query).all(...params)

  // Platform support metrics
  // 'Open' here is exactly the Open tab (not yet picked up); picked-up tickets are counted under In Progress.
  const totalOpen = db.prepare(`SELECT COUNT(*) AS c FROM support_tickets WHERE status = 'open'`).get().c
  const urgentCount = db.prepare(`SELECT COUNT(*) AS c FROM support_tickets WHERE status != 'resolved' AND status != 'closed' AND priority IN ('urgent', 'high')`).get().c
  const inProgressCount = db.prepare(`SELECT COUNT(*) AS c FROM support_tickets WHERE status = 'in_progress'`).get().c
  const resolvedCount = db.prepare(`SELECT COUNT(*) AS c FROM support_tickets WHERE status IN ('resolved', 'closed')`).get().c
  const disputesCount = db.prepare(`SELECT COUNT(*) AS c FROM support_tickets WHERE category = 'session_dispute' AND status != 'resolved'`).get().c

  res.json({
    data: {
      metrics: {
        totalOpen,
        urgentCount,
        inProgressCount,
        resolvedCount,
        disputesCount,
      },
      tickets: rows.map(toCamelCase),
    },
  })
})

/**
 * PATCH /api/admin/support/tickets/:id
 * Admin updates ticket status, priority, assignee, or resolution note.
 */
router.patch('/admin/tickets/:id', requireAuth, requireRole('admin'), validate(updateTicketSchema), (req, res) => {
  const ticketId = Number(req.params.id)
  const { status, priority, assignedTo, resolutionNote } = req.body

  const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId)
  if (!ticket) {
    return res.status(404).json({ error: { code: 'TICKET_NOT_FOUND', message: 'Ticket not found.' } })
  }

  if (assignedTo) {
    const assignee = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'admin' AND status = 'active'").get(assignedTo)
    if (!assignee) {
      return res.status(400).json({ error: { code: 'INVALID_ASSIGNEE', message: 'A ticket can only be assigned to an active admin.' } })
    }
  }

  const updates = []
  const params = []

  if (status !== undefined) {
    updates.push('status = ?')
    params.push(status)
    if (status === 'resolved' || status === 'closed') {
      updates.push("resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')")
    }
  }

  if (priority !== undefined) {
    updates.push('priority = ?')
    params.push(priority)
  }

  if (assignedTo !== undefined) {
    updates.push('assigned_to = ?')
    params.push(assignedTo)
  }

  if (resolutionNote !== undefined) {
    updates.push('resolution_note = ?')
    params.push(resolutionNote)
  }

  updates.push("updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')")
  params.push(ticketId)

  db.prepare(`UPDATE support_tickets SET ${updates.join(', ')} WHERE id = ?`).run(...params)

  const updated = db
    .prepare(
      `SELECT t.*, ru.name AS reporter_name, tu.name AS target_user_name, au.name AS assignee_name
       FROM support_tickets t
       JOIN users ru ON ru.id = t.reporter_id
       LEFT JOIN users tu ON tu.id = t.target_user_id
       LEFT JOIN users au ON au.id = t.assigned_to
       WHERE t.id = ?`
    )
    .get(ticketId)

  audit(req, res, 'support.ticket_updated', { type: 'ticket', id: ticketId }, {
    ticketNumber: ticket.ticket_number,
    status,
    priority,
    assignedTo,
    resolutionNote: resolutionNote === undefined ? undefined : Boolean(resolutionNote),
  })

  res.json({
    data: {
      ticket: toCamelCase(updated),
    },
  })
})

/**
 * POST /api/admin/support/tickets/:id/action
 * Quick moderation shortcuts: suspend user, flag refund, or cancel disputed booking.
 */
router.post('/admin/tickets/:id/action', requireAuth, requireRole('admin'), validate(ticketActionSchema), (req, res) => {
  const ticketId = Number(req.params.id)
  const { action, reason } = req.body

  const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId)
  if (!ticket) {
    return res.status(404).json({ error: { code: 'TICKET_NOT_FOUND', message: 'Ticket not found.' } })
  }

  const adminId = req.user.id
  const now = new Date().toISOString()
  let actionMessage = ''

  if (action === 'suspend_user') {
    if (!ticket.target_user_id) {
      return res.status(400).json({ error: { code: 'NO_TARGET_USER', message: 'Ticket does not reference a target user.' } })
    }
    // Exactly what the Users screen does: no self-suspension, never the last admin, and a
    // suspended specialist's upcoming sessions are cancelled, refunded and their clients re-matched.
    const result = setUserStatus({ userId: ticket.target_user_id, status: 'suspended', actorId: adminId })
    if (!result.ok) {
      return res.status(result.status).json({ error: { code: result.code, message: result.message } })
    }
    actionMessage =
      `Admin suspended ${result.user.name} (ID #${result.user.id}, ${result.user.role}). Reason: ${reason || 'Reported misconduct'}.` +
      (result.cancelledSessions ? ` ${result.cancelledSessions} upcoming session(s) were cancelled and refunded.` : '')
  } else if (action === 'cancel_booking') {
    if (!ticket.booking_id) {
      return res.status(400).json({ error: { code: 'NO_BOOKING', message: 'Ticket does not reference a booking.' } })
    }
    if (!bookingBelongsToTicket(ticket)) {
      return res.status(409).json({ error: { code: 'BOOKING_NOT_ON_TICKET', message: 'This booking does not belong to the people on this ticket.' } })
    }
    // A confirmed session is cancelled and refunded in one step; a session that already
    // happened is handled by the refund action below.
    const cancelled = cancelBookingWithRefund(ticket.booking_id)
    if (!cancelled) {
      return res.status(409).json({
        error: { code: 'NOT_CANCELLABLE', message: 'Only a confirmed (upcoming) booking can be cancelled. Use the refund action for a finished session.' },
      })
    }
    actionMessage = `Admin cancelled disputed booking (ID #${ticket.booking_id}), released the slot and refunded the client.`
  } else if (action === 'reassign_specialist') {
    // The complaint was upheld: the client gets a different specialist in the same field and
    // never sees the one they complained about again. Individual clients only: an organization
    // member's team is managed by their organization.
    if (!ticket.target_user_id) {
      return res.status(400).json({ error: { code: 'NO_TARGET_USER', message: 'Ticket does not reference a specialist.' } })
    }
    const reporter = db.prepare('SELECT id, role, name FROM users WHERE id = ?').get(ticket.reporter_id)
    if (reporter?.role !== 'client') {
      return res.status(400).json({ error: { code: 'NOT_A_CLIENT', message: 'Only a client complaint can reassign a specialist.' } })
    }
    const specialist = db.prepare('SELECT name FROM users WHERE id = ?').get(ticket.target_user_id)

    const outcome = db.transaction(() => {
      const swap = replaceSpecialist(reporter.id, ticket.target_user_id, 'complaint')
      if (!swap.ok) return { swap, cancelled: 0 }
      // Sessions already booked with the old specialist are cancelled and refunded in full.
      const upcoming = db
        .prepare("SELECT id FROM bookings WHERE client_id = ? AND specialist_id = ? AND status = 'confirmed'")
        .all(reporter.id, ticket.target_user_id)
      let cancelled = 0
      for (const b of upcoming) if (cancelBookingWithRefund(b.id)) cancelled++
      return { swap, cancelled }
    })()

    if (!outcome.swap.ok) {
      const reasons = {
        ORG_MEMBER: [409, "This client's care team is managed by their organization. Ask the organization admin to reassign."],
        NOT_ON_TEAM: [409, 'This specialist is not on the client\'s active care team.'],
        NO_REPLACEMENT: [409, 'No other approved specialist is available in this field right now. Nothing was changed.'],
      }
      const [status, message] = reasons[outcome.swap.code] ?? [409, 'The specialist could not be reassigned.']
      return res.status(status).json({ error: { code: outcome.swap.code, message } })
    }

    const { replacement, field } = outcome.swap
    actionMessage =
      `Admin upheld the complaint and reassigned the client's ${field} specialist from ${specialist?.name ?? `#${ticket.target_user_id}`} ` +
      `to ${replacement.name}. ${outcome.cancelled} upcoming session(s) with the previous specialist were cancelled and refunded. ` +
      `Reason: ${reason || 'Complaint upheld'}.`

    // The client sees the outcome in the ticket thread and as a notification.
    db.prepare(
      `INSERT INTO ticket_messages (ticket_id, sender_id, message, is_internal, created_at) VALUES (?, ?, ?, 0, ?)`
    ).run(
      ticketId,
      adminId,
      `We reviewed your complaint and changed your ${field} specialist. ${replacement.name} is now on your care team.` +
        (outcome.cancelled ? ` ${outcome.cancelled} upcoming session(s) with your previous specialist were cancelled and refunded, so please book a new time.` : ''),
      now
    )
    db.prepare(
      `UPDATE support_tickets SET status = 'resolved', resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
         resolution_note = ?, updated_at = ? WHERE id = ?`
    ).run(`Specialist reassigned to ${replacement.name}.`, now, ticketId)
    notify(
      reporter.id,
      'care_team_changed',
      'Your care team changed',
      `We upheld your complaint. ${replacement.name} is your new ${field} specialist.`,
      '/app/my-specialists'
    )
  } else if (action === 'flag_refund') {
    if (!ticket.booking_id) {
      // No session attached (for example a membership problem): nothing to reverse automatically,
      // so this only flags the ticket for finance to handle by hand.
      actionMessage = `Admin flagged this ticket for a manual refund by finance. No session is attached, so no money was moved automatically. Note: ${reason || 'Refund requested'}.`
    } else if (!bookingBelongsToTicket(ticket)) {
      return res.status(409).json({ error: { code: 'BOOKING_NOT_ON_TICKET', message: 'This booking does not belong to the people on this ticket.' } })
    } else {
      const refund = db.transaction(() => {
        const result = refundBooking(ticket.booking_id)
        // A refunded session is no longer earned: the specialist must not be paid for it.
        db.prepare(
          "UPDATE bookings SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND status IN ('completed', 'no_show')"
        ).run(now, ticket.booking_id)
        return result
      })()
      if (!refund.refunded) {
        return res.status(409).json({
          error: { code: 'NOTHING_TO_REFUND', message: 'This booking has no paid session to refund (already refunded, or covered by an organization).' },
        })
      }
      actionMessage = refund.creditReturned
        ? `Admin refunded the disputed session (ID #${ticket.booking_id}) by returning the package credit. Note: ${reason || 'Disputed session refund'}.`
        : `Admin refunded ${refund.amountEgp} EGP for disputed session (ID #${ticket.booking_id}). Note: ${reason || 'Disputed session refund'}.`
      // If the specialist was already paid for this session, the refund leaves them with a debit
      // that earnings.js carries over (netted against their next earnings, never paid twice).
      const specialistId = db.prepare('SELECT specialist_id FROM bookings WHERE id = ?').get(ticket.booking_id)?.specialist_id
      const debit = specialistId ? getSpecialistEarnings(specialistId).debit : 0
      if (debit > 0) {
        actionMessage += ` The specialist had already been paid for it: ${debit} EGP is carried over as a debit against their next earnings.`
      }
    }
  }

  // Record action as an internal note
  db.prepare(
    `INSERT INTO ticket_messages (ticket_id, sender_id, message, is_internal, created_at)
     VALUES (?, ?, ?, 1, ?)`
  ).run(ticketId, adminId, actionMessage, now)

  // A quick action moves a NEW ticket to in_progress. A resolved or closed ticket stays as it was
  // (an upheld complaint is already resolved above).
  if (action !== 'reassign_specialist') {
    db.prepare("UPDATE support_tickets SET status = CASE WHEN status = 'open' THEN 'in_progress' ELSE status END, updated_at = ? WHERE id = ?").run(now, ticketId)
  }

  audit(req, res, `support.action_${action}`, { type: 'ticket', id: ticketId }, {
    ticketNumber: ticket.ticket_number,
    bookingId: ticket.booking_id,
    targetUserId: ticket.target_user_id,
    reason: reason || null,
    result: actionMessage,
  })

  res.json({
    data: {
      success: true,
      actionTaken: action,
      actionMessage,
    },
  })
})

export default router
