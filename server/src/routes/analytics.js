// analytics.js — exposes the analytics engine (server/src/analytics) over HTTP.
//
// GET /api/analytics?range=7d|30d|90d (or from=&to=)
//   admin / finance : platform-wide by default; ?scope=all|b2c|b2b|organization&orgId=
//   org_admin       : always their own organization (any scope/orgId in the query is ignored)
//
// The engine already enforces the privacy rules (cohorts under 5 are suppressed and no
// clinical field can appear in a payload), so org admins get engagement numbers only.

import { Router } from 'express'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { getAnalytics } from '../analytics/metrics.js'

const router = Router()

router.use(requireAuth, requireRole('admin', 'finance', 'org_admin'))

router.get('/', (req, res) => {
  let scope
  if (req.user.role === 'org_admin') {
    if (!req.user.organizationId) {
      return res.status(403).json({ error: { code: 'NO_ORGANIZATION', message: 'Account is not associated with an organization.' } })
    }
    scope = { type: 'organization', orgId: req.user.organizationId }
  } else {
    const type = ['all', 'b2c', 'b2b', 'organization'].includes(req.query.scope) ? req.query.scope : 'all'
    scope = { type }
    if (type === 'organization') {
      const orgId = Number(req.query.orgId)
      if (!orgId || !db.prepare('SELECT 1 FROM organizations WHERE id = ?').get(orgId)) {
        return res.status(404).json({ error: { code: 'ORGANIZATION_NOT_FOUND', message: 'Organization not found.' } })
      }
      scope.orgId = orgId
    }
  }

  try {
    const data = getAnalytics(scope, { range: req.query.range, from: req.query.from, to: req.query.to }, db)
    res.json({ data })
  } catch (err) {
    // Bad dates / oversized ranges are the caller's mistake, not a server fault.
    if (/date|range|Invalid/i.test(err.message)) {
      return res.status(400).json({ error: { code: 'INVALID_RANGE', message: err.message } })
    }
    throw err
  }
})

export default router
