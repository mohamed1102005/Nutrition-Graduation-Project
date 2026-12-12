// test-ai-safety.js — AI plan safety, honesty and handover (WP-D).
//
// Run `npm run db:reset` (or point DB_PATH at a freshly reset copy) first; this suite adds users and plans.
//
// Covers:
//  1. mealType variants ("Breakfast", "brunch") are normalised, "Send to specialist" saves them, unknown ones fall back
//  2. A damaged stored draft returns 409, never a 500
//  3. Allergens: English and Arabic synonyms are removed; an unknown allergy sets needsReview and names the item
//  4. Vegan is its own restriction
//  5. Injuries: hamstring (and other unknown areas) are protected or flagged; "tempo" / "band" no longer excuse a hazard
//  6. An empty move list sets needsReview
//  7. Honest inputs: equipment, goal and diet change the fallback; what is not applied is said
//  8. fallbackReason: no_key, timeout, provider_error, invalid_output, and the startup warning
//  9. Consent, daily limit, input length caps
// 10. Injury notes reach the specialists; no orphan drafts

import assert from 'node:assert'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import app from './src/app.js'
import db from './src/db/connection.js'
import { generatePlan } from './src/services/aiPlanner.js'
import * as S from './src/services/planSafety.js'

const PORT = Number(process.env.TEST_PORT) || 4044
const baseUrl = `http://localhost:${PORT}/api`
const realFetch = globalThis.fetch
let passed = 0
const ok = (msg) => {
  passed++
  console.log(`  ✓ ${msg}`)
}

// ── Mock Gemini ─────────────────────────────────────────────────────────────
let geminiMode = null
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('generativelanguage.googleapis.com')) return geminiMode(opts)
  return realFetch(url, opts)
}
const geminiOk = (obj) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] } }] }), { status: 200 })

const mkItem = (dayOfWeek, title, extra = {}) => ({ dayOfWeek, title, sets: 3, reps: '10', painLimit: 4, safetyNote: 'Stop if pain rises', ...extra })
/** A model answer. `eat` is a function (day) -> meals; `move` a list. */
const modelPlan = ({ move = [mkItem(1, 'Lat pulldown')], eat, recover } = {}) => ({
  summary: 'Test plan from the mock model.',
  move,
  eat: Array.from({ length: 7 }, (_, i) => i + 1).flatMap((d) =>
    eat
      ? eat(d)
      : [
          { dayOfWeek: d, mealType: 'breakfast', title: 'Oats cooked with water, banana, chia and cinnamon', kcal: 450 },
          { dayOfWeek: d, mealType: 'lunch', title: 'Lentils with rice, cumin and spinach', kcal: 550 },
          { dayOfWeek: d, mealType: 'dinner', title: 'Okra stew with tomato and rice', kcal: 500 },
        ]
  ),
  recover: recover || [mkItem(1, 'Quad sets')],
})

async function call(method, path, token, body) {
  const res = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) }
}
const login = async (email) => {
  const r = await call('POST', '/auth/login', null, { email, password: 'demo1234' })
  return { token: r.json.data.token, id: r.json.data.user.id }
}
const register = async (label) => {
  const r = await call('POST', '/auth/register', null, { name: `AI ${label}`, email: `ai-${label}-${Date.now()}@demo.com`, password: 'demo1234' })
  return { token: r.json.data.token, id: r.json.data.user.id }
}
const titles = (list) => list.map((m) => m.title)

