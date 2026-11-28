// planSafety.js — shared safety rules for plan generation.
//
// Used by both the AI path (aiPlanner.js) and the deterministic path (planFallback.js)
// so a client gets the same protection no matter which one produced the draft:
//   - injury areas (from structured injuries AND free-text notes, English or Arabic)
//   - movements that load an injured area
//   - meals that clash with allergies, disliked foods or a vegetarian diet

// ── Injury areas ────────────────────────────────────────────────────────────

/** Normalizes a body-area string into a standard token (knee, lower_back, ...). */
export function normalizeArea(str) {
  const s = String(str || '').toLowerCase()
  if (!s.trim()) return ''
  if (s.includes('knee') || s.includes('ركب')) return 'knee'
  if (s.includes('back') || s.includes('spine') || s.includes('ظهر') || s.includes('فقر')) {
    return s.includes('upper') || s.includes('علوي') ? 'upper_back' : 'lower_back'
  }
  if (s.includes('shoulder') || s.includes('كتف')) return 'shoulder'
  if (s.includes('neck') || s.includes('رقب') || s.includes('عنق')) return 'neck'
  if (s.includes('hip') || s.includes('ورك') || s.includes('حوض')) return 'hip'
  if (s.includes('ankle') || s.includes('foot') || s.includes('feet') || s.includes('كاحل') || s.includes('قدم')) return 'ankle_foot'
  if (s.includes('wrist') || s.includes('elbow') || s.includes('معصم') || s.includes('كوع')) return 'elbow_wrist'
  return s.trim()
}

const UPPER_BACK_SRC = 'upper\\s*back|الظهر العلوي|ظهر علوي'

const TEXT_AREA_PATTERNS = [
  ['knee', /knee|ركب/i],
  ['lower_back', /back|spine|ظهر|فقر/i],
  ['shoulder', /shoulder|كتف/i],
  ['neck', /neck|رقب|عنق/i],
  ['hip', /\bhips?\b|ورك|حوض/i],
  ['ankle_foot', /ankle|\bfoot\b|\bfeet\b|كاحل|قدم/i],
  ['elbow_wrist', /wrist|elbow|معصم|كوع/i],
]

/** Finds injury areas mentioned in free text, e.g. "knee rehab, no deep squats". */
export function areasFromText(text) {
  const s = String(text || '')
  const found = new Set()
  // Take "upper back" out first so it is not also read as a lower-back problem.
  if (new RegExp(UPPER_BACK_SRC, 'i').test(s)) found.add('upper_back')
  const rest = s.replace(new RegExp(UPPER_BACK_SRC, 'gi'), ' ')
  for (const [area, re] of TEXT_AREA_PATTERNS) {
    if (re.test(rest)) found.add(area)
  }
  return found
}

/**
 * Reads every injury signal in the input.
 * @returns {{ areas: Set<string>, maxPain: number }}
 */
export function collectInjuries(input) {
  const areas = new Set()
  let maxPain = 0
  const list = Array.isArray(input?.injuries) ? input.injuries : []
  for (const inj of list) {
    const area = normalizeArea(inj.bodyArea || inj.area)
    if (area) areas.add(area)
    const level = Number(inj.painLevel || inj.level || 0)
    if (level > maxPain) maxPain = level
  }
  for (const a of areasFromText(input?.injuryNotes)) areas.add(a)
  return { areas, maxPain }
}

// ── Movements ───────────────────────────────────────────────────────────────

// Words in an exercise title that mean it loads the given area.
const AREA_HAZARDS = {
  knee: ['squat', 'lunge', 'leg press', 'leg extension', 'jump', 'plyo', 'step-up', 'step up', 'sissy', 'burpee', 'pistol'],
  lower_back: ['deadlift', 'good morning', 'bent-over', 'bent over', 'sit-up', 'sit up', 'crunch', 'back extension', 'clean', 'snatch', 'swing'],
  upper_back: ['bent-over', 'bent over', 'overhead', 'snatch'],
  shoulder: ['overhead press', 'shoulder press', 'military press', 'push press', 'upright row', 'dip', 'snatch', 'handstand', 'bench press'],
  neck: ['shrug', 'overhead press', 'headstand', 'neck bridge'],
  hip: ['lunge', 'deep squat', 'sumo', 'pistol'],
  ankle_foot: ['jump', 'plyo', 'sprint', 'run', 'skipping', 'burpee', 'calf raise'],
  elbow_wrist: ['curl', 'skull', 'push-up', 'push up', 'pushup', 'dip', 'close-grip'],
}

// Heavy or high-impact work that is paused entirely when pain is severe (7+/10).
const HIGH_LOAD = ['squat', 'deadlift', 'lunge', 'leg press', 'bench press', 'overhead', 'jump', 'clean', 'snatch', 'burpee', 'swing', 'plyo']

// A hazardous movement is only kept when the title shows it was adapted to be joint-safe.
const ADAPTED_RE = /\b(box|assisted|partial|isometric|wall|supported|band|banded|seated|tempo|limited)\b|to\s*\d+|\d+\s*(deg|°)/i

