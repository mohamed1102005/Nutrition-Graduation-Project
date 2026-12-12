// earnings.js — the single source of truth for "who earned what".
//
// Finance overview, the payout ledger, the specialist's own Earnings page and the
// settle action all read from here, so the numbers can never disagree again.
//
// Rules:
//   * A session is EARNED once it is 'completed' (or 'no_show': the client forfeits it).
//   * Only platform specialists (organization_id IS NULL) are paid by the platform.
//     Organization specialists are paid by their organization, outside this ledger.
//   * Gross = session price, commission = platform cut, net = what the specialist keeps.
//     The split is snapshotted on the booking; older rows fall back to the default rate.
//   * Owed = net earned - net already paid out (never below 0).
//   * Debit = the opposite: paid out more than is now earned. This happens when a session that
//     was already included in a payout is refunded afterwards (it stops being earned). The
//     debit is carried over: it is netted against the specialist's next earnings, so the
//     platform never pays the same session twice and the books show what is to be recovered.

import db from '../db/connection.js'
import { PLATFORM_COMMISSION } from './payments.js'
import { getWeekStartBucket, addDays, CAIRO_OFFSET_HOURS } from '../analytics/range.js'
import { cairoToday } from '../utils/time.js'

const FALLBACK_FEE = `CAST(ROUND(b.price_egp * ${PLATFORM_COMMISSION}) AS INTEGER)`
const FEE = `COALESCE(b.platform_fee_egp, ${FALLBACK_FEE})`
const NET = `COALESCE(b.specialist_net_egp, b.price_egp - ${FALLBACK_FEE})`
const EARNED = `b.status IN ('completed', 'no_show')`
const WHEN = `COALESCE(b.completed_at, s.starts_at)`

/** Earned totals for one specialist (zeros for org specialists). */
export function getSpecialistEarnings(specialistId) {
  const spec = db.prepare('SELECT organization_id FROM specialists WHERE user_id = ?').get(specialistId)
  const paidByPlatform = Boolean(spec) && spec.organization_id === null

  const earned = paidByPlatform
    ? db
        .prepare(
          `SELECT COUNT(*) AS sessions,
                  COALESCE(SUM(b.price_egp), 0) AS gross,
                  COALESCE(SUM(${FEE}), 0) AS commission,
                  COALESCE(SUM(${NET}), 0) AS net,
                  MIN(substr(${WHEN}, 1, 10)) AS first_day
           FROM bookings b
           JOIN availability_slots s ON s.id = b.slot_id
           WHERE b.specialist_id = ? AND ${EARNED}`
        )
        .get(specialistId)
    : { sessions: 0, gross: 0, commission: 0, net: 0, first_day: null }

  const paid = db
    .prepare(
      `SELECT COALESCE(SUM(net_payout_egp), 0) AS total, MAX(period_end) AS last_end, MAX(paid_at) AS last_paid_at
       FROM payouts WHERE specialist_id = ? AND status = 'paid'`
    )
    .get(specialistId)

  const upcoming = paidByPlatform
    ? db
        .prepare(
          `SELECT COUNT(*) AS sessions, COALESCE(SUM(b.price_egp - ${FALLBACK_FEE}), 0) AS net
           FROM bookings b
           WHERE b.specialist_id = ? AND b.status = 'confirmed'`
        )
        .get(specialistId)
    : { sessions: 0, net: 0 }

  return {
    paidByPlatform,
    sessions: earned.sessions,
    gross: earned.gross,
    commission: earned.commission,
    net: earned.net,
    paid: paid.total,
    owed: Math.max(0, earned.net - paid.total),
    debit: Math.max(0, paid.total - earned.net),
    firstDay: earned.first_day,
    lastPaidEnd: paid.last_end,
    lastPaidAt: paid.last_paid_at,
    upcomingSessions: upcoming.sessions,
    upcomingNet: upcoming.net,
  }
}

/** Earned sessions of one specialist, newest first. */
export function listSpecialistSessions(specialistId, limit = 50) {
  return db
    .prepare(
      `SELECT b.id, b.status, b.session_type, b.price_egp AS gross,
              ${FEE} AS commission, ${NET} AS net,
              ${WHEN} AS earned_at, s.starts_at,
              u.name AS client_name
       FROM bookings b
       JOIN availability_slots s ON s.id = b.slot_id
       JOIN users u ON u.id = b.client_id
       JOIN specialists sp ON sp.user_id = b.specialist_id
       WHERE b.specialist_id = ? AND ${EARNED} AND sp.organization_id IS NULL
       ORDER BY ${WHEN} DESC
       LIMIT ?`
    )
    .all(specialistId, limit)
}

