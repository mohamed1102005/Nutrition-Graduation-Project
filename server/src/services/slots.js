// slots.js — default bookable slots for specialists that do not manage their own calendar
// (organization specialists, specialists created by an admin).
//
// Four 30-minute slots a weekday (three on some days), Friday off, in Cairo time.
// Safe to run again and again: existing slots are never duplicated or changed.

import db from '../db/connection.js'

const SLOT_TIMES = ['10:00', '12:30', '15:00', '17:30']

/** Open default slots for the next `daysAhead` days. Returns how many new slots were added. */
export function generateDefaultSlotsForSpecialist(specialistId, daysAhead = 14) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO availability_slots (specialist_id, starts_at, ends_at, is_booked)
    VALUES (?, ?, ?, 0)
  `)

  let added = 0
  for (let offset = 0; offset < daysAhead; offset++) {
    const d = new Date()
    d.setDate(d.getDate() + offset)
    const dow = d.getDay() // 0=Sun, 5=Fri, 6=Sat

    // Friday is the day off in Egypt
    if (dow === 5) continue

    const count = (specialistId + offset) % 3 === 0 ? 3 : 4
    for (let i = 0; i < count; i++) {
      const [h, m] = SLOT_TIMES[i].split(':').map(Number)
      const start = new Date(d)
      start.setHours(h, m, 0, 0)
      if (start.getTime() <= Date.now()) continue
      const end = new Date(start)
      end.setMinutes(end.getMinutes() + 30)

      const startIso = start.toISOString().replace(/\.\d{3}Z$/, 'Z')
      const endIso = end.toISOString().replace(/\.\d{3}Z$/, 'Z')
      added += insert.run(specialistId, startIso, endIso).changes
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
