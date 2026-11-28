// careTeam.js — the platform, not the client, picks an individual client's care team.
//
// Rules (individual clients only; organization members are assigned by their org admin):
// - The plan decides which fields are covered: Starter = one (trainer or dietitian),
//   Plus = trainer + dietitian, Full Team = trainer + dietitian + physical therapist.
// - Matching picks an approved platform specialist who has open slots, then the one with the
//   fewest active clients, then the best average rating.
// - A client can change a specialist (a) when they renew, or (b) when support upholds a complaint.
//   A specialist the client complained about is never matched to them again.

import db from '../db/connection.js'
import { notify } from './notify.js'

export const FIELD_BY_TYPE = { trainer: 'move', nutritionist: 'eat', physical_therapist: 'recover' }
export const TYPE_BY_FIELD = { move: 'trainer', eat: 'nutritionist', recover: 'physical_therapist' }
export const FIELDS = ['move', 'eat', 'recover']

const NOW = `strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`

function fail(status, code, message) {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}

/** Which fields a plan covers. Starter keeps the field the client already has, else follows their goal. */
export function fieldsForPlan(planName, goal, currentFields = []) {
  if (planName === 'Full Team') return ['move', 'eat', 'recover']
  if (planName === 'Plus') return ['move', 'eat']
  const kept = currentFields.find((f) => f === 'move' || f === 'eat')
  return [kept ?? (goal === 'lose_fat' ? 'eat' : 'move')]
}

export function getActiveTeam(clientId) {
  return db
    .prepare(
      `SELECT ct.specialist_id AS specialistId, u.name, s.type, s.photo_url AS photoUrl, ct.created_at AS since
       FROM care_team ct
       JOIN specialists s ON s.user_id = ct.specialist_id
       JOIN users u ON u.id = ct.specialist_id
       WHERE ct.client_id = ? AND ct.status = 'active'
       ORDER BY ct.created_at ASC`
    )
    .all(clientId)
    .map((r) => ({ ...r, field: FIELD_BY_TYPE[r.type] }))
}

function isIndividual(clientId) {
  const u = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(clientId)
  return Boolean(u) && u.organization_id == null
}

function hasUpcomingSession(clientId, specialistId) {
  return Boolean(
    db
      .prepare(`SELECT 1 FROM bookings WHERE client_id = ? AND specialist_id = ? AND status = 'confirmed' LIMIT 1`)
      .get(clientId, specialistId)
  )
}

/** Best platform specialist for a field, or null when nobody is available. */
export function pickSpecialist(field, clientId, excludeIds = []) {
  const complained = db
    .prepare(`SELECT specialist_id FROM care_team WHERE client_id = ? AND end_reason = 'complaint'`)
    .all(clientId)
    .map((r) => r.specialist_id)
  const skip = [...new Set([...excludeIds, ...complained])]
  // `NOT IN (NULL)` is never true in SQL, so an empty list needs a placeholder id that matches nobody.
  const marks = skip.length ? skip.map(() => '?').join(',') : '-1'
  return (
    db
      .prepare(
        `SELECT s.user_id AS id, u.name,
           (SELECT COUNT(*) FROM availability_slots a
              WHERE a.specialist_id = s.user_id AND a.is_booked = 0 AND a.starts_at > ${NOW}) AS open_slots,
           (SELECT COUNT(*) FROM care_team ct WHERE ct.specialist_id = s.user_id AND ct.status = 'active') AS load,
           (SELECT COALESCE(AVG(r.rating), 0) FROM specialist_reviews r WHERE r.specialist_id = s.user_id) AS rating
         FROM specialists s JOIN users u ON u.id = s.user_id
         WHERE s.type = ? AND s.approval_status = 'approved' AND u.status = 'active'
           AND s.organization_id IS NULL AND s.user_id NOT IN (${marks})
         ORDER BY (open_slots > 0) DESC, load ASC, rating DESC, s.user_id ASC
         LIMIT 1`
      )
      .get(TYPE_BY_FIELD[field], ...skip) ?? null
  )
}

function endAssignment(clientId, specialistId, reason) {
  db.prepare(
    `UPDATE care_team SET status = 'ended', ended_at = ${NOW}, end_reason = ?
     WHERE client_id = ? AND specialist_id = ? AND status = 'active'`
  ).run(reason, clientId, specialistId)
}

function startAssignment(clientId, specialistId, clientName) {
  db.prepare(
    `INSERT INTO care_team (client_id, specialist_id, status) VALUES (?, ?, 'active')
     ON CONFLICT(client_id, specialist_id)
     DO UPDATE SET status = 'active', ended_at = NULL, end_reason = NULL, created_at = ${NOW}`
  ).run(clientId, specialistId)
  notify(specialistId, 'client_assigned', 'New client assigned', `${clientName} joined your care list.`, '/app/clients')
}

