// auth.js — Authentication routes: register, login, me.
//
// All endpoints adhere to the spec:
// - POST /api/auth/register (public)
// - POST /api/auth/login    (public)
// - GET  /api/auth/me       (authenticated, any role)

import { randomInt } from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import db from '../db/connection.js'
import { validate } from '../middleware/validate.js'
import { requireAuth } from '../middleware/auth.js'
import { createAttemptLimiter, tooManyAttempts } from '../utils/rateLimit.js'
import { notify } from '../services/notify.js'

const router = Router()

// 10 wrong passwords per e-mail+IP every 15 minutes; 30 sign-ups per IP per hour.
const loginLimiter = createAttemptLimiter({ max: 10, windowMs: 15 * 60 * 1000 })
const signupLimiter = createAttemptLimiter({ max: 30, windowMs: 60 * 60 * 1000 })
// Password reset: every request counts (a request is the thing being limited, not a failure).
// 5 reset e-mails per address per hour, 20 per IP per hour, 10 reset attempts per IP per 15 minutes.
const forgotEmailLimiter = createAttemptLimiter({ max: 5, windowMs: 60 * 60 * 1000 })
const forgotIpLimiter = createAttemptLimiter({ max: 20, windowMs: 60 * 60 * 1000 })
const resetLimiter = createAttemptLimiter({ max: 10, windowMs: 15 * 60 * 1000 })

// Compared against when the e-mail is unknown, so a login for a missing account takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('rebound-no-such-account', 10)

/**
 * Whether forgot-password may return the reset token in its response. Only for local demos without an
 * e-mail service: needs EXPOSE_RESET_TOKEN=true AND a non-production NODE_ENV. In production the flag is ignored.
 * Read at request time because .env is loaded after the route modules are imported.
 */
export function resetTokenExposed() {
  return process.env.EXPOSE_RESET_TOKEN === 'true' && process.env.NODE_ENV !== 'production'
}

/** Called once at startup (index.js): say so loudly if the demo flag is set where it must not be. */
export function warnUnsafeAuthConfig() {
  if (process.env.EXPOSE_RESET_TOKEN === 'true') {
    if (process.env.NODE_ENV === 'production') {
      console.warn('WARNING: EXPOSE_RESET_TOKEN=true is IGNORED in production. Reset tokens are never returned by the API. Remove it from .env.')
    } else {
      console.warn('Warning: EXPOSE_RESET_TOKEN=true returns password-reset tokens in API responses. Anyone who knows an email can take over that account. Local demos only.')
    }
  }
}

// ── Validation schemas ───────────────────────────────────────────────────────

const documentSchema = z.object({
  name: z.string().trim().min(1),
  size: z.string().trim().optional(),
  type: z.string().trim().optional(),
  url: z.string().trim().optional(),
})

const packageSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().optional(),
  sessionsCount: z.number().int().min(1).max(52),
  priceEgp: z.number().int().min(1).max(100000),
})

const registerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.'),
  email: z.string().trim().email('Valid email address required.'),
  password: z.string().min(8, 'Password must be at least 8 characters long.'),
  role: z.enum(['client', 'specialist']).optional().default('client'),
  // Specialist-specific fields
  type: z.enum(['trainer', 'nutritionist', 'physical_therapist']).optional(),
  credentials: z.string().trim().optional(),
  city: z.string().trim().optional(),
  bio: z.string().trim().optional(),
  // A session is never free: 0 would let a specialist sell sessions for nothing. Leave it out to set it later.
  rateEgp: z.number().int().min(1).max(100000).optional(),
  yearsExperience: z.number().int().min(0).max(70).optional(),
  languages: z.string().trim().optional(),
  focusTags: z.union([z.string().trim(), z.array(z.string().trim())]).optional(),
  nationalId: z.string().trim().min(8).max(30).regex(/^[A-Za-z0-9 -]+$/, 'Letters, digits, spaces and dashes only.').optional(),
  syndicateId: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9 /-]+$/, 'Letters, digits, spaces, dashes and slashes only.').optional(),
  credentialDoc: z.string().trim().optional(),
  documents: z.union([z.string().trim(), z.array(documentSchema)]).optional(),
  packages: z.array(packageSchema).max(10).optional(),
})

