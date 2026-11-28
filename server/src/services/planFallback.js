// planFallback.js — Deterministic, injury-aware plan generator.
//
// Generates a customized 7-day plan from seed-content/*.json when:
// - No AI API key is configured
// - Network is offline
// - The AI provider fails or times out
//
// Guardrails:
// - Filters out exercises whose avoidFor contains any of the client's injury areas
// - If any injury has painLevel >= 7, sets needsReview: true and switches to gentle mobility
// - Enforces a daily calorie floor of 1,400 kcal
// - Filters meals based on allergies and disliked foods
// - Includes standard disclaimer

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { collectInjuries, buildRestrictions, mealConflict, movementConflict, topUpSnack } from './planSafety.js'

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
 * Seed meals that are safe for this client (allergies, dislikes, vegetarian).
 * Falls back to the whole library only if nothing is left, so a plan can still be built.
 */
export function safeMealPool(input) {
  const restrictions = buildRestrictions(input)
  const safe = mealsData.filter((meal) => !mealConflict(meal, restrictions))
  return { safe, all: mealsData }
}

/**
 * Generates a deterministic fallback plan from seed content.
 */
export function generateFallbackPlan(input) {
  const goal = input.goal || 'lose_fat'
  const daysPerWeek = Math.min(Math.max(Number(input.daysPerWeek) || 4, 2), 6)

  // 1. Identify injury body areas (structured injuries + free-text notes) and severe pain
  const { areas: injuryAreas, maxPain } = collectInjuries(input)
  const hasSeverePain = maxPain >= 7

  // 2. Filter exercises: exclude anything whose avoidFor intersects client's injury areas
  // (also anything whose title loads an injured area without being an adapted variation)
  const safeExercises = exercisesData.filter((ex) => {
    const avoid = ex.avoidFor || []
    if (avoid.some((area) => injuryAreas.has(area))) return false
    return !movementConflict(ex, injuryAreas)
  })

  // 3. Filter recovery exercises: prioritize exercises targeting client's injury areas
  const relevantRecovery = recoveryData
    .filter((rec) => !(rec.avoidFor || []).some((area) => injuryAreas.has(area)))
    .sort((x, y) => {
      const hit = (r) => ((r.bodyAreas || []).some((area) => injuryAreas.has(area)) ? 0 : 1)
      return hit(x) - hit(y)
    })

  // 4. Filter meals: allergies, disliked foods, vegetarian
  const { safe: safeMeals } = safeMealPool(input)
  // If the restrictions rule out every library meal, we still need a plan to show,
  // but a specialist must look at it before anything reaches the client.
  const noSafeMeals = safeMeals.length === 0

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

  const moveItems = []
  if (!hasSeverePain) {
    activeWorkoutDays.forEach((dow, dayIdx) => {
      // Pick 3 safe exercises per workout day
      const dayExercises = safeExercises.slice((dayIdx * 3) % safeExercises.length, ((dayIdx * 3) % safeExercises.length) + 3)
      // If sliced wrap-around was small, top up
      while (dayExercises.length < 3 && safeExercises.length > 0) {
        dayExercises.push(safeExercises[dayExercises.length % safeExercises.length])
      }

      dayExercises.forEach((ex) => {
        moveItems.push({
          dayOfWeek: dow,
          title: ex.title,
          sets: ex.sets || 3,
          reps: ex.reps || '10',
          tempo: ex.tempo || '3-0-1',
          restSec: ex.restSec || 60,
          durationMin: ex.durationMin || null,
          painLimit: ex.painLimit || (injuryAreas.size > 0 ? 4 : 5),
          safetyNote: ex.safetyNote || (injuryAreas.size > 0 ? 'Stop if pain increases.' : null),
        })
      })
    })
  }

  // 6. Build RECOVER plan items
  // Schedule daily recovery for all 7 days
  const recoverItems = []
  const recoveryPool = relevantRecovery.length > 0 ? relevantRecovery : recoveryData

  for (let dow = 1; dow <= 7; dow++) {
    // Pick 2 recovery movements per day
    const rec1 = recoveryPool[(dow - 1) % recoveryPool.length]
    const rec2 = recoveryPool[dow % recoveryPool.length]

    recoverItems.push({
      dayOfWeek: dow,
      title: rec1.title,
      sets: rec1.sets || 3,
      reps: rec1.reps || '12',
      tempo: rec1.tempo || 'Slow',
      restSec: rec1.restSec || 30,
      durationMin: rec1.durationMin || null,
      painLimit: rec1.painLimit || 4,
      safetyNote: rec1.safetyNote || 'Focus on controlled range of motion.',
    })

    if (rec2 && rec2.title !== rec1.title) {
      recoverItems.push({
        dayOfWeek: dow,
        title: rec2.title,
        sets: rec2.sets || 2,
        reps: rec2.reps || '15',
        tempo: rec2.tempo || 'Slow',
        restSec: rec2.restSec || 30,
        durationMin: rec2.durationMin || null,
        painLimit: rec2.painLimit || 4,
        safetyNote: rec2.safetyNote || null,
      })
    }
  }

  // 7. Build EAT plan items (all 7 days) and enforce 1,400 kcal floor
  const mealPool = noSafeMeals ? mealsData : safeMeals
  const breakfasts = mealPool.filter((m) => m.mealType === 'breakfast')
  const lunches = mealPool.filter((m) => m.mealType === 'lunch')
  const snacks = mealPool.filter((m) => m.mealType === 'snack')
  const dinners = mealPool.filter((m) => m.mealType === 'dinner')

  // A strict set of restrictions can leave a meal type empty. Lunch and dinner can stand in for
  // each other, and a snack for breakfast; if a slot still has nothing, the specialist reviews it.
  const mainMeals = [...lunches, ...dinners]
  const thinPool = noSafeMeals || !breakfasts.length || !lunches.length || !dinners.length
  const pick = (list, alt, i) => {
    const source = list.length ? list : alt
    return source.length ? source[i % source.length] : null
  }

  const eatItems = []
  for (let dow = 1; dow <= 7; dow++) {
    const dayMeals = [
      pick(breakfasts, snacks, dow - 1),
      pick(lunches, mainMeals, dow - 1),
      pick(snacks, [], dow - 1),
      pick(dinners, mainMeals, dow),
    ].filter(Boolean)
    let dayCalories = dayMeals.reduce((sum, m) => sum + (m.kcal || 0), 0)

    // Enforce 1,400 kcal floor: if total is below 1,400, top up or add a snack
    if (dayCalories < MIN_DAILY_CALORIES) {
      const extraKcalNeeded = MIN_DAILY_CALORIES - dayCalories
      dayMeals.push(topUpSnack(dow, extraKcalNeeded + 50))
    }

    dayMeals.forEach((m) => {
      eatItems.push({
        dayOfWeek: dow,
        mealType: m.mealType || 'snack',
        title: m.title,
        kcal: m.kcal || 350,
        proteinG: m.proteinG || 20,
        carbsG: m.carbsG || 35,
        fatG: m.fatG || 12,
      })
    })
  }

  // 8. Build summary sentence
  let summary = `Balanced 7-day plan with ${daysPerWeek} weekly workouts and daily recovery.`
  if (injuryAreas.size > 0) {
    const areas = Array.from(injuryAreas).map((a) => a.replace('_', ' ')).join(' and ')
    summary = `Injury-aware draft customized to protect your ${areas}. ${daysPerWeek} training days scheduled with joint-safe modifications.`
  }
  if (hasSeverePain) {
    summary = `High pain reported. High-load movements have been paused in favor of gentle physical therapy routines until your specialist reviews.`
  }

  return {
    summary,
    disclaimer: AI_DISCLAIMER,
    needsReview: hasSeverePain || thinPool,
    move: moveItems,
    eat: eatItems,
    recover: recoverItems,
  }
}
