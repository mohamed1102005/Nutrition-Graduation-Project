// admin.js — Admin platform management routes.
//
// Guarded with requireAuth and requireRole('admin').
// Provides platform overview metrics (including money), recent activity, user management,
// organization oversight, and specialist credential verification/approval.
//
// Organizations are shown here as accounts and aggregate numbers only. Platform admins,
// like org admins, never see a member's clinical data through these routes.

import { Router } from 'express'
import { z } from 'zod'
import bcrypt from 'bcryptjs'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { notify } from '../services/notify.js'
import { getFinanceMetrics } from '../services/financeSummary.js'
import { listOrgInvoices } from '../services/orgBilling.js'
import { cancelUpcomingForSpecialist } from '../services/bookingLifecycle.js'
import { replaceUnavailableSpecialist } from '../services/careTeam.js'
import { generateDefaultSlotsForSpecialist } from '../services/slots.js'
import { mapTypeToField } from './org.js'
import { MIN_COHORT } from '../analytics/privacy.js'

const router = Router()

// All routes require the admin role
router.use(requireAuth, requireRole('admin'))

// Helper: initials
function getInitials(name = '') {
  return name
    .replace(/^(Dr\.|Coach)\s+/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('')
}

const forbidden = (res, code, message) => res.status(403).json({ error: { code, message } })
const notFound = (res, message) => res.status(404).json({ error: { code: 'NOT_FOUND', message } })

/**
 * GET /api/admin/overview
 * Platform statistics, a money snapshot, and the 10 most recent activity items.
 */
router.get('/overview', (_req, res) => {
  const count = (sql) => db.prepare(sql).get().c

  const usersCount = count(`SELECT COUNT(*) AS c FROM users`)
  const activePlansCount = count(`SELECT COUNT(*) AS c FROM plans WHERE status = 'active'`)
  // Sessions booked in the last 7 days that were not cancelled
  const bookingsWeekCount = count(
    `SELECT COUNT(*) AS c FROM bookings WHERE status != 'cancelled' AND created_at >= date('now', '-7 days')`
  )
  const specialistsApproved = count(`SELECT COUNT(*) AS c FROM specialists WHERE approval_status = 'approved'`)
  const specialistsPending = count(`SELECT COUNT(*) AS c FROM specialists WHERE approval_status = 'pending'`)
  const specialistsTotal = count(`SELECT COUNT(*) AS c FROM specialists`)
  const orgsCount = count(`SELECT COUNT(*) AS c FROM organizations`)
  const openTickets = count(`SELECT COUNT(*) AS c FROM support_tickets WHERE status IN ('open', 'in_progress')`)

  const fin = getFinanceMetrics()

  // Recent activity feed (derived via UNION across system event tables)
  const activities = db
    .prepare(
      `SELECT * FROM (
        -- User registrations
        SELECT
          'user_registered' AS type,
          u.name || ' created an account' AS description,
          u.role AS svc_or_role,
          u.created_at AS timestamp
        FROM users u

        UNION ALL

        -- Bookings
        SELECT
          'booking_created' AS type,
          u.name || ' booked a session with ' || sp_u.name AS description,
          sp.type AS svc_or_role,
          b.created_at AS timestamp
        FROM bookings b
        JOIN users u ON u.id = b.client_id
        JOIN users sp_u ON sp_u.id = b.specialist_id
        JOIN specialists sp ON sp.user_id = sp_u.id

        UNION ALL

        -- Plans updated/created
        SELECT
          'plan_updated' AS type,
          COALESCE(author.name, 'AI Planner') || ' updated ' || p.service || ' plan for ' || client.name AS description,
          p.service AS svc_or_role,
          p.updated_at AS timestamp
        FROM plans p
        JOIN users client ON client.id = p.client_id
        LEFT JOIN users author ON author.id = p.author_id

        UNION ALL

        -- Paid memberships (sponsored seats are not purchases)
        SELECT
          'subscription_created' AS type,
          u.name || ' subscribed to ' || s.plan_name || ' plan' AS description,
          'platform' AS svc_or_role,
          s.created_at AS timestamp
        FROM subscriptions s
        JOIN users u ON u.id = s.client_id
        WHERE s.source = 'self'

        UNION ALL

        -- Specialist applications
        SELECT
          'specialist_application' AS type,
          u.name || ' applied as a ' || sp.type AS description,
          sp.type AS svc_or_role,
          u.created_at AS timestamp
        FROM specialists sp
        JOIN users u ON u.id = sp.user_id
        WHERE sp.approval_status = 'pending'
      )
      ORDER BY timestamp DESC
      LIMIT 10`
    )
    .all()

  res.json({
    data: {
      counts: {
        users: usersCount,
        activePlans: activePlansCount,
        bookingsThisWeek: bookingsWeekCount,
        specialists: specialistsTotal,
        approvedSpecialists: specialistsApproved,
        pendingSpecialists: specialistsPending,
        organizations: orgsCount,
        openTickets,
      },
      finance: {
        grossRevenue: fin.grossRevenue,
        netPlatformProfit: fin.netPlatformProfit,
        mrr: fin.mrr,
        organizationRevenue: fin.organizationRevenue,
        organizationUnpaid: fin.organizationUnpaid,
        specialistPending: fin.specialistPending,
        specialistDisbursed: fin.specialistDisbursed,
      },
      recentActivity: activities,
    },
  })
})

/**
 * GET /api/admin/users
 * Lists user accounts with filtering by role and search query (?q=, ?role=, ?status=, ?orgId=).
 */
router.get('/users', (req, res) => {
  const { q, role, status, orgId } = req.query

  let query = `
    SELECT u.id, u.name, u.email, u.role, u.status, u.created_at, u.last_active_at,
           u.organization_id, o.name AS organization_name
    FROM users u
    LEFT JOIN organizations o ON o.id = u.organization_id
    WHERE 1=1
  `
  const params = []

  if (q?.trim()) {
    query += ` AND (u.name LIKE ? OR u.email LIKE ?)`
    params.push(`%${q.trim()}%`, `%${q.trim()}%`)
  }

  if (role && role !== 'All' && role !== 'all') {
    query += ` AND LOWER(u.role) = LOWER(?)`
    params.push(role)
  }

  if (status && status !== 'All' && status !== 'all') {
    query += ` AND LOWER(u.status) = LOWER(?)`
    params.push(status)
  }

  if (orgId === 'none') {
    query += ` AND u.organization_id IS NULL`
  } else if (orgId && Number(orgId)) {
    query += ` AND u.organization_id = ?`
    params.push(Number(orgId))
  }

  query += ` ORDER BY u.created_at DESC`

  const rows = db.prepare(query).all(...params)

  const users = rows.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role.charAt(0).toUpperCase() + u.role.slice(1),
    rawRole: u.role,
    status: u.status.charAt(0).toUpperCase() + u.status.slice(1),
    rawStatus: u.status,
    joined: u.created_at,
    active: u.last_active_at || u.created_at,
    organizationId: u.organization_id,
    organizationName: u.organization_name || null,
  }))

  res.json({
    data: {
      users,
    },
  })
})