const loginSchema = z.object({
  email: z.string().trim().email('Valid email address required.'),
  password: z.string().min(1, 'Password is required.'),
})

const registerOrgSchema = z.object({
  // Organization name can come as organizationName, orgName, or name (if adminName is present)
  organizationName: z.string().trim().min(1).optional(),
  orgName: z.string().trim().min(1).optional(),
  // Admin name can come as adminName or name
  adminName: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).optional(),
  // Email can come as email or adminEmail
  email: z.string().trim().email('Valid email address required.').optional(),
  adminEmail: z.string().trim().email('Valid email address required.').optional(),
  // Password can come as password or adminPassword
  password: z.string().min(8, 'Password must be at least 8 characters long.').optional(),
  adminPassword: z.string().min(8, 'Password must be at least 8 characters long.').optional(),
  type: z.enum(['company', 'university', 'gym', 'other']),
  seatLimit: z.coerce.number().int().min(1, 'Seat limit must be at least 1.').max(500, 'Seat limit cannot exceed 500.'),
}).refine((d) => Boolean(d.organizationName || d.orgName || (d.adminName ? d.name : undefined)), {
  message: 'Organization name is required.',
  path: ['organizationName'],
}).refine((d) => Boolean(d.adminName || (d.organizationName || d.orgName ? d.name : undefined)), {
  message: 'Admin name is required.',
  path: ['adminName'],
}).refine((d) => Boolean(d.email || d.adminEmail), {
  message: 'Admin email is required.',
  path: ['email'],
}).refine((d) => Boolean(d.password || d.adminPassword), {
  message: 'Admin password is required.',
  path: ['password'],
})

const joinSchema = z.object({
  inviteCode: z.string().trim().min(1, 'Invite code is required.'),
  name: z.string().trim().min(1, 'Name is required.'),
  email: z.string().trim().email('Valid email address required.'),
  password: z.string().min(8, 'Password must be at least 8 characters long.'),
})

// ── Helpers ─────────────────────────────────────────────────────────────────

// 8-character invite code (uppercase letters and digits, excluding 0, O, 1, I)
export function generateInviteCode() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
  let code = ''
  for (let i = 0; i < 8; i++) {
    code += chars.charAt(randomInt(chars.length))
  }
  return code
}

function buildOrganizationPayload(orgId, role) {
  if (!orgId) return null
  const org = db.prepare('SELECT id, name, type, logo_url, invite_code, seat_limit FROM organizations WHERE id = ?').get(orgId)
  if (!org) return null

  if (role === 'org_admin') {
    const seatsUsedRow = db.prepare("SELECT COUNT(*) AS count FROM users WHERE organization_id = ? AND role = 'client'").get(org.id)
    return {
      id: org.id,
      name: org.name,
      type: org.type,
      logoUrl: org.logo_url || null,
      inviteCode: org.invite_code,
      seatLimit: org.seat_limit,
      seatsUsed: seatsUsedRow?.count ?? 0,
    }
  }

  if (role === 'client') {
    return {
      id: org.id,
      name: org.name,
      type: org.type,
      logoUrl: org.logo_url || null,
      sponsored: true,
    }
  }

  // Org specialists or other org accounts
  return {
    id: org.id,
    name: org.name,
    type: org.type,
    logoUrl: org.logo_url || null,
  }
}

// Government and licence numbers are never sent back in full: the last four characters are enough to recognise them.
export function maskId(value) {
  const v = String(value ?? '').trim()
  if (!v) return null
  return v.length <= 4 ? '*'.repeat(v.length) : `${'*'.repeat(v.length - 4)}${v.slice(-4)}`
}

