// profile.js — Client profile and onboarding routes.
//
// Endpoints:
// - GET  /api/profile          (client only) -> profile + injuries
// - PUT  /api/profile          (client only) -> partial update per step, replaces injuries if provided
// - POST /api/profile/complete (client only) -> marks onboarding_completed = 1 and sets plan_start_date

import { Router } from 'express'
import { z } from 'zod'
import db from '../db/connection.js'
import { requireAuth } from '../middleware/auth.js'
import { requireRole } from '../middleware/requireRole.js'
import { validate } from '../middleware/validate.js'
import { toCamelCase } from '../utils/case.js'

const router = Router()

// All profile endpoints require an authenticated client
router.use(requireAuth, requireRole('client'))

// ── Value Normalization Helpers ─────────────────────────────────────────────

const GOAL_MAP = {
  'lose fat': 'lose_fat',
  'lose_fat': 'lose_fat',
  'build muscle': 'build_muscle',
  'build_muscle': 'build_muscle',
  'recover from injury': 'recover_injury',
  'recover_injury': 'recover_injury',
  'stay healthy': 'stay_healthy',
  'stay_healthy': 'stay_healthy',
}

const ACTIVITY_MAP = {
  'mostly sitting': 'sedentary',
  'sedentary': 'sedentary',
  'lightly active': 'light',
  'light': 'light',
  'active': 'moderate',
  'moderate': 'moderate',
  'very active': 'active',
}

const BODY_AREA_MAP = {
  'neck': 'neck',
  'shoulder': 'shoulder',
  'upper back': 'upper_back',
  'upper_back': 'upper_back',
  'lower back': 'lower_back',
  'lower_back': 'lower_back',
  'elbow or wrist': 'elbow_wrist',
  'elbow_wrist': 'elbow_wrist',
  'hip': 'hip',
  'knee': 'knee',
  'ankle or foot': 'ankle_foot',
  'ankle_foot': 'ankle_foot',
}

const DURATION_MAP = {
  'less than 2 weeks': 'days',
  'days': 'days',
  '2 to 6 weeks': 'weeks',
  'weeks': 'weeks',
  '2 to 6 months': 'months',
  'months': 'months',
  'more than 6 months': 'years',
  'years': 'years',
}

// Unknown values return undefined (not the raw text), so a typo becomes a clean 400
// instead of a database CHECK failure and a 500.
function normalizeGoal(val) {
  if (!val) return null
  return GOAL_MAP[String(val).toLowerCase().trim()]
}

function normalizeActivity(val) {
  if (!val) return null
  return ACTIVITY_MAP[String(val).toLowerCase().trim()]
}

function normalizeBodyArea(val) {
  if (!val) return null
  const key = String(val).toLowerCase().trim()
  return BODY_AREA_MAP[key] ?? null
}

function normalizeDuration(val) {
  if (!val) return null
  const key = String(val).toLowerCase().trim()
  return DURATION_MAP[key] ?? 'weeks'
}

function normalizeDoctorSeen(val) {
  if (val === true || val === 1 || val === '1' || String(val).toLowerCase() === 'yes') {
    return 1
  }
  return 0
}

// ── Formatters ──────────────────────────────────────────────────────────────

function formatProfileResponse(profileRow, injuryRows) {
  const profile = toCamelCase(profileRow)
  profile.onboardingCompleted = Boolean(profileRow.onboarding_completed)
  profile.secondaryGoals = profileRow.secondary_goals
    ? profileRow.secondary_goals.split(',').map((s) => s.trim()).filter(Boolean)
    : []
  profile.dislikedFoods = profileRow.disliked_foods
    ? profileRow.disliked_foods.split(',').map((s) => s.trim()).filter(Boolean)
    : []

  // Convert comma-separated string back to array for front end
  if (typeof profile.allergies === 'string') {
    profile.allergies = profile.allergies ? profile.allergies.split(',').map((s) => s.trim()).filter(Boolean) : []
  } else if (!Array.isArray(profile.allergies)) {
    profile.allergies = []
  }

  const injuries = injuryRows.map((row) => ({
    id: row.id,
    bodyArea: row.body_area,
    painLevel: row.pain_level,
    duration: row.duration,
    doctorSeen: Boolean(row.doctor_seen),
    note: row.note || '',
  }))

  return { profile, injuries }
}

// ── Validation Schema ───────────────────────────────────────────────────────

