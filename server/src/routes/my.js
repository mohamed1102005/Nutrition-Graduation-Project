// my.js — Member/client personal routes.
//
// GET /api/my/specialists (client only): returns the active care team specialists
// supporting this member (platform or organization specialists).

import { Router } from 'express'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { getActiveSubscription } from '../services/subscriptions.js'
import { assignCareTeam, listOptions } from '../services/careTeam.js'
import { mapTypeToField } from './org.js'

const router = Router()

/**
 * GET /api/my/care-team/options?plan=Plus
 * What an individual client can choose from at checkout: per field the eligible platform
 * specialists (best match first) and who they have now, plus the platform's suggestion in
 * `defaultChoices`. Starter (`pickOne`) lists trainers and dietitians but covers just one.
 */
router.get('/care-team/options', requireAuth, requireRole('client'), (req, res) => {
  const plan = String(req.query.plan ?? '')
  if (!['Starter', 'Plus', 'Full Team'].includes(plan)) {
    return res.status(400).json({ error: { code: 'INVALID_PLAN', message: "plan must be 'Starter', 'Plus' or 'Full Team'." } })
  }
  const user = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(req.user.id)
  if (user?.organization_id) {
    return res.status(409).json({
      error: { code: 'ORG_MEMBER', message: 'Your organization assigns your specialists.' },
    })
  }
  res.json({ data: listOptions(req.user.id, plan) })
})

/**
 * GET /api/my/specialists
 * Returns the authenticated client's active care_team specialists.
 *
 * Individuals pick (or accept the platform's suggestion for) their team at checkout. If a
 * specialist was released and nobody was free at that moment, this call fills the gap.
 * Also reports whether the client has a membership, so the page can say what happens next.
 */
router.get('/specialists', requireAuth, requireRole('client'), (req, res) => {
  const clientId = req.user.id

  const subscription = getActiveSubscription(clientId)
  if (subscription && subscription.source === 'self') {
    try {
      assignCareTeam(clientId, { planName: subscription.plan_name, fillOnly: true })
    } catch (err) {
      console.error('care team fill failed:', err.message)
    }
  }

  const rows = db
    .prepare(`
      SELECT
        s.user_id AS specialistId,
        u.name,
        s.type,
        s.photo_url AS photoUrl,
        s.bio,
        o.name AS orgName
      FROM care_team ct
      JOIN specialists s ON s.user_id = ct.specialist_id
      JOIN users u ON u.id = s.user_id
      LEFT JOIN organizations o ON o.id = s.organization_id
      WHERE ct.client_id = ? AND ct.status = 'active'
      ORDER BY ct.created_at ASC
    `)
    .all(clientId)

  const specialists = rows.map((s) => ({
    specialistId: s.specialistId,
    name: s.name,
    type: s.type,
    field: mapTypeToField(s.type),
    photoUrl: s.photoUrl || null,
    bio: s.bio || null,
    orgName: s.orgName || null,
  }))

  res.json({
    data: {
      specialists,
      hasMembership: Boolean(subscription),
      planName: subscription?.plan_name ?? null,
    },
  })
})

export default router
