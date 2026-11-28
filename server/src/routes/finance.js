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
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { notify } from '../services/notify.js'
import { PLATFORM_COMMISSION } from '../services/payments.js'
import { getSpecialistEarnings } from '../services/earnings.js'
import { getFinanceMetrics } from '../services/financeSummary.js'
import { generateOrgInvoice } from '../services/orgBilling.js'
import { previousMonthPeriod, monthPeriod } from '../utils/time.js'
import { getWeekStartBucket, addDays, CAIRO_OFFSET_HOURS } from '../analytics/range.js'
import { cairoToday } from '../utils/time.js'

const router = Router()

// All finance routes require 'finance' or 'admin' role
router.use(requireAuth, requireRole('finance', 'admin'))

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
    `SELECT ${cairoDay('issued_at')} AS day, SUM(amount_egp) AS total FROM org_invoices GROUP BY day`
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
 * Full searchable and filterable transaction ledger.
 * Query params: ?method=all|card|instapay|vodafone_cash|fawry&type=all|subscription|session|invoice&q=
 */
router.get('/transactions', (req, res) => {
  const { method, type, q } = req.query

  let transactions = [
    ...db.prepare(`${SUB_TX} ORDER BY s.created_at DESC`).all(),
    ...db.prepare(`${PAYMENT_TX} ORDER BY p.created_at DESC`).all(),
    ...db.prepare(`${INVOICE_TX} ORDER BY i.issued_at DESC`).all(),
  ].sort(byNewest)

  if (method && method !== 'all') {
    transactions = transactions.filter((t) => t.method.toLowerCase() === method.toLowerCase())
  }

  if (type && type !== 'all') {
    transactions = transactions.filter((t) => t.type.toLowerCase() === type.toLowerCase())
  }

  if (q && q.trim()) {
    const term = q.trim().toLowerCase()
    transactions = transactions.filter(
      (t) =>
        t.customer_name?.toLowerCase().includes(term) ||
        t.customer_email?.toLowerCase().includes(term) ||
        t.reference?.toLowerCase().includes(term) ||
        t.description?.toLowerCase().includes(term)
    )
  }

  res.json({
    data: {
      totalCount: transactions.length,
      transactions,
    },
  })
})

/**
 * GET /api/finance/payouts
 * Specialist payout ledger, earnings calculations, and disbursement history.
 */
router.get('/payouts', (_req, res) => {
  const specialists = db
    .prepare(
      `SELECT s.user_id, s.type, s.rate_egp, s.photo_url, u.name, u.email
       FROM specialists s
       JOIN users u ON u.id = s.user_id
       WHERE s.approval_status = 'approved' AND s.organization_id IS NULL
       ORDER BY u.name ASC`
    )
    .all()

  const specialistSummaries = specialists.map((sp) => {
    const e = getSpecialistEarnings(sp.user_id)
    return {
      id: sp.user_id,
      name: sp.name,
      email: sp.email,
      type: sp.type,
      rateEgp: sp.rate_egp,
      photoUrl: sp.photo_url,
      completedSessions: e.sessions,
      grossEarned: e.gross,
      platformFee: e.commission,
      netOwed: e.net,
      paidAmount: e.paid,
      pendingAmount: e.owed,
    }
  })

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
      specialists: specialistSummaries,
      history,
    },
  })
})

const settlePayoutSchema = z.object({
  specialistId: z.coerce.number().int().positive('Specialist ID is required.'),
  // Amounts are NOT accepted from the client: the server works them out from delivered
  // sessions, so a payout can never be invented or paid twice.
  reference: z.string().optional(),
})

/**
 * POST /api/finance/payouts/settle
 * Settle a payout to a specialist and mark as 'paid'.
 */
router.post('/payouts/settle', validate(settlePayoutSchema), (req, res) => {
  const { specialistId } = req.body

  // Org specialists are paid by their organization, never by the platform.
  const spec = db
    .prepare('SELECT user_id FROM specialists WHERE user_id = ? AND organization_id IS NULL AND approval_status = ?')
    .get(specialistId, 'approved')
  if (!spec) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Payable specialist not found.' },
    })
  }

  const now = new Date().toISOString()
  const todayStr = now.slice(0, 10)
  const ref = req.body.reference || `PAY-${Math.random().toString(36).substring(2, 8).toUpperCase()}`

  // Compute and insert in one transaction so two clicks cannot pay the same balance twice.
  const settle = db.transaction(() => {
    const owed = getSpecialistEarnings(specialistId)
    if (owed.owed <= 0) return null

    // Express the unpaid balance as gross / cut / net so the ledger stays consistent.
    const grossShare = Math.round(owed.owed / (1 - PLATFORM_COMMISSION))
    return db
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
  })

  const info = settle()
  if (!info) {
    return res.status(409).json({
      error: { code: 'NOTHING_TO_SETTLE', message: 'This specialist has no unpaid balance.' },
    })
  }

  const payout = db
    .prepare(
      `SELECT p.*, u.name AS specialist_name
       FROM payouts p
       JOIN users u ON u.id = p.specialist_id
       WHERE p.id = ?`
    )
    .get(info.lastInsertRowid)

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

  const tierCounts = {
    Starter: { count: 0, price: 399, revenue: 0 },
    Plus: { count: 0, price: 899, revenue: 0 },
    'Full Team': { count: 0, price: 1499, revenue: 0 },
  }

  let totalActive = 0
  let totalMrr = 0

  for (const s of subs) {
    if (s.status === 'active' && tierCounts[s.plan_name]) {
      tierCounts[s.plan_name].count += 1
      tierCounts[s.plan_name].revenue += s.price_egp
      totalActive += 1
      totalMrr += s.price_egp
    }
  }

  res.json({
    data: {
      mrr: totalMrr,
      totalActive,
      tiers: tierCounts,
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
              i.seats_billed, i.seat_price_egp, i.amount_egp, i.status, i.reference, i.issued_at, i.paid_at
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
  res.status(201).json({ data: { invoice } })
})

/**
 * PATCH /api/finance/org-invoices/:id/pay
 * Mark an issued invoice as paid.
 */
router.patch('/org-invoices/:id/pay', (req, res) => {
  const id = Number(req.params.id)
  const invoice = db.prepare('SELECT id, status FROM org_invoices WHERE id = ?').get(id)
  if (!invoice) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Invoice not found.' } })
  }
  if (invoice.status === 'paid') {
    return res.status(409).json({ error: { code: 'ALREADY_PAID', message: 'This invoice is already paid.' } })
  }
  db.prepare("UPDATE org_invoices SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(id)
  res.json({ data: { invoice: db.prepare('SELECT * FROM org_invoices WHERE id = ?').get(id) } })
})

export default router