const has = (title, words) => words.some((w) => title.includes(w))

/**
 * Decides whether a movement should be removed for this client.
 * @param {object} item     { title, painLimit, safetyNote }
 * @param {Set<string>} areas injured areas
 * @param {object} opts     { severe: boolean, avoidTitles: Map<string, string[]> } avoidTitles: seed title -> avoidFor areas
 * @returns {string|null}   reason, or null to keep
 */
export function movementConflict(item, areas, { severe = false, avoidTitles } = {}) {
  const title = String(item.title || '').toLowerCase()

  if (severe && has(title, HIGH_LOAD)) return 'high_load_with_severe_pain'

  if (avoidTitles) {
    const avoid = avoidTitles.get(title)
    if (avoid && avoid.some((a) => areas.has(a))) return 'library_avoid'
  }

  for (const area of areas) {
    const words = AREA_HAZARDS[area]
    if (!words || !has(title, words)) continue
    const adapted = ADAPTED_RE.test(title) && item.painLimit != null && Number(item.painLimit) <= 5 && Boolean(item.safetyNote)
    if (!adapted) return `loads_${area}`
  }
  return null
}

// ── Meals ───────────────────────────────────────────────────────────────────

const ALLERGEN_ALIASES = {
  milk: 'dairy', lactose: 'dairy', cheese: 'dairy', yogurt: 'dairy',
  egg: 'eggs',
  peanut: 'nuts', peanuts: 'nuts', nut: 'nuts', 'tree nuts': 'nuts', 'tree nut': 'nuts',
  shrimp: 'shellfish', prawn: 'shellfish', crab: 'shellfish',
  seafood: 'fish', wheat: 'gluten', soya: 'soy', tahini: 'sesame',
}

const ALLERGEN_WORDS = {
  dairy: /milk|cheese|yogh?urt|labneh|halloumi|cottage|cream|ghee|(?<!nut )butter|whey|kefir|feta|mozzarella|rayeb|zabadi/i,
  eggs: /\beggs?\b|omelet|omelette|shakshuka|mayonnaise/i,
  shellfish: /shrimp|prawn|crab|lobster|calamari|squid|mussel|oyster|gambari/i,
  fish: /fish|tuna|tilapia|salmon|sardine|\bbass\b|mackerel|\bcod\b|bolti|anchov|seafood/i,
  nuts: /almond|walnut|peanut|pistachio|cashew|hazelnut|pecan|\bnuts?\b/i,
  gluten: /bread|baladi|toast|wheat|pasta|macaroni|freekeh|bulgur|couscous|flour|\boats?\b|barley|\brye\b|pita|sandwich|koshari|kushari/i,
  soy: /\bsoy|tofu|edamame/i,
  sesame: /sesame|tahini|tahina/i,
}

const MEAT_RE = /chicken|meat|beef|lamb|kofta|liver|sausage|sujuk|turkey|duck|tilapia|tuna|fish|shrimp|salmon|sardine|\bbass\b/i

function splitList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).toLowerCase().trim()).filter(Boolean)
  return String(v || '').toLowerCase().split(/[,،;\n]/).map((s) => s.trim()).filter(Boolean)
}

/** Builds the food restrictions from the plan input. */
export function buildRestrictions(input) {
  const allergies = splitList(input?.allergies).filter((a) => a !== 'none' && a !== 'no')
  const categories = new Set()
  for (const a of allergies) {
    categories.add(ALLERGEN_ALIASES[a] || a)
  }
  return {
    allergies,
    categories,
    disliked: splitList(input?.dislikedFoods),
    vegetarian: /veg/i.test(String(input?.diet || input?.dietStyle || '')) && !/non/i.test(String(input?.diet || '')),
  }
}

/**
 * Returns a reason string when the meal clashes with the client's restrictions, else null.
 * @param {object} meal { title, tags?, avoidFor? }
 */
export function mealConflict(meal, restrictions) {
  const title = String(meal.title || '').toLowerCase()
  const labels = [...(meal.tags || []), ...(meal.avoidFor || [])].map((s) => String(s).toLowerCase())

  for (const raw of restrictions.allergies) {
    const cat = ALLERGEN_ALIASES[raw] || raw
    if (labels.includes(cat) || labels.includes(raw)) return `allergy_${cat}`
    if (title.includes(raw)) return `allergy_${cat}`
    const re = ALLERGEN_WORDS[cat]
    if (re && re.test(title)) return `allergy_${cat}`
  }
  for (const d of restrictions.disliked) {
    if (title.includes(d)) return 'disliked'
  }
  if (restrictions.vegetarian && MEAT_RE.test(title)) return 'vegetarian'
  return null
}

/**
 * A calorie top-up snack that is safe for nut, gluten, dairy, egg and fish allergies,
 * and for vegetarians. Fruit only.
 */
export function topUpSnack(dayOfWeek, kcal) {
  return {
    dayOfWeek,
    mealType: 'snack',
    title: 'Banana and dates snack',
    kcal,
    proteinG: 3,
    carbsG: Math.round((kcal * 0.9) / 4),
    fatG: 1,
  }
}
