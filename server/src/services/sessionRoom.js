// sessionRoom.js — rules for the mock session room (video or chat).
// The room is an in-app page, there is no real video provider. These helpers decide
// when a booking can be joined and who is "here", so the REST routes stay short.

import db from '../db/connection.js'

// A database created before the session room existed has neither table (there are no migrations).
db.exec(`CREATE TABLE IF NOT EXISTS session_presence (
  booking_id   INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  left_at      TEXT,
  PRIMARY KEY (booking_id, user_id)
);
CREATE TABLE IF NOT EXISTS session_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  author_id  INTEGER NOT NULL REFERENCES users(id),
  kind       TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'chat')),
  body       TEXT NOT NULL,
  note_id    INTEGER REFERENCES notes(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_session_notes_booking ON session_notes (booking_id, id);`)

// People can enter the room this long before the slot starts.
export const JOIN_EARLY_MS = 10 * 60 * 1000
// A heartbeat arrives every few seconds; no heartbeat for this long means they are gone.
export const PRESENCE_TTL_MS = 20 * 1000

/** One booking with everything the room needs, or undefined. */
export function loadSessionBooking(bookingId) {
  return db
    .prepare(
      `SELECT b.id, b.client_id, b.specialist_id, b.session_type, b.status, b.notes AS topic,
              s.starts_at, s.ends_at,
              cu.name AS client_name, su.name AS specialist_name, sp.type AS specialist_type
       FROM bookings b
       JOIN availability_slots s ON s.id = b.slot_id
       JOIN users cu ON cu.id = b.client_id
       JOIN users su ON su.id = b.specialist_id
       JOIN specialists sp ON sp.user_id = b.specialist_id
       WHERE b.id = ?`
    )
    .get(bookingId)
}

/**
 * Where the booking is in its life:
 *   early      confirmed, more than 10 minutes before the start
 *   open       confirmed, joinable now (10 minutes before the start until the end)
 *   ended      the time is over, or it was completed / missed
 *   cancelled  the booking was cancelled
 *   pending    not confirmed yet
 */
export function sessionPhase(booking, now = Date.now()) {
  if (booking.status === 'cancelled') return 'cancelled'
  if (booking.status === 'pending') return 'pending'
  if (booking.status === 'completed' || booking.status === 'no_show') return 'ended'
  const start = Date.parse(booking.starts_at)
  const end = Date.parse(booking.ends_at)
  if (now < start - JOIN_EARLY_MS) return 'early'
  if (now > end) return 'ended'
  return 'open'
}

export const joinableFrom = (booking) => new Date(Date.parse(booking.starts_at) - JOIN_EARLY_MS).toISOString()

/** The client, the specialist or an admin. Returns the viewer's side, or null. */
export function sessionSide(booking, user) {
  if (booking.client_id === user.id) return 'client'
  if (booking.specialist_id === user.id) return 'specialist'
  if (user.role === 'admin') return 'admin'
  return null
}

/** Shape shared by GET /bookings/:id/session and the session routes. */
export function sessionPayload(booking, now = Date.now()) {
  return {
    bookingId: booking.id,
    status: booking.status,
    phase: sessionPhase(booking, now),
    startsAt: booking.starts_at,
    endsAt: booking.ends_at,
    joinableFrom: joinableFrom(booking),
    sessionType: booking.session_type,
    topic: booking.topic || '',
    specialist: { id: booking.specialist_id, name: booking.specialist_name, type: booking.specialist_type },
    client: { id: booking.client_id, name: booking.client_name },
  }
}

export const isHere = (row, now = Date.now()) =>
  !!row && !row.left_at && now - Date.parse(row.last_seen_at) <= PRESENCE_TTL_MS