/**
 * Brings an individual client's care team in line with their plan.
 *  - planName:     the plan just bought or renewed
 *  - changeFields: fields where the client asked for a different specialist (renewal only)
 *  - fillOnly:     only add missing specialists; never end anyone (used to heal gaps)
 * Throws a 409 (nothing written) when a requested change is not possible.
 * Returns { team, added, ended, unfilled }.
 */
export function assignCareTeam(clientId, { planName, changeFields = [], fillOnly = false }) {
  const none = { team: getActiveTeam(clientId), added: [], ended: [], unfilled: [] }
  if (!isIndividual(clientId)) return none

  const profile = db.prepare('SELECT goal FROM client_profiles WHERE user_id = ?').get(clientId)
  const client = db.prepare('SELECT name FROM users WHERE id = ?').get(clientId)
  const current = getActiveTeam(clientId)
  const wanted = fieldsForPlan(planName, profile?.goal, current.map((c) => c.field))

  const toEnd = [] // { specialistId, reason }
  const toAdd = [] // { field, specialist }
  const unfilled = []

  // 1. Requested changes: a different specialist in the same field, decided before anything is written.
  for (const field of changeFields) {
    const old = current.find((c) => c.field === field)
    if (!old || !wanted.includes(field)) continue
    if (hasUpcomingSession(clientId, old.specialistId)) {
      throw fail(409, 'UPCOMING_SESSION', `You still have an upcoming session with ${old.name}. Finish or cancel it before changing specialist.`)
    }
    const next = pickSpecialist(field, clientId, [old.specialistId])
    if (!next) {
      throw fail(409, 'NO_REPLACEMENT', `No other ${field} specialist is available right now. Keep ${old.name} or try again later.`)
    }
    toEnd.push({ specialistId: old.specialistId, reason: 'changed' })
    toAdd.push({ field, specialist: next })
  }

  // 2. Fields the plan covers but the client has nobody for.
  for (const field of wanted) {
    const covered = current.some((c) => c.field === field) || toAdd.some((a) => a.field === field)
    if (covered) continue
    const next = pickSpecialist(field, clientId)
    if (next) toAdd.push({ field, specialist: next })
    else unfilled.push(field)
  }

  // 3. A smaller plan drops the fields it no longer covers (unless a session is still booked).
  if (!fillOnly) {
    for (const c of current) {
      if (!wanted.includes(c.field) && !hasUpcomingSession(clientId, c.specialistId)) {
        toEnd.push({ specialistId: c.specialistId, reason: 'plan_change' })
      }
    }
  }

  db.transaction(() => {
    for (const e of toEnd) endAssignment(clientId, e.specialistId, e.reason)
    for (const a of toAdd) startAssignment(clientId, a.specialist.id, client?.name ?? 'A client')
  })()

  return {
    team: getActiveTeam(clientId),
    added: toAdd.map((a) => ({ field: a.field, specialistId: a.specialist.id, name: a.specialist.name })),
    ended: toEnd.map((e) => e.specialistId),
    unfilled,
  }
}

/**
 * Swaps one specialist for another in the same field. Used when support upholds a complaint
 * ('complaint', needs a replacement or nothing changes) and when a specialist becomes unavailable
 * ('unavailable', the old one is always released; a gap is healed later).
 * Returns { ok, replacement } or { ok: false, code } (nothing written).
 */
export function replaceSpecialist(clientId, specialistId, reason) {
  if (!isIndividual(clientId)) return { ok: false, code: 'ORG_MEMBER' }
  const old = getActiveTeam(clientId).find((c) => c.specialistId === specialistId)
  if (!old) return { ok: false, code: 'NOT_ON_TEAM' }

  const replacement = pickSpecialist(old.field, clientId, [specialistId])
  if (!replacement && reason === 'complaint') return { ok: false, code: 'NO_REPLACEMENT' }

  const client = db.prepare('SELECT name FROM users WHERE id = ?').get(clientId)
  db.transaction(() => {
    endAssignment(clientId, specialistId, reason)
    if (replacement) startAssignment(clientId, replacement.id, client?.name ?? 'A client')
  })()
  return { ok: true, field: old.field, replacement }
}

/** A specialist stopped being bookable: give every individual client of theirs a replacement. */
export function replaceUnavailableSpecialist(specialistId) {
  const clients = db
    .prepare(`SELECT client_id FROM care_team WHERE specialist_id = ? AND status = 'active'`)
    .all(specialistId)
  let replaced = 0
  for (const { client_id } of clients) {
    const res = replaceSpecialist(client_id, specialistId, 'unavailable')
    if (!res.ok) continue
    replaced++
    notify(
      client_id,
      'care_team_changed',
      'Your care team changed',
      res.replacement
        ? `Your ${res.field} specialist is no longer available. ${res.replacement.name} is your new specialist.`
        : `Your ${res.field} specialist is no longer available. We are matching you with someone new.`,
      '/app/my-specialists'
    )
  }
  return replaced
}
