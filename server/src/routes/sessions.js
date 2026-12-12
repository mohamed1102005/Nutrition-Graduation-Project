// sessions.js — the mock session room (video or chat): presence, notes and chat.
// There is no real video provider; the browser shows the local camera and the other
// person appears as an avatar once they have joined. Marking a session completed
// stays in specialistPortal.js (PATCH /api/specialist/bookings/:id/complete).
//
//   GET  /api/sessions/current           -> the booking joinable right now (or the next one)
//   GET  /api/sessions/:bookingId/status -> presence, notes and chat (read only, admins too)
//   POST /api/sessions/:bookingId/join       { }  enter the room
//   POST /api/sessions/:bookingId/heartbeat  { } keep presence fresh, returns the same as status
//   POST /api/sessions/:bookingId/leave      { }  record the leave
//   POST /api/sessions/:bookingId/notes      { body, kind? }  kind: note (default) | chat

import { Router } from 'express'
import { z } from 'zod'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import {
  JOIN_EARLY_MS,
  isHere,
  joinableFrom,
  loadSessionBooking,
  sessionPayload,
  sessionPhase,
  sessionSide,
} from '../services/sessionRoom.js'

const router = Router()
router.use(requireAuth)

const err = (res, status, code, message, extra = {}) =>
  res.status(status).json({ error: { code, message, ...extra } })

/** Loads the booking and checks the caller may see it. Sends the error and returns null otherwise. */
function access(req, res) {
  const booking = loadSessionBooking(Number(req.params.bookingId))
  if (!booking) {
    err(res, 404, 'NOT_FOUND', 'Booking not found.')
    return null
  }
  const side = sessionSide(booking, req.user)
  if (!side) {
    err(res, 403, 'FORBIDDEN', 'Access to this session is restricted.')
    return null
  }
  return { booking, side }
}

/** Same as access, and the caller must be the client or the specialist (not an observing admin). */
function participantAccess(req, res) {
  const found = access(req, res)
  if (!found) return null
  if (found.side === 'admin') {
    err(res, 403, 'READ_ONLY', 'Admins can look at a session but not take part in it.')
    return null
  }
  return found
}

/** Joining and posting only work while the room is open. */
function requireOpen(res, booking) {
  const phase = sessionPhase(booking)
  if (phase === 'open') return true
  const map = {
    early: [409, 'TOO_EARLY', `You can join from 10 minutes before the start.`, { joinableFrom: joinableFrom(booking) }],
    ended: [409, 'SESSION_ENDED', 'This session has ended.'],
    cancelled: [409, 'SESSION_CANCELLED', 'This session was cancelled.'],
    pending: [409, 'NOT_CONFIRMED', 'This booking is not confirmed yet.'],
  }
  const [status, code, message, extra] = map[phase]
  err(res, status, code, message, extra)
  return false
}

function snapshot(booking, viewerId) {
  const now = Date.now()
  const rows = db.prepare('SELECT * FROM session_presence WHERE booking_id = ?').all(booking.id)
  const presence = (userId) => {
    const row = rows.find((r) => r.user_id === userId)
    return { here: isHere(row, now), joinedAt: row?.joined_at ?? null, leftAt: row?.left_at ?? null }
  }
  const items = db
    .prepare(
      `SELECT n.id, n.kind, n.body, n.created_at, n.author_id, u.name AS author_name
       FROM session_notes n JOIN users u ON u.id = n.author_id
       WHERE n.booking_id = ? ORDER BY n.id`
    )
    .all(booking.id)
  const shape = (n) => ({
    id: n.id,
    authorId: n.author_id,
    authorName: n.author_name,
    authorRole: n.author_id === booking.specialist_id ? 'specialist' : 'client',
    body: n.body,
    createdAt: n.created_at,
    mine: n.author_id === viewerId,
  })
  return {
    session: sessionPayload(booking, now),
    presence: { client: presence(booking.client_id), specialist: presence(booking.specialist_id) },
    notes: items.filter((n) => n.kind === 'note').map(shape),
    messages: items.filter((n) => n.kind === 'chat').map(shape),
    serverTime: new Date(now).toISOString(),
  }
}

/**
 * GET /api/sessions/current
 * The confirmed booking this user can join right now (from 10 minutes before the start
 * until the end), earliest first. If none, `next` is their next confirmed booking.
 */