const updateProfileSchema = z.object({
  goal: z.string().optional(),
  // Everything the client ticked, main goal first. The first becomes `goal`, the rest `secondaryGoals`.
  goals: z.array(z.string()).max(4).optional(),
  daysPerWeek: z.coerce.number().int().min(1).max(7).optional(),
  age: z.coerce.number().int().min(16).max(100).optional(),
  heightCm: z.coerce.number().min(100).max(250).optional(),
  weightKg: z.coerce.number().min(30).max(300).optional(),
  activityLevel: z.string().optional(),
  dietStyle: z.string().optional(),
  allergies: z.union([z.array(z.string()), z.string()]).optional(),
  mealsPerDay: z.coerce.number().int().min(1).max(8).optional(),
  // A comma-separated string or a list of foods (the onboarding form sends a list).
  dislikedFoods: z.union([z.string(), z.array(z.string())]).optional(),
  phone: z.string().optional(),
  programWeeks: z.coerce.number().int().min(1).max(52).optional(),
  injuries: z
    .array(
      z.object({
        bodyArea: z.string(),
        painLevel: z.coerce.number().min(0).max(10),
        duration: z.string().optional().nullable(),
        doctorSeen: z.union([z.boolean(), z.number(), z.string()]).optional().default(false),
        note: z.string().optional().nullable(),
      })
    )
    .optional(),
})

// ── Route Handlers ──────────────────────────────────────────────────────────

/**
 * GET /api/profile
 * Returns the client profile and all associated injuries.
 */
router.get('/', (req, res) => {
  const userId = req.user.id

  // Ensure client profile exists
  let profile = db.prepare('SELECT * FROM client_profiles WHERE user_id = ?').get(userId)
  if (!profile) {
    db.prepare('INSERT INTO client_profiles (user_id) VALUES (?)').run(userId)
    profile = db.prepare('SELECT * FROM client_profiles WHERE user_id = ?').get(userId)
  }

  const injuries = db.prepare('SELECT * FROM injuries WHERE client_id = ? ORDER BY id ASC').all(userId)

  res.json({
    data: formatProfileResponse(profile, injuries),
  })
})

/**
 * PUT /api/profile
 * Partial update for client profile. If an `injuries` array is provided,
 * it replaces the existing list of injuries in a single transaction.
 */
