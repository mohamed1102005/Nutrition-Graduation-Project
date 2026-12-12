// org.js — Organization administrator routes.
//
// All routes require requireAuth + requireOrgAdmin.
// Every query is strictly scoped by req.orgId (from req.user.organizationId).
// Any ID in parameters or body not belonging to req.orgId returns 404.
// Org admins NEVER receive health-related content or clinical details.

import { Router } from 'express'
import { randomInt } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireOrgAdmin } from '../middleware/requireOrgAdmin.js'
import { validate } from '../middleware/validate.js'
import { generateDefaultSlotsForSpecialist } from '../services/slots.js'
import { notify } from '../services/notify.js'
import { listOrgInvoices, currentMonthEstimate } from '../services/orgBilling.js'
import { cancelBookingWithRefund } from '../services/payments.js'
import { cancelUpcomingForSpecialist } from '../services/bookingLifecycle.js'
import { MIN_COHORT } from '../analytics/privacy.js'
import { generateInviteCode } from './auth.js'

const router = Router()

// A specialist account the org admin created has a temporary password and must set its own
// at first login. WP-A (auth) owns the forced-change screen; this guard only makes sure the
// column exists on a database that predates it (there are no migrations).
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'must_change_password')) {
  db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0')
}

// All org routes require authentication and org_admin role scoped by req.orgId
router.use(requireAuth, requireOrgAdmin)

// An organization nobody at the platform has vetted yet (or one that was turned down) can read
// its own pages but change nothing: no specialists, assignments or invite-code changes. It has
// no members either, because /auth/join refuses a code that is not approved.
router.use((req, res, next) => {
  const org = db.prepare('SELECT approval_status FROM organizations WHERE id = ?').get(req.orgId)
  req.orgApproval = org?.approval_status ?? 'approved'
  if (req.method !== 'GET' && req.orgApproval !== 'approved') {
    const rejected = req.orgApproval === 'rejected'
    return res.status(403).json({
      error: {
        code: rejected ? 'ORGANIZATION_REJECTED' : 'ORGANIZATION_PENDING',
        message: rejected
          ? 'This organization registration was not approved.'
          : 'This organization is waiting for approval by the Rebound team. You can do this once it is approved.',
      },
    })
  }
  next()
})

// ── Helpers ─────────────────────────────────────────────────────────────────

export function mapTypeToField(type) {
  if (type === 'trainer') return 'Move'
  if (type === 'nutritionist') return 'Eat'
  if (type === 'physical_therapist') return 'Recover'
  return type
}


// 12 characters, no look-alikes (0/O, 1/l/I). Generated here so no human ever picks it.
const TEMP_PASSWORD_CHARS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function generateTemporaryPassword() {
  let out = ''
  for (let i = 0; i < 12; i++) out += TEMP_PASSWORD_CHARS[randomInt(TEMP_PASSWORD_CHARS.length)]
  return out
}

/** admin+tag@gmail.com, A.dmin@gmail.com and ADMIN@gmail.com are one mailbox. */
function canonicalEmail(email) {
  let [local, domain = ''] = String(email).trim().toLowerCase().split('@')
  local = local.split('+')[0]
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '')
    domain = 'gmail.com'
  }
  return `${local}@${domain}`
}

/** Hide a count that is small enough to point at one or two people (but keep a true zero). */
const hideSmall = (n) => (n > 0 && n < MIN_COHORT ? null : n)

