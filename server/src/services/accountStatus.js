// accountStatus.js — suspend or reactivate an account. The one implementation, used by
// PATCH /api/admin/users/:id/status and by the support ticket quick action, so a ticket can
// never do something the Users screen would refuse.

import db from '../db/connection.js'
import { cancelUpcomingForSpecialist } from './bookingLifecycle.js'
import { replaceUnavailableSpecialist } from './careTeam.js'

/**
 * @returns {{ ok: true, user, cancelledSessions: number, changed: boolean }
 *         | { ok: false, status: number, code: string, message: string }}
 */
export function setUserStatus({ userId, status, actorId }) {
  const existing = db.prepare('SELECT id, name, email, role, status FROM users WHERE id = ?').get(userId)
  if (!existing) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'User not found.' }

  if (status === 'suspended') {
    if (userId === actorId) {
      return { ok: false, status: 403, code: 'SELF_SUSPEND', message: 'You cannot suspend your own account.' }
    }
    if (existing.role === 'admin') {
      const otherActiveAdmins = db
        .prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active' AND id != ?")
        .get(userId).c
      if (otherActiveAdmins === 0) {
        return { ok: false, status: 403, code: 'LAST_ADMIN', message: 'This is the last active admin. Create another admin first.' }
      }
    }
  }

  const changed = existing.status !== status
  let cancelledSessions = 0
  db.transaction(() => {
    db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, userId)
    // Only on the transition: asking twice must not cancel or replace anything twice.
    if (changed && status === 'suspended' && existing.role === 'specialist') {
      cancelledSessions = cancelUpcomingForSpecialist(userId, 'is temporarily unavailable')
      replaceUnavailableSpecialist(userId)
    }
  })()

  const user = db.prepare('SELECT id, name, email, role, status FROM users WHERE id = ?').get(userId)
  return { ok: true, user, cancelledSessions, changed }
}
