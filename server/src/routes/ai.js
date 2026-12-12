// ai.js — AI plan generation and specialist review handover routes.
//
// Endpoints (client only):
// - GET  /api/ai/status          -> consent state, daily usage, which fields have a specialist
// - POST /api/ai/plan            -> generates a personalized plan draft (needs consent on first use)
// - POST /api/ai/plan/:id/send   -> converts the draft into draft plans for the client's specialists
//
// Errors are always `{ error: { code, message } }` with a 4xx for anything the client or the
// stored draft can cause. A generic 500 means a real bug, not bad data.

import { Router } from 'express'
import { z } from 'zod'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { generatePlan, aiConfig, warnIfAiNotConfigured } from '../services/aiPlanner.js'
import { normalizeMealType, normalizeGoal, parseDiet } from '../services/planSafety.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { notify } from '../services/notify.js'

const router = Router()

router.use(requireAuth, requireRole('client'))

// ── Storage (created here as well as in schema.sql, so older databases work) ─
// There are no migrations: the table and the column are added on startup, once, idempotently.

db.exec(`CREATE TABLE IF NOT EXISTS ai_plan_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  input_json  TEXT NOT NULL,
  output_json TEXT,
  provider    TEXT,
  status      TEXT NOT NULL DEFAULT 'generated' CHECK (status IN ('generated', 'sent', 'failed')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
)`)
if (!db.prepare('PRAGMA table_info(ai_plan_requests)').all().some((c) => c.name === 'fallback_reason')) {
  db.exec('ALTER TABLE ai_plan_requests ADD COLUMN fallback_reason TEXT')
}
// One row per client: which version of the AI notice they accepted, and when. Raise
// AI_CONSENT_VERSION when the notice changes and every client is asked again.
db.exec(`CREATE TABLE IF NOT EXISTS ai_consents (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  accepted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
)`)

warnIfAiNotConfigured()

export const AI_CONSENT_VERSION = 1
const DEFAULT_DAILY_LIMIT = 10

const dailyLimit = () => {
  const n = Number(process.env.AI_DAILY_LIMIT)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DAILY_LIMIT
}

const inFlight = new Set()

const fail = (res, status, code, message, extra = {}) => res.status(status).json({ error: { code, message, ...extra } })

// ── Helpers ─────────────────────────────────────────────────────────────────

const TYPE_FOR_FIELD = { move: 'trainer', eat: 'nutritionist', recover: 'physical_therapist' }
const FIELDS = ['move', 'eat', 'recover']

/** The client's active specialist for each field, or null where there is none. */
function specialistsByField(clientId) {
  const rows = db
    .prepare(
      `SELECT ct.specialist_id AS id, sp.type
       FROM care_team ct JOIN specialists sp ON sp.user_id = ct.specialist_id
       WHERE ct.client_id = ? AND ct.status = 'active'`
    )
    .all(clientId)
  const out = {}
  for (const f of FIELDS) out[f] = rows.find((r) => r.type === TYPE_FOR_FIELD[f])?.id ?? null
  return out
}

/** How strict a diet is: vegan > vegetarian > pescatarian > anything else. */
function strictness(diet) {
  const d = parseDiet(diet)
  return d.vegan ? 3 : d.vegetarian ? 2 : d.pescatarian ? 1 : 0
}

const fieldsWithout = (byField) => FIELDS.filter((f) => byField[f] == null)

function usageToday(clientId) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 19) + 'Z'
  const used = db.prepare('SELECT COUNT(*) AS n FROM ai_plan_requests WHERE client_id = ? AND created_at > ?').get(clientId, since).n
  const max = dailyLimit()
  return { used, max, remaining: Math.max(max - used, 0) }
}

function consentState(clientId) {
  const row = db.prepare('SELECT version, accepted_at FROM ai_consents WHERE user_id = ?').get(clientId)
  return { accepted: Boolean(row && row.version >= AI_CONSENT_VERSION), version: AI_CONSENT_VERSION, acceptedAt: row?.accepted_at ?? null }
}

