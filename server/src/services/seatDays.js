// seatDays.js — the seat-day arithmetic behind org invoices. Takes the database as an
// argument and imports nothing that opens one, so the seed scripts can use it as well.
//
// A seat-day is one member holding a seat on one calendar day (Cairo time, UTC+2 as in the
// analytics). The day they join and the day they leave both count.

import { daysBetween } from '../utils/time.js'

const CAIRO_DAY = (col) => `date(${col}, '+2 hours')`

/** Seat-days an organization used between two Cairo dates ('YYYY-MM-DD', inclusive). */
export function seatDaysBetween(db, orgId, from, to) {
  if (to < from) return 0
  const rows = db
    .prepare(
      `SELECT ${CAIRO_DAY('joined_at')} AS joined, ${CAIRO_DAY('left_at')} AS leftDay
       FROM org_memberships
       WHERE organization_id = ? AND ${CAIRO_DAY('joined_at')} <= ? AND (left_at IS NULL OR ${CAIRO_DAY('left_at')} >= ?)`
    )
    .all(orgId, to, from)
  let total = 0
  for (const r of rows) {
    const start = r.joined > from ? r.joined : from
    const end = r.leftDay && r.leftDay < to ? r.leftDay : to
    if (end >= start) total += daysBetween(start, end) + 1
  }
  return total
}

/** The full calculation for one month: seat-days, the days in it and the money. */
export function computeSeatBilling(db, orgId, period, seatPriceEgp) {
  const daysInPeriod = daysBetween(period.start, period.end) + 1
  const seatDays = seatDaysBetween(db, orgId, period.start, period.end)
  const amountEgp = Math.round((seatDays * seatPriceEgp) / daysInPeriod)
  // "Seats billed" is the average number of seats held over the month.
  const seatsBilled = seatDays === 0 ? 0 : Math.max(1, Math.round(seatDays / daysInPeriod))
  return { seatDays, daysInPeriod, seatsBilled, amountEgp }
}
