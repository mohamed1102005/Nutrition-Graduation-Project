// finance.js — Finance management routes.
//
// Guarded with requireAuth and requireRole('finance', 'admin').
// Provides platform revenue metrics, transaction ledger, specialist payouts,
// and subscription analytics.
//
// Money model (pay per booking):
//   * Cash in   = paid memberships + session/package payments (net of refunds) + org invoices.
//   * Platform  = memberships + org invoices + the commission on sessions that were delivered.
//   * Specialists are owed the rest of every delivered session (see services/earnings.js).
// Everything about specialists' earnings comes from services/earnings.js, so this file,
// the specialist's own Earnings page and the settle action always agree.

import { Router } from 'express'
import { z } from 'zod'
import { randomInt } from 'node:crypto'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { notify } from '../services/notify.js'
import { PLATFORM_COMMISSION } from '../services/payments.js'
import { getSpecialistEarnings } from '../services/earnings.js'
import { getFinanceMetrics } from '../services/financeSummary.js'
import { generateOrgInvoice } from '../services/orgBilling.js'
import { MEMBERSHIP_PLANS } from '../services/pricing.js'
import { audit, auditUnrecorded } from '../services/adminAudit.js'
import { previousMonthPeriod, monthPeriod } from '../utils/time.js'
import { getWeekStartBucket, addDays, CAIRO_OFFSET_HOURS } from '../analytics/range.js'
import { cairoToday } from '../utils/time.js'

const router = Router()

// All finance routes require 'finance' or 'admin' role
router.use(requireAuth, requireRole('finance', 'admin'), auditUnrecorded)

// Cairo calendar day of a stored UTC timestamp column.
const cairoDay = (col) => `DATE(datetime(${col}, '+${CAIRO_OFFSET_HOURS} hours'))`

// Shared transaction queries (subscriptions, session/package payments, org invoices) ------

const SUB_TX = `
  SELECT s.id, 'subscription' AS type, s.plan_name, s.plan_name || ' Plan Subscription' AS description,
         s.price_egp AS amount_egp, s.method,
         CASE WHEN s.status = 'active' AND s.expires_at IS NOT NULL AND s.expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
              THEN 'expired' ELSE s.status END AS status,
         s.reference, s.created_at,
         u.id AS customer_id, u.name AS customer_name, u.email AS customer_email
  FROM subscriptions s
  JOIN users u ON u.id = s.client_id
  WHERE (s.source = 'self' OR s.source IS NULL)`

const PAYMENT_TX = `
  SELECT p.id, 'session' AS type,
         CASE p.kind WHEN 'package' THEN 'Session package with ' ELSE '1-on-1 Consultation with ' END || sp_u.name AS description,
         p.amount_egp, p.method, p.status, p.reference, p.created_at,
         u.id AS customer_id, u.name AS customer_name, u.email AS customer_email
  FROM payments p
  JOIN users u ON u.id = p.client_id
  JOIN users sp_u ON sp_u.id = p.specialist_id`

const INVOICE_TX = `
  SELECT i.id, 'invoice' AS type,
         'Seat invoice ' || i.period_start || ' to ' || i.period_end || ' (' || i.seats_billed || ' seats)' AS description,
         i.amount_egp, 'invoice' AS method, i.status, i.reference, i.issued_at AS created_at,
         o.id AS customer_id, o.name AS customer_name, NULL AS customer_email
  FROM org_invoices i
  JOIN organizations o ON o.id = i.organization_id`