// ── Validation Schema ───────────────────────────────────────────────────────
// Every free-text field has a length cap: this text goes to an external model and into the database.

const generatePlanRequestSchema = z.object({
  goal: z.string().trim().max(40).optional(),
  daysPerWeek: z.coerce.number().int().min(1).max(7).optional(),
  injuries: z
    .array(
      z.object({
        bodyArea: z.string().trim().max(60),
        painLevel: z.coerce.number().min(0).max(10),
      })
    )
    .max(12)
    .optional(),
  // Free-text injury notes from the client, e.g. "knee rehab, squats limited to 60 degrees".
  injuryNotes: z.string().trim().max(500).optional(),
  equipment: z.union([z.array(z.string().max(40)).max(8), z.string().max(200)]).optional(),
  diet: z.string().trim().max(60).optional(),
  allergies: z.union([z.array(z.string().max(60)).max(20), z.string().max(300)]).optional(),
  dislikedFoods: z.string().trim().max(300).optional(),
  // true = the client accepted the AI notice (stored with its version).
  consent: z.boolean().optional(),
})

// ── Routes ──────────────────────────────────────────────────────────────────

/**
 * GET /api/ai/status
 * What the AI page needs before the first request: consent, today's usage, and which parts of the
 * draft have a specialist to review them.
 */
router.get('/status', (req, res) => {
  const clientId = req.user.id
  const profile = db.prepare('SELECT goal, diet_style FROM client_profiles WHERE user_id = ?').get(clientId)
  res.json({
    data: {
      consent: consentState(clientId),
      // true: the request is sent to an outside AI provider. false: the rule-based generator runs on our server only.
      externalProvider: aiConfig().external,
      usage: usageToday(clientId),
      fieldsWithoutSpecialist: fieldsWithout(specialistsByField(clientId)),
      profileGoal: normalizeGoal(profile?.goal),
      profileDiet: profile?.diet_style ?? null,
    },
  })
})

/**
 * POST /api/ai/plan
 * Generates an injury-aware draft using AI or deterministic fallback.
 * Saves the request and draft in ai_plan_requests.
 */