function buildUserPayload(user) {
  const result = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    organizationId: user.organization_id || null,
    organization: buildOrganizationPayload(user.organization_id, user.role),
    createdAt: user.created_at,
    lastActiveAt: user.last_active_at,
    // true = temporary password: the app shows only the change-password screen until it is replaced
    mustChangePassword: Boolean(user.must_change_password),
  }

  if (user.role === 'client') {
    const profile = db.prepare('SELECT onboarding_completed FROM client_profiles WHERE user_id = ?').get(user.id)
    result.onboardingCompleted = profile ? Boolean(profile.onboarding_completed) : false
  } else if (user.role === 'specialist') {
    const specialist = db.prepare(
      `SELECT type, approval_status, photo_url, city, rate_egp, credentials, bio,
              focus_tags, years_experience, languages, national_id, syndicate_id, documents
       FROM specialists WHERE user_id = ?`
    ).get(user.id)
    if (specialist) {
      result.type = specialist.type
      result.approvalStatus = specialist.approval_status
      result.photoUrl = specialist.photo_url
      result.city = specialist.city
      result.rateEgp = specialist.rate_egp
      result.credentials = specialist.credentials
      result.bio = specialist.bio
      result.focusTags = specialist.focus_tags ? specialist.focus_tags.split(',').map((t) => t.trim()) : []
      result.yearsExperience = specialist.years_experience
      result.languages = specialist.languages
      result.nationalId = maskId(specialist.national_id)
      result.syndicateId = maskId(specialist.syndicate_id)
      try {
        result.documents = specialist.documents ? JSON.parse(specialist.documents) : []
      } catch {
        result.documents = []
      }
    }
  }

  return result
}

// Helper to sign 7-day JWT tokens
// `tv` is the user's token_version: the token stops working once a password change or reset bumps it.
function signToken(userId, role, tokenVersion = 0) {
  return jwt.sign({ sub: userId, role, tv: tokenVersion }, process.env.JWT_SECRET, { expiresIn: '7d' })
}

// ── Routes ──────────────────────────────────────────────────────────────────

/**
 * POST /api/auth/register
 * Creates a new user. Role defaults to 'client'.
 * Specialists require type and credentials, and start with approval_status = 'pending'.
 */