async function run() {
  const server = app.listen(PORT)
  console.log(`Starting AI safety suite on ${baseUrl}...\n`)

  try {
    delete process.env.AI_API_KEY
    delete process.env.AI_DAILY_LIMIT
    const sara = await login('sara@demo.com')

    // ── 8. fallbackReason (no key) ──────────────────────────────────────
    console.log('--- fallbackReason ---')
    let r = await call('POST', '/ai/plan', sara.token, { consent: true, goal: 'lose_fat', equipment: ['Full Gym'] })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.source, 'fallback')
    assert.strictEqual(r.json.data.fallbackReason, 'no_key')
    assert.strictEqual(db.prepare('SELECT fallback_reason FROM ai_plan_requests WHERE id = ?').get(r.json.data.requestId).fallback_reason, 'no_key')
    ok('No key: fallbackReason "no_key" is returned and stored')

    const here = dirname(fileURLToPath(import.meta.url))
    const out = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `console.warn = (m) => process.stdout.write(String(m)); await import(${JSON.stringify('file:///' + join(here, 'src/routes/ai.js').replace(/\\/g, '/'))}); process.exit(0)`],
      { env: { ...process.env, AI_API_KEY: '' }, encoding: 'utf8' }
    )
    assert.ok(out.includes('AI_API_KEY is not set'), `startup warning missing: ${out}`)
    ok('The server warns at startup when no AI key is configured')

    process.env.AI_API_KEY = 'test-key-not-real'
    const gen = (input) => generatePlan(input)

    geminiMode = () => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    }
    assert.strictEqual((await gen({ goal: 'lose_fat' })).fallbackReason, 'timeout')
    geminiMode = () => new Response('quota', { status: 429 })
    assert.strictEqual((await gen({ goal: 'lose_fat' })).fallbackReason, 'provider_error')
    geminiMode = () => geminiOk('this is not json')
    assert.strictEqual((await gen({ goal: 'lose_fat' })).fallbackReason, 'invalid_output')
    geminiMode = () => geminiOk({ summary: 'x', move: [], eat: [], recover: [] })
    assert.strictEqual((await gen({ goal: 'lose_fat' })).fallbackReason, 'invalid_output')
    geminiMode = () => geminiOk(modelPlan())
    const good = await gen({ goal: 'lose_fat' })
    assert.strictEqual(good.source, 'ai')
    assert.strictEqual(good.fallbackReason, null)
    ok('Timeout, provider error, bad JSON and invalid output each give their own fallbackReason; a good answer gives none')

    // ── 1. mealType ─────────────────────────────────────────────────────
    console.log('--- mealType ---')
    const mealVariants = ['Breakfast', 'brunch', 'LUNCH', 'Dinner ', 'Late dinner', 'Snack', 'post-workout snack']
    geminiMode = () =>
      geminiOk(
        modelPlan({
          eat: (d) => [
            { dayOfWeek: d, mealType: mealVariants[d - 1], title: `Safe meal ${d} with rice and lentils`, kcal: 800 },
            { dayOfWeek: d, mealType: 'Lunch', title: `Chicken and rice ${d}`, kcal: 600 },
          ],
        })
      )
    r = await call('POST', '/ai/plan', sara.token, { goal: 'lose_fat', diet: 'No restriction', allergies: [], dislikedFoods: 'zzz' })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.source, 'ai')
    const types = new Set(r.json.data.draft.eat.map((m) => m.mealType))
    assert.ok([...types].every((t) => ['breakfast', 'lunch', 'dinner', 'snack'].includes(t)), `unexpected meal types ${[...types]}`)
    const sent = await call('POST', `/ai/plan/${r.json.data.requestId}/send`, sara.token)
    assert.strictEqual(sent.status, 200, JSON.stringify(sent.json))
    const eatPlan = sent.json.data.planIds.map((id) => db.prepare('SELECT * FROM plans WHERE id = ?').get(id)).find((p) => p.service === 'eat')
    const eatTypes = db.prepare('SELECT DISTINCT meal_type FROM plan_items WHERE plan_id = ?').all(eatPlan.id).map((x) => x.meal_type)
    assert.ok(eatTypes.every((t) => ['breakfast', 'lunch', 'dinner', 'snack'].includes(t)))
    ok('"Breakfast", "brunch", "Late dinner" and friends are normalised and Send to specialist saves them (no 500)')

    geminiMode = () => geminiOk(modelPlan({ eat: (d) => [{ dayOfWeek: d, mealType: 'Suhoor', title: 'Foul', kcal: 1500 }] }))
    const unknownType = await gen({ goal: 'lose_fat' })
    assert.strictEqual(unknownType.source, 'fallback')
    assert.strictEqual(unknownType.fallbackReason, 'invalid_output')
    ok('An unknown mealType is rejected with a clear reason (invalid_output) instead of being saved')

    // ── 2. Damaged / old stored drafts ──────────────────────────────────
    console.log('--- stored drafts ---')
    const putDraft = (clientId, output) =>
      Number(db.prepare("INSERT INTO ai_plan_requests (client_id, input_json, output_json, provider, status, created_at) VALUES (?, '{}', ?, 'fallback', 'generated', '2020-01-01T00:00:00Z')").run(clientId, output).lastInsertRowid)
    for (const [label, body] of [
      ['not JSON', '{oops'],
      ['null', 'null'],
      ['missing arrays', JSON.stringify({ move: [] })],
      ['bad day', JSON.stringify({ move: [{ dayOfWeek: 'x', title: 'a' }], eat: [], recover: [] })],
      ['unknown meal type', JSON.stringify({ move: [], eat: [{ dayOfWeek: 1, mealType: 'suhoor', title: 'Foul', kcal: 400 }], recover: [] })],
    ]) {
      const id = putDraft(sara.id, body)
      const res = await call('POST', `/ai/plan/${id}/send`, sara.token)
      assert.strictEqual(res.status, 409, `${label}: ${res.status} ${JSON.stringify(res.json)}`)
      assert.strictEqual(res.json.error.code, 'DRAFT_CORRUPT')
    }
    const legacy = putDraft(sara.id, JSON.stringify({ summary: 'old', move: [], eat: [{ dayOfWeek: 1, mealType: 'Breakfast', title: 'Foul', kcal: 400 }], recover: [] }))
    const legacySend = await call('POST', `/ai/plan/${legacy}/send`, sara.token)
    assert.strictEqual(legacySend.status, 200, JSON.stringify(legacySend.json))
    ok('A corrupt stored draft returns 409 DRAFT_CORRUPT; an old draft with "Breakfast" is repaired on send')

    // ── 3. Allergens ────────────────────────────────────────────────────
    console.log('--- allergens ---')
    const allergyCases = [
      ['حساسية الفول السوداني', /peanut|almond|walnut|pistachio|cashew|hazelnut|nuts?\b/i],
      ['lactose intolerant', /milk|cheese|yogh?urt|labneh|halloumi|cottage|cream|(?<!nut )butter/i],
      ['لاكتوز', /milk|cheese|yogh?urt|labneh|halloumi|cottage|cream|(?<!nut )butter/i],
      ['gluten free', /bread|pasta|wheat|toast|baladi|koshari|freekeh|bulgur|oats|cracker|wrap|sandwich/i],
      ['حساسية القمح', /bread|pasta|wheat|toast|baladi|koshari|freekeh|bulgur|oats|cracker|wrap|sandwich/i],
      ['eggs', /\beggs?\b|omelet|shakshuka|mayo/i],
      ['بيض', /\beggs?\b|omelet|shakshuka|mayo/i],
      ['fish allergy', /fish|tuna|tilapia|salmon|sardine/i],
      ['shellfish', /shrimp|prawn|crab|lobster|calamari/i],
      ['جمبري', /shrimp|prawn|crab|lobster|calamari/i],
      ['soy', /\bsoy|tofu|edamame/i],
      ['sesame', /sesame|tahini|hummus/i],
      ['سمسم', /sesame|tahini|hummus/i],
    ]
    const dirty = [
      'Peanut butter toast', 'Almond oats', 'Labneh sandwich with milk', 'Grilled halloumi', 'Whole wheat pasta', 'Koshari with bread',
      'Shakshuka with eggs', 'Omelette', 'Tuna salad', 'Grilled tilapia', 'Shrimp rice', 'Tofu stir fry', 'Tahini salad', 'Hummus plate',
    ]
    for (const [allergy, bad] of allergyCases) {
      geminiMode = () =>
        geminiOk(
          modelPlan({
            eat: (d) => [
              { dayOfWeek: d, mealType: 'breakfast', title: dirty[(d - 1) % dirty.length], kcal: 500 },
              { dayOfWeek: d, mealType: 'lunch', title: dirty[(d + 6) % dirty.length], kcal: 500 },
              { dayOfWeek: d, mealType: 'dinner', title: dirty[(d + 3) % dirty.length], kcal: 500 },
            ],
          })
        )
      const ai = await gen({ allergies: allergy, goal: 'stay_healthy' })
      assert.strictEqual(ai.source, 'ai')
      const left = titles(ai.draft.eat).filter((t) => bad.test(t))
      assert.deepStrictEqual(left, [], `AI path kept ${left} for "${allergy}"`)
      assert.ok(ai.draft.adjustments.replacedMeals.length > 0, `nothing replaced for "${allergy}"`)
      delete process.env.AI_API_KEY
      const fb = await gen({ allergies: allergy, goal: 'stay_healthy' })
      process.env.AI_API_KEY = 'test-key-not-real'
      assert.strictEqual(fb.source, 'fallback')
      assert.deepStrictEqual(titles(fb.draft.eat).filter((t) => bad.test(t)), [], `fallback kept a "${allergy}" meal`)
      assert.ok(fb.draft.eat.length > 0)
    }
    ok(`${allergyCases.length} English and Arabic allergy phrases remove the matching meals on the AI path and in the fallback`)

    const hidden = await gen({ allergies: ['peanuts', 'shellfish'], goal: 'stay_healthy' })
    assert.ok(S.allergenCategories('peanuts and shellfish').has('nuts') && S.allergenCategories('peanuts and shellfish').has('shellfish'))
    assert.strictEqual(hidden.draft.needsReview, false, JSON.stringify(hidden.draft.reviewReasons))
    ok('A recognised allergy does not raise a false review flag')

    delete process.env.AI_API_KEY
    const unknownAllergy = await gen({ allergies: 'kiwi, peanuts', goal: 'stay_healthy' })
    assert.strictEqual(unknownAllergy.draft.needsReview, true)
    const ur = unknownAllergy.draft.reviewReasons.find((x) => x.code === 'unrecognized_allergy')
    assert.deepStrictEqual(ur.items, ['kiwi'])
    const unknownDiet = await gen({ diet: 'paleo' })
    assert.deepStrictEqual(unknownDiet.draft.reviewReasons.find((x) => x.code === 'unrecognized_diet').items, ['paleo'])
    assert.strictEqual(unknownDiet.draft.needsReview, true)
    process.env.AI_API_KEY = 'test-key-not-real'
    ok('An allergy or diet we do not recognise sets needsReview and names the item ("kiwi", "paleo")')

    // ── 4. Vegan ────────────────────────────────────────────────────────
    console.log('--- vegan ---')
    assert.strictEqual(S.parseDiet('Vegan').vegan, true)
    assert.strictEqual(S.parseDiet('Vegetarian').vegan, false)
    assert.strictEqual(S.parseDiet('Vegetarian').vegetarian, true)
    assert.strictEqual(S.parseDiet('Pescatarian').pescatarian, true)
    const animal = /egg|yogh?urt|milk|cheese|labneh|halloumi|cottage|honey|chicken|beef|kofta|turkey|fish|tuna|tilapia|shakshuka|butter|ghee/i
    geminiMode = () =>
      geminiOk(
        modelPlan({
          eat: (d) => [
            { dayOfWeek: d, mealType: 'breakfast', title: 'Scrambled eggs with cheese', kcal: 500 },
            { dayOfWeek: d, mealType: 'lunch', title: 'Greek yogurt with honey', kcal: 500 },
            { dayOfWeek: d, mealType: 'dinner', title: 'Grilled chicken with rice', kcal: 500 },
          ],
        })
      )
    const veganAi = await gen({ diet: 'Vegan', goal: 'stay_healthy' })
    assert.strictEqual(veganAi.source, 'ai')
    assert.deepStrictEqual(titles(veganAi.draft.eat).filter((t) => animal.test(t)), [])
    delete process.env.AI_API_KEY
    const veganFb = await gen({ diet: 'vegan', goal: 'stay_healthy' })
    assert.deepStrictEqual(titles(veganFb.draft.eat).filter((t) => animal.test(t)), [])
    assert.ok(veganFb.draft.eat.length >= 21)
    const vegFb = await gen({ diet: 'Vegetarian', goal: 'stay_healthy' })
    assert.ok(titles(vegFb.draft.eat).some((t) => /egg|yogh?urt|cheese|halloumi/i.test(t)), 'vegetarian keeps eggs and dairy')
    assert.deepStrictEqual(titles(vegFb.draft.eat).filter((t) => /chicken|beef|kofta|turkey|fish|tuna|tilapia/i.test(t)), [])
    const pesc = await gen({ diet: 'pescatarian', goal: 'stay_healthy' })
    assert.deepStrictEqual(titles(pesc.draft.eat).filter((t) => /chicken|beef|kofta|turkey/i.test(t)), [])
    // Vegan with nuts + gluten + soy + sesame leaves very little: it must be flagged, not padded from the whole library.
    const veganHard = await gen({ diet: 'vegan', allergies: 'nuts, gluten, soy, sesame, dairy, eggs, fish, shellfish, legumes', goal: 'stay_healthy' })
    assert.strictEqual(veganHard.draft.needsReview, true)
    assert.deepStrictEqual(titles(veganHard.draft.eat).filter((t) => animal.test(t)), [])
    process.env.AI_API_KEY = 'test-key-not-real'
    ok('Vegan removes eggs, dairy, honey and meat; vegetarian keeps eggs and dairy; pescatarian keeps fish; impossible combinations are flagged')

    // ── 5. Injuries ─────────────────────────────────────────────────────
    console.log('--- injuries ---')
    const safeTitle = { painLimit: 4, safetyNote: 'Stop if pain rises' }
    assert.strictEqual(S.normalizeArea('hamstring'), 'hamstring')
    assert.ok(S.movementConflict({ title: 'Romanian deadlift', ...safeTitle }, new Set(['hamstring'])), 'RDL must go for a hamstring injury')
    assert.ok(S.movementConflict({ title: 'Walking lunges', ...safeTitle }, new Set(['groin'])))
    assert.ok(S.movementConflict({ title: 'Calf raise', ...safeTitle }, new Set(['calf'])))
    assert.ok(S.movementConflict({ title: 'Dumbbell bench press', ...safeTitle }, new Set(['chest'])))
    assert.ok(S.areasFromText('sore hamstring and calf, tight chest, groin pull').size === 4)
    assert.ok(S.areasFromText('ألم في الركبة والكتف').has('knee'))
    ok('Hamstring, calf, groin and chest now have hazard rules (and are recognised in notes)')

    for (const title of ['Tempo deadlift', 'Banded squat', 'Seated good morning', 'Limited-range deadlift', 'Band-resisted lunge']) {
      const area = /squat|lunge/.test(title) ? 'knee' : 'lower_back'
      assert.ok(S.movementConflict({ title, ...safeTitle }, new Set([area])), `"${title}" must still be removed for ${area}`)
    }
    assert.strictEqual(S.movementConflict({ title: 'Box squat to 60 deg', ...safeTitle }, new Set(['knee'])), null)
    assert.ok(S.movementConflict({ title: 'Box squat to 60 deg', painLimit: 8, safetyNote: 'x' }, new Set(['knee'])), 'adapted variation still needs a pain limit of 5 or less')
    assert.ok(S.movementConflict({ title: 'Box squat to 60 deg', painLimit: 4 }, new Set(['knee'])), 'and a safety note')
    ok('The tempo / band / seated / limited keyword loophole is closed; listed adapted variations still pass')

    geminiMode = () =>
      geminiOk(
        modelPlan({
          move: [
            mkItem(1, 'Romanian deadlift'),
            mkItem(1, 'Tempo deadlift'),
            mkItem(1, 'Banded squat'),
            mkItem(1, 'Leg curl'),
            mkItem(1, 'Box squat to 60 deg'),
            mkItem(1, 'Lat pulldown'),
          ],
        })
      )
    const hs = await gen({ injuries: [{ bodyArea: 'hamstring', painLevel: 4 }, { bodyArea: 'knee', painLevel: 3 }, { bodyArea: 'lower_back', painLevel: 3 }] })
    assert.strictEqual(hs.source, 'ai')
    assert.deepStrictEqual(titles(hs.draft.move).sort(), ['Box squat to 60 deg', 'Lat pulldown'])
    assert.ok(hs.draft.injuryAreas.includes('hamstring'))
    ok('An injury list with hamstring + knee + lower back: only the box squat and the pulldown survive on the AI path')

    const jaw = await gen({ injuries: [{ bodyArea: 'jaw', painLevel: 3 }], goal: 'stay_healthy' })
    assert.strictEqual(jaw.draft.needsReview, true)
    assert.deepStrictEqual(jaw.draft.reviewReasons.find((x) => x.code === 'unrecognized_injury_area').items, ['jaw'])
    assert.ok(jaw.draft.injuryAreas.includes('jaw'), 'unknown areas are kept, not dropped')
    const vague = await gen({ injuryNotes: 'it hurts when I sit for long', goal: 'stay_healthy' })
    assert.ok(vague.draft.reviewReasons.some((x) => x.code === 'injury_notes_unmatched'))
    ok('An unknown body area ("jaw") and notes that name no area are kept and force needsReview')

    // ── 6. Empty move list ──────────────────────────────────────────────
    console.log('--- empty move list ---')
    geminiMode = () => geminiOk(modelPlan({ move: [mkItem(1, 'Tempo deadlift'), mkItem(3, 'Banded squat')] }))
    const emptyAi = await gen({ injuries: [{ bodyArea: 'lower_back', painLevel: 3 }, { bodyArea: 'knee', painLevel: 3 }] })
    assert.strictEqual(emptyAi.draft.move.length, 0)
    assert.strictEqual(emptyAi.draft.needsReview, true)
    assert.ok(emptyAi.draft.reviewReasons.some((x) => x.code === 'no_move_items'))
    delete process.env.AI_API_KEY
    const allAreas = ['neck', 'shoulder', 'upper_back', 'lower_back', 'elbow_wrist', 'hip', 'knee', 'ankle_foot', 'hamstring', 'quad', 'calf', 'groin', 'chest', 'glute', 'core']
    const emptyFb = await gen({ injuries: allAreas.map((a) => ({ bodyArea: a, painLevel: 3 })), equipment: ['Bodyweight Only'], goal: 'stay_healthy' })
    assert.strictEqual(emptyFb.draft.needsReview, true)
    assert.ok(emptyFb.draft.reviewReasons.some((x) => ['few_safe_moves', 'no_move_items'].includes(x.code)), 'a nearly empty move list is flagged')
    assert.ok(emptyFb.draft.move.length > 0 || emptyFb.draft.reviewReasons.some((x) => x.code === 'no_move_items'))
    const severe = await gen({ injuries: [{ bodyArea: 'knee', painLevel: 8 }] })
    assert.strictEqual(severe.draft.move.length, 0)
    assert.strictEqual(severe.draft.needsReview, true)
    process.env.AI_API_KEY = 'test-key-not-real'
    ok('When injuries remove every exercise the plan has no move items and needsReview is set')

    // ── 7. Honest inputs ────────────────────────────────────────────────
    console.log('--- inputs used ---')
    delete process.env.AI_API_KEY
    const bw = await gen({ equipment: ['Bodyweight Only'], goal: 'build_muscle', daysPerWeek: 4 })
    assert.ok(bw.draft.move.length > 0)
    assert.deepStrictEqual(titles(bw.draft.move).filter((t) => /barbell|lat pulldown|cable|leg press|goblet|dumbbell|bike/i.test(t)), [], 'bodyweight only must not get gym equipment')
    const gym = await gen({ equipment: ['Full Gym'], goal: 'build_muscle', daysPerWeek: 4 })
    assert.ok(titles(gym.draft.move).some((t) => /lat pulldown|cable|leg press|goblet|dumbbell/i.test(t)))
    const bands = await gen({ equipment: ['Resistance Bands'], goal: 'stay_healthy' })
    assert.ok(titles(bands.draft.move).some((t) => /band/i.test(t)))
    ok('Equipment is applied: bodyweight-only gets no gym moves, full gym does, bands get band moves')

    const fat = await gen({ goal: 'lose_fat', equipment: ['Full Gym'], daysPerWeek: 4 })
    const muscle = await gen({ goal: 'build_muscle', equipment: ['Full Gym'], daysPerWeek: 4 })
    assert.notDeepStrictEqual(titles(fat.draft.move), titles(muscle.draft.move))
    assert.ok(fat.draft.move.some((m) => /walk|bike|circuit/i.test(m.title)), 'fat loss adds conditioning')
    const lowCarb = await gen({ diet: 'Low carb', goal: 'stay_healthy' })
    const noDiet = await gen({ diet: 'No restriction', goal: 'stay_healthy' })
    assert.notDeepStrictEqual(titles(lowCarb.draft.eat), titles(noDiet.draft.eat))
    const odd = await gen({ goal: 'zzz', equipment: 'trx', daysPerWeek: 4 })
    assert.ok(odd.draft.notApplied.includes('goal') && odd.draft.notApplied.includes('equipment'))
    assert.deepStrictEqual(noDiet.draft.notApplied, [])
    process.env.AI_API_KEY = 'test-key-not-real'
    ok('Goal and diet change the fallback plan; inputs it cannot apply are listed in notApplied')

    // ── 9. Consent, limits, caps ────────────────────────────────────────
    console.log('--- consent, limits, caps ---')
    delete process.env.AI_API_KEY
    const fresh = await register('consent')
    r = await call('GET', '/ai/status', fresh.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.consent.accepted, false)
    assert.strictEqual(typeof r.json.data.externalProvider, 'boolean')
    assert.deepStrictEqual(r.json.data.fieldsWithoutSpecialist, ['move', 'eat', 'recover'])
    r = await call('POST', '/ai/plan', fresh.token, { goal: 'lose_fat' })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'CONSENT_REQUIRED')
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ai_plan_requests WHERE client_id = ?').get(fresh.id).n, 0)
    r = await call('POST', '/ai/plan', fresh.token, { goal: 'lose_fat', consent: true })
    assert.strictEqual(r.status, 200)
    const consentRow = db.prepare('SELECT * FROM ai_consents WHERE user_id = ?').get(fresh.id)
    assert.ok(consentRow && consentRow.version >= 1 && consentRow.accepted_at)
    r = await call('POST', '/ai/plan', fresh.token, { goal: 'lose_fat' })
    assert.strictEqual(r.status, 200, 'consent is remembered')
    r = await call('GET', '/ai/status', fresh.token)
    assert.strictEqual(r.json.data.consent.accepted, true)
    assert.strictEqual(r.json.data.usage.used, 2)
    ok('The first AI request needs consent (409 CONSENT_REQUIRED), the acceptance is stored with its version, and status reports it')

    process.env.AI_DAILY_LIMIT = '3'
    r = await call('POST', '/ai/plan', fresh.token, { goal: 'lose_fat' })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.usage.remaining, 0)
    r = await call('POST', '/ai/plan', fresh.token, { goal: 'lose_fat' })
    assert.strictEqual(r.status, 429)
    assert.strictEqual(r.json.error.code, 'AI_DAILY_LIMIT')
    const other = await register('limit-other')
    r = await call('POST', '/ai/plan', other.token, { goal: 'lose_fat', consent: true })
    assert.strictEqual(r.status, 200, 'the limit is per user')
    delete process.env.AI_DAILY_LIMIT
    ok('A per-user daily limit stops the 4th draft with 429 AI_DAILY_LIMIT and does not affect other users')

    const long = (n) => 'x'.repeat(n)
    for (const body of [
      { goal: long(41) },
      { injuryNotes: long(501) },
      { diet: long(61) },
      { dislikedFoods: long(301) },
      { allergies: long(301) },
      { allergies: Array.from({ length: 21 }, () => 'egg') },
      { equipment: long(201) },
      { injuries: Array.from({ length: 13 }, () => ({ bodyArea: 'knee', painLevel: 3 })) },
      { injuries: [{ bodyArea: long(61), painLevel: 3 }] },
    ]) {
      r = await call('POST', '/ai/plan', sara.token, body)
      assert.strictEqual(r.status, 400, `${Object.keys(body)[0]} should be capped`)
    }
    ok('Free-text fields have length caps (goal, notes, diet, dislikes, allergies, equipment, injuries)')

    // ── 10. Handover: notes and orphan drafts ───────────────────────────
    console.log('--- handover ---')
    r = await call('POST', '/ai/plan', sara.token, { goal: 'recover_injury', injuryNotes: 'knee rehab, squats limited to 60 degrees', allergies: 'kiwi' })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.draft.injuryNotes, 'knee rehab, squats limited to 60 degrees')
    const sentSara = await call('POST', `/ai/plan/${r.json.data.requestId}/send`, sara.token)
    assert.strictEqual(sentSara.status, 200)
    assert.deepStrictEqual(sentSara.json.data.skippedFields, [])
    const plans = sentSara.json.data.planIds.map((id) => db.prepare('SELECT * FROM plans WHERE id = ?').get(id))
    const byService = Object.fromEntries(plans.map((p) => [p.service, p]))
    assert.ok(byService.recover.summary.includes('squats limited to 60 degrees'), 'the physical therapist sees the notes')
    assert.ok(byService.move.summary.includes('squats limited to 60 degrees'))
    assert.ok(!byService.eat.summary.includes('squats limited'))
    assert.ok(byService.eat.summary.includes('kiwi'), 'the dietitian is told which allergy was not understood')
    assert.ok(plans.every((p) => p.author_id != null))
    ok('Injury notes land in the move and recover plan summaries; the unrecognised allergy is named in the eat plan summary')

    const lonely = await register('orphans')
    const trainer = db.prepare("SELECT user_id FROM specialists WHERE type = 'trainer' LIMIT 1").get().user_id
    db.prepare("INSERT INTO care_team (client_id, specialist_id, status) VALUES (?, ?, 'active')").run(lonely.id, trainer)
    const oldOrphan = Number(
      db.prepare("INSERT INTO plans (client_id, service, author_id, source, status, title, summary) VALUES (?, 'eat', NULL, 'ai', 'draft', 'old orphan', 'x')").run(lonely.id).lastInsertRowid
    )
    r = await call('GET', '/ai/status', lonely.token)
    assert.deepStrictEqual(r.json.data.fieldsWithoutSpecialist, ['eat', 'recover'])
    r = await call('POST', '/ai/plan', lonely.token, { goal: 'lose_fat', consent: true })
    assert.deepStrictEqual(r.json.data.fieldsWithoutSpecialist, ['eat', 'recover'])
    const sentLonely = await call('POST', `/ai/plan/${r.json.data.requestId}/send`, lonely.token)
    assert.strictEqual(sentLonely.status, 200, JSON.stringify(sentLonely.json))
    assert.deepStrictEqual(sentLonely.json.data.sentFields, ['move'])
    assert.deepStrictEqual(sentLonely.json.data.skippedFields, ['eat', 'recover'])
    const open = db.prepare("SELECT service, author_id FROM plans WHERE client_id = ? AND source = 'ai' AND status = 'draft'").all(lonely.id)
    assert.deepStrictEqual(open, [{ service: 'move', author_id: trainer }])
    assert.strictEqual(db.prepare('SELECT status FROM plans WHERE id = ?').get(oldOrphan).status, 'archived')
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM plans WHERE client_id = ? AND author_id IS NULL AND status = ?').get(lonely.id, 'draft').n, 0)
    ok('Drafts are created only for fields with a specialist, the skipped fields are reported, and old orphan drafts are archived')

    console.log(`\nAI safety: ${passed} checks passed.`)
  } finally {
    server.close()
    globalThis.fetch = realFetch
    delete process.env.AI_API_KEY
  }
}

run().catch((err) => {
  console.error('\n✗ FAILED:', err)
  process.exit(1)
})
