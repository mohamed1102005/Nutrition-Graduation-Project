// slots.js — default bookable slots for specialists that do not manage their own calendar
// (organization specialists, specialists created by an admin).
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
function cairoWallTimeToUtc(date, time) {
  const [y, m, d] = date.split('-').map(Number)
  const [h, min] = time.split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, h, min)
  let utc = wall - cairoOffsetMs(wall)
  utc = wall - cairoOffsetMs(utc) // once more, in case the first guess was on the other side of a clock change
  return new Date(utc)
}

const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')

/** Open default slots for the next `daysAhead` days. Returns how many new slots were added. */
export function generateDefaultSlotsForSpecialist(specialistId, daysAhead = 14) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO availability_slots (specialist_id, starts_at, ends_at, is_booked)
    VALUES (?, ?, ?, 0)
  `)

  const today = cairoToday()
  let added = 0
  for (let offset = 0; offset < daysAhead; offset++) {
    const day = addDays(today, offset)
    // Day of the week in Cairo, which is what the specialist's clock shows (0=Sun, 5=Fri, 6=Sat).
    const dow = new Date(`${day}T12:00:00Z`).getUTCDay()

    // Friday is the day off in Egypt
    if (dow === 5) continue

    const count = (specialistId + offset) % 3 === 0 ? 3 : 4
    for (let i = 0; i < count; i++) {
      const start = cairoWallTimeToUtc(day, SLOT_TIMES[i])
      if (start.getTime() <= Date.now()) continue
      const end = new Date(start.getTime() + SLOT_MINUTES * 60000)
      added += insert.run(specialistId, iso(start), iso(end)).changes
    }
  }
  return added
}

/** Keep every organization specialist bookable: top their calendar up to 14 days ahead. */
export function refillOrgSpecialistSlots() {
  const rows = db
    .prepare(
      `SELECT s.user_id FROM specialists s JOIN users u ON u.id = s.user_id
       WHERE s.organization_id IS NOT NULL AND s.approval_status = 'approved' AND u.status = 'active'`
    )
    .all()
  let added = 0
  for (const r of rows) added += generateDefaultSlotsForSpecialist(r.user_id, 14)
  return added
}

export function startSlotRefillJob() {
  refillOrgSpecialistSlots()
  // Daily top-up; unref() so the timer never keeps the process alive.
  setInterval(refillOrgSpecialistSlots, 24 * 60 * 60 * 1000).unref()
}