router.get('/current', (req, res) => {
  if (req.user.role !== 'client' && req.user.role !== 'specialist') {
    return err(res, 403, 'FORBIDDEN', 'Only clients and specialists have sessions.')
  }
  const col = req.user.role === 'client' ? 'client_id' : 'specialist_id'
  const nowIso = new Date().toISOString()
  const lower = new Date(Date.now() + JOIN_EARLY_MS).toISOString()
  const base = `SELECT b.id, s.starts_at, s.ends_at FROM bookings b JOIN availability_slots s ON s.id = b.slot_id
                WHERE b.${col} = ? AND b.status = 'confirmed'`
  // Joinable: starts within 10 minutes (or already started) and not over yet.
  const joinable = db.prepare(`${base} AND s.starts_at <= ? AND s.ends_at >= ? ORDER BY s.starts_at LIMIT 1`).get(req.user.id, lower, nowIso)
  const next = joinable
    ? null
    : db.prepare(`${base} AND s.starts_at > ? ORDER BY s.starts_at LIMIT 1`).get(req.user.id, lower)
  res.json({
    data: {
      bookingId: joinable?.id ?? null,
      next: next ? { bookingId: next.id, startsAt: next.starts_at, joinableFrom: new Date(Date.parse(next.starts_at) - JOIN_EARLY_MS).toISOString() } : null,
    },
  })
})

router.get('/:bookingId/status', (req, res) => {
  const found = access(req, res)
  if (!found) return
  res.json({ data: snapshot(found.booking, req.user.id) })
})

const touch = db.prepare(
  `INSERT INTO session_presence (booking_id, user_id) VALUES (?, ?)
   ON CONFLICT (booking_id, user_id) DO UPDATE SET
     last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
     left_at = NULL,
     -- coming back after a leave counts as a fresh join
     joined_at = CASE WHEN session_presence.left_at IS NOT NULL THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ELSE session_presence.joined_at END`
)

router.post('/:bookingId/join', (req, res) => {
  const found = participantAccess(req, res)
  if (!found || !requireOpen(res, found.booking)) return
  touch.run(found.booking.id, req.user.id)
  res.json({ data: snapshot(found.booking, req.user.id) })
})

// The poll. A person who has not joined (or has left) is not made present by it.
router.post('/:bookingId/heartbeat', (req, res) => {
  const found = participantAccess(req, res)
  if (!found) return
  db.prepare(
    `UPDATE session_presence SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE booking_id = ? AND user_id = ? AND left_at IS NULL`
  ).run(found.booking.id, req.user.id)
  res.json({ data: snapshot(found.booking, req.user.id) })
})

router.post('/:bookingId/leave', (req, res) => {
  const found = participantAccess(req, res)
  if (!found) return
  db.prepare(
    `UPDATE session_presence SET left_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE booking_id = ? AND user_id = ? AND left_at IS NULL`
  ).run(found.booking.id, req.user.id)
  res.json({ data: { success: true } })
})

const noteSchema = z.object({
  body: z.string().trim().min(1, 'Write something first.').max(2000, 'That is too long (2000 characters at most).'),
  kind: z.enum(['note', 'chat']).default('note'),
})

router.post('/:bookingId/notes', validate(noteSchema), (req, res) => {
  const found = participantAccess(req, res)
  if (!found || !requireOpen(res, found.booking)) return
  const { booking, side } = found
  const { body, kind } = req.body

  const save = db.transaction(() => {
    // A specialist's shared note also lands in the client's record, like the specialist portal's notes.
    let noteId = null
    if (kind === 'note' && side === 'specialist') {
      noteId = db
        .prepare('INSERT INTO notes (client_id, author_id, body, visible_to_client) VALUES (?, ?, ?, 1)')
        .run(booking.client_id, req.user.id, body).lastInsertRowid
    }
    return db
      .prepare('INSERT INTO session_notes (booking_id, author_id, kind, body, note_id) VALUES (?, ?, ?, ?, ?)')
      .run(booking.id, req.user.id, kind, body, noteId).lastInsertRowid
  })
  save()
  // The sender is clearly in the room, count it as a heartbeat.
  db.prepare(
    `UPDATE session_presence SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE booking_id = ? AND user_id = ? AND left_at IS NULL`
  ).run(booking.id, req.user.id)
  res.status(201).json({ data: snapshot(booking, req.user.id) })
})

export default router