router.post('/plan', validate(generatePlanRequestSchema), asyncHandler(async (req, res) => {
  const clientId = req.user.id
  const { consent, ...input } = req.body

  // 1. Consent comes first: health data may leave the platform.
  if (!consentState(clientId).accepted) {
    if (consent !== true) {
      return fail(res, 409, 'CONSENT_REQUIRED', 'Please accept the AI notice before generating a plan.')
    }
    db.prepare(
      `INSERT INTO ai_consents (user_id, version) VALUES (?, ?)
       ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, accepted_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
    ).run(clientId, AI_CONSENT_VERSION)
  }

  // 2. Abuse limits: one request at a time, and a daily cap per client.
  if (inFlight.has(clientId)) return fail(res, 429, 'AI_BUSY', 'Your last draft is still being built. Wait for it to finish.')
  const usage = usageToday(clientId)
  if (usage.used >= usage.max) {
    return fail(res, 429, 'AI_DAILY_LIMIT', `You reached today's limit of ${usage.max} AI drafts. Try again tomorrow.`, { limit: usage.max })
  }

  // 3. Merge the injuries on file with whatever the form sent. The client can add to them,
  // but cannot hide a registered injury, and the higher pain level always wins.
  const byArea = new Map()
  const addInjury = (bodyArea, painLevel) => {
    const key = String(bodyArea || '').trim().toLowerCase()
    if (!key) return
    const prev = byArea.get(key)
    if (!prev || painLevel > prev.painLevel) byArea.set(key, { bodyArea, painLevel })
  }
  db.prepare('SELECT body_area, pain_level FROM injuries WHERE client_id = ?')
    .all(clientId)
    .forEach((i) => addInjury(i.body_area, Number(i.pain_level) || 0))
  ;(input.injuries || []).forEach((i) => addInjury(i.bodyArea, Number(i.painLevel) || 0))
  input.injuries = Array.from(byArea.values())

  // If diet / allergies weren't passed, check client profile
  const profile = db.prepare('SELECT diet_style, allergies, disliked_foods, goal, days_per_week FROM client_profiles WHERE user_id = ?').get(clientId)
  if (profile) {
    input.goal = input.goal || profile.goal
    input.daysPerWeek = input.daysPerWeek || profile.days_per_week
    input.diet = input.diet || profile.diet_style
    // Like injuries, a registered restriction cannot be switched off from the form: "No restriction" on the
    // page does not undo a vegan or vegetarian profile.
    if (strictness(profile.diet_style) > strictness(input.diet)) input.diet = profile.diet_style
    input.allergies = input.allergies !== undefined ? input.allergies : profile.allergies
    input.dislikedFoods = input.dislikedFoods !== undefined ? input.dislikedFoods : profile.disliked_foods
  }
  // Goals travel as the profile values (lose_fat, ...). Older labels are mapped; anything else is passed on and reported.
  input.goal = normalizeGoal(input.goal) || input.goal

  // 4. Build the draft. generatePlan falls back by itself; if even that fails, say so clearly.
  inFlight.add(clientId)
  let result
  try {
    result = await generatePlan(input)
  } catch (err) {
    console.error('[AI] plan generation failed:', err)
    return fail(res, 502, 'PLAN_FAILED', 'We could not build your draft right now. Please try again in a moment.')
  } finally {
    inFlight.delete(clientId)
  }

  const insertReq = db
    .prepare(
      `INSERT INTO ai_plan_requests (client_id, input_json, output_json, provider, status, fallback_reason)
       VALUES (?, ?, ?, ?, 'generated', ?)`
    )
    .run(clientId, JSON.stringify(input), JSON.stringify(result.draft), result.provider, result.fallbackReason)

  res.json({
    data: {
      requestId: Number(insertReq.lastInsertRowid),
      source: result.source,
      provider: result.provider,
      fallbackReason: result.fallbackReason,
      draft: result.draft,
      fieldsWithoutSpecialist: fieldsWithout(specialistsByField(clientId)),
      usage: usageToday(clientId),
    },
  })
}))

// ── Sending a draft to the care team ────────────────────────────────────────

// What a stored draft must look like before we trust it. Meal types are normalised again here,
// because drafts saved by older versions can hold "Breakfast" or "brunch".
const storedItem = z.object({
  dayOfWeek: z.coerce.number().int().min(1).max(7),
  title: z.string().trim().min(1).max(160),
  instructions: z.string().nullish(),
  sets: z.coerce.number().nullish(),
  reps: z.union([z.string(), z.number()]).nullish(),
  tempo: z.string().nullish(),
  restSec: z.coerce.number().nullish(),
  durationMin: z.coerce.number().nullish(),
  painLimit: z.coerce.number().nullish(),
  safetyNote: z.string().nullish(),
  timeOfDay: z.string().nullish(),
})
const storedMeal = storedItem.pick({ dayOfWeek: true, title: true, timeOfDay: true }).extend({
  mealType: z.string().transform((v, ctx) => {
    const m = normalizeMealType(v)
    if (!m) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `unknown meal type "${String(v).slice(0, 40)}"` })
      return z.NEVER
    }
    return m
  }),
  kcal: z.coerce.number().min(1).max(5000),
  proteinG: z.coerce.number().nullish(),
  carbsG: z.coerce.number().nullish(),
  fatG: z.coerce.number().nullish(),
})
const storedDraftSchema = z.object({
  summary: z.string().nullish(),
  needsReview: z.boolean().nullish(),
  reviewReasons: z.array(z.object({ code: z.string(), items: z.array(z.string()).optional() })).nullish(),
  notApplied: z.array(z.string()).nullish(),
  injuryNotes: z.string().nullish(),
  move: z.array(storedItem),
  eat: z.array(storedMeal),
  recover: z.array(storedItem),
})

