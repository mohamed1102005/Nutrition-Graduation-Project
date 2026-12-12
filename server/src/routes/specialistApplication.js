// specialistApplication.js — a specialist's own view of their application.
//
//   GET  /api/specialist-application           -> { approvalStatus, rejectionReason, reviewedAt, documents, rateEgp }
//   POST /api/specialist-application/resubmit  -> a rejected specialist goes back to 'pending'
//
// The rejection reason an admin writes lives in specialists.rejection_reason; this is how the
// waiting-for-approval page reads it (there is no email service to send it).

import { Router } from 'express'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { recordAudit } from '../services/adminAudit.js'

const router = Router()
router.use(requireAuth, requireRole('specialist'))

function readApplication(userId) {
  const row = db
    .prepare(
      `SELECT approval_status, rejection_reason, reviewed_at, rate_egp, organization_id, documents, credential_doc
       FROM specialists WHERE user_id = ?`
    )
    .get(userId)
  if (!row) return null

  const documents = []
  if (row.documents) {
    try {
      const parsed = JSON.parse(row.documents)
      if (Array.isArray(parsed)) {
        for (const d of parsed) {
          const name = typeof d === 'string' ? d : d?.name
          if (typeof name === 'string' && name.trim()) documents.push({ name: name.trim(), size: d?.size ?? null })
        }
      }
    } catch {
      // not JSON: ignore
    }
  }
  if (documents.length === 0 && row.credential_doc?.trim()) documents.push({ name: row.credential_doc.trim(), size: null })

  return {
    approvalStatus: row.approval_status,
    rejectionReason: row.approval_status === 'rejected' ? row.rejection_reason : null,
    reviewedAt: row.reviewed_at,
    rateEgp: row.rate_egp,
    // A platform specialist cannot be approved without a session rate: tell them what blocks them.
    needsRate: !row.organization_id && !(row.rate_egp > 0),
    organizationSpecialist: Boolean(row.organization_id),
    documents,
  }
}

router.get('/', (req, res) => {
  const application = readApplication(req.user.id)
  if (!application) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Specialist profile not found.' } })
  }
  res.json({ data: { application } })
})

router.post('/resubmit', (req, res) => {
  const application = readApplication(req.user.id)
  if (!application) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Specialist profile not found.' } })
  }
  if (application.organizationSpecialist) {
    return res.status(403).json({
      error: { code: 'ORG_SPECIALIST', message: 'Organization specialists are managed by their organization.' },
    })
  }
  const moved = db
    .prepare("UPDATE specialists SET approval_status = 'pending', rejection_reason = NULL WHERE user_id = ? AND approval_status = 'rejected'")
    .run(req.user.id)
  if (moved.changes === 0) {
    return res.status(409).json({
      error: { code: 'NOT_REJECTED', message: 'Only a rejected application can be sent for review again.' },
    })
  }
  recordAudit(req.user, 'specialist.resubmitted', { type: 'specialist', id: req.user.id }, { previousReason: application.rejectionReason })
  res.json({ data: { application: readApplication(req.user.id) } })
})

export default router
