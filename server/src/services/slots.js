// slots.js — default bookable slots. Every approved, active specialist (platform or organization)
// always has default slots for the next 14 days; days a specialist has touched are left alone.
//
// Four 30-minute slots a weekday (three on some days), Friday off. The times are Cairo clock times
// (10:00, 12:30 ...) whatever time zone the server runs in, stored as UTC like every other slot.
// Safe to run again and again: existing slots are never duplicated or changed.

import db from '../db/connection.js'
import { addDays, cairoToday } from '../utils/time.js'

const TZ = 'Africa/Cairo'
const SLOT_TIMES = ['10:00', '12:30', '15:00', '17:30']
const SLOT_MINUTES = 30

const wallClock = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
})

/** Cairo's offset from UTC (in ms) at a given instant. Follows Egypt's summer time. */
function cairoOffsetMs(instantMs) {
  const p = Object.fromEntries(wallClock.formatToParts(new Date(instantMs)).map((x) => [x.type, Number(x.value)]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instantMs / 1000) * 1000
}

/** The UTC instant at which the clocks in Cairo read `date` ('YYYY-MM-DD') `time` ('HH:MM'). */
export function cairoWallTimeToUtc(date, time) {
  const [y, m, d] = date.split('-').map(Number)
  const [h, min] = time.split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, h, min)
  let utc = wall - cairoOffsetMs(wall)
  utc = wall - cairoOffsetMs(utc) // once more, in case the first guess was on the other side of a clock change
  return new Date(utc)
}

const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')

// A database created before blocked_slots existed has no such table (there are no migrations).
db.exec(`CREATE TABLE IF NOT EXISTS blocked_slots (
  specialist_id INTEGER NOT NULL REFERENCES specialists(user_id) ON DELETE CASCADE,
  starts_at     TEXT    NOT NULL,
  PRIMARY KEY (specialist_id, starts_at)
)`)

/** How far ahead every bookable specialist always has default slots. */
export const SLOT_HORIZON_DAYS = 14

/** Remember that a specialist removed this time, so the top-up never reopens it. */
export function recordBlockedSlot(specialistId, startsAt) {
  db.prepare('INSERT OR IGNORE INTO blocked_slots (specialist_id, starts_at) VALUES (?, ?)').run(specialistId, startsAt)
}

/** A specialist opened this time again by hand: it is no longer blocked. */
export function clearBlockedSlot(specialistId, startsAt) {
  db.prepare('DELETE FROM blocked_slots WHERE specialist_id = ? AND starts_at = ?').run(specialistId, startsAt)
}

/**
 * Open default slots for the next `daysAhead` days. Returns how many new slots were added.
 *
 * A calendar day is topped up only when the specialist has not touched it: no slot at all (free or
 * booked) and no blocked time on that Cairo day. A day they built by hand, partly booked, or blocked
 * is theirs and stays exactly as it is, so a specialist who opens only some days or takes a day off
 * is never overridden. Slots that already exist are never changed, booked ones included.
 */
export function generateDefaultSlotsForSpecialist(specialistId, daysAhead = SLOT_HORIZON_DAYS) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO availability_slots (specialist_id, starts_at, ends_at, is_booked)
    VALUES (?, ?, ?, 0)
  `)
  const touched = db.prepare(`
    SELECT EXISTS(SELECT 1 FROM availability_slots WHERE specialist_id = ? AND starts_at >= ? AND starts_at < ?)
        OR EXISTS(SELECT 1 FROM blocked_slots WHERE specialist_id = ? AND starts_at >= ? AND starts_at < ?) AS yes
  `)

  const today = cairoToday()
  let added = 0
  db.transaction(() => {
    for (let offset = 0; offset < daysAhead; offset++) {
      const day = addDays(today, offset)
      // Day of the week in Cairo, which is what the specialist's clock shows (0=Sun, 5=Fri, 6=Sat).
      const dow = new Date(`${day}T12:00:00Z`).getUTCDay()

      // Friday is the day off in Egypt
      if (dow === 5) continue

      const dayStart = iso(cairoWallTimeToUtc(day, '00:00'))
      const dayEnd = iso(cairoWallTimeToUtc(addDays(day, 1), '00:00'))
      if (touched.get(specialistId, dayStart, dayEnd, specialistId, dayStart, dayEnd).yes) continue

      const count = (specialistId + offset) % 3 === 0 ? 3 : 4
      for (let i = 0; i < count; i++) {
        const start = cairoWallTimeToUtc(day, SLOT_TIMES[i])
        if (start.getTime() <= Date.now()) continue
        const end = new Date(start.getTime() + SLOT_MINUTES * 60000)
        added += insert.run(specialistId, iso(start), iso(end)).changes
      }
    }
  })()
  return added
}

/**
 * Called when a client looks at a specialist's calendar: if nothing is free in the horizon (a server
 * that has run for weeks, or an old database), top it up right now. Returns how many slots were added.
 */
export function ensureSlotsFor(specialistId) {
  const free = db
    .prepare(
      `SELECT 1 FROM availability_slots
       WHERE specialist_id = ? AND is_booked = 0 AND starts_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now') LIMIT 1`
    )
    .get(specialistId)
  if (free) return 0
  const bookable = db
    .prepare(
      `SELECT 1 FROM specialists s JOIN users u ON u.id = s.user_id
       WHERE s.user_id = ? AND s.approval_status = 'approved' AND u.status = 'active'`
    )
    .get(specialistId)
  return bookable ? generateDefaultSlotsForSpecialist(specialistId, SLOT_HORIZON_DAYS) : 0
}

/** Keep every approved, active specialist (platform and organization) bookable 14 days ahead. */
export function refillAllSpecialistSlots() {
  const rows = db
    .prepare(
      `SELECT s.user_id FROM specialists s JOIN users u ON u.id = s.user_id
       WHERE s.approval_status = 'approved' AND u.status = 'active'`
    )
    .all()
  let added = 0
  for (const r of rows) added += generateDefaultSlotsForSpecialist(r.user_id, SLOT_HORIZON_DAYS)
  return added
}

// The old name still works for callers that only meant organization specialists.
export const refillOrgSpecialistSlots = refillAllSpecialistSlots

export function startSlotRefillJob() {
  refillAllSpecialistSlots()
  // Top up every 6 hours; unref() so the timer never keeps the process alive.
  setInterval(refillAllSpecialistSlots, 6 * 60 * 60 * 1000).unref()
}