const updateUserStatusSchema = z.object({
  status: z.enum(['active', 'suspended'], {
    errorMap: () => ({ message: "status must be 'active' or 'suspended'" }),
  }),
})

/**
 * PATCH /api/admin/users/:id/status
 * Suspends or reactivates a user account. Suspending a specialist also cancels and refunds
 * their upcoming sessions, so no client is left booked with someone who cannot show up.
 */
router.patch('/users/:id/status', validate(updateUserStatusSchema), (req, res) => {
  const userId = Number(req.params.id)
  const { status } = req.body

  const existing = db.prepare(`SELECT id, name, email, role, status FROM users WHERE id = ?`).get(userId)
  if (!existing) return notFound(res, 'User not found.')

  if (userId === req.user.id && status === 'suspended') {
    return forbidden(res, 'SELF_SUSPEND', 'You cannot suspend your own account.')
  }
  if (existing.role === 'admin' && status === 'suspended') {
    const otherActiveAdmins = db
      .prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active' AND id != ?`)
      .get(userId).c
    if (otherActiveAdmins === 0) {
      return forbidden(res, 'LAST_ADMIN', 'This is the last active admin. Create another admin first.')
    }
  }

  db.prepare(`UPDATE users SET status = ? WHERE id = ?`).run(status, userId)

  let cancelledSessions = 0
  if (status === 'suspended' && existing.role === 'specialist') {
    cancelledSessions = cancelUpcomingForSpecialist(userId, 'is temporarily unavailable')
    replaceUnavailableSpecialist(userId)
  }

  const updated = db.prepare(`SELECT id, name, email, role, status FROM users WHERE id = ?`).get(userId)

  res.json({
    data: {
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role: updated.role,
        status: updated.status,
      },
      cancelledSessions,
    },
  })
})

