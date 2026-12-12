// planFallback.js — Deterministic, injury-aware plan generator.
//
// Generates a customized 7-day plan from seed-content/*.json when:
// - No AI API key is configured
// - Network is offline
// - The AI provider fails or times out
//
// What it uses from the request:
// - injuries and injury notes: removes anything that loads an injured area (planSafety rules)
// - equipment: only exercises the client can do with what they have (exercises.json `equipment`)
// - goal: shapes the daily mix (fat loss adds conditioning, muscle gain keeps to strength work, ...)
// - diet: vegetarian, vegan and pescatarian are hard filters; high protein and low carb are preferences
// - allergies and disliked foods: hard filters, in English and Arabic
// - days per week
//
// What it cannot apply is listed in `notApplied` and `reviewReasons`, never dropped silently.
// If the restrictions leave nothing to build from, the list stays empty and the draft is flagged
// for review; it never falls back to the whole library.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import {
  collectInjuries,
  buildRestrictions,
  mealConflict,
  movementConflict,
  topUpSnack,
  normalizeGoal,
  parseEquipment,
} from './planSafety.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SEED_DIR = join(__dirname, '../../seed-content')

// Load seed content libraries
const exercisesData = JSON.parse(readFileSync(join(SEED_DIR, 'exercises.json'), 'utf8'))
const recoveryData = JSON.parse(readFileSync(join(SEED_DIR, 'recovery.json'), 'utf8'))
const mealsData = JSON.parse(readFileSync(join(SEED_DIR, 'meals.json'), 'utf8'))

export const MIN_DAILY_CALORIES = 1400
export const AI_DISCLAIMER = 'AI draft. Your specialist reviews it before it becomes your plan.'

/** Seed exercises, keyed by lowercase title, with the body areas each one is unsafe for. */
export const avoidTitles = new Map(
  exercisesData.map((ex) => [ex.title.toLowerCase(), ex.avoidFor || []]).concat(
    recoveryData.map((rec) => [rec.title.toLowerCase(), rec.avoidFor || []]),
  ),
)

/**
 * Seed meals that are safe for this client (allergies, dislikes, diet).
 * `safe` can be empty: the caller must then flag the draft, not use `all`.
 */
export function safeMealPool(input) {
  const restrictions = buildRestrictions(input)
  const safe = mealsData.filter((meal) => !mealConflict(meal, restrictions))
  return { safe, all: mealsData }
}

const has = (list, tag) => (list || []).includes(tag)

/** Takes `n` distinct items from a pool, starting at a rotating offset. */
function rotate(pool, start, n) {
  const out = []
  for (let i = 0; i < pool.length && out.length < n; i++) out.push(pool[(start + i) % pool.length])
  return out
}

/**
 * Generates a deterministic fallback plan from seed content.
 */
