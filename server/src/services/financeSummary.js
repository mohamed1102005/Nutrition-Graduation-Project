// financeSummary.js — the platform's headline money numbers.
//
// One function feeds the finance overview AND the admin dashboard, so an admin and a
// finance officer never see two different "revenue" figures.
//
//   Cash in       = paid memberships + session/package payments (net of refunds) + PAID org invoices (an issued, unpaid invoice is a receivable, not cash)
//   Platform keeps = memberships + org invoices + commission on delivered sessions
//   Specialists   = owed the rest of every delivered session (see earnings.js)

import db from '../db/connection.js'
import { LIVE_SUBSCRIPTION } from './subscriptions.js'
import { PLATFORM_COMMISSION } from './payments.js'
import { getPlatformEarnings } from './earnings.js'

export function getFinanceMetrics() {
  const subStats = db
    .prepare(
      `SELECT COUNT(*) AS activeCount, COALESCE(SUM(price_egp), 0) AS mrr
       FROM subscriptions
       WHERE (source = 'self' OR source IS NULL) AND ${LIVE_SUBSCRIPTION}`
    )
    .get()

  const subscriptionRevenue = db
    .prepare(`SELECT COALESCE(SUM(price_egp), 0) AS total FROM subscriptions WHERE (source = 'self' OR source IS NULL)`)
    .get().total

  const sessionCash = db
    .prepare(`SELECT COALESCE(SUM(amount_egp), 0) AS total FROM payments WHERE status = 'paid'`)
    .get().total

  const orgInvoices = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_egp ELSE 0 END), 0) AS total,
              COALESCE(SUM(CASE WHEN status = 'issued' THEN amount_egp ELSE 0 END), 0) AS unpaid
       FROM org_invoices`
    )
    .get()

  const earnings = getPlatformEarnings()

  const grossRevenue = subscriptionRevenue + sessionCash + orgInvoices.total
  const netPlatformProfit = subscriptionRevenue + orgInvoices.total + earnings.commission
  const sessionCashHeld = Math.max(0, sessionCash - earnings.gross)

  const payingClientsCount = db
    .prepare(
      `SELECT COUNT(*) AS count FROM (
         SELECT client_id FROM subscriptions WHERE (source = 'self' OR source IS NULL)
         UNION
         SELECT client_id FROM payments WHERE status = 'paid'
       )`
    )
    .get().count
  const arpu = payingClientsCount > 0 ? Math.round((subscriptionRevenue + sessionCash) / payingClientsCount) : 0

  return {
    grossRevenue,
    mrr: subStats.mrr,
    subscriptionRevenue,
    sessionRevenue: sessionCash,
    organizationRevenue: orgInvoices.total,
    organizationUnpaid: orgInvoices.unpaid,
    sessionCashHeld,
    commissionEarned: earnings.commission,
    specialistDisbursed: earnings.paid,
    specialistPending: earnings.owed,
    specialistDebit: earnings.debit,
    netPlatformProfit,
    activeSubscribers: subStats.activeCount,
    completedSessions: earnings.sessions,
    arpu,
    commissionRate: PLATFORM_COMMISSION,
  }
}