const updateUserRoleSchema = z.object({
  role: z.enum(['client', 'admin', 'finance'], {
    errorMap: () => ({ message: "role must be 'client', 'admin', or 'finance'" }),
  }),
})

/**
 * PATCH /api/admin/users/:id/role
 * Admin updates a user's role (e.g., assign 'finance').
 * Specialists and organization accounts keep their role: their records depend on it.
 */
router.patch('/users/:id/role', validate(updateUserRoleSchema), (req, res) => {
  const userId = Number(req.params.id)
  const { role } = req.body

  const existing = db
    .prepare(`SELECT id, name, email, role, status, organization_id FROM users WHERE id = ?`)
    .get(userId)
  if (!existing) return notFound(res, 'User not found.')

  if (userId === req.user.id) {
    return forbidden(res, 'SELF_ROLE_CHANGE', 'You cannot change your own role.')
  }
  if (existing.organization_id || existing.role === 'org_admin') {
    return forbidden(res, 'ORG_ACCOUNT', 'Organization accounts are managed by their organization.')
  }
  if (existing.role === 'specialist') {
    return forbidden(
      res,
      'SPECIALIST_ROLE_LOCKED',
      'A specialist keeps their role. Suspend the account instead, or create a new account for the new role.'
    )
  }

  db.transaction(() => {
    db.prepare(`UPDATE users SET role = ? WHERE id = ?`).run(role, userId)
    // A client needs a profile row; other roles do not.
    if (role === 'client') {
      db.prepare('INSERT OR IGNORE INTO client_profiles (user_id, onboarding_completed) VALUES (?, 0)').run(userId)
    }
  })()
  const updated = db.prepare(`SELECT id, name, email, role, status FROM users WHERE id = ?`).get(userId)

  res.json({
    data: {
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role: updated.role,
        status: updated.status,
      },
    },
  })
})

const createUserSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required.'),
    email: z.string().trim().email('Valid email address required.'),
    password: z.string().min(8, 'Password must be at least 8 characters long.'),
    role: z.enum(['client', 'specialist', 'admin', 'finance'], {
      errorMap: () => ({ message: "role must be 'client', 'specialist', 'admin', or 'finance'" }),
    }),
    // Only used when role is 'specialist'
    type: z.enum(['trainer', 'nutritionist', 'physical_therapist']).optional(),
    credentials: z.string().trim().min(1).optional(),
    rateEgp: z.coerce.number().int().min(1).max(100000).optional(),
    city: z.string().trim().optional(),
    bio: z.string().trim().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.role !== 'specialist') return
    for (const key of ['type', 'credentials', 'rateEgp']) {
      if (v[key] === undefined) ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required for a specialist.` })
    }
  })

/**
 * POST /api/admin/users
 * Admin creates a new user account directly with the given role.
 * A specialist created here is approved immediately and gets bookable default slots.
 */
router.post('/users', validate(createUserSchema), (req, res) => {
  const { name, email, password, role, type, credentials, rateEgp, city, bio } = req.body

  const existing = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(email)
  if (existing) {
    return res.status(409).json({
      error: { code: 'EMAIL_IN_USE', message: 'A user with this email already exists.' },
    })
  }

  const passwordHash = bcrypt.hashSync(password, 10)

  const result = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO users (name, email, password_hash, role, status)
         VALUES (?, ?, ?, ?, 'active')`
      )
      .run(name, email, passwordHash, role)

    const newUserId = Number(info.lastInsertRowid)

    if (role === 'client') {
      db.prepare('INSERT INTO client_profiles (user_id, onboarding_completed) VALUES (?, 0)').run(newUserId)
    } else if (role === 'specialist') {
      db.prepare(
        `INSERT INTO specialists (user_id, type, credentials, bio, city, approval_status, rate_egp)
         VALUES (?, ?, ?, ?, ?, 'approved', ?)`
      ).run(newUserId, type, credentials, bio || null, city || 'Cairo', rateEgp)
      generateDefaultSlotsForSpecialist(newUserId)
    }

    return db.prepare('SELECT id, name, email, role, status, created_at FROM users WHERE id = ?').get(newUserId)
  })()

  res.status(201).json({
    data: {
      user: {
        id: result.id,
        name: result.name,
        email: result.email,
        role: result.role,
        status: result.status,
        createdAt: result.created_at,
      },
    },
  })
})