export function generateFallbackPlan(input) {
  const reviewReasons = []
  const notApplied = []

  // 0. Read the inputs we can apply
  const goalGiven = String(input.goal ?? '').trim() !== ''
  const goal = normalizeGoal(input.goal) || 'stay_healthy'
  if (goalGiven && !normalizeGoal(input.goal)) notApplied.push('goal')

  const requestedDays = Number(input.daysPerWeek) || 4
  const daysPerWeek = Math.min(Math.max(requestedDays, 2), 6)
  if (requestedDays !== daysPerWeek) notApplied.push('daysPerWeek')

  const equipmentGiven = Array.isArray(input.equipment) ? input.equipment.length > 0 : String(input.equipment ?? '').trim() !== ''
  const equipment = parseEquipment(input.equipment)
  const hasEquipment = (item) => !equipmentGiven || equipment.available.has('full_gym') || (item.equipment || ['full_gym']).some((e) => equipment.available.has(e))
  if (equipmentGiven && equipment.unrecognized.length > 0) notApplied.push('equipment')

  // 1. Identify injury body areas (structured injuries + free-text notes) and severe pain
  const { areas: injuryAreas, maxPain } = collectInjuries(input)
  const hasSeverePain = maxPain >= 7
  if (hasSeverePain) reviewReasons.push({ code: 'severe_pain' })

  // 2. Exercises: nothing that loads an injured area, and only what the client has equipment for
  const safeExercises = exercisesData.filter((ex) => {
    const avoid = ex.avoidFor || []
    if (avoid.some((area) => injuryAreas.has(area))) return false
    if (movementConflict(ex, injuryAreas)) return false
    return hasEquipment(ex)
  })
  if (!hasSeverePain && safeExercises.length > 0 && safeExercises.length < 3) reviewReasons.push({ code: 'few_safe_moves' })

  // 3. Recovery: only what is safe for the injuries, injury-targeted items first
  const relevantRecovery = recoveryData
    .filter((rec) => !(rec.avoidFor || []).some((area) => injuryAreas.has(area)) && hasEquipment(rec))
    .sort((x, y) => {
      const hit = (r) => ((r.bodyAreas || []).some((area) => injuryAreas.has(area)) ? 0 : 1)
      return hit(x) - hit(y)
    })
  if (relevantRecovery.length === 0) reviewReasons.push({ code: 'no_safe_recovery' })

  // 4. Meals: allergies, disliked foods and diet are hard filters
  const restrictions = buildRestrictions(input)
  const { safe: safeMeals } = safeMealPool(input)
  if (safeMeals.length === 0) reviewReasons.push({ code: 'no_safe_meals' })

  // 5. Build MOVE plan items
  // Schedule workout days: e.g. for 4 days -> Mon(1), Wed(3), Thu(4), Sat(6)
  const trainingDaysMap = {
    2: [1, 4],
    3: [1, 3, 5],
    4: [1, 3, 4, 6],
    5: [1, 2, 4, 5, 6],
    6: [1, 2, 3, 4, 5, 6],
  }
  const activeWorkoutDays = trainingDaysMap[daysPerWeek] || [1, 3, 4, 6]

  // The goal decides the daily mix: [strength items, conditioning items].
  const MIX = { lose_fat: [2, 1], build_muscle: [3, 0], recover_injury: [2, 1], stay_healthy: [2, 1] }
  const [nStrength, nCardio] = MIX[goal]
  const isCardio = (ex) => has(ex.tags, 'cardio') && !has(ex.tags, 'strength')
  let strengthPool = safeExercises.filter((ex) => !isCardio(ex))
  const cardioPool = safeExercises.filter(isCardio)
  if (goal === 'recover_injury') {
    // Gentlest work first: knee-safe and core stability before heavier lifts.
    const gentle = (ex) => (has(ex.tags, 'knee_safe') || has(ex.tags, 'core') ? 0 : 1)
    strengthPool = [...strengthPool].sort((a, b) => gentle(a) - gentle(b))
  }

  const toMoveItem = (dow, ex) => {
    let sets = ex.sets || 3
    let restSec = ex.restSec || 60
    if (goal === 'build_muscle' && !isCardio(ex)) sets = Math.min(sets + 1, 5)
    if (goal === 'lose_fat') restSec = Math.max(30, restSec - 15)
    return {
      dayOfWeek: dow,
      title: ex.title,
      instructions: ex.instructions || null,
      sets,
      // A timed item (a walk, a bike ride) has a duration, not reps or a tempo.
      reps: ex.reps || (ex.durationMin ? null : '10'),
      tempo: ex.tempo || (ex.durationMin ? null : '3-0-1'),
      restSec,
      durationMin: ex.durationMin || null,
      painLimit: ex.painLimit || (injuryAreas.size > 0 ? 4 : 5),
      safetyNote: ex.safetyNote || (injuryAreas.size > 0 ? 'Stop if pain increases.' : null),
    }
  }

  const moveItems = []
  if (!hasSeverePain) {
    activeWorkoutDays.forEach((dow, dayIdx) => {
      const picks = []
      const wantStrength = cardioPool.length ? nStrength : nStrength + nCardio
      const wantCardio = cardioPool.length ? nCardio : 0
      if (goal === 'lose_fat') picks.push(...rotate(cardioPool, dayIdx, wantCardio))
      picks.push(...rotate(strengthPool, dayIdx * wantStrength, wantStrength))
      if (goal !== 'lose_fat') picks.push(...rotate(cardioPool, dayIdx, wantCardio))
      // Strength pool too small for the day: top up from conditioning, never repeat an exercise in a day.
      for (const ex of rotate(cardioPool, dayIdx, 3)) if (picks.length < 3 && !picks.includes(ex)) picks.push(ex)
      picks.forEach((ex) => moveItems.push(toMoveItem(dow, ex)))
    })
  }

  // 6. Build RECOVER plan items: daily, targeted at the injuries first
  const recoverItems = []
  const perDay = goal === 'recover_injury' ? 3 : 2
  if (relevantRecovery.length > 0) {
    for (let dow = 1; dow <= 7; dow++) {
      rotate(relevantRecovery, (dow - 1) * perDay, perDay).forEach((rec, i) => {
        recoverItems.push({
          dayOfWeek: dow,
          title: rec.title,
          instructions: rec.instructions || null,
          sets: rec.sets || (i === 0 ? 3 : 2),
          reps: rec.reps || '12',
          tempo: rec.tempo || 'Slow',
          restSec: rec.restSec || 30,
          durationMin: rec.durationMin || null,
          painLimit: rec.painLimit || 4,
          safetyNote: rec.safetyNote || 'Focus on controlled range of motion.',
        })
      })
    }
  }

  // 7. Build EAT plan items (all 7 days) and enforce the 1,400 kcal floor.
  // Diet preferences narrow the pool only when enough meals still fit; otherwise we say so.
  const wantsProtein = restrictions.diet.highProtein || goal === 'build_muscle' || goal === 'lose_fat'
  const wantsLowCarb = restrictions.diet.lowCarb
  let preferenceShortfall = false
  const prefer = (pool) => {
    let out = pool
    if (wantsLowCarb) {
      const lc = out.filter((m) => has(m.tags, 'low_carb') || (m.carbsG != null && m.carbsG <= 25))
      if (lc.length >= 2) out = lc
      else if (pool.length) preferenceShortfall = true
    }
    if (wantsProtein) {
      const hp = out.filter((m) => has(m.tags, 'high_protein') || (m.proteinG || 0) >= 30)
      if (hp.length >= 2) out = hp
      else if (restrictions.diet.highProtein && pool.length) preferenceShortfall = true
    }
    return out
  }
  const ofType = (type) => prefer(safeMeals.filter((m) => m.mealType === type))
  const breakfasts = ofType('breakfast')
  const lunches = ofType('lunch')
  const snacks = ofType('snack')
  const dinners = ofType('dinner')
  if (preferenceShortfall) notApplied.push('diet_preference')

  // A strict set of restrictions can leave a meal type empty. Lunch and dinner can stand in for
  // each other, and a snack for breakfast; if a slot still has nothing, the specialist reviews it.
  const mainMeals = [...lunches, ...dinners]
  if (safeMeals.length > 0 && (!breakfasts.length || !lunches.length || !dinners.length)) reviewReasons.push({ code: 'thin_meal_pool' })
  const pick = (list, alt, i) => {
    const source = list.length ? list : alt
    return source.length ? source[i % source.length] : null
  }

  const eatItems = []
  if (safeMeals.length > 0) {
    for (let dow = 1; dow <= 7; dow++) {
      const dayMeals = [
        pick(breakfasts, snacks, dow - 1),
        pick(lunches, mainMeals, dow - 1),
        pick(snacks, [], dow - 1),
        pick(dinners, mainMeals, dow),
      ].filter(Boolean)
      const dayCalories = dayMeals.reduce((sum, m) => sum + (m.kcal || 0), 0)

      // Enforce 1,400 kcal floor: if total is below 1,400, add a fruit snack
      if (dayCalories < MIN_DAILY_CALORIES) dayMeals.push(topUpSnack(dow, MIN_DAILY_CALORIES - dayCalories + 50))

      dayMeals.forEach((m) => {
        eatItems.push({
          dayOfWeek: dow,
          mealType: m.mealType || 'snack',
          title: m.title,
          kcal: m.kcal,
          proteinG: m.proteinG ?? null,
          carbsG: m.carbsG ?? null,
          fatG: m.fatG ?? null,
        })
      })
    }
  }

  // 8. Build summary sentence
  const GOAL_LINE = {
    lose_fat: 'Built for fat loss: shorter rests and a conditioning item on training days, with protein-forward meals.',
    build_muscle: 'Built for muscle gain: strength work with an extra set, and protein-forward meals.',
    recover_injury: 'Built for recovery: the gentlest strength work first and a longer daily rehab block.',
    stay_healthy: 'Built for general health: balanced strength, conditioning and recovery.',
  }
  let summary = `Balanced 7-day plan with ${daysPerWeek} weekly workouts and daily recovery. ${GOAL_LINE[goal]}`
  if (injuryAreas.size > 0) {
    const areas = Array.from(injuryAreas).map((a) => a.replace('_', ' ')).join(' and ')
    summary = `Injury-aware draft customized to protect your ${areas}. ${daysPerWeek} training days scheduled with joint-safe modifications. ${GOAL_LINE[goal]}`
  }
  if (hasSeverePain) {
    summary = `High pain reported. High-load movements have been paused in favor of gentle physical therapy routines until your specialist reviews.`
  }

  return {
    summary,
    disclaimer: AI_DISCLAIMER,
    needsReview: reviewReasons.length > 0,
    reviewReasons,
    notApplied,
    move: moveItems,
    eat: eatItems,
    recover: recoverItems,
  }
}
