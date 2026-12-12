// orgBilling.js — what an organization owes the platform.
//
// Organizations pay per seat-day. A seat-day is one member holding a seat on one calendar
// day (Cairo time; the day they join and the day they leave both count):
//   amount = round(seat-days in the month x seat_price_egp / days in the month)
// so a member who is in the organization for the whole month costs exactly one seat price,
// and a member who joins on the 16th of a 30-day month costs about half of it.
// Members' sessions are covered by this fee; org specialists are paid by the organization
// itself, so they never appear in platform revenue or payouts.
//
// Who held a seat when comes from the `org_memberships` table, which database triggers keep
// current whenever users.organization_id changes (join, removal, seed), so no route has to
// remember to write it.

import db from '../db/connection.js'
import { cairoToday, daysBetween, monthPeriod } from '../utils/time.js'
import { seatDaysBetween as rawSeatDaysBetween, computeSeatBilling as rawComputeSeatBilling } from './seatDays.js'

// ── Schema guard ────────────────────────────────────────────────────────────
// There are no migrations, so a database created before these existed gets them here, at
// startup. Everything is idempotent. The same DDL lives in db/schema.sql for fresh databases.

function hasColumn(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)
}

function addColumn(table, column, ddl) {
  if (!hasColumn(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`)
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ', 'now')"

export function ensureOrgBillingSchema() {
  // Organizations a platform admin has not vetted yet are 'pending'. Kept apart from `status`
  // (active/suspended) because SQLite cannot widen a CHECK constraint on an existing table.
  addColumn('organizations', 'approval_status', "TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected'))")
  addColumn('organizations', 'reviewed_at', 'TEXT')
  addColumn('organizations', 'review_note', 'TEXT')

  // How an invoice was worked out, so the org can see it.
  addColumn('org_invoices', 'seat_days', 'INTEGER')
  addColumn('org_invoices', 'days_in_period', 'INTEGER')

  // Set when an org admin (not the platform) deactivated a specialist.
  addColumn('specialists', 'org_deactivated', 'INTEGER NOT NULL DEFAULT 0')

  db.exec(`
    CREATE TABLE IF NOT EXISTS org_memberships (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      joined_at       TEXT NOT NULL,
      left_at         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_org_memberships_org ON org_memberships (organization_id, joined_at);
    CREATE INDEX IF NOT EXISTS idx_org_memberships_user ON org_memberships (user_id, left_at);

    CREATE TRIGGER IF NOT EXISTS trg_org_membership_insert AFTER INSERT ON users
    WHEN NEW.organization_id IS NOT NULL AND NEW.role = 'client'
    BEGIN
      INSERT INTO org_memberships (user_id, organization_id, joined_at)
      VALUES (NEW.id, NEW.organization_id, NEW.created_at);
    END;

    CREATE TRIGGER IF NOT EXISTS trg_org_membership_change AFTER UPDATE OF organization_id ON users
    WHEN NEW.role = 'client' AND IFNULL(OLD.organization_id, 0) != IFNULL(NEW.organization_id, 0)
    BEGIN
      UPDATE org_memberships SET left_at = ${NOW} WHERE user_id = NEW.id AND left_at IS NULL;
      INSERT INTO org_memberships (user_id, organization_id, joined_at)
      SELECT NEW.id, NEW.organization_id, ${NOW} WHERE NEW.organization_id IS NOT NULL;
    END;

    -- Any change to a specialist's account status by someone other than the org route (the
    -- platform suspending or reinstating them) wipes the "the org did this" flag. The org
    -- route sets the flag again right after its own status write.
    CREATE TRIGGER IF NOT EXISTS trg_specialist_status_clears_org_flag AFTER UPDATE OF status ON users
    WHEN NEW.role = 'specialist'
    BEGIN
      UPDATE specialists SET org_deactivated = 0 WHERE user_id = NEW.id;
    END;
  `)

  // A database from before memberships existed: everyone in an org joined when their account
  // was created (the best date there is).
  db.exec(`
    INSERT INTO org_memberships (user_id, organization_id, joined_at)
    SELECT u.id, u.organization_id, u.created_at FROM users u
    WHERE u.role = 'client' AND u.organization_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM org_memberships m WHERE m.user_id = u.id AND m.left_at IS NULL)
  `)
}

ensureOrgBillingSchema()

// ── Seat-days ───────────────────────────────────────────────────────────────
// The arithmetic lives in seatDays.js (no database import) so the seed can use it too.

export const seatDaysBetween = (orgId, from, to) => rawSeatDaysBetween(db, orgId, from, to)
export const computeSeatBilling = (orgId, period, seatPriceEgp) => rawComputeSeatBilling(db, orgId, period, seatPriceEgp)

/** How this month is going so far, for the org Billing page. */
export function currentMonthEstimate(orgId, seatPriceEgp, seatsNow) {
  const today = cairoToday()
  const period = monthPeriod(today)
  const daysInPeriod = daysBetween(period.start, period.end) + 1
  const daysElapsed = daysBetween(period.start, today) + 1
  const accruedSeatDays = seatDaysBetween(orgId, period.start, today)
  // The rest of the month is projected as if today's members all stay.
  const projectedSeatDays = accruedSeatDays + seatsNow * (daysInPeriod - daysElapsed)
  return {
    periodStart: period.start,
    periodEnd: period.end,
    daysInPeriod,
    daysElapsed,
    accruedSeatDays,
    projectedSeatDays,
    accruedEgp: Math.round((accruedSeatDays * seatPriceEgp) / daysInPeriod),
    projectedEgp: Math.round((projectedSeatDays * seatPriceEgp) / daysInPeriod),
  }
}

/**
 * Issue the invoice for one month. Safe to call twice: the second call returns the
 * existing invoice. Returns null when the org had no seat-days (nothing to bill).
 */
export function generateOrgInvoice(orgId, period, { status = 'issued' } = {}) {
  const org = db.prepare('SELECT id, seat_price_egp FROM organizations WHERE id = ?').get(orgId)
  if (!org) return null

  const existing = db
    .prepare('SELECT * FROM org_invoices WHERE organization_id = ? AND period_start = ?')
    .get(orgId, period.start)
  if (existing) return existing

  const calc = computeSeatBilling(orgId, period, org.seat_price_egp)
  if (calc.seatDays === 0) return null

  const reference = `INV-${orgId}-${period.start.slice(0, 7).replace('-', '')}`
  const info = db
    .prepare(
      `INSERT INTO org_invoices
         (organization_id, period_start, period_end, seats_billed, seat_price_egp, amount_egp, status, reference, paid_at,
          seat_days, days_in_period)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      orgId,
      period.start,
      period.end,
      calc.seatsBilled,
      org.seat_price_egp,
      calc.amountEgp,
      status,
      reference,
      status === 'paid' ? new Date().toISOString() : null,
      calc.seatDays,
      calc.daysInPeriod
    )
  return db.prepare('SELECT * FROM org_invoices WHERE id = ?').get(info.lastInsertRowid)
}

export function listOrgInvoices(orgId) {
  return db
    .prepare(
      `SELECT id, period_start, period_end, seats_billed, seat_price_egp, amount_egp, status, reference, issued_at, paid_at,
              seat_days, days_in_period
       FROM org_invoices WHERE organization_id = ? ORDER BY period_start DESC`
    )
    .all(orgId)
}