router.put('/', validate(updateProfileSchema), (req, res) => {
  const userId = req.user.id
  const body = req.body

  // Validate the free-text enums up front: a bad value is a 400, never a database error.
  const fields = {}
  const goalList = body.goals ?? (body.goal !== undefined ? [body.goal] : undefined)
  const goalsNormalized = goalList?.map((g) => normalizeGoal(g))
  if (goalsNormalized && goalsNormalized.some((g) => !g)) fields.goal = 'Choose a goal from the list.'
  if (body.activityLevel !== undefined && !normalizeActivity(body.activityLevel)) {
    fields.activityLevel = 'Choose an activity level from the list.'
  }
  if (Object.keys(fields).length > 0) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Some answers are not valid.', fields } })
  }
  const uniqueGoals = goalsNormalized ? [...new Set(goalsNormalized)] : undefined

  // Ensure row exists
  const existing = db.prepare('SELECT user_id FROM client_profiles WHERE user_id = ?').get(userId)
  if (!existing) {
    db.prepare('INSERT INTO client_profiles (user_id) VALUES (?)').run(userId)
  }

  const updateProfileTransaction = db.transaction(() => {
    // 1. Build profile column updates
    const updates = []
    const params = []

    if (uniqueGoals) {
      updates.push('goal = ?', 'secondary_goals = ?')
      params.push(uniqueGoals[0] ?? null, uniqueGoals.slice(1).join(',') || null)
    }
    if (body.daysPerWeek !== undefined) {
      updates.push('days_per_week = ?')
      params.push(body.daysPerWeek)
    }
    if (body.age !== undefined) {
      updates.push('age = ?')
      params.push(body.age)
    }
    if (body.heightCm !== undefined) {
      updates.push('height_cm = ?')
      params.push(body.heightCm)
    }
    if (body.weightKg !== undefined) {
      updates.push('weight_kg = ?')
      params.push(body.weightKg)
    }
    if (body.activityLevel !== undefined) {
      updates.push('activity_level = ?')
      params.push(normalizeActivity(body.activityLevel))
    }
    if (body.dietStyle !== undefined) {
      updates.push('diet_style = ?')
      params.push(body.dietStyle)
    }
    if (body.allergies !== undefined) {
      updates.push('allergies = ?')
      const allergyVal = Array.isArray(body.allergies) ? body.allergies.join(',') : body.allergies
      params.push(allergyVal)
    }
    if (body.mealsPerDay !== undefined) {
      updates.push('meals_per_day = ?')
      params.push(body.mealsPerDay)
    }
    if (body.dislikedFoods !== undefined) {
      updates.push('disliked_foods = ?')
      const foods = Array.isArray(body.dislikedFoods) ? body.dislikedFoods : body.dislikedFoods.split(',')
      params.push(foods.map((f) => f.trim()).filter(Boolean).join(',') || null)
    }
    if (body.phone !== undefined) {
      updates.push('phone = ?')
      params.push(body.phone)
    }
    if (body.programWeeks !== undefined) {
      updates.push('program_weeks = ?')
      params.push(body.programWeeks)
    }

    if (updates.length > 0) {
      updates.push("updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')")
      params.push(userId)
      db.prepare(`UPDATE client_profiles SET ${updates.join(', ')} WHERE user_id = ?`).run(...params)
    }

    // 2. Handle injuries replacement if provided
    if (Array.isArray(body.injuries)) {
      db.prepare('DELETE FROM injuries WHERE client_id = ?').run(userId)

      const insertInjury = db.prepare(
        `INSERT INTO injuries (client_id, body_area, pain_level, duration, doctor_seen, note)
         VALUES (?, ?, ?, ?, ?, ?)`
      )

      // One row per body area: if the same area arrives twice, keep the worse pain.
      const byArea = new Map()
      for (const item of body.injuries) {
        const area = normalizeBodyArea(item.bodyArea)
        if (!area) continue
        const prev = byArea.get(area)
        if (!prev || item.painLevel > prev.painLevel) byArea.set(area, item)
      }
      for (const [area, item] of byArea) {
        insertInjury.run(
          userId,
          area,
          item.painLevel,
          normalizeDuration(item.duration),
          normalizeDoctorSeen(item.doctorSeen),
          item.note || null
        )
      }
    }
  })

  updateProfileTransaction()

  const updatedProfile = db.prepare('SELECT * FROM client_profiles WHERE user_id = ?').get(userId)
  const updatedInjuries = db.prepare('SELECT * FROM injuries WHERE client_id = ? ORDER BY id ASC').all(userId)

  res.json({
    data: formatProfileResponse(updatedProfile, updatedInjuries),
  })
})

/**
 * POST /api/profile/complete
 * Marks onboarding as completed and sets plan_start_date to today if not yet set.
 */
router.post('/complete', (req, res) => {
  const userId = req.user.id

  // Onboarding is only "done" when the answers a specialist needs are actually saved.
  // (A save that failed on the way here must not be hidden behind a success screen.)
  const profile = db.prepare('SELECT * FROM client_profiles WHERE user_id = ?').get(userId)
  const required = {
    goal: profile?.goal,
    daysPerWeek: profile?.days_per_week,
    age: profile?.age,
    heightCm: profile?.height_cm,
    weightKg: profile?.weight_kg,
    activityLevel: profile?.activity_level,
  }
  const missing = Object.entries(required).filter(([, v]) => v === null || v === undefined || v === '').map(([k]) => k)
  if (missing.length > 0) {
    return res.status(400).json({
      error: {
        code: 'ONBOARDING_INCOMPLETE',
        message: 'Some onboarding answers were not saved. Go back and check them.',
        fields: Object.fromEntries(missing.map((k) => [k, 'Required'])),
      },
    })
  }

  // plan_start_date is set when the first plan is activated (see specialistPortal), so
  // "week 3 of 8" counts from the real start of the program, not from sign-up day.
  db.prepare(
    `UPDATE client_profiles
     SET onboarding_completed = 1,
         updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE user_id = ?`
  ).run(userId)

  const updated = db.prepare('SELECT onboarding_completed, plan_start_date FROM client_profiles WHERE user_id = ?').get(userId)

  res.json({
    data: {
      success: true,
      onboardingCompleted: Boolean(updated.onboarding_completed),
      planStartDate: updated.plan_start_date,
    },
  })
})

export default router

