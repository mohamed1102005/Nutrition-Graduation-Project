// adminAudit.js — the audit trail for staff actions (admin, finance, support).
//
// One helper, recordAudit(), is called by every mutating admin / finance / support route.
// There are no migrations, so the table and the few columns the staff screens added are
// created here at startup, idempotently, on databases that were made before they existed.

import db from '../db/connection.js'

db.exec(`CREATE TABLE IF NOT EXISTS admin_audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name  TEXT,
  actor_role  TEXT,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   INTEGER,
  details     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit (created_at DESC, id DESC);`)

function addColumn(table, column, definition) {
  const has = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}

// Why an application was rejected (shown to the specialist), and who decided and when.
addColumn('specialists', 'rejection_reason', 'TEXT')
addColumn('specialists', 'reviewed_by', 'INTEGER')
addColumn('specialists', 'reviewed_at', 'TEXT')
// Who marked an organization invoice paid, and the transfer reference they entered.
addColumn('org_invoices', 'paid_by', 'INTEGER')
addColumn('org_invoices', 'paid_reference', 'TEXT')

/**
 * Write one audit row. `actor` is req.user (or null for the system); `details` is any
 * JSON-able object. Never throws: a failed audit write must not undo the action it describes.
 */
export function recordAudit(actor, action, target = {}, details = null) {
  try {
    db.prepare(
      `INSERT INTO admin_audit (actor_id, actor_name, actor_role, action, target_type, target_id, details)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      actor?.id ?? null,
      actor?.name ?? null,
      actor?.role ?? null,
      action,
      target.type ?? null,
      target.id ?? null,
      details == null ? null : JSON.stringify(details)
    )
  } catch (err) {
    console.error('Audit write failed:', err.message)
  }
}

/**
 * Express middleware for a staff router: any successful write that no route audited by hand
 * still leaves a generic row, so a route added later (or owned by someone else) is never silent.
 */
export function auditUnrecorded(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
  res.locals.audited = false
  res.on('finish', () => {
    if (res.locals.audited || res.statusCode >= 400) return
    const pattern = `${req.baseUrl}${req.route?.path ?? ''}`
    const id = Number(req.params?.id)
    recordAudit(req.user, `${req.method} ${pattern}`, { type: 'route', id: Number.isInteger(id) ? id : null }, { auto: true })
  })
  next()
}

/** Like recordAudit, and tells auditUnrecorded that this request has its own row. */
export function audit(req, res, action, target, details) {
  res.locals.audited = true
  recordAudit(req.user, action, target, details)
}

/** Newest first. Filters: action prefix, free text over actor / action / details. */
export function listAudit({ limit = 50, offset = 0, action, q } = {}) {
  const where = []
  const params = []
  if (action && action !== 'all') {
    where.push('action LIKE ?')
    params.push(`${action}%`)
  }
  if (q?.trim()) {
    where.push('(actor_name LIKE ? OR action LIKE ? OR details LIKE ?)')
    const term = `%${q.trim()}%`
    params.push(term, term, term)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) AS c FROM admin_audit ${clause}`).get(...params).c
  const rows = db
    .prepare(`SELECT * FROM admin_audit ${clause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map((r) => {
      let details = null
      try {
        details = r.details ? JSON.parse(r.details) : null
      } catch {
        details = null
      }
      return {
        id: r.id,
        actorId: r.actor_id,
        actorName: r.actor_name,
        actorRole: r.actor_role,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        details,
        createdAt: r.created_at,
      }
    })
  return { total, entries: rows }
}