const REASON_TEXT = {
  severe_pain: () => 'High pain (7/10 or more) was reported.',
  unrecognized_allergy: (items) => `Allergy not understood by the generator, check by hand: ${items.join(', ')}.`,
  unrecognized_diet: (items) => `Diet not understood by the generator: ${items.join(', ')}.`,
  unrecognized_injury_area: (items) => `Injury area without movement rules: ${items.join(', ')}.`,
  injury_notes_unmatched: () => 'The injury notes could not be matched to a body area.',
  no_move_items: () => 'No training exercise was left after the injury checks.',
  few_safe_moves: () => 'Very few exercises were safe for this client.',
  no_safe_recovery: () => 'No recovery exercise was left after the injury checks.',
  no_safe_meals: () => 'No meal in the library fits the allergies and diet.',
  thin_meal_pool: () => 'The allergies and diet left few meal options.',
  meal_dropped: (items) => `Meals removed with no safe replacement: ${items.join(', ')}.`,
}
const REASONS_FOR = {
  move: ['severe_pain', 'unrecognized_injury_area', 'injury_notes_unmatched', 'no_move_items', 'few_safe_moves'],
  eat: ['unrecognized_allergy', 'unrecognized_diet', 'no_safe_meals', 'thin_meal_pool', 'meal_dropped'],
  recover: ['severe_pain', 'unrecognized_injury_area', 'injury_notes_unmatched', 'no_safe_recovery'],
}
const NOT_APPLIED_FOR = {
  move: { goal: 'goal', equipment: 'equipment', daysPerWeek: 'days per week' },
  eat: { goal: 'goal', diet: 'diet', diet_preference: 'diet preference (only partly applied)' },
  recover: {},
}

/** The summary the specialist reads: the draft's summary, why it needs review, what was not applied, and the client's notes. */
function planSummary(field, draft) {
  const parts = [draft.summary || 'AI-generated draft']
  const flagged = (draft.reviewReasons || []).filter((r) => REASONS_FOR[field].includes(r.code) && REASON_TEXT[r.code])
  if (flagged.length) parts.push(`Needs review: ${flagged.map((r) => REASON_TEXT[r.code](r.items || [])).join(' ')}`)
  const unapplied = (draft.notApplied || []).filter((c) => NOT_APPLIED_FOR[field][c]).map((c) => NOT_APPLIED_FOR[field][c])
  if (unapplied.length) parts.push(`Not applied by the generator: ${unapplied.join(', ')}.`)
  if (draft.injuryNotes && field !== 'eat') parts.push(`Client's injury notes: "${draft.injuryNotes}"`)
  return parts.join('\n\n')
}

/**
 * POST /api/ai/plan/:id/send
 * Converts the generated draft into pending review plans in the database
 * with source='ai' and status='draft', one for each field the client has a specialist in.
 */
