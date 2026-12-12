// account.js — the logged-in user manages their own account (any role).
//
// GET /api/account                      user + specialist profile (if any)
// PUT /api/account                      change name / email (a new email needs the current password)
// PUT /api/account/password             change password (needs the current one; ends every other session)
// PUT /api/account/specialist-profile   specialist edits bio, rate, city ...

import { Router } from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { createAttemptLimiter, tooManyAttempts } from '../utils/rateLimit.js'

const router = Router()
router.use(requireAuth)

// Wrong `currentPassword` guesses (email change and password change share one budget):
// 5 per user per 15 minutes, so a stolen token cannot be used to guess the password.
const passwordGuessLimiter = createAttemptLimiter({ max: 5, windowMs: 15 * 60 * 1000 })

function loadSpecialist(userId) {
  const s = db.prepare('SELECT * FROM specialists WHERE user_id = ?').get(userId)
  if (!s) return null
  return {
    type: s.type,
    credentials: s.credentials,
    bio: s.bio,
    city: s.city,
    yearsExperience: s.years_experience,
    languages: s.languages,
    focusTags: s.focus_tags ? s.focus_tags.split(',') : [],
    rateEgp: s.rate_egp,
    approvalStatus: s.approval_status,
  }
}

router.get('/', (req, res) => {
  const user = db.prepare('SELECT id, name, email, role, organization_id, created_at FROM users WHERE id = ?').get(req.user.id)
  res.json({
    data: {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        organizationId: user.organization_id || null,
        createdAt: user.created_at,
      },
      specialist: loadSpecialist(user.id),
    },
  })
})

const updateAccountSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required.').max(80).optional(),
    email: z.string().trim().email('Valid email address required.').optional(),
    // Required only when the email actually changes.
    currentPassword: z.string().min(1).max(200).optional(),
  })
  .refine((v) => v.name !== undefined || v.email !== undefined, 'Nothing to update.')

/** Checks the caller's current password, counting failures. Returns an error response body or null when it is right. */
function checkCurrentPassword(userId, password) {
  const key = `pw:${userId}`
  const wait = passwordGuessLimiter.retryAfter(key)
  if (wait) return { status: 429, wait }
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId)
  if (!password || !row || !bcrypt.compareSync(password, row.password_hash)) {
    passwordGuessLimiter.hit(key)
    return {
      status: 400,
      body: { error: { code: 'WRONG_PASSWORD', message: 'Your current password is incorrect.', fields: { currentPassword: 'Incorrect password' } } },
    }
  }
  passwordGuessLimiter.reset(key)
  return null
}

router.put('/', validate(updateAccountSchema), (req, res) => {
  const { name, currentPassword } = req.body
  const email = req.body.email
  const emailChanges = email !== undefined && email.toLowerCase() !== String(req.user.email).toLowerCase()

  if (emailChanges) {
    // The e-mail is where password resets go: changing it needs proof that the person at the keyboard knows the password.
    if (!currentPassword) {
      return res.status(400).json({
        error: { code: 'PASSWORD_REQUIRED', message: 'Enter your current password to change your email.', fields: { currentPassword: 'Required' } },
      })
    }
    const bad = checkCurrentPassword(req.user.id, currentPassword)
    if (bad?.status === 429) return tooManyAttempts(res, bad.wait)
    if (bad) return res.status(bad.status).json(bad.body)

    const taken = db
      .prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?')
      .get(email, req.user.id)
    if (taken) {
      return res.status(409).json({
        error: { code: 'EMAIL_IN_USE', message: 'An account with this email already exists.', fields: { email: 'Already in use' } },
      })
    }
  }

  db.prepare('UPDATE users SET name = COALESCE(?, name), email = COALESCE(?, email) WHERE id = ?').run(
    name ?? null,
    emailChanges ? email : null,
    req.user.id
  )

  const user = db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(req.user.id)
  res.json({ data: { user } })
})

const passwordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.'),
  newPassword: z.string().min(8, 'Password must be at least 8 characters long.'),
})

router.put('/password', validate(passwordSchema), (req, res) => {
  const { currentPassword, newPassword } = req.body

  const bad = checkCurrentPassword(req.user.id, currentPassword)
  if (bad?.status === 429) return tooManyAttempts(res, bad.wait)
  if (bad) return res.status(bad.status).json(bad.body)

  if (currentPassword === newPassword) {
    return res.status(400).json({
      error: { code: 'SAME_PASSWORD', message: 'Choose a password different from the current one.', fields: { newPassword: 'Must be different' } },
    })
  }

  // Bumping token_version ends every other session (a stolen token stops working). The caller gets a fresh token
  // so this session carries on. A temporary password (must_change_password) is replaced by this change.
  db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1, must_change_password = 0 WHERE id = ?').run(
    bcrypt.hashSync(newPassword, 10),
    req.user.id
  )
  const { token_version: tv } = db.prepare('SELECT token_version FROM users WHERE id = ?').get(req.user.id)
  const token = jwt.sign({ sub: req.user.id, role: req.user.role, tv }, process.env.JWT_SECRET, { expiresIn: '7d' })
  res.json({ data: { success: true, token, mustChangePassword: false } })
})

const specialistProfileSchema = z
  .object({
    bio: z.string().trim().max(1000).optional(),
    city: z.string().trim().max(60).optional(),
    // Never 0: a free session would be sold at 0 EGP. (Org specialists are paid by their organization and send no rate.)
    rateEgp: z.number().int().min(1, 'The session rate must be at least 1 EGP.').max(100000).optional(),
    yearsExperience: z.number().int().min(0).max(70).optional(),
    languages: z.string().trim().max(120).optional(),
    focusTags: z.array(z.string().trim().min(1)).max(10).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.')

router.put('/specialist-profile', requireRole('specialist'), validate(specialistProfileSchema), (req, res) => {
  const { bio, city, rateEgp, yearsExperience, languages, focusTags } = req.body

  // Organization specialists are paid by their organization, so they cannot price sessions.
  // Sending back the rate they already have (older clients always did) is not a change.
  if (rateEgp !== undefined && req.user.organizationId) {
    const current = db.prepare('SELECT rate_egp FROM specialists WHERE user_id = ?').get(req.user.id)
    if (current?.rate_egp !== rateEgp) {
      return res.status(403).json({
        error: { code: 'ORG_SPECIALIST_RATE', message: 'Organization specialists are paid by their organization and cannot set a session rate.' },
      })
    }
  }

  db.prepare(
    `UPDATE specialists SET
       bio = COALESCE(?, bio),
       city = COALESCE(?, city),
       rate_egp = COALESCE(?, rate_egp),
       years_experience = COALESCE(?, years_experience),
       languages = COALESCE(?, languages),
       focus_tags = COALESCE(?, focus_tags)
     WHERE user_id = ?`
  ).run(
    bio ?? null,
    city ?? null,
    rateEgp ?? null,
    yearsExperience ?? null,
    languages ?? null,
    focusTags ? focusTags.join(',') : null,
    req.user.id
  )

  res.json({ data: { specialist: loadSpecialist(req.user.id) } })
})

export default router