router.post('/register', validate(registerSchema), (req, res) => {
  const wait = signupLimiter.retryAfter(req.ip)
  if (wait) return tooManyAttempts(res, wait)
  signupLimiter.hit(req.ip)
  const {
    name,
    email,
    password,
    role,
    type,
    credentials,
    city,
    bio,
    rateEgp,
    yearsExperience,
    languages,
    focusTags,
    nationalId,
    syndicateId,
    credentialDoc,
    documents,
    packages,
  } = req.body

  // Check if email already in use (case-insensitive)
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

  // Validate specialist-specific requirements
  const safeRole = role === 'specialist' ? 'specialist' : 'client'
  if (safeRole === 'specialist') {
    const fields = {}
    if (!type) fields.type = 'Specialist type is required (trainer, nutritionist, physical_therapist).'
    if (!credentials) fields.credentials = 'Credentials or qualifications are required for specialist registration.'
    if (Object.keys(fields).length > 0) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Missing specialist fields.', fields },
      })
    }
  }

  // Hash password using bcrypt (cost 10 as specified in spec)
  const passwordHash = bcrypt.hashSync(password, 10)

  // Insert user and corresponding profile/specialist row in a single transaction
  const createUserTransaction = db.transaction(() => {
    const userResult = db
      .prepare('INSERT INTO users (name, email, password_hash, role, organization_id) VALUES (?, ?, ?, ?, NULL)')
      .run(name, email, passwordHash, safeRole)
    const userId = Number(userResult.lastInsertRowid)

    if (safeRole === 'client') {
      db.prepare('INSERT INTO client_profiles (user_id) VALUES (?)').run(userId)
    } else if (safeRole === 'specialist') {
      const normalizedFocusTags = Array.isArray(focusTags)
        ? focusTags.join(',')
        : (focusTags || null)
      const docsJson = documents
        ? (typeof documents === 'string' ? documents : JSON.stringify(documents))
        : null
      const primaryDoc = credentialDoc || (Array.isArray(documents) && documents[0]?.name ? documents[0].name : null)

      db.prepare(
        `INSERT INTO specialists (
          user_id, type, credentials, bio, focus_tags, city,
          years_experience, languages, rate_egp, approval_status,
          credential_doc, national_id, syndicate_id, documents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
      ).run(
        userId,
        type,
        credentials,
        bio || null,
        normalizedFocusTags,
        city || 'Cairo',
        yearsExperience || 0,
        languages || 'Arabic,English',
        rateEgp || 0, // 0 = not set yet: approval is blocked until the specialist sets a rate
        primaryDoc,
        nationalId || null,
        syndicateId || null,
        docsJson
      )

      if (Array.isArray(packages) && packages.length > 0) {
        const insertPkg = db.prepare(
          `INSERT INTO specialist_packages (specialist_id, name, description, sessions_count, price_egp)
           VALUES (?, ?, ?, ?, ?)`
        )
        for (const pkg of packages) {
          insertPkg.run(userId, pkg.name, pkg.description || null, pkg.sessionsCount, pkg.priceEgp)
        }
      }
    }

    return db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
  })

  const newUser = createUserTransaction()
  const token = signToken(newUser.id, newUser.role, newUser.token_version)
  const userPayload = buildUserPayload(newUser)

  res.status(201).json({
    data: {
      token,
      user: userPayload,
      organization: userPayload.organization,
    },
  })
})

/**
 * POST /api/auth/login
 * Validates email and password, updates last_active_at, returns JWT and user info.
 */
router.post('/login', validate(loginSchema), (req, res) => {
  const { email, password } = req.body

  const limitKey = `${req.ip}|${email.toLowerCase()}`
  const wait = loginLimiter.retryAfter(limitKey)
  if (wait) return tooManyAttempts(res, wait)

  const user = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(email)

  // Always run bcrypt, against a dummy hash when the e-mail is unknown, so timing does not reveal which e-mails exist.
  const passwordOk = bcrypt.compareSync(password, user ? user.password_hash : DUMMY_HASH)
  if (!user || !passwordOk) {
    loginLimiter.hit(limitKey) // only failures count
    return res.status(401).json({
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
    })
  }

  if (user.status === 'suspended') {
    return res.status(403).json({
      error: { code: 'ACCOUNT_SUSPENDED', message: 'Your account has been suspended.' },
    })
  }

  loginLimiter.reset(limitKey)

  // Update last_active_at
  db.prepare("UPDATE users SET last_active_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(user.id)
  user.last_active_at = new Date().toISOString()

  const token = signToken(user.id, user.role, user.token_version)
  const userPayload = buildUserPayload(user)

  res.json({
    data: {
      token,
      user: userPayload,
      organization: userPayload.organization,
    },
  })
})

/**
 * POST /api/auth/register-org
 * Creates organization and org_admin in one transaction.
 * Generates unique 8-character invite code (no look-alike characters).
 * org_admin does not use a seat and does not get a client_profile.
 */
router.post('/register-org', validate(registerOrgSchema), (req, res) => {
  const wait = signupLimiter.retryAfter(req.ip)
  if (wait) return tooManyAttempts(res, wait)
  signupLimiter.hit(req.ip)

  const orgName = req.body.organizationName || req.body.orgName || (req.body.adminName ? req.body.name : '')
  const adminName = req.body.adminName || (req.body.organizationName || req.body.orgName ? req.body.name : '')
  const email = req.body.email || req.body.adminEmail
  const password = req.body.password || req.body.adminPassword
  const { type, seatLimit } = req.body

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

  const passwordHash = bcrypt.hashSync(password, 10)

  const registerOrgTx = db.transaction(() => {
    let inviteCode = generateInviteCode()
    let attempts = 0
    while (db.prepare('SELECT id FROM organizations WHERE invite_code = ?').get(inviteCode)) {
      inviteCode = generateInviteCode()
      attempts++
      if (attempts > 20) throw new Error('Could not generate unique invite code.')
    }

    const orgRes = db
      // Public sign-up is never trusted: the organization is 'pending' until a platform admin approves it.
      .prepare("INSERT INTO organizations (name, type, invite_code, seat_limit, approval_status) VALUES (?, ?, ?, ?, 'pending')")
      .run(orgName, type, inviteCode, seatLimit)
    const orgId = Number(orgRes.lastInsertRowid)

    const userRes = db
      .prepare('INSERT INTO users (name, email, password_hash, role, organization_id) VALUES (?, ?, ?, ?, ?)')
      .run(adminName, email, passwordHash, 'org_admin', orgId)
    const userId = Number(userRes.lastInsertRowid)

    return db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
  })

  const newUser = registerOrgTx()
  const token = signToken(newUser.id, newUser.role)
  const userPayload = buildUserPayload(newUser)

  res.status(201).json({
    data: {
      token,
      user: userPayload,
      organization: userPayload.organization,
    },
  })
})

/**
 * POST /api/auth/join
 * Registers member using an organization invite code.
 * Re-counts seats, rejects if full. Creates user as role 'client' with organization_id,
 * inserts client_profiles row, and creates sponsored subscription.
 */
router.post('/join', validate(joinSchema), (req, res) => {
  // Throttled per IP so invite codes cannot be guessed by brute force.
  const wait = signupLimiter.retryAfter(req.ip)
  if (wait) return tooManyAttempts(res, wait)
  signupLimiter.hit(req.ip)

  const { name, email, password, inviteCode } = req.body
  const code = String(inviteCode || '').trim().toUpperCase()

  const org = db
    .prepare('SELECT id, name, type, logo_url, invite_code, seat_limit, status, approval_status FROM organizations WHERE UPPER(invite_code) = ?')
    .get(code)

  if (!org) {
    return res.status(404).json({
      error: { code: 'ORGANIZATION_NOT_FOUND', message: 'Invalid organization invite code.' },
    })
  }

  // Not vetted yet (or turned down): it has no members and sponsors nothing.
  if (org.approval_status && org.approval_status !== 'approved') {
    return res.status(403).json({
      error: { code: 'ORGANIZATION_NOT_APPROVED', message: 'This organization is not accepting members yet. Please check back soon.' },
    })
  }

  if (org.status === 'suspended') {
    return res.status(403).json({
      error: { code: 'ORGANIZATION_SUSPENDED', message: 'This organization is not accepting new members right now.' },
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

  const passwordHash = bcrypt.hashSync(password, 10)

  const joinTx = db.transaction(() => {
    // Re-count seats inside transaction (only role 'client' uses seats)
    const seatsUsedRow = db
      .prepare("SELECT COUNT(*) AS count FROM users WHERE organization_id = ? AND role = 'client'")
      .get(org.id)
    const seatsUsed = seatsUsedRow?.count ?? 0

    if (seatsUsed >= org.seat_limit) {
      const err = new Error('No seats left in this organization.')
      err.code = 'SEATS_FULL'
      throw err
    }

    const userRes = db
      .prepare('INSERT INTO users (name, email, password_hash, role, organization_id) VALUES (?, ?, ?, ?, ?)')
      .run(name, email, passwordHash, 'client', org.id)
    const userId = Number(userRes.lastInsertRowid)

    // Create client_profiles row (member still goes through normal onboarding afterwards)
    db.prepare('INSERT INTO client_profiles (user_id) VALUES (?)').run(userId)

    // Insert sponsored subscription (price_egp = 0, source = 'organization')
    const ref = `ORG-${org.invite_code}-${userId}`
    db.prepare(`
      INSERT INTO subscriptions (client_id, plan_name, price_egp, method, status, source, reference)
      VALUES (?, 'Organization sponsored', 0, 'card', 'active', 'organization', ?)
    `).run(userId, ref)

    return db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
  })

  let newUser
  try {
    newUser = joinTx()
  } catch (err) {
    if (err.code === 'SEATS_FULL' || err.code === 'ORGANIZATION_SEATS_FULL') {
      return res.status(409).json({
        error: { code: 'SEATS_FULL', message: err.message },
      })
    }
    throw err
  }

  // Let the org's admins know someone took a seat.
  const orgAdmins = db.prepare("SELECT id FROM users WHERE organization_id = ? AND role = 'org_admin'").all(org.id)
  for (const a of orgAdmins) {
    notify(a.id, 'member_joined', 'A new member joined', `${newUser.name} joined with your invite code. Assign them a specialist.`, '/app/org/members')
  }

  const token = signToken(newUser.id, newUser.role)
  const userPayload = buildUserPayload(newUser)

  res.status(201).json({
    data: {
      token,
      user: userPayload,
      organization: userPayload.organization,
    },
  })
})

// ── Password reset ──────────────────────────────────────────────────────────
// There is no email service in this project, so the reset token is a signed,
// short-lived JWT. It embeds part of the CURRENT password hash, which makes it
// single-use: once the password changes, the token stops validating.
// The token is never logged and never returned by the API, with one exception: local demos
// (no e-mail service) may set EXPOSE_RESET_TOKEN=true, and only outside production (see resetTokenExposed).
// A real deployment must send the token by e-mail from here.

const forgotSchema = z.object({ email: z.string().trim().email('Valid email address required.') })
const resetSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(8, 'Password must be at least 8 characters long.'),
})

router.post('/forgot-password', validate(forgotSchema), (req, res) => {
  const emailKey = req.body.email.toLowerCase()
  const wait = Math.max(forgotIpLimiter.retryAfter(req.ip), forgotEmailLimiter.retryAfter(emailKey))
  if (wait) return tooManyAttempts(res, wait)
  forgotIpLimiter.hit(req.ip)
  forgotEmailLimiter.hit(emailKey)

  const user = db.prepare('SELECT id, email, password_hash, status FROM users WHERE email = ? COLLATE NOCASE').get(req.body.email)
  const data = { message: 'If that email exists, a reset link has been sent.' }

  if (user && user.status !== 'suspended') {
    const resetToken = jwt.sign(
      { sub: user.id, purpose: 'reset', h: user.password_hash.slice(-12) },
      process.env.JWT_SECRET,
      { expiresIn: '30m' }
    )
    // TODO(e-mail): deliver `resetToken` to user.email here. Until a mailer exists nothing sends it.
    if (resetTokenExposed()) {
      data.resetToken = resetToken
      console.log(`[password reset] demo token for ${user.email}: ${resetToken}`)
    }
  }

  // Same response whether or not the account exists, so emails cannot be probed.
  res.json({ data })
})

router.post('/reset-password', validate(resetSchema), (req, res) => {
  const wait = resetLimiter.retryAfter(req.ip)
  if (wait) return tooManyAttempts(res, wait)
  resetLimiter.hit(req.ip)

  const invalid = () =>
    res.status(400).json({ error: { code: 'INVALID_RESET_TOKEN', message: 'This reset link is invalid or has expired.' } })

  let payload
  try {
    payload = jwt.verify(req.body.token, process.env.JWT_SECRET)
  } catch {
    return invalid()
  }
  if (payload.purpose !== 'reset') return invalid()

  const user = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(payload.sub)
  if (!user || user.password_hash.slice(-12) !== payload.h) return invalid()

  // The new password ends every session signed in with the old one, and a temporary password is gone.
  db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1, must_change_password = 0 WHERE id = ?').run(
    bcrypt.hashSync(req.body.newPassword, 10),
    user.id
  )
  res.json({ data: { success: true } })
})

/**
 * GET /api/auth/me
 * Returns the currently authenticated user with role-specific profile details.
 */
router.get('/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT id, name, email, role, status, organization_id, must_change_password, last_active_at, created_at FROM users WHERE id = ?').get(req.user.id)

  if (!user) {
    return res.status(404).json({
      error: { code: 'USER_NOT_FOUND', message: 'User not found.' },
    })
  }

  const userPayload = buildUserPayload(user)

  res.json({
    data: {
      user: userPayload,
      organization: userPayload.organization,
    },
  })
})

export default router