/** Cancel the member's confirmed upcoming sessions with one specialist. Returns how many. */
function cancelMemberSessionsWith(clientId, specialistId) {
  const rows = db
    .prepare(
      `SELECT b.id FROM bookings b
       JOIN availability_slots s ON s.id = b.slot_id
       WHERE b.client_id = ? AND b.specialist_id = ? AND b.status = 'confirmed'
         AND s.starts_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
    )
    .all(clientId, specialistId)
  let n = 0
  for (const r of rows) if (cancelBookingWithRefund(r.id)) n++
  return n
}

// ── Validation Schemas ──────────────────────────────────────────────────────

// There is deliberately no password field: the server generates a temporary one, so the org
// admin never chooses (and later knows) the password of an account that can read clinical data.
const createSpecialistSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.'),
  email: z.string().trim().email('Valid email address required.'),
  type: z.enum(['trainer', 'nutritionist', 'physical_therapist']),
  bio: z.string().trim().optional(),
  credentials: z.string().trim().optional(),
})

const createAssignmentSchema = z.object({
  memberId: z.coerce.number().int().positive('memberId must be a positive integer.'),
  specialistId: z.coerce.number().int().positive('specialistId must be a positive integer.'),
})

// ── Endpoints ───────────────────────────────────────────────────────────────

/**
 * GET /api/org/info
 * Returns organization details, seat usage, and remaining seats.
 */
router.get('/info', (req, res) => {
  const org = db
    .prepare('SELECT id, name, type, logo_url, invite_code, seat_limit, approval_status, review_note FROM organizations WHERE id = ?')
    .get(req.orgId)

  if (!org) {
    return res.status(404).json({
      error: { code: 'ORGANIZATION_NOT_FOUND', message: 'Organization not found.' },
    })
  }

  const seatsUsedRow = db
    .prepare("SELECT COUNT(*) AS count FROM users WHERE organization_id = ? AND role = 'client'")
    .get(req.orgId)
  const seatsUsed = seatsUsedRow?.count ?? 0
  const seatsRemaining = Math.max(0, org.seat_limit - seatsUsed)

  const orgPayload = {
    id: org.id,
    name: org.name,
    type: org.type,
    logoUrl: org.logo_url || null,
    // A code that members cannot use yet is not shown.
    inviteCode: org.approval_status === 'approved' ? org.invite_code : null,
    approvalStatus: org.approval_status,
    reviewNote: org.approval_status === 'rejected' ? org.review_note || null : null,
    seatLimit: org.seat_limit,
    seatsUsed,
    seatsRemaining,
  }

  res.json({
    data: {
      ...orgPayload,
      organization: orgPayload,
    },
  })
})

/**
 * GET /api/org/members
 * Returns members of this organization (role 'client') and their active care team.
 * Never exposes health, clinical, plan, or progress data.
 */
router.get('/members', (req, res) => {
  const q = req.query.q?.trim().toLowerCase() || ''

  let sql = `
    SELECT id, name, email, status, created_at AS joinedAt
    FROM users
    WHERE organization_id = ? AND role = 'client'
  `
  const params = [req.orgId]

  if (q) {
    sql += ` AND (LOWER(name) LIKE ? OR LOWER(email) LIKE ?)`
    params.push(`%${q}%`, `%${q}%`)
  }

  sql += ` ORDER BY name ASC`
  const memberRows = db.prepare(sql).all(...params)

  // Names only. The care field (Move / Eat / Recover) of a named member's specialist would
  // say what that person is being treated for, so it is not sent.
  const getSpecialistsStmt = db.prepare(`
    SELECT
      s.user_id AS specialistId,
      u.name
    FROM care_team ct
    JOIN specialists s ON s.user_id = ct.specialist_id
    JOIN users u ON u.id = s.user_id
    WHERE ct.client_id = ? AND ct.status = 'active'
    ORDER BY ct.created_at ASC
  `)

  const members = memberRows.map((m) => {
    const spRows = getSpecialistsStmt.all(m.id)
    const assignedSpecialists = spRows.map((sp) => ({
      specialistId: sp.specialistId,
      name: sp.name,
    }))

    return {
      id: m.id,
      name: m.name,
      email: m.email,
      status: m.status,
      joinedAt: m.joinedAt,
      assignedSpecialists,
    }
  })

  res.json({
    data: {
      members,
    },
  })
})

/**
 * GET /api/org/specialists
 * Returns specialists belonging to this organization with active client counts.
 */
router.get('/specialists', (req, res) => {
  const rows = db.prepare(`
    SELECT 
      s.user_id AS specialistId,
      u.name,
      u.email,
      u.status,
      u.must_change_password AS pendingFirstLogin,
      s.org_deactivated AS orgDeactivated,
      s.type,
      s.bio,
      s.credentials
    FROM specialists s
    JOIN users u ON u.id = s.user_id
    WHERE s.organization_id = ?
    ORDER BY u.name ASC
  `).all(req.orgId)

  const countStmt = db.prepare(`
    SELECT COUNT(*) AS count
    FROM care_team ct
    JOIN users u ON u.id = ct.client_id
    WHERE ct.specialist_id = ? AND ct.status = 'active' AND u.organization_id = ?
  `)

  const specialists = rows.map((s) => {
    const countRow = countStmt.get(s.specialistId, req.orgId)
    return {
      specialistId: s.specialistId,
      name: s.name,
      email: s.email,
      type: s.type,
      field: mapTypeToField(s.type),
      bio: s.bio || null,
      credentials: s.credentials || null,
      active: s.status === 'active',
      // Switched off by the platform (not by this organization): only the platform can lift it.
      suspendedByPlatform: s.status !== 'active' && !s.orgDeactivated,
      // Still on the temporary password: has not signed in and chosen their own yet.
      pendingFirstLogin: Boolean(s.pendingFirstLogin),
      activeClientCount: countRow?.count ?? 0,
    }
  })

  res.json({
    data: {
      specialists,
    },
  })
})

/**
 * POST /api/org/specialists
 * Creates an organization-specific specialist. Auto-approves and generates bookable weekday slots.
 *
 * An org specialist can open the clinical record of every member assigned to them, and an org
 * admin must never see that. So the admin does not pick the password: the server makes a
 * one-time temporary one, returns it once, and the account is flagged must_change_password so
 * the specialist has to replace it at first sign-in. Until they do, no member can be assigned.
 */
router.post('/specialists', validate(createSpecialistSchema), (req, res) => {
  const { name, email, type, bio, credentials } = req.body

  // An admin must not give themselves a specialist account (the same mailbox in disguise
  // included: admin+x@..., or the same Gmail address with dots moved).
  const adminEmails = db
    .prepare("SELECT email FROM users WHERE organization_id = ? AND role = 'org_admin'")
    .all(req.orgId)
    .map((r) => canonicalEmail(r.email))
  adminEmails.push(canonicalEmail(req.user.email))
  if (adminEmails.includes(canonicalEmail(email))) {
    return res.status(400).json({
      error: {
        code: 'SPECIALIST_EMAIL_IS_ADMIN',
        message: 'A specialist needs their own email address. You cannot use your own.',
        fields: { email: 'Use the specialist\'s own email' },
      },
    })
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(email)
  if (existing) {
    return res.status(409).json({
      error: {
        code: 'EMAIL_IN_USE',
        message: 'An account with this email already exists.',
        fields: { email: 'Already in use' },
      },
    })
  }

  const temporaryPassword = generateTemporaryPassword()
  const passwordHash = bcrypt.hashSync(temporaryPassword, 10)

  const createSpecialistTx = db.transaction(() => {
    const userResult = db
      .prepare(
        'INSERT INTO users (name, email, password_hash, role, organization_id, must_change_password) VALUES (?, ?, ?, ?, ?, 1)'
      )
      .run(name, email, passwordHash, 'specialist', req.orgId)
    const userId = Number(userResult.lastInsertRowid)

    db.prepare(`
      INSERT INTO specialists (
        user_id, organization_id, type, credentials, bio,
        approval_status, rate_egp, city, years_experience, languages
      ) VALUES (?, ?, ?, ?, ?, 'approved', 0, 'Cairo', 3, 'Arabic,English')
    `).run(
      userId,
      req.orgId,
      type,
      credentials || 'Certified Specialist',
      bio || null
    )

    // Generate bookable weekday slots for the next 14 days
    generateDefaultSlotsForSpecialist(userId)

    return userId
  })

  const newSpecialistId = createSpecialistTx()

  res.status(201).json({
    data: {
      specialist: {
        specialistId: newSpecialistId,
        name,
        email,
        type,
        field: mapTypeToField(type),
        bio: bio || null,
        credentials: credentials || 'Certified Specialist',
        approvalStatus: 'approved',
        activeClientCount: 0,
        pendingFirstLogin: true,
      },
      // Shown once, never stored in plain text and never returned again.
      temporaryPassword,
      mustChangePassword: true,
    },
  })
})

/**
 * POST /api/org/specialists/:id/reset-password
 * Gives a specialist a new one-time temporary password (they forgot theirs). Same rules as
 * creation: the specialist must change it at next sign-in. Refused while the specialist has
 * members assigned, because whoever holds a fresh password could open those members' records;
 * end the assignments first.
 */
router.post('/specialists/:id/reset-password', (req, res) => {
  const specialistId = Number(req.params.id)
  const specialist = db
    .prepare('SELECT user_id, organization_id FROM specialists WHERE user_id = ?')
    .get(specialistId)
  if (!specialist || specialist.organization_id !== req.orgId) {
    return res.status(404).json({
      error: { code: 'SPECIALIST_NOT_FOUND', message: 'Specialist not found in your organization.' },
    })
  }

  const clients = db
    .prepare("SELECT COUNT(*) AS c FROM care_team WHERE specialist_id = ? AND status = 'active'")
    .get(specialistId).c
  if (clients > 0) {
    return res.status(409).json({
      error: {
        code: 'SPECIALIST_HAS_CLIENTS',
        message:
          'This specialist has members assigned. End those assignments before resetting the password, so a password you can see never opens a member\'s record.',
      },
    })
  }

  const temporaryPassword = generateTemporaryPassword()
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(
    bcrypt.hashSync(temporaryPassword, 10),
    specialistId
  )

  // Leave a trail: the platform team is told every time an org resets a clinician's password.
  const target = db.prepare('SELECT name FROM users WHERE id = ?').get(specialistId)
  const org = db.prepare('SELECT name FROM organizations WHERE id = ?').get(req.orgId)
  for (const a of db.prepare("SELECT id FROM users WHERE role = 'admin' AND status = 'active'").all()) {
    notify(
      a.id,
      'org_specialist_password_reset',
      'An organization reset a specialist password',
      `${org?.name} (${req.user.name}) reset the password of ${target?.name}.`,
      `/app/orgs/${req.orgId}`
    )
  }

  res.json({ data: { specialistId, temporaryPassword, mustChangePassword: true } })
})

/**
 * POST /api/org/assignments
 * Links an org member to an org specialist.
 * Idempotent for active assignments; reactivates ended assignments.
 * Enforces one active specialist per clinical field.
 */
router.post('/assignments', validate(createAssignmentSchema), (req, res) => {
  const { memberId, specialistId } = req.body

  // 1. Verify member belongs to req.orgId
  const member = db
    .prepare('SELECT id, name, organization_id, role FROM users WHERE id = ?')
    .get(memberId)

  if (!member || member.role !== 'client' || member.organization_id !== req.orgId) {
    return res.status(404).json({
      error: { code: 'MEMBER_NOT_FOUND', message: 'Member not found in your organization.' },
    })
  }

  // 2. Verify specialist belongs to req.orgId
  const specialist = db
    .prepare(`
      SELECT s.user_id, s.organization_id, s.type, u.name, u.status, u.must_change_password
      FROM specialists s
      JOIN users u ON u.id = s.user_id
      WHERE s.user_id = ?
    `)
    .get(specialistId)

  if (!specialist || specialist.organization_id !== req.orgId) {
    return res.status(404).json({
      error: { code: 'SPECIALIST_NOT_FOUND', message: 'Specialist not found in your organization.' },
    })
  }

  if (specialist.status !== 'active') {
    return res.status(409).json({
      error: { code: 'SPECIALIST_INACTIVE', message: 'This specialist is deactivated. Reactivate them before assigning members.' },
    })
  }

  // A specialist still on the temporary password has not taken over their own account yet.
  // Until they have, nobody's records are put behind a password the org admin handed out.
  if (specialist.must_change_password) {
    return res.status(409).json({
      error: {
        code: 'SPECIALIST_NOT_ACTIVATED',
        message: `${specialist.name} has not signed in and set their own password yet. You can assign members once they have.`,
      },
    })
  }

  const targetField = mapTypeToField(specialist.type)

  // 3. Check existing care_team row for this member and specialist
  const existingPair = db
    .prepare('SELECT client_id, specialist_id, status FROM care_team WHERE client_id = ? AND specialist_id = ?')
    .get(memberId, specialistId)

  // If already active, return idempotently
  if (existingPair && existingPair.status === 'active') {
    return res.json({
      data: {
        assignment: {
          memberId,
          specialistId,
          status: 'active',
          field: targetField,
          specialistType: specialist.type,
          specialistName: specialist.name,
        },
      },
    })
  }

  // 4. Check if member already has an ACTIVE specialist in the same field
  const activeAssignments = db
    .prepare(`
      SELECT ct.specialist_id, s.type, u.name
      FROM care_team ct
      JOIN specialists s ON s.user_id = ct.specialist_id
      JOIN users u ON u.id = s.user_id
      WHERE ct.client_id = ? AND ct.status = 'active'
    `)
    .all(memberId)

  const conflictingAssignment = activeAssignments.find((a) => mapTypeToField(a.type) === targetField)
  if (conflictingAssignment) {
    return res.status(409).json({
      error: {
        code: 'FIELD_ALREADY_ASSIGNED',
        message: `Member already has an active ${targetField} specialist (${conflictingAssignment.name}). You must end that assignment before assigning a new specialist for this field.`,
        field: targetField,
        currentSpecialistId: conflictingAssignment.specialist_id,
      },
    })
  }

  // 5. Insert or reactivate assignment
  const assignTx = db.transaction(() => {
    if (existingPair) {
      db.prepare("UPDATE care_team SET status = 'active', ended_at = NULL WHERE client_id = ? AND specialist_id = ?").run(
        memberId,
        specialistId
      )
    } else {
      db.prepare("INSERT INTO care_team (client_id, specialist_id, status, created_at) VALUES (?, ?, 'active', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))").run(
        memberId,
        specialistId
      )
    }
  })

  assignTx()

  // Tell both sides. Before this the member waited with no idea anyone had been assigned.
  notify(
    memberId,
    'specialist_assigned',
    'You have a new specialist',
    `${specialist.name} (${targetField}) was assigned to you by ${req.user.name}. You can book your sessions now.`,
    '/app/my-specialists'
  )
  notify(specialistId, 'client_assigned', 'New client assigned', `${member.name} was assigned to you.`, `/app/clients/${memberId}`)

  res.status(201).json({
    data: {
      assignment: {
        memberId,
        specialistId,
        status: 'active',
        field: targetField,
        specialistType: specialist.type,
        specialistName: specialist.name,
      },
    },
  })
})

/**
 * PATCH /api/org/assignments/:clientId/:specialistId/end
 * Ends an active assignment.
 */
router.patch('/assignments/:clientId/:specialistId/end', (req, res) => {
  const clientId = Number(req.params.clientId)
  const specialistId = Number(req.params.specialistId)

  if (!clientId || !specialistId) {
    return res.status(400).json({
      error: { code: 'INVALID_PARAMS', message: 'Valid clientId and specialistId required.' },
    })
  }

  // Verify member belongs to req.orgId
  const member = db
    .prepare('SELECT id, organization_id, role FROM users WHERE id = ?')
    .get(clientId)

  if (!member || member.role !== 'client' || member.organization_id !== req.orgId) {
    return res.status(404).json({
      error: { code: 'MEMBER_NOT_FOUND', message: 'Member not found in your organization.' },
    })
  }

  // Verify specialist belongs to req.orgId
  const specialist = db
    .prepare('SELECT user_id, organization_id FROM specialists WHERE user_id = ?')
    .get(specialistId)

  if (!specialist || specialist.organization_id !== req.orgId) {
    return res.status(404).json({
      error: { code: 'SPECIALIST_NOT_FOUND', message: 'Specialist not found in your organization.' },
    })
  }

  // Verify care_team record exists
  const care = db
    .prepare('SELECT client_id, specialist_id, status FROM care_team WHERE client_id = ? AND specialist_id = ?')
    .get(clientId, specialistId)

  if (!care) {
    return res.status(404).json({
      error: { code: 'ASSIGNMENT_NOT_FOUND', message: 'Assignment record not found.' },
    })
  }

  const endedAt = new Date().toISOString()
  // The specialist loses access to this member, so upcoming sessions between them are
  // cancelled too (a session the specialist could not prepare for helps nobody).
  const cancelledSessions = db.transaction(() => {
    db.prepare("UPDATE care_team SET status = 'ended', ended_at = ? WHERE client_id = ? AND specialist_id = ?").run(
      endedAt,
      clientId,
      specialistId
    )
    return cancelMemberSessionsWith(clientId, specialistId)
  })()

  notify(
    clientId,
    'assignment_ended',
    'A specialist was unassigned',
    cancelledSessions > 0
      ? `Your organization ended this assignment and ${cancelledSessions} upcoming session(s) were cancelled.`
      : 'Your organization ended this assignment.',
    '/app/my-specialists'
  )

  res.json({
    data: {
      assignment: {
        memberId: clientId,
        specialistId,
        status: 'ended',
        endedAt,
        cancelledSessions,
      },
    },
  })
})

/**
 * POST /api/org/members/:id/remove
 * Takes a member out of the organization and frees their seat. The sponsored membership
 * ends, their assignments end, and upcoming sessions with organization specialists are
 * cancelled. Their account (and history) stays: they simply become an individual client.
 */
router.post('/members/:id/remove', (req, res) => {
  const memberId = Number(req.params.id)
  const member = db.prepare('SELECT id, name, role, organization_id FROM users WHERE id = ?').get(memberId)
  if (!member || member.role !== 'client' || member.organization_id !== req.orgId) {
    return res.status(404).json({
      error: { code: 'MEMBER_NOT_FOUND', message: 'Member not found in your organization.' },
    })
  }

  const result = db.transaction(() => {
    const links = db
      .prepare(
        `SELECT ct.specialist_id FROM care_team ct
         JOIN specialists s ON s.user_id = ct.specialist_id
         WHERE ct.client_id = ? AND s.organization_id = ?`
      )
      .all(memberId, req.orgId)

    let cancelledSessions = 0
    for (const l of links) cancelledSessions += cancelMemberSessionsWith(memberId, l.specialist_id)

    db.prepare(
      `UPDATE care_team SET status = 'ended', ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       WHERE client_id = ? AND status = 'active'
         AND specialist_id IN (SELECT user_id FROM specialists WHERE organization_id = ?)`
    ).run(memberId, req.orgId)

    db.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE client_id = ? AND source = 'organization' AND status = 'active'").run(memberId)
    db.prepare('UPDATE users SET organization_id = NULL WHERE id = ?').run(memberId)
    return { cancelledSessions, specialistIds: links.map((l) => l.specialist_id) }
  })()

  notify(
    memberId,
    'org_membership_ended',
    'Your organization membership ended',
    'Your sponsored access has ended. You can keep your account and subscribe on your own to continue.',
    '/app/today'
  )
  for (const sid of result.specialistIds) {
    notify(sid, 'client_unassigned', 'A client was removed', `${member.name} is no longer a member of the organization.`, '/app/clients')
  }

  res.json({ data: { removed: true, memberId, cancelledSessions: result.cancelledSessions } })
})

/**
 * POST /api/org/invite-code/rotate
 * Replaces the invite code (use when it leaked). Existing members are unaffected.
 */
router.post('/invite-code/rotate', (req, res) => {
  let code = generateInviteCode()
  let attempts = 0
  while (db.prepare('SELECT 1 FROM organizations WHERE invite_code = ?').get(code)) {
    code = generateInviteCode()
    if (++attempts > 20) throw new Error('Could not generate unique invite code.')
  }
  db.prepare('UPDATE organizations SET invite_code = ? WHERE id = ?').run(code, req.orgId)
  res.json({ data: { inviteCode: code } })
})

const seatRequestSchema = z.object({
  seats: z.coerce.number().int().min(1).max(5000),
  note: z.string().trim().max(500).optional(),
})

/**
 * POST /api/org/seat-request
 * Asks the platform team for a higher seat limit. Seats are billed, so the org cannot
 * raise the limit itself: every platform admin is notified instead.
 */
router.post('/seat-request', validate(seatRequestSchema), (req, res) => {
  const org = db.prepare('SELECT name, seat_limit FROM organizations WHERE id = ?').get(req.orgId)
  const { seats, note } = req.body
  const admins = db.prepare("SELECT id FROM users WHERE role = 'admin' AND status = 'active'").all()
  for (const a of admins) {
    notify(
      a.id,
      'seat_request',
      `${org.name} wants ${seats} seats`,
      `Current limit ${org.seat_limit}. Requested by ${req.user.name}.${note ? ` Note: ${note}` : ''}`,
      `/app/orgs/${req.orgId}`
    )
  }
  res.status(202).json({ data: { requested: true, seats } })
})

/**
 * POST /api/org/specialists/:id/deactivate  |  /activate
 * Stops (or resumes) an organization specialist. Deactivating cancels their upcoming
 * sessions, ends their assignments and hides them from bookings.
 *
 * Only the organization's own deactivation can be undone here. A specialist the platform
 * suspended (for conduct, say) stays suspended: specialists.org_deactivated is set only by this
 * route, and a database trigger clears it whenever anyone else touches users.status.
 */
for (const action of ['deactivate', 'activate']) {
  router.post(`/specialists/:id/${action}`, (req, res) => {
    const specialistId = Number(req.params.id)
    const specialist = db
      .prepare(
        `SELECT s.user_id, s.organization_id, s.org_deactivated, u.status
         FROM specialists s JOIN users u ON u.id = s.user_id WHERE s.user_id = ?`
      )
      .get(specialistId)
    if (!specialist || specialist.organization_id !== req.orgId) {
      return res.status(404).json({
        error: { code: 'SPECIALIST_NOT_FOUND', message: 'Specialist not found in your organization.' },
      })
    }

    const suspended = specialist.status !== 'active'
    if (suspended && !specialist.org_deactivated) {
      return res.status(409).json({
        error: {
          code: 'SUSPENDED_BY_PLATFORM',
          message: 'The Rebound team suspended this specialist. Only the Rebound team can lift that; contact support.',
        },
      })
    }

    let cancelledSessions = 0
    if (action === 'deactivate') {
      if (!suspended) {
        db.transaction(() => {
          db.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(specialistId)
          // After the status write: the trigger clears this flag on every status change.
          db.prepare('UPDATE specialists SET org_deactivated = 1 WHERE user_id = ?').run(specialistId)
        })()
        cancelledSessions = cancelUpcomingForSpecialist(specialistId, 'is no longer available')
        const linked = db
          .prepare("SELECT client_id FROM care_team WHERE specialist_id = ? AND status = 'active'")
          .all(specialistId)
        db.prepare(
          `UPDATE care_team SET status = 'ended', ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
           WHERE specialist_id = ? AND status = 'active'`
        ).run(specialistId)
        for (const l of linked) {
          notify(l.client_id, 'assignment_ended', 'A specialist was unassigned', 'Your organization will assign you someone new.', '/app/my-specialists')
        }
      }
    } else if (suspended) {
      db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(specialistId)
    }

    res.json({ data: { specialistId, active: action === 'activate', cancelledSessions } })
  })
}

/**
 * GET /api/org/billing
 * What this organization pays the platform: seat price, this month's running cost,
 * invoice history, and a cost per active member. Money and counts only.
 */
router.get('/billing', (req, res) => {
  const org = db
    .prepare('SELECT name, seat_limit, seat_price_egp, status, approval_status FROM organizations WHERE id = ?')
    .get(req.orgId)
  if (!org) {
    return res.status(404).json({ error: { code: 'ORGANIZATION_NOT_FOUND', message: 'Organization not found.' } })
  }

  const one = (sql, ...p) => db.prepare(sql).get(...p).c
  const seatsUsed = one("SELECT COUNT(*) AS c FROM users WHERE organization_id = ? AND role = 'client'", req.orgId)
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString()
  const activeMembers = one(
    "SELECT COUNT(*) AS c FROM users WHERE organization_id = ? AND role = 'client' AND last_active_at >= ?",
    req.orgId,
    sevenDaysAgo
  )
  const sessionsDelivered = one(
    `SELECT COUNT(*) AS c FROM bookings b JOIN users u ON u.id = b.client_id
     WHERE u.organization_id = ? AND b.status IN ('completed', 'no_show')`,
    req.orgId
  )
  const sessionsUpcoming = one(
    `SELECT COUNT(*) AS c FROM bookings b JOIN users u ON u.id = b.client_id
     WHERE u.organization_id = ? AND b.status = 'confirmed'`,
    req.orgId
  )

  const invoices = listOrgInvoices(req.orgId).map((i) => ({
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
  }))

  const runRate = seatsUsed * org.seat_price_egp
  // Fewer than 5 members: any per-member average could point at one person, so hide it.
  const smallCohort = seatsUsed < MIN_COHORT

  res.json({
    data: {
      organizationName: org.name,
      status: org.status,
      approvalStatus: org.approval_status,
      seatPriceEgp: org.seat_price_egp,
      seatLimit: org.seat_limit,
      seatsUsed,
      // How the bill is worked out, and where this month stands (seat-days, not head count).
      calculation: {
        method: 'seat_days',
        currentMonth: currentMonthEstimate(req.orgId, org.seat_price_egp, seatsUsed),
      },
      monthlyRunRateEgp: runRate,
      maxMonthlyEgp: org.seat_limit * org.seat_price_egp,
      totals: {
        invoicedEgp: invoices.reduce((a, i) => a + i.amountEgp, 0),
        paidEgp: invoices.filter((i) => i.status === 'paid').reduce((a, i) => a + i.amountEgp, 0),
        unpaidEgp: invoices.filter((i) => i.status === 'issued').reduce((a, i) => a + i.amountEgp, 0),
      },
      usage: {
        activeMembersLast7Days: smallCohort ? null : activeMembers,
        sessionsDelivered,
        sessionsUpcoming,
        costPerActiveMemberEgp: smallCohort || activeMembers === 0 ? null : Math.round(runRate / activeMembers),
        suppressed: smallCohort,
      },
      invoices,
    },
  })
})

/**
 * GET /api/org/stats
 * Aggregate counts only. No clinical details, no names, no member IDs.
 */
router.get('/stats', (req, res) => {
  const org = db.prepare('SELECT seat_limit FROM organizations WHERE id = ?').get(req.orgId)
  if (!org) {
    return res.status(404).json({
      error: { code: 'ORGANIZATION_NOT_FOUND', message: 'Organization not found.' },
    })
  }

  const seatLimit = org.seat_limit

  // Total members / seats used (only role 'client' uses seats)
  const totalMembersRow = db
    .prepare("SELECT COUNT(*) AS count FROM users WHERE organization_id = ? AND role = 'client'")
    .get(req.orgId)
  const totalMembers = totalMembersRow?.count ?? 0
  const seatsUsed = totalMembers
  const seatsRemaining = Math.max(0, seatLimit - seatsUsed)

  // Members with at least one active assignment
  const assignedRow = db
    .prepare(`
      SELECT COUNT(DISTINCT ct.client_id) AS count
      FROM care_team ct
      JOIN users u ON u.id = ct.client_id
      WHERE u.organization_id = ? AND u.role = 'client' AND ct.status = 'active'
    `)
    .get(req.orgId)
  const membersWithAssignment = assignedRow?.count ?? 0
  const membersWithoutAssignment = Math.max(0, totalMembers - membersWithAssignment)

  // Active members in the last 7 days
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const activeMembersRow = db
    .prepare(`
      SELECT COUNT(*) AS count
      FROM users
      WHERE organization_id = ? AND role = 'client' AND last_active_at IS NOT NULL AND last_active_at >= ?
    `)
    .get(req.orgId, sevenDaysAgo)
  const activeMembersLast7Days = activeMembersRow?.count ?? 0

  // Plans updated or created in the last 7 days for members of this org
  const plansRow = db
    .prepare(`
      SELECT COUNT(p.id) AS count
      FROM plans p
      JOIN users u ON u.id = p.client_id
      WHERE u.organization_id = ? AND p.status = 'active' AND (
        (p.updated_at IS NOT NULL AND p.updated_at >= ?) OR
        (p.created_at IS NOT NULL AND p.created_at >= ?)
      )
    `)
    .get(req.orgId, sevenDaysAgo, sevenDaysAgo)
  const plansUpdatedLast7Days = plansRow?.count ?? 0

  // Active assignments by field
  const fieldCounts = db
    .prepare(`
      SELECT s.type, COUNT(*) AS count
      FROM care_team ct
      JOIN users u ON u.id = ct.client_id
      JOIN specialists s ON s.user_id = ct.specialist_id
      WHERE u.organization_id = ? AND ct.status = 'active'
      GROUP BY s.type
    `)
    .all(req.orgId)

  const assignmentsByField = {
    move: 0,
    eat: 0,
    recover: 0,
  }

  for (const row of fieldCounts) {
    if (row.type === 'trainer') assignmentsByField.move = row.count
    else if (row.type === 'nutritionist') assignmentsByField.eat = row.count
    else if (row.type === 'physical_therapist') assignmentsByField.recover = row.count
  }

  // Anything under MIN_COHORT members is too few to say anything about without pointing at a
  // person (one active member, one plan, one physical-therapy assignment). Same rule as
  // /billing and the analytics. Seat counts are billing facts, not behaviour, and stay.
  const smallCohort = totalMembers < MIN_COHORT
  const assignmentsHidden = smallCohort || hideSmall(membersWithAssignment) === null
  const stats = {
    totalMembers,
    seatsUsed,
    seatLimit,
    seatsRemaining,
    // Shown together or not at all: either one alone gives the other away.
    membersWithAssignment: assignmentsHidden ? null : membersWithAssignment,
    membersWithoutAssignment: assignmentsHidden || hideSmall(membersWithoutAssignment) === null ? null : membersWithoutAssignment,
    activeMembersLast7Days: smallCohort ? null : hideSmall(activeMembersLast7Days),
    plansUpdatedLast7Days: smallCohort ? null : hideSmall(plansUpdatedLast7Days),
    assignmentsByField: {
      move: smallCohort ? null : hideSmall(assignmentsByField.move),
      eat: smallCohort ? null : hideSmall(assignmentsByField.eat),
      recover: smallCohort ? null : hideSmall(assignmentsByField.recover),
    },
    suppressed: smallCohort,
    minCohort: MIN_COHORT,
  }

  res.json({
    data: {
      ...stats,
      stats,
    },
  })
})

export default router