/**
 * GET /api/admin/specialists
 * Lists specialists, optionally filtered by approval status (?status=pending).
 */
router.get('/specialists', (req, res) => {
  const { status } = req.query

  let query = `
    SELECT
      s.user_id AS id,
      u.name,
      u.email,
      s.type,
      s.credentials,
      s.bio,
      s.focus_tags,
      s.photo_url,
      s.city,
      s.years_experience,
      s.languages,
      s.rate_egp,
      s.sessions_completed,
      s.approval_status,
      s.credential_doc,
      s.national_id,
      s.syndicate_id,
      s.documents,
      u.created_at AS applied_at
    FROM specialists s
    JOIN users u ON u.id = s.user_id
    WHERE s.organization_id IS NULL
  `
  const params = []

  if (status && status !== 'all') {
    query += ` AND s.approval_status = ?`
    params.push(status)
  }

  query += ` ORDER BY u.created_at DESC`

  const rows = db.prepare(query).all(...params)

  const specialists = rows.map((s) => ({
    id: s.id,
    name: s.name,
    initials: getInitials(s.name),
    email: s.email,
    type: s.type,
    svc: s.type === 'physical_therapist' ? 'recover' : s.type === 'nutritionist' ? 'eat' : 'move',
    role:
      s.type === 'physical_therapist'
        ? 'Physical therapist'
        : s.type === 'nutritionist'
          ? 'Dietitian'
          : 'Personal trainer',
    credentials: s.credentials,
    bio: s.bio,
    focusTags: s.focus_tags ? s.focus_tags.split(',').map((t) => t.trim()) : [],
    photoUrl: s.photo_url,
    city: s.city || 'Cairo',
    years: s.years_experience,
    languages: s.languages ? s.languages.split(',').map((l) => l.trim()) : [],
    rateEgp: s.rate_egp,
    sessionsCompleted: s.sessions_completed,
    approvalStatus: s.approval_status,
    applied: s.applied_at,
    nationalId: s.national_id,
    syndicateId: s.syndicate_id,
    docs: (() => {
      if (s.documents) {
        try {
          const parsed = JSON.parse(s.documents)
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed.map((d) => [d.name, d.size || 'PDF, 1.2 MB'])
          }
        } catch {
          // ignore
        }
      }
      return s.credential_doc
        ? [[s.credential_doc, 'Application document']]
        : [
            ['Syndicate licence', 'PDF, 1.2 MB'],
            ['Degree certificate', 'PDF, 0.8 MB'],
            ['National ID', 'JPG, 0.4 MB'],
          ]
    })(),
  }))

  res.json({
    data: {
      specialists,
    },
  })
})

const updateApprovalSchema = z.object({
  status: z.enum(['approved', 'rejected'], {
    errorMap: () => ({ message: "status must be 'approved' or 'rejected'" }),
  }),
  reason: z.string().trim().max(500).optional(),
})