router.post('/plan/:id/send', (req, res) => {
  const clientId = req.user.id
  const requestId = Number(req.params.id)

  if (!Number.isInteger(requestId)) return fail(res, 400, 'INVALID_ID', 'Invalid AI plan request ID.')

  const request = db.prepare('SELECT * FROM ai_plan_requests WHERE id = ? AND client_id = ?').get(requestId, clientId)
  if (!request) return fail(res, 404, 'NOT_FOUND', 'AI plan request not found.')
  if (request.status === 'sent') return fail(res, 400, 'ALREADY_SENT', 'This draft has already been sent to specialists.')

  // The stored draft can be damaged or from an older version: say so, never crash.
  let parsed
  try {
    parsed = storedDraftSchema.safeParse(JSON.parse(request.output_json || 'null'))
  } catch {
    parsed = { success: false, error: { issues: [{ path: [], message: 'not valid JSON' }] } }
  }
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path?.length ? ` (${issue.path.join('.')}: ${issue.message})` : issue?.message ? ` (${issue.message})` : ''
    return fail(res, 409, 'DRAFT_CORRUPT', `This draft can't be sent because its data is damaged${where}. Generate a new draft and send that one.`)
  }
  const draft = parsed.data

  const byField = specialistsByField(clientId)
  const sendFields = FIELDS.filter((f) => byField[f] != null)
  // A draft nobody can review is useless, so the client needs at least one specialist first.
  if (sendFields.length === 0) {
    return fail(res, 409, 'NO_SPECIALIST', 'Book a session with a specialist first, so someone can review your AI draft.')
  }

  const TITLES = { move: 'AI Draft: Movement Plan', eat: 'AI Draft: Nutrition Plan', recover: 'AI Draft: Recovery Plan' }
  const DEFAULT_TIME = { move: '18:00', eat: '13:00', recover: '20:00' }
  const MEAL_TIME = { breakfast: '08:00', lunch: '13:00', snack: '16:30', dinner: '19:30' }
  const planIds = []

  const sendTransaction = db.transaction(() => {
    // Sending again replaces the previous unreviewed AI draft for the same field instead of stacking another one.
    // Older drafts that never had a specialist (no author) are cleared too: nobody could review them.
    const archive = db.prepare(
      `UPDATE plans SET status = 'archived', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       WHERE client_id = ? AND source = 'ai' AND status = 'draft' AND (service = ? OR author_id IS NULL)`
    )
    const insertPlan = db.prepare(
      `INSERT INTO plans (client_id, service, author_id, source, status, title, summary)
       VALUES (?, ?, ?, 'ai', 'draft', ?, ?)`
    )
    const insertPlanItem = db.prepare(
      `INSERT INTO plan_items
         (plan_id, day_of_week, position, time_of_day, title, instructions, sets, reps, tempo, rest_sec, duration_min, pain_limit, pt_cleared, safety_note, meal_type, kcal, protein_g, carbs_g, fat_g)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
    )

    for (const field of sendFields) {
      archive.run(clientId, field)
      const planId = Number(insertPlan.run(clientId, field, byField[field], TITLES[field], planSummary(field, draft)).lastInsertRowid)
      planIds.push(planId)

      draft[field].forEach((item, pos) => {
        const meal = field === 'eat'
        insertPlanItem.run(
          planId,
          item.dayOfWeek,
          pos,
          item.timeOfDay || (meal ? MEAL_TIME[item.mealType] : DEFAULT_TIME[field]),
          item.title,
          meal ? null : item.instructions || null,
          meal ? null : item.sets || null,
          meal ? null : item.reps ? String(item.reps) : null,
          meal ? null : item.tempo || null,
          meal ? null : item.restSec || null,
          meal ? null : item.durationMin || null,
          meal ? null : item.painLimit || null,
          meal ? null : item.safetyNote || null,
          meal ? item.mealType : null,
          meal ? item.kcal : null,
          meal ? item.proteinG || null : null,
          meal ? item.carbsG || null : null,
          meal ? item.fatG || null : null
        )
      })
    }

    db.prepare("UPDATE ai_plan_requests SET status = 'sent' WHERE id = ?").run(requestId)
  })

  try {
    sendTransaction()
  } catch (err) {
    // A value the plan tables refuse is a draft problem, not a server fault.
    if (String(err?.code || '').startsWith('SQLITE_CONSTRAINT')) {
      return fail(res, 409, 'DRAFT_CORRUPT', "This draft can't be sent because part of it isn't valid. Generate a new draft and send that one.")
    }
    throw err
  }

  // Tell the specialists who got a plan. A draft that needs review is flagged as urgent.
  const urgent = Boolean(draft.needsReview)
  const severe = (draft.reviewReasons || []).some((r) => r.code === 'severe_pain')
  const notified = new Set(sendFields.map((f) => byField[f]))
  for (const specialistId of notified) {
    notify(
      specialistId,
      'ai_draft_sent',
      urgent ? 'Urgent: AI draft needs review' : 'AI draft ready for review',
      `${req.user.name} sent an AI-generated plan for your review.${severe ? ' They reported high pain.' : urgent ? ' The draft is flagged for review: see the plan summary.' : ''}`,
      `/app/clients/${clientId}`
    )
  }

  res.json({
    data: {
      success: true,
      status: 'sent',
      requestId,
      planIds,
      sentFields: sendFields,
      // Fields with no specialist: nothing was created for them, so nobody is left with an unreviewable draft.
      skippedFields: fieldsWithout(byField),
    },
  })
})

export default router