const byNewest = (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()

/**
 * GET /api/finance/overview
 * High-level financial KPIs, weekly trend line, revenue streams, and recent transactions.
 */
router.get('/overview', (_req, res) => {
  // 1-4. Headline numbers (memberships, session cash, org invoices, commission, payouts):
  // the same function the admin dashboard uses.
  const metrics = getFinanceMetrics()
  const { grossRevenue, subscriptionRevenue, sessionRevenue: sessionCash, organizationRevenue: orgRevenue } = metrics

  // 5. Revenue streams (share of cash in)
  const pct = (amount) => (grossRevenue > 0 ? Math.round((amount / grossRevenue) * 100) : 0)
  const subPercentage = pct(subscriptionRevenue)
  const orgPercentage = pct(orgRevenue)
  const sessionPercentage = grossRevenue > 0 ? Math.max(0, 100 - subPercentage - orgPercentage) : 0

  // 6. Payment methods (memberships + session payments)
  const methodRows = db
    .prepare(
      `SELECT method, COUNT(*) AS count, SUM(amount) AS total FROM (
         SELECT method, price_egp AS amount FROM subscriptions WHERE (source = 'self' OR source IS NULL)
         UNION ALL
         SELECT method, amount_egp AS amount FROM payments WHERE status = 'paid'
       ) GROUP BY method`
    )
    .all()

  const paymentMethods = {
    card: { count: 0, total: 0 },
    instapay: { count: 0, total: 0 },
    vodafone_cash: { count: 0, total: 0 },
    fawry: { count: 0, total: 0 },
  }
  for (const row of methodRows) {
    if (paymentMethods[row.method]) paymentMethods[row.method] = { count: row.count, total: row.total }
  }

  // 7. Weekly trend: real cash in for the last 8 Cairo weeks (Saturday start), zero-filled.
  const WEEKS = 8
  const lastStart = getWeekStartBucket(cairoToday())
  const firstStart = addDays(lastStart, -7 * (WEEKS - 1))
  const weekly = new Map()
  const addToWeek = (day, key, amount) => {
    const start = getWeekStartBucket(day)
    const cur = weekly.get(start) || { subscriptions: 0, sessions: 0, organizations: 0 }
    cur[key] += amount
    weekly.set(start, cur)
  }
  db.prepare(
    `SELECT ${cairoDay('created_at')} AS day, SUM(price_egp) AS total FROM subscriptions
     WHERE (source = 'self' OR source IS NULL) GROUP BY day`
  ).all().forEach((r) => addToWeek(r.day, 'subscriptions', r.total))
  db.prepare(
    `SELECT ${cairoDay('created_at')} AS day, SUM(amount_egp) AS total FROM payments
     WHERE status = 'paid' GROUP BY day`
  ).all().forEach((r) => addToWeek(r.day, 'sessions', r.total))
  db.prepare(
    `SELECT ${cairoDay('paid_at')} AS day, SUM(amount_egp) AS total FROM org_invoices
     WHERE status = 'paid' AND paid_at IS NOT NULL GROUP BY day`
  ).all().forEach((r) => addToWeek(r.day, 'organizations', r.total))

  const weeklyTrend = []
  for (let i = 0; i < WEEKS; i++) {
    const date = addDays(firstStart, 7 * i)
    const v = weekly.get(date) || { subscriptions: 0, sessions: 0, organizations: 0 }
    weeklyTrend.push({
      weekLabel: `W${i + 1}`,
      date,
      revenue: v.subscriptions + v.sessions + v.organizations,
      subscriptions: v.subscriptions,
      sessions: v.sessions,
      organizations: v.organizations,
    })
  }

  // 8. Recent transactions across memberships, session payments and org invoices
  const recentTransactions = [
    ...db.prepare(`${SUB_TX} ORDER BY s.created_at DESC LIMIT 8`).all(),
    ...db.prepare(`${PAYMENT_TX} ORDER BY p.created_at DESC LIMIT 8`).all(),
    ...db.prepare(`${INVOICE_TX} ORDER BY i.issued_at DESC LIMIT 8`).all(),
  ]
    .sort(byNewest)
    .slice(0, 8)

  res.json({
    data: {
      metrics,
      weeklyTrend,
      revenueStreams: {
        subscriptions: { amount: subscriptionRevenue, percentage: subPercentage },
        sessions: { amount: sessionCash, percentage: sessionPercentage },
        organizations: { amount: orgRevenue, percentage: orgPercentage },
      },
      paymentMethods,
      recentTransactions,
    },
  })
})

/**
 * GET /api/finance/transactions
 * Searchable, filterable, paged transaction ledger. Filtering, ordering and paging all happen
 * in SQL, so the ledger can grow without every request loading every row.
 * Query params: ?method=all|card|instapay|vodafone_cash|fawry&type=all|subscription|session|invoice
 *               &q=&page=1&pageSize=50 (max 1000, used by the CSV export)
 */
router.get('/transactions', (req, res) => {
  const { method, type, q } = req.query
  const pageSize = Math.min(1000, Math.max(1, Number(req.query.pageSize) || 50))
  const page = Math.max(1, Number(req.query.page) || 1)

  const COLS = 'id, type, description, amount_egp, method, status, reference, created_at, customer_id, customer_name, customer_email'
  const ledger = `
    SELECT ${COLS} FROM (${SUB_TX})
    UNION ALL SELECT ${COLS} FROM (${PAYMENT_TX})
    UNION ALL SELECT ${COLS} FROM (${INVOICE_TX})`

  const where = []
  const params = []
  if (method && method !== 'all') {
    where.push('LOWER(method) = ?')
    params.push(String(method).toLowerCase())
  }
  if (type && type !== 'all') {
    where.push('LOWER(type) = ?')
    params.push(String(type).toLowerCase())
  }
  if (q && String(q).trim()) {
    const term = `%${String(q).trim().replace(/[\\%_]/g, '\\$&')}%`
    where.push(`(customer_name LIKE ? ESCAPE '\\' OR customer_email LIKE ? ESCAPE '\\' OR reference LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')`)
    params.push(term, term, term, term)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''

  const totalCount = db.prepare(`SELECT COUNT(*) AS c FROM (${ledger}) ${clause}`).get(...params).c
  const transactions = db
    .prepare(`SELECT * FROM (${ledger}) ${clause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, (page - 1) * pageSize)

  res.json({
    data: {
      totalCount,
      page,
      pageSize,
      pageCount: Math.max(1, Math.ceil(totalCount / pageSize)),
      transactions,
    },
  })
})

/**
 * GET /api/finance/payouts
 * Specialist payout ledger, earnings calculations, and disbursement history.
 */
router.get('/payouts', (_req, res) => {
  // Every platform specialist, not only the approved ones: someone rejected or suspended after
  // earning still has money owed (or a debit to recover) that finance has to see.
  const specialists = db
    .prepare(
      `SELECT s.user_id, s.type, s.rate_egp, s.photo_url, s.approval_status, u.name, u.email, u.status AS account_status
       FROM specialists s
       JOIN users u ON u.id = s.user_id
       WHERE s.organization_id IS NULL
       ORDER BY u.name ASC`
    )
    .all()

  const specialistSummaries = specialists
    .map((sp) => {
      const e = getSpecialistEarnings(sp.user_id)
      return {
        id: sp.user_id,
        name: sp.name,
        email: sp.email,
        type: sp.type,
        rateEgp: sp.rate_egp,
        photoUrl: sp.photo_url,
        approvalStatus: sp.approval_status,
        accountStatus: sp.account_status,
        completedSessions: e.sessions,
        grossEarned: e.gross,
        platformFee: e.commission,
        netOwed: e.net,
        paidAmount: e.paid,
        pendingAmount: e.owed,
        // Paid out for sessions that were refunded afterwards; netted against the next earnings.
        debitAmount: e.debit,
      }
    })
    .filter((sp) => sp.approvalStatus === 'approved' || sp.completedSessions > 0 || sp.paidAmount > 0)

  const history = db
    .prepare(
      `SELECT p.id, p.specialist_id, u.name AS specialist_name, s.type AS specialist_type,
              p.amount_egp, p.platform_cut_egp, p.net_payout_egp, p.period_start, p.period_end,
              p.status, p.reference, p.paid_at, p.created_at
       FROM payouts p
       JOIN users u ON u.id = p.specialist_id
       JOIN specialists s ON s.user_id = p.specialist_id
       ORDER BY p.created_at DESC`
    )
    .all()

  res.json({
    data: {
      commissionRate: PLATFORM_COMMISSION,
      specialists: specialistSummaries,
      history,
    },
  })
})

// An empty box in the form means "no reference": generate one.
const blankToUndefined = (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v)
const referenceField = z.preprocess(
  blankToUndefined,
  z
    .string()
    .trim()
    .min(3, 'Reference must be at least 3 characters.')
    .max(60, 'Reference must be at most 60 characters.')
    .regex(/^[A-Za-z0-9][A-Za-z0-9._\/ -]*$/, 'Use letters, numbers and . _ / - only.')
    .optional()
)

const settlePayoutSchema = z.object({
  specialistId: z.coerce.number().int().positive('Specialist ID is required.'),
  // The amount is worked out on the server, never taken from the client. The client only says
  // what it SHOWED the finance officer; if the balance moved since (a session finished, a
  // refund landed) the payout is refused with 409 so nobody confirms 800 and pays 1,000.
  expectedAmount: z.coerce.number().int().min(0, 'expectedAmount is required.'),
  reference: referenceField,
})

function newPayoutReference() {
  for (let i = 0; i < 20; i++) {
    const ref = `PAY-${randomInt(0, 36 ** 6).toString(36).toUpperCase().padStart(6, '0')}`
    if (!db.prepare('SELECT 1 FROM payouts WHERE reference = ?').get(ref)) return ref
  }
  throw new Error('Could not generate a unique payout reference')
}

/**
 * POST /api/finance/payouts/settle
 * Settle a payout to a specialist and mark as 'paid'.
 * Body: { specialistId, expectedAmount, reference? }
 */
router.post('/payouts/settle', validate(settlePayoutSchema), (req, res) => {
  const { specialistId, expectedAmount, reference } = req.body

  // Org specialists are paid by their organization, never by the platform. A specialist who was
  // rejected or suspended after earning is still owed what they earned.
  const spec = db
    .prepare('SELECT user_id FROM specialists WHERE user_id = ? AND organization_id IS NULL')
    .get(specialistId)
  if (!spec) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Payable specialist not found.' },
    })
  }

  const now = new Date().toISOString()
  const todayStr = now.slice(0, 10)

  // Compute, compare and insert in one transaction so two clicks cannot pay the same balance twice.
  const outcome = db.transaction(() => {
    const owed = getSpecialistEarnings(specialistId)
    if (owed.owed <= 0) return { code: 'NOTHING_TO_SETTLE', debit: owed.debit }
    if (owed.owed !== expectedAmount) return { code: 'AMOUNT_CHANGED', current: owed.owed }

    if (reference && db.prepare('SELECT 1 FROM payouts WHERE reference = ? COLLATE NOCASE').get(reference)) {
      return { code: 'REFERENCE_IN_USE' }
    }
    const ref = reference || newPayoutReference()

    // Express the unpaid balance as gross / cut / net so the ledger stays consistent.
    const grossShare = Math.round(owed.owed / (1 - PLATFORM_COMMISSION))
    const info = db
      .prepare(
        `INSERT INTO payouts (
           specialist_id, amount_egp, platform_cut_egp, net_payout_egp,
           period_start, period_end, status, reference, paid_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?)`
      )
      .run(
        specialistId,
        grossShare,
        grossShare - owed.owed,
        owed.owed,
        owed.lastPaidEnd || owed.firstDay || todayStr,
        todayStr,
        ref,
        now,
        now
      )
    return { id: info.lastInsertRowid }
  })()

  if (outcome.code === 'NOTHING_TO_SETTLE') {
    return res.status(409).json({
      error: {
        code: 'NOTHING_TO_SETTLE',
        message: outcome.debit > 0
          ? `Nothing to pay. This specialist owes ${outcome.debit} EGP from a refunded session, which is netted against their next earnings.`
          : 'This specialist has no unpaid balance.',
      },
    })
  }
  if (outcome.code === 'AMOUNT_CHANGED') {
    return res.status(409).json({
      error: {
        code: 'AMOUNT_CHANGED',
        message: `The amount owed changed from ${expectedAmount} to ${outcome.current} EGP since you opened this payout. Review it and confirm again.`,
        currentAmount: outcome.current,
        expectedAmount,
      },
    })
  }
  if (outcome.code === 'REFERENCE_IN_USE') {
    return res.status(409).json({
      error: { code: 'REFERENCE_IN_USE', message: 'This reference was already used for another payout.' },
    })
  }

  const payout = db
    .prepare(
      `SELECT p.*, u.name AS specialist_name
       FROM payouts p
       JOIN users u ON u.id = p.specialist_id
       WHERE p.id = ?`
    )
    .get(outcome.id)

  audit(req, res, 'finance.payout_settled', { type: 'specialist', id: specialistId }, {
    payoutId: payout.id,
    amountEgp: payout.net_payout_egp,
    reference: payout.reference,
  })
  notify(specialistId, 'payout_paid', 'Payout sent', `A payout of ${payout.net_payout_egp} EGP was settled.`, '/app/earnings')

  res.status(201).json({
    data: {
      payout,
    },
  })
})

/**
 * GET /api/finance/subscriptions
 * Detailed subscription tiers and active subscribers list.
 */
router.get('/subscriptions', (_req, res) => {
  const subs = db.prepare(`${SUB_TX} ORDER BY s.created_at DESC`).all().map((s) => ({
    id: s.id,
    plan_name: s.plan_name ?? s.description.replace(/ Plan Subscription$/, ''),
    price_egp: s.amount_egp,
    method: s.method,
    status: s.status,
    reference: s.reference,
    created_at: s.created_at,
    client_id: s.customer_id,
    client_name: s.customer_name,
    client_email: s.customer_email,
  }))

  // Tiers and prices come from services/pricing.js, the single price table.
  const tierCounts = Object.fromEntries(
    MEMBERSHIP_PLANS.map((p) => [p.name, { count: 0, price: p.priceEgp, revenue: 0 }])
  )
  // A plan name the table does not know (a retired or renamed plan) is counted here, never dropped,
  // so the cards always add up to the headline MRR.
  const other = { count: 0, revenue: 0, plans: [] }

  let totalActive = 0
  let totalMrr = 0

  for (const s of subs) {
    if (s.status !== 'active') continue
    const tier = tierCounts[s.plan_name]
    if (tier) {
      tier.count += 1
      tier.revenue += s.price_egp
    } else {
      other.count += 1
      other.revenue += s.price_egp
      if (!other.plans.includes(s.plan_name)) other.plans.push(s.plan_name)
    }
    totalActive += 1
    totalMrr += s.price_egp
  }

  res.json({
    data: {
      mrr: totalMrr,
      totalActive,
      tiers: tierCounts,
      other,
      totalSubscribers: subs.length,
      subscribers: subs,
    },
  })
})

// ── Organization seat invoices ───────────────────────────────────────────────

/**
 * GET /api/finance/org-invoices
 * Every invoice the platform has issued to an organization.
 */
router.get('/org-invoices', (_req, res) => {
  const invoices = db
    .prepare(
      `SELECT i.id, i.organization_id, o.name AS organization_name, i.period_start, i.period_end,
              i.seats_billed, i.seat_days, i.days_in_period, i.seat_price_egp, i.amount_egp, i.status, i.reference,
              i.issued_at, i.paid_at, i.paid_reference
       FROM org_invoices i JOIN organizations o ON o.id = i.organization_id
       ORDER BY i.period_start DESC, o.name ASC`
    )
    .all()
  res.json({ data: { invoices } })
})

const createInvoiceSchema = z.object({
  organizationId: z.coerce.number().int().positive(),
  // Any date inside the month to bill. Defaults to last month. Only finished months can be billed.
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.').optional(),
})

/**
 * POST /api/finance/org-invoices
 * Issue the seat invoice for one finished month (seats used x the organization's seat price).
 */
router.post('/org-invoices', validate(createInvoiceSchema), (req, res) => {
  const { organizationId, periodStart } = req.body
  const org = db.prepare('SELECT id FROM organizations WHERE id = ?').get(organizationId)
  if (!org) {
    return res.status(404).json({ error: { code: 'ORGANIZATION_NOT_FOUND', message: 'Organization not found.' } })
  }

  const today = cairoToday()
  const period = periodStart ? monthPeriod(periodStart) : previousMonthPeriod(today)
  if (period.end >= today) {
    return res.status(400).json({
      error: { code: 'PERIOD_NOT_FINISHED', message: 'You can only invoice a month that has already ended.' },
    })
  }

  const existing = db
    .prepare('SELECT id FROM org_invoices WHERE organization_id = ? AND period_start = ?')
    .get(organizationId, period.start)
  if (existing) {
    return res.status(409).json({
      error: { code: 'INVOICE_EXISTS', message: 'This month has already been invoiced for this organization.' },
    })
  }

  const invoice = generateOrgInvoice(organizationId, period)
  if (!invoice) {
    return res.status(409).json({
      error: { code: 'NO_SEATS_TO_BILL', message: 'The organization had no members in that month, so there is nothing to bill.' },
    })
  }
  audit(req, res, 'finance.invoice_issued', { type: 'organization', id: organizationId }, {
    periodStart: period.start,
    amountEgp: invoice.amount_egp ?? invoice.amountEgp ?? null,
  })
  res.status(201).json({ data: { invoice } })
})

const payInvoiceSchema = z.object({ reference: referenceField })

/**
 * PATCH /api/finance/org-invoices/:id/pay
 * Mark an issued invoice as paid. Records who did it and the transfer reference (generated when
 * none is given). A reference can only be used for one invoice.
 */
router.patch('/org-invoices/:id/pay', validate(payInvoiceSchema), (req, res) => {
  const id = Number(req.params.id)
  const invoice = db.prepare('SELECT id, status FROM org_invoices WHERE id = ?').get(id)
  if (!invoice) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Invoice not found.' } })
  }
  if (invoice.status === 'paid') {
    return res.status(409).json({ error: { code: 'ALREADY_PAID', message: 'This invoice is already paid.' } })
  }
  let reference = req.body.reference
  if (reference && db.prepare('SELECT 1 FROM org_invoices WHERE paid_reference = ? COLLATE NOCASE AND id != ?').get(reference, id)) {
    return res.status(409).json({
      error: { code: 'REFERENCE_IN_USE', message: 'This reference was already used for another invoice.' },
    })
  }
  if (!reference) {
    do {
      reference = `RCPT-${randomInt(0, 36 ** 6).toString(36).toUpperCase().padStart(6, '0')}`
    } while (db.prepare('SELECT 1 FROM org_invoices WHERE paid_reference = ?').get(reference))
  }
  const marked = db
    .prepare(
      `UPDATE org_invoices
       SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), paid_by = ?, paid_reference = ?
       WHERE id = ? AND status != 'paid'`
    )
    .run(req.user.id, reference, id)
  if (marked.changes === 0) {
    return res.status(409).json({ error: { code: 'ALREADY_PAID', message: 'This invoice is already paid.' } })
  }
  audit(req, res, 'finance.invoice_paid', { type: 'invoice', id }, { reference })
  res.json({ data: { invoice: db.prepare('SELECT * FROM org_invoices WHERE id = ?').get(id) } })
})

export default router