/**
 * PATCH /api/admin/specialists/:id/approval
 * Approves or rejects a specialist's license application.
 * Approval needs a session rate (otherwise clients could book them for free); rejecting
 * someone who was already approved cancels and refunds their upcoming sessions.
 */
router.patch('/specialists/:id/approval', validate(updateApprovalSchema), (req, res) => {
  const specialistId = Number(req.params.id)
  const { status, reason } = req.body

  const existing = db
    .prepare(`SELECT user_id, approval_status, rate_egp, organization_id FROM specialists WHERE user_id = ?`)
    .get(specialistId)

  if (!existing) return notFound(res, 'Specialist not found.')

  if (status === 'approved' && !existing.organization_id && !(existing.rate_egp > 0)) {
    return res.status(400).json({
      error: {
        code: 'RATE_REQUIRED',
        message: 'This specialist has no session rate. Ask them to set one in their profile before approving.',
      },
    })
  }

  db.prepare(`UPDATE specialists SET approval_status = ? WHERE user_id = ?`).run(status, specialistId)

  let cancelledSessions = 0
  if (status === 'rejected' && existing.approval_status === 'approved') {
    cancelledSessions = cancelUpcomingForSpecialist(specialistId, 'is no longer available on Rebound')
    replaceUnavailableSpecialist(specialistId)
  }

  notify(
    specialistId,
    'approval_decision',
    status === 'approved' ? 'Your account was approved' : 'Your application was not approved',
    status === 'approved' ? 'You can now open your schedule and receive bookings.' : (reason || 'Contact support for details.'),
    '/app/today'
  )

  const updated = db
    .prepare(
      `SELECT s.user_id AS id, u.name, u.email, s.type, s.approval_status
       FROM specialists s
       JOIN users u ON u.id = s.user_id
       WHERE s.user_id = ?`
    )
    .get(specialistId)

  res.json({
    data: {
      specialist: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        type: updated.type,
        approvalStatus: updated.approval_status,
      },
      cancelledSessions,
    },
  })
})

// ── Organizations ────────────────────────────────────────────────────────────

const ORG_SUMMARY_SQL = `
  SELECT o.id, o.name, o.type, o.status, o.approval_status, o.reviewed_at, o.review_note, o.seat_limit, o.seat_price_egp, o.invite_code, o.created_at,
    (SELECT COUNT(*) FROM users u WHERE u.organization_id = o.id AND u.role = 'client') AS seats_used,
    (SELECT COUNT(*) FROM specialists s WHERE s.organization_id = o.id) AS specialist_count,
    (SELECT COALESCE(SUM(amount_egp), 0) FROM org_invoices i WHERE i.organization_id = o.id) AS invoiced_egp,
    (SELECT COALESCE(SUM(amount_egp), 0) FROM org_invoices i WHERE i.organization_id = o.id AND i.status = 'issued') AS unpaid_egp,
    (SELECT u.name FROM users u WHERE u.organization_id = o.id AND u.role = 'org_admin' ORDER BY u.id LIMIT 1) AS admin_name,
    (SELECT u.email FROM users u WHERE u.organization_id = o.id AND u.role = 'org_admin' ORDER BY u.id LIMIT 1) AS admin_email
  FROM organizations o`

function shapeOrg(o) {
  return {
    id: o.id,
    name: o.name,
    type: o.type,
    status: o.status,
    approvalStatus: o.approval_status,
    reviewedAt: o.reviewed_at,
    reviewNote: o.review_note,
    seatLimit: o.seat_limit,
    seatsUsed: o.seats_used,
    seatPriceEgp: o.seat_price_egp,
    specialistCount: o.specialist_count,
    invoicedEgp: o.invoiced_egp,
    unpaidEgp: o.unpaid_egp,
    monthlyRunRateEgp: o.seats_used * o.seat_price_egp,
    adminName: o.admin_name,
    adminEmail: o.admin_email,
    createdAt: o.created_at,
  }
}

/**
 * GET /api/admin/orgs
 * Every organization with seat use, billing and its admin contact. Aggregates only.
 */
