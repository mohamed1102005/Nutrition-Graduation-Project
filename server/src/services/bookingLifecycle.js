// bookingLifecycle.js — moves finished sessions to 'completed'.
//
// A specialist can mark a session complete (or a no-show) by hand. As a safety net,
// any 'confirmed' booking whose slot ended more than 24 hours ago is completed
// automatically, so payouts never depend on someone remembering to click.

import db from '../db/connection.js'

/**
 * Move one confirmed booking to an "earned" status ('completed' or 'no_show') and keep the
 * specialist's public session counter in step. Returns false if it was no longer confirmed.
 */
export function markEarned(bookingId, specialistId, status = 'completed') {
  return db.transaction(() => {
    const res = db
      .prepare(
        `UPDATE bookings
         SET status = ?, completed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE id = ? AND status = 'confirmed'`
      )
      .run(status, bookingId)
    if (res.changes === 0) return false
    db.prepare('UPDATE specialists SET sessions_completed = sessions_completed + 1 WHERE user_id = ?').run(specialistId)
    return true
  })()
}

export function autoCompletePastBookings() {
  const due = db
    .prepare(
      `SELECT b.id, b.specialist_id FROM bookings b
       JOIN availability_slots s ON s.id = b.slot_id
       WHERE b.status = 'confirmed'
         AND s.ends_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-24 hours')`
    )
    .all()
  let changed = 0
  for (const b of due) {
    if (markEarned(b.id, b.specialist_id, 'completed')) changed++
  }
  return changed
}

export function startBookingLifecycleJob() {
  autoCompletePastBookings()
  // Hourly sweep; unref() so the timer never keeps the process alive.
  setInterval(autoCompletePastBookings, 60 * 60 * 1000).unref()
}
