// auth.js — JWT verification middleware.
//
// Reads the Authorization header, verifies the token, and attaches the
// decoded payload to req.user so route handlers know who is calling.
// Also updates last_active_at on the user row as noted in the schema.
//
// Usage:
//   import { requireAuth } from './middleware/auth.js'
//   router.get('/me', requireAuth, handler)

import jwt from 'jsonwebtoken'
import db from '../db/connection.js'

// Account-security columns. There are no migrations, so a database made before they existed gets them
// here, the first time this module loads (every authenticated route imports it). schema.sql has them too.
//   token_version        a JWT is only valid while its `tv` claim equals this; bumped on password change/reset
//   must_change_password 1 = the user has a temporary password and may do nothing but change it
function ensureAuthColumns() {
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name))
  if (!cols.has('token_version')) db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0')
  if (!cols.has('must_change_password')) db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0')
}
ensureAuthColumns()

// A user who must change a temporary password can reach only these (matched on the path, no query).
const PASSWORD_CHANGE_ALLOWED = new Set(['/api/auth/me', '/api/account/password'])

// last_active_at is written at most once a minute per user (it was a DB write on every request).
const LAST_SEEN_EVERY_MS = 60 * 1000
const lastSeenWrite = new Map() // userId -> ms of the last write
function touchLastActive(userId) {
  const now = Date.now()
  const last = lastSeenWrite.get(userId)
  if (last !== undefined && now - last < LAST_SEEN_EVERY_MS) return
  lastSeenWrite.set(userId, now)
  try {
    db.prepare("UPDATE users SET last_active_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(userId)
  } catch {
    // best effort
  }
}

const USER_COLUMNS = 'id, name, email, role, status, organization_id, token_version, must_change_password'

export function requireAuth(req, res, next) {
  // The header should look like: Authorization: Bearer <token>
  const header = req.headers.authorization ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null

  if (!token) {
    return res.status(401).json({
      error: { code: 'MISSING_TOKEN', message: 'Authentication token required.' },
    })
  }

  try {
    // jwt.verify throws if the token is expired, tampered with, or signed with
    // a different secret. The decoded payload contains { sub: userId, role }.
    const payload = jwt.verify(token, process.env.JWT_SECRET)

    // Check if the user exists and is not suspended
    const user = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(payload.sub)
    if (!user) {
      return res.status(401).json({
        error: { code: 'USER_NOT_FOUND', message: 'User no longer exists.' },
      })
    }

    // A token signed before the last password change or reset is no longer good.
    if ((payload.tv ?? 0) !== user.token_version) {
      return res.status(401).json({
        error: { code: 'TOKEN_REVOKED', message: 'Your session has ended. Please log in again.' },
      })
    }

    if (user.status === 'suspended') {
      return res.status(403).json({
        error: { code: 'ACCOUNT_SUSPENDED', message: 'Your account has been suspended.' },
      })
    }

    // A temporary password (set by someone else) must be replaced before anything else works.
    if (user.must_change_password && !PASSWORD_CHANGE_ALLOWED.has(req.originalUrl.split('?')[0])) {
      return res.status(403).json({
        error: { code: 'PASSWORD_CHANGE_REQUIRED', message: 'You must choose a new password before continuing.' },
      })
    }

    // Attach a clean user object so downstream handlers don't need to know the
    // JWT internals. sub is the standard JWT "subject" claim (the user's id).
    req.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      organizationId: user.organization_id || null,
    }

    // Update last_active_at timestamp (best effort). The app polls /api/notifications every
    // minute in the background; that is a tab being open, not a person using the product,
    // so it must not count as activity (it made every "active in 7 days" stat meaningless).
    const isBackgroundPoll = req.method === 'GET' && req.originalUrl.split('?')[0] === '/api/notifications'
    if (!isBackgroundPoll) {
      touchLastActive(user.id)
    }

    next()
  } catch {
    return res.status(401).json({
      error: { code: 'INVALID_TOKEN', message: 'Token is invalid or expired.' },
    })
  }
}

export function optionalAuth(req, res, next) {
  const header = req.headers.authorization ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null

  if (!token) {
    req.user = null
    return next()
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET)
    const user = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(payload.sub)
    if (user && user.status !== 'suspended' && (payload.tv ?? 0) === user.token_version && !user.must_change_password) {
      req.user = {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        organizationId: user.organization_id || null,
      }
    } else {
      req.user = null
    }
  } catch {
    req.user = null
  }
  next()
}

export { requireOrgAdmin } from './requireOrgAdmin.js'