router.get('/orgs', (req, res) => {
  const q = req.query.q?.trim().toLowerCase()
  let rows = db.prepare(`${ORG_SUMMARY_SQL} ORDER BY (o.approval_status = 'pending') DESC, o.created_at DESC`).all().map(shapeOrg)
  const approval = String(req.query.approval || '')
  if (['pending', 'approved', 'rejected'].includes(approval)) rows = rows.filter((o) => o.approvalStatus === approval)
  if (q) {
    rows = rows.filter((o) => o.name.toLowerCase().includes(q) || (o.adminEmail || '').toLowerCase().includes(q))
  }
  res.json({
    data: {
      organizations: rows,
      totals: {
        organizations: rows.length,
        pending: rows.filter((o) => o.approvalStatus === 'pending').length,
        seatsUsed: rows.reduce((a, o) => a + o.seatsUsed, 0),
        seatLimit: rows.reduce((a, o) => a + o.seatLimit, 0),
        monthlyRunRateEgp: rows.reduce((a, o) => a + o.monthlyRunRateEgp, 0),
        invoicedEgp: rows.reduce((a, o) => a + o.invoicedEgp, 0),
        unpaidEgp: rows.reduce((a, o) => a + o.unpaidEgp, 0),
      },
    },
  })
})

/**
 * GET /api/admin/orgs/:id
 * One organization: billing history, specialists and engagement counts.
 * Never includes member names tied to health data, plans, notes or injuries.
 */
router.get('/orgs/:id', (req, res) => {
  const id = Number(req.params.id)
  const row = db.prepare(`${ORG_SUMMARY_SQL} WHERE o.id = ?`).get(id)
  if (!row) return notFound(res, 'Organization not found.')

  const one = (sql, ...p) => db.prepare(sql).get(...p).c

  const membersWithSpecialist = one(
    `SELECT COUNT(DISTINCT ct.client_id) AS c FROM care_team ct
     JOIN users u ON u.id = ct.client_id
     WHERE u.organization_id = ? AND u.role = 'client' AND ct.status = 'active'`,
    id
  )
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString()
  const activeMembers = one(
    `SELECT COUNT(*) AS c FROM users WHERE organization_id = ? AND role = 'client' AND last_active_at >= ?`,
    id,
    sevenDaysAgo
  )
  const sessionsDelivered = one(
    `SELECT COUNT(*) AS c FROM bookings b JOIN users u ON u.id = b.client_id
     WHERE u.organization_id = ? AND b.status IN ('completed', 'no_show')`,
    id
  )
  const sessionsUpcoming = one(
    `SELECT COUNT(*) AS c FROM bookings b JOIN users u ON u.id = b.client_id
     WHERE u.organization_id = ? AND b.status = 'confirmed'`,
    id
  )

  const small = row.seats_used < MIN_COHORT

  const specialists = db
    .prepare(
      `SELECT s.user_id, u.name, s.type,
              (SELECT COUNT(*) FROM care_team ct WHERE ct.specialist_id = s.user_id AND ct.status = 'active') AS active_clients
       FROM specialists s JOIN users u ON u.id = s.user_id
       WHERE s.organization_id = ? ORDER BY u.name`
    )
    .all(id)
    .map((s) => ({
      specialistId: s.user_id,
      name: s.name,
      type: s.type,
      field: mapTypeToField(s.type),
      activeClientCount: s.active_clients,
    }))

  res.json({
    data: {
      organization: {
        ...shapeOrg(row),
        inviteCode: row.invite_code,
        // Same MIN_COHORT rule as everywhere else, even though a platform admin can see names.
        membersWithSpecialist: small ? null : membersWithSpecialist,
        membersWithoutSpecialist: small ? null : Math.max(0, row.seats_used - membersWithSpecialist),
        activeMembersLast7Days: small ? null : activeMembers,
        suppressed: small,
        sessionsDelivered,
        sessionsUpcoming,
      },
      specialists,
      invoices: listOrgInvoices(id).map((i) => ({
        id: i.id,
        periodStart: i.period_start,
        periodEnd: i.period_end,
        seatsBilled: i.seats_billed,
        seatDays: i.seat_days ?? null,
        daysInPeriod: i.days_in_period ?? null,
        seatPriceEgp: i.seat_price_egp,
        amountEgp: i.amount_egp,
        status: i.status,
        reference: i.reference,
        issuedAt: i.issued_at,
        paidAt: i.paid_at,
      })),
    },
  })
})