/** Net earned per Cairo week (Saturday start), zero-filled, oldest first. */
export function weeklyNetSeries(specialistId, weeks = 12) {
  const today = cairoToday()
  const lastStart = getWeekStartBucket(today)
  const firstStart = addDays(lastStart, -7 * (weeks - 1))

  const rows = db
    .prepare(
      `SELECT DATE(datetime(${WHEN}, '+${CAIRO_OFFSET_HOURS} hours')) AS day,
              COALESCE(SUM(${NET}), 0) AS net, COUNT(*) AS sessions
       FROM bookings b
       JOIN availability_slots s ON s.id = b.slot_id
       JOIN specialists sp ON sp.user_id = b.specialist_id
       WHERE b.specialist_id = ? AND ${EARNED} AND sp.organization_id IS NULL
       GROUP BY day`
    )
    .all(specialistId)

  const byWeek = new Map()
  for (const r of rows) {
    const key = getWeekStartBucket(r.day)
    const cur = byWeek.get(key) || { net: 0, sessions: 0 }
    cur.net += r.net
    cur.sessions += r.sessions
    byWeek.set(key, cur)
  }

  const series = []
  for (let i = 0; i < weeks; i++) {
    const date = addDays(firstStart, 7 * i)
    const v = byWeek.get(date) || { net: 0, sessions: 0 }
    series.push({ weekLabel: `W${i + 1}`, date, net: v.net, sessions: v.sessions })
  }
  return series
}

/** Earned (commission) per Cairo week across ALL platform specialists. */
export function weeklyCommissionSeries(weeks = 8) {
  const today = cairoToday()
  const lastStart = getWeekStartBucket(today)
  const firstStart = addDays(lastStart, -7 * (weeks - 1))

  const rows = db
    .prepare(
      `SELECT DATE(datetime(${WHEN}, '+${CAIRO_OFFSET_HOURS} hours')) AS day,
              COALESCE(SUM(${FEE}), 0) AS commission
       FROM bookings b
       JOIN availability_slots s ON s.id = b.slot_id
       JOIN specialists sp ON sp.user_id = b.specialist_id
       WHERE ${EARNED} AND sp.organization_id IS NULL
       GROUP BY day`
    )
    .all()

  const map = new Map()
  for (const r of rows) {
    const key = getWeekStartBucket(r.day)
    map.set(key, (map.get(key) || 0) + r.commission)
  }
  return { firstStart, map, weeks }
}

/** Platform-wide totals used by the finance overview. */
export function getPlatformEarnings() {
  const earned = db
    .prepare(
      `SELECT COUNT(*) AS sessions,
              COALESCE(SUM(b.price_egp), 0) AS gross,
              COALESCE(SUM(${FEE}), 0) AS commission,
              COALESCE(SUM(${NET}), 0) AS net
       FROM bookings b
       JOIN specialists sp ON sp.user_id = b.specialist_id
       WHERE ${EARNED} AND sp.organization_id IS NULL`
    )
    .get()

  const paid = db
    .prepare(
      `SELECT COALESCE(SUM(p.net_payout_egp), 0) AS total
       FROM payouts p JOIN specialists sp ON sp.user_id = p.specialist_id
       WHERE p.status = 'paid' AND sp.organization_id IS NULL`
    )
    .get().total

  // Owed per specialist is clamped at 0, so sum the clamped values, not net - paid overall.
  const owed = db
    .prepare(
      `SELECT COALESCE(SUM(MAX(0, e.net - COALESCE(p.paid, 0))), 0) AS total
       FROM (
         SELECT b.specialist_id, SUM(${NET}) AS net
         FROM bookings b
         JOIN specialists sp ON sp.user_id = b.specialist_id
         WHERE ${EARNED} AND sp.organization_id IS NULL
         GROUP BY b.specialist_id
       ) e
       LEFT JOIN (
         SELECT specialist_id, SUM(net_payout_egp) AS paid FROM payouts WHERE status = 'paid' GROUP BY specialist_id
       ) p ON p.specialist_id = e.specialist_id`
    )
    .get().total

  // The mirror image: payouts that are no longer covered by earned sessions (see "Debit" above).
  const debit = db
    .prepare(
      `SELECT COALESCE(SUM(MAX(0, COALESCE(p.paid, 0) - e.net)), 0) AS total
       FROM (
         SELECT sp.user_id AS specialist_id, COALESCE(SUM(${NET}), 0) AS net
         FROM specialists sp
         LEFT JOIN bookings b ON b.specialist_id = sp.user_id AND ${EARNED}
         WHERE sp.organization_id IS NULL
         GROUP BY sp.user_id
       ) e
       JOIN (
         SELECT specialist_id, SUM(net_payout_egp) AS paid FROM payouts WHERE status = 'paid' GROUP BY specialist_id
       ) p ON p.specialist_id = e.specialist_id`
    )
    .get().total

  return { ...earned, paid, owed, debit }
}