const updateOrgSchema = z
  .object({
    seatLimit: z.coerce.number().int().min(1).max(5000).optional(),
    seatPriceEgp: z.coerce.number().int().min(0).max(100000).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.')

/**
 * PATCH /api/admin/orgs/:id
 * Change the seat limit or monthly seat price, or suspend an organization
 * (a suspended organization accepts no new members).
 */
router.patch('/orgs/:id', validate(updateOrgSchema), (req, res) => {
  const id = Number(req.params.id)
  const org = db.prepare('SELECT id FROM organizations WHERE id = ?').get(id)
  if (!org) return notFound(res, 'Organization not found.')

  const { seatLimit, seatPriceEgp, status } = req.body

  if (seatLimit !== undefined) {
    const used = db
      .prepare("SELECT COUNT(*) AS c FROM users WHERE organization_id = ? AND role = 'client'")
      .get(id).c
    if (seatLimit < used) {
      return res.status(409).json({
        error: { code: 'SEAT_LIMIT_BELOW_USAGE', message: `${used} seats are already in use. Remove members first or choose a higher limit.` },
      })
    }
  }

  db.prepare(
    `UPDATE organizations SET
       seat_limit = COALESCE(?, seat_limit),
       seat_price_egp = COALESCE(?, seat_price_egp),
       status = COALESCE(?, status)
     WHERE id = ?`
  ).run(seatLimit ?? null, seatPriceEgp ?? null, status ?? null, id)

  res.json({ data: { organization: shapeOrg(db.prepare(`${ORG_SUMMARY_SQL} WHERE o.id = ?`).get(id)) } })
})

const reviewOrgSchema = z.object({ note: z.string().trim().max(500).optional() })

/**
 * POST /api/admin/orgs/:id/approve  |  /reject
 * A self-registered organization starts 'pending': it has no invite code members can use and
 * nothing is sponsored. Approving lets members join; rejecting keeps it closed. Only a pending
 * organization can be rejected (a live one has members: suspend it instead).
 */
for (const action of ['approve', 'reject']) {
  router.post(`/orgs/:id/${action}`, validate(reviewOrgSchema), (req, res) => {
    const id = Number(req.params.id)
    const org = db.prepare('SELECT id, name, approval_status FROM organizations WHERE id = ?').get(id)
    if (!org) return notFound(res, 'Organization not found.')

    if (action === 'reject' && org.approval_status !== 'pending') {
      return res.status(409).json({
        error: { code: 'ORG_NOT_PENDING', message: 'Only an organization waiting for approval can be rejected. Suspend a live one instead.' },
      })
    }
    if (action === 'approve' && org.approval_status === 'approved') {
      return res.status(409).json({ error: { code: 'ORG_ALREADY_APPROVED', message: 'This organization is already approved.' } })
    }

    const next = action === 'approve' ? 'approved' : 'rejected'
    db.prepare(
      "UPDATE organizations SET approval_status = ?, reviewed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), review_note = ? WHERE id = ?"
    ).run(next, req.body.note || null, id)

    for (const a of db.prepare("SELECT id FROM users WHERE organization_id = ? AND role = 'org_admin'").all(id)) {
      notify(
        a.id,
        action === 'approve' ? 'org_approved' : 'org_rejected',
        action === 'approve' ? 'Your organization was approved' : 'Your organization was not approved',
        action === 'approve'
          ? `${org.name} is approved. Share your invite code so members can join, and add your specialists.`
          : `${org.name} was not approved.${req.body.note ? ` Reason: ${req.body.note}` : ''}`,
        '/app/org'
      )
    }

    res.json({ data: { organization: shapeOrg(db.prepare(`${ORG_SUMMARY_SQL} WHERE o.id = ?`).get(id)) } })
  })
}

export default router
