// planSafety.js — shared safety rules for plan generation.
//
// Used by both the AI path (aiPlanner.js) and the deterministic path (planFallback.js)
// so a client gets the same protection no matter which one produced the draft:
//   - injury areas (from structured injuries AND free-text notes, English or Arabic)
//   - movements that load an injured area, with an explicit allow-list of adapted variations
//   - meals that clash with allergies, disliked foods or a diet (vegetarian, vegan, pescatarian)
//   - anything we could not understand (unknown allergy, diet or body area): reported so the
//     draft can be flagged for review instead of being silently trusted
//
// Rule of thumb for this file: when in doubt, flag for review. Never quietly allow.

// ── Text helpers ────────────────────────────────────────────────────────────

/**
 * Lower-cases and folds Arabic spelling variants so one pattern matches them all:
 * diacritics and tatweel removed, alef forms folded, ى -> ي, ة -> ه.
 */
export function normText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Builds a case-insensitive RegExp from a source written in plain (un-folded) spelling. */
const rx = (src) => new RegExp(normText(src), 'i')

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A regex that matches any of the words at the start of a word (so "squat" matches "squats"). */
const wordsRx = (words) => new RegExp(words.map((w) => `\\b${escapeRe(w)}`).join('|'), 'i')

/** Splits a free-text list on commas, semicolons, slashes, "and"/"or" and the Arabic "و". */
export function splitList(value) {
  const parts = Array.isArray(value) ? value.map(String) : [String(value ?? '')]
  const out = []
  for (const part of parts) {
    for (const piece of part.split(/[,،;؛/\n&+]|\band\b|\bor\b|\s+و\s+|\s+و(?=ال)/i)) {
      const t = piece.trim().replace(/\s+/g, ' ').slice(0, 60)
      if (t) out.push(t)
    }
  }
  return out
}

const NOTHING_RE = rx('^(none|no|nil|n/a|na|nothing|not applicable|no allergies|no allergy|no restriction|no restrictions|-|—|لا يوجد|لا|لا شيء|لا شي|مفيش|ولا حاجه|بدون|لا توجد)$')
const isNothing = (s) => NOTHING_RE.test(normText(s))

// ── Injury areas ────────────────────────────────────────────────────────────

// Order matters only for normalizeArea (first match wins). areasFromText finds every match.
const AREA_PATTERNS = [
  ['upper_back', rx('upper\\s*back|thoracic|mid\\s*back|الظهر العلوي|ظهر علوي|اعلي الظهر')],
  ['lower_back', rx('\\bback(ache)?\\b|spine|spinal|lumbar|\\bdiscs?\\b|herniat|sciatic|ظهر|فقر|عرق النسا')],
  ['neck', rx('neck|cervical|whiplash|رقب|عنق')],
  ['shoulder', rx('shoulder|rotator|deltoid|clavicle|collarbone|كتف|اكتاف')],
  ['knee', rx('knee|\\bacl\\b|\\bmcl\\b|\\bpcl\\b|menisc|patell|ركب')],
  ['groin', rx('groin|adductor|inner thigh|pubic|اربي|الفخذ الداخلي')],
  ['hip', rx('\\bhips?\\b|hip flexor|ورك|حوض')],
  ['hamstring', rx('hamstring|back of (the )?thigh|العضله الخلفيه للفخذ|الفخذ الخلفي')],
  ['quad', rx('\\bquads?\\b|quadricep|front of (the )?thigh|الفخذ الاماميه|الفخذ الامامي|رباعيه')],
  ['thigh', rx('\\bthighs?\\b|فخذ')],
  ['calf', rx('calf|calves|gastroc|soleus|\\bshins?\\b|سمانه|ساق')],
  ['ankle_foot', rx('ankle|\\bfoot\\b|\\bfeet\\b|heel|achilles|plantar|\\btoes?\\b|كاحل|قدم|كعب|اخمص')],
  ['elbow_wrist', rx('wrist|elbow|forearm|\\bhands?\\b|finger|thumb|carpal|معصم|كوع|ساعد|اصبع|اصابع')],
  ['chest', rx('chest|\\bpecs?\\b|pectoral|sternum|\\bribs?\\b|صدر|ضلع|ضلوع')],
  ['glute', rx('glute|buttock|piriformis|الاليه|الاليتين')],
  ['core', rx('abdom|\\babs\\b|\\bcore\\b|stomach|hernia|belly|بطن|فتق')],
]

// "thigh" on its own could be the front or the back of the leg, so protect both.
const AREA_EXPAND = { thigh: ['quad', 'hamstring'] }

const UPPER_BACK_RE = AREA_PATTERNS[0][1]
const THIGH_PHRASES_RE = rx('(inner|front of( the)?|back of( the)?)\\s+thighs?|الفخذ الداخلي|الفخذ الاماميه|الفخذ الامامي|الفخذ الخلفي|العضله الخلفيه للفخذ')

/** Finds every injury area mentioned in a string (a structured area name or free text). */
export function areasFromText(text) {
  const s = normText(String(text ?? '').replace(/[_-]+/g, ' '))
  const found = new Set()
  if (!s) return found
  // Take "upper back" out first so it is not also read as a lower-back problem.
  if (UPPER_BACK_RE.test(s)) found.add('upper_back')
  const rest = s.replace(new RegExp(UPPER_BACK_RE.source, 'gi'), ' ')
  // "back of the thigh" is a hamstring, not a back problem, and "inner/front/back thigh" is not a plain "thigh".
  const withoutThighPhrases = rest.replace(THIGH_PHRASES_RE, ' ')
  for (const [area, re] of AREA_PATTERNS) {
    if (area === 'upper_back') continue
    const text = area === 'lower_back' || area === 'thigh' ? withoutThighPhrases : rest
    if (re.test(text)) for (const a of AREA_EXPAND[area] || [area]) found.add(a)
  }
  return found
}

/** Normalizes a body-area string into a standard token (knee, lower_back, ...). Unknown text is kept. */
export function normalizeArea(str) {
  const raw = String(str ?? '').trim()
  if (!raw) return ''
  const found = areasFromText(raw)
  if (found.size > 0) return found.values().next().value
  return normText(raw).slice(0, 60)
}

// ── Movements ───────────────────────────────────────────────────────────────

// Words in an exercise title that mean it loads the given area. Every area listed here has rules.
const AREA_HAZARD_WORDS = {
  knee: ['squat', 'lunge', 'leg press', 'leg extension', 'jump', 'plyo', 'step-up', 'step up', 'sissy', 'burpee', 'pistol', 'wall sit', 'sprint', 'run', 'jog', 'skipping', 'hack'],
  lower_back: ['deadlift', 'good morning', 'bent-over', 'bent over', 'sit-up', 'sit up', 'crunch', 'back extension', 'clean', 'snatch', 'kettlebell swing', 'kb swing', 'russian twist', 'hip thrust'],
  upper_back: ['bent-over', 'bent over', 'overhead', 'snatch', 'upright row'],
  shoulder: ['overhead press', 'shoulder press', 'military press', 'push press', 'upright row', 'dip', 'snatch', 'handstand', 'bench press', 'lat pulldown', 'pull-up', 'pull up', 'chin-up', 'chin up', 'fly', 'flye', 'lateral raise', 'front raise'],
  neck: ['shrug', 'overhead press', 'shoulder press', 'headstand', 'neck bridge', 'sit-up', 'sit up', 'crunch'],
  hip: ['lunge', 'deep squat', 'sumo', 'pistol', 'hip thrust', 'step-up', 'step up'],
  ankle_foot: ['jump', 'plyo', 'sprint', 'run', 'jog', 'skipping', 'burpee', 'calf raise', 'hop'],
  elbow_wrist: ['curl', 'skull', 'push-up', 'push up', 'pushup', 'dip', 'close-grip', 'triceps', 'plank', 'handstand'],
  hamstring: ['romanian deadlift', 'deadlift', 'good morning', 'leg curl', 'hamstring curl', 'sumo', 'sprint', 'run', 'jog', 'kettlebell swing', 'kb swing', 'lunge', 'hip thrust', 'nordic', 'stiff-leg', 'stiff leg', 'jump', 'plyo'],
  quad: ['squat', 'lunge', 'leg press', 'leg extension', 'step-up', 'step up', 'jump', 'sprint', 'plyo', 'sissy', 'pistol', 'wall sit'],
  calf: ['calf raise', 'jump', 'skipping', 'sprint', 'run', 'jog', 'plyo', 'burpee', 'hop'],
  groin: ['sumo', 'lunge', 'cossack', 'lateral', 'adductor', 'split', 'straddle', 'sprint', 'jump', 'pistol', 'deep squat', 'goblet squat'],
  chest: ['bench press', 'chest press', 'push-up', 'push up', 'pushup', 'fly', 'flye', 'dip', 'pec deck', 'crossover', 'burpee'],
  glute: ['hip thrust', 'glute bridge', 'squat', 'lunge', 'deadlift', 'step-up', 'step up', 'kickback', 'sprint'],
  core: ['sit-up', 'sit up', 'crunch', 'plank', 'leg raise', 'russian twist', 'v-up', 'ab wheel', 'mountain climber', 'deadlift', 'burpee', 'clean', 'snatch', 'kettlebell swing', 'kb swing'],
}

const AREA_HAZARDS = Object.fromEntries(Object.entries(AREA_HAZARD_WORDS).map(([a, w]) => [a, wordsRx(w)]))

/** Body areas this file has rules for. Anything else is reported as unrecognised. */
export const KNOWN_AREAS = new Set(Object.keys(AREA_HAZARD_WORDS))

// Heavy or high-impact work that is paused entirely when pain is severe (7+/10).
const HIGH_LOAD = wordsRx([
  'squat', 'deadlift', 'lunge', 'leg press', 'bench press', 'press', 'overhead', 'jump', 'clean', 'snatch', 'burpee',
  'swing', 'plyo', 'thrust', 'barbell', 'kettlebell', 'sprint', 'pull-up', 'pull up', 'chin-up', 'dip', 'hop',
])

// A hazardous movement is kept only when its title names one of these adapted variations for the
// injured area. The list is deliberately short: a word like "band" or "tempo" does not make a deadlift
// safe, so a title that is not listed here is removed.
const DEG = '(?:30|40|45|50|60)'
const ADAPTED_VARIATIONS = {
  knee: [
    new RegExp(`\\bbox squat to ${DEG}\\b`),
    new RegExp(`\\bleg press,? 0 to ${DEG}\\b`),
    /\bisometric wall sit\b/,
    /\bstep[- ]?up \(low box\)/,
    new RegExp(`\\b(?:partial|mini) squat to ${DEG}\\b`),
  ],
  lower_back: [/\bchest[- ]supported\b/],
  upper_back: [/\bchest[- ]supported\b/],
  shoulder: [/\bfloor press\b/, /\blandmine press\b/, /\bscapular[- ]plane\b/],
  neck: [],
  hip: [/\bbox squat to (?:30|40|45|50|60|70|80|90)\b/, /\bstep[- ]?up \(low box\)/],
  ankle_foot: [/\bseated calf raise\b/, /\bisometric calf\b/, /\b(?:aqua|pool|water) (?:run|running|jog|jogging)\b/],
  elbow_wrist: [/\bwall push[- ]?ups?\b/],
  hamstring: [/\bisometric hamstring\b/, /\bhamstring isometric\b/],
  quad: [/\bisometric (?:wall sit|quad)/],
  calf: [/\bisometric calf\b/],
  groin: [],
  chest: [/\bwall push[- ]?ups?\b/, /\bfloor press\b/],
  glute: [/\bisometric glute (?:bridge|hold)\b/],
  core: [],
}

/** True when the title is an explicitly listed adapted variation for the area. */
export function isAdaptedVariation(title, area) {
  const t = String(title || '').toLowerCase()
  return (ADAPTED_VARIATIONS[area] || []).some((re) => re.test(t))
}

/**
 * Decides whether a movement should be removed for this client.
 * @param {object} item     { title, painLimit, safetyNote }
 * @param {Set<string>} areas injured areas
 * @param {object} opts     { severe: boolean, avoidTitles: Map<string, string[]> } avoidTitles: seed title -> avoidFor areas
 * @returns {string|null}   reason, or null to keep
 */
export function movementConflict(item, areas, { severe = false, avoidTitles } = {}) {
  const title = String(item.title || '').toLowerCase()

  if (severe && HIGH_LOAD.test(title)) return 'high_load_with_severe_pain'

  if (avoidTitles) {
    const avoid = avoidTitles.get(title)
    if (avoid && avoid.some((a) => areas.has(a))) return 'library_avoid'
  }

  for (const area of areas) {
    const hazard = AREA_HAZARDS[area]
    if (!hazard || !hazard.test(title)) continue
    const adapted =
      isAdaptedVariation(title, area) && item.painLimit != null && Number(item.painLimit) <= 5 && Boolean(item.safetyNote)
    if (!adapted) return `loads_${area}`
  }
  return null
}

/**
 * Reads every injury signal in the input.
 * @returns {{ areas: Set<string>, maxPain: number, unknownAreas: string[], notesUnmatched: boolean }}
 *   unknownAreas: injury areas we have no movement rules for (kept, but the draft must be reviewed).
 *   notesUnmatched: the client wrote injury notes, but no body area could be read from them.
 */
export function collectInjuries(input) {
  const areas = new Set()
  let maxPain = 0
  const list = Array.isArray(input?.injuries) ? input.injuries : []
  for (const inj of list) {
    const label = inj.bodyArea || inj.area
    const found = areasFromText(label)
    if (found.size > 0) found.forEach((a) => areas.add(a))
    else {
      const raw = normalizeArea(label)
      if (raw) areas.add(raw)
    }
    const level = Number(inj.painLevel || inj.level || 0)
    if (level > maxPain) maxPain = level
  }
  const notes = String(input?.injuryNotes || '').trim()
  const fromNotes = areasFromText(notes)
  fromNotes.forEach((a) => areas.add(a))
  return {
    areas,
    maxPain,
    unknownAreas: Array.from(areas).filter((a) => !KNOWN_AREAS.has(a)),
    notesUnmatched: Boolean(notes) && !isNothing(notes) && fromNotes.size === 0,
  }
}

// ── Meals ───────────────────────────────────────────────────────────────────

export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack']

const MEAL_TYPE_PATTERNS = [
  ['snack', rx('snack|pre[- ]?workout|post[- ]?workout|dessert|treat|mid[- ]?(morning|afternoon)|سناك|وجبه خفيفه|تصبيره|حلويات')],
  ['breakfast', rx('break\\s*fast|brunch|morning meal|فطار|فطور|افطار')],
  ['lunch', rx('lunch|midday|noon meal|غداء|غدا|غذاء')],
  ['dinner', rx('dinner|supper|evening meal|عشاء')],
]

/** Maps whatever the model wrote ("Breakfast", "brunch", "Late dinner") to the four stored meal types, or null. */
export function normalizeMealType(value) {
  const s = normText(String(value ?? '').replace(/[_-]+/g, ' '))
  if (!s) return null
  if (MEAL_TYPES.includes(s)) return s
  for (const [type, re] of MEAL_TYPE_PATTERNS) if (re.test(s)) return type
  return null
}

// What the client typed -> allergen category. One phrase can name several categories.
const ALLERGEN_INPUT = {
  nuts: rx('\\bnuts?\\b|tree nut|peanut|groundnut|almond|walnut|cashew|pistachio|hazelnut|pecan|macadamia|فول سوداني|سوداني|مكسرات|لوز|جوز|فستق|كاجو|بندق|بقان'),
  dairy: rx('dairy|milk|lactose|lactos|cheese|yogh?urt|cream|butter|casein|whey|ghee|laban|ألبان|البان|لبن|حليب|لاكتوز|جبن|زبادي|زبد|قشطه|كريمه'),
  gluten: rx('gluten|wheat|celiac|coeliac|barley|\\brye\\b|semolina|flour|bread|pasta|جلوتين|غلوتين|جلوتن|قمح|شعير|سيلياك|دقيق|عيش'),
  eggs: rx('\\beggs?\\b|ovalbumin|albumin|بيض'),
  fish: rx('\\bfish\\b|tuna|salmon|sardine|tilapia|\\bcod\\b|anchov|seafood|سمك|اسماك|تونه|سلمون|سردين|بحريه'),
  shellfish: rx('shellfish|shrimp|prawn|crab|lobster|crayfish|mussel|oyster|clam|scallop|squid|calamari|crustacean|mollus|seafood|جمبري|روبيان|كابوريا|قشريات|محار|استاكوزا|حبار|كاليماري|سلطعون|بحريه'),
  soy: rx('\\bsoy|soya|soybean|tofu|edamame|صويا|توفو'),
  sesame: rx('sesame|tahini|tahina|سمسم|طحينه|طحينيه'),
}

// Words in a meal title that contain the allergen (English, Egyptian transliterations, Arabic).
const ALLERGEN_FOODS = {
  nuts: rx('almond|walnut|peanut|pistachio|cashew|hazelnut|pecan|macadamia|pine nut|brazil nut|\\bnuts?\\b|nutella|praline|marzipan|dukkah|لوز|جوز|فول سوداني|فستق|كاجو|بندق|بقان|مكسرات'),
  dairy: rx('milk|cheese|yogh?urt|labneh|labna|laban|halloumi|cottage|cream|ghee|(?<!nut )butter|whey|kefir|feta|mozzarella|parmesan|cheddar|ricotta|paneer|custard|bechamel|béchamel|ice cream|buttermilk|casein|rayeb|zabadi|gebna|gibna|kishk|mahalabia|om ali|rice pudding|حليب|لبن|جبن|زبادي|زبده|قشطه|سمن|لبنه|قريش|رايب|كريمه|حلوم|موتزاريلا|فيتا|بشاميل'),
  eggs: rx('\\beggs?\\b|omelet|omelette|shakshuka|mayonnaise|\\bmayo\\b|meringue|quiche|frittata|custard|بيض|اومليت|شكشوكه|مايونيز'),
  shellfish: rx('shrimp|prawn|crab|lobster|calamari|squid|mussel|oyster|clam|scallop|crayfish|langoustine|gambari|seafood|جمبري|روبيان|كابوريا|استاكوزا|محار|حبار|كاليماري'),
  fish: rx('fish|tuna|tilapia|salmon|sardine|\\bbass\\b|mackerel|\\bcod\\b|bolti|anchov|trout|herring|haddock|mullet|bream|caviar|seafood|fesikh|سمك|تونه|سلمون|سردين|بلطي|بوري'),
  gluten: rx('bread|baladi|toast|wheat|pasta|macaroni|spaghetti|noodle|lasagna|orzo|freekeh|bulgur|couscous|semolina|flour|\\boats?\\b|oatmeal|barley|\\brye\\b|pita|sandwich|koshari|kushari|\\bwraps?\\b|cracker|biscuit|tortilla|pizza|\\bbuns?\\b|croissant|pastry|\\bpie\\b|\\bcake\\b|kunafa|basbousa|fatteh|shawarma|eish|aish|seitan|عيش|خبز|قمح|مكرونه|معكرونه|فريك|برغل|كشري|دقيق|شوفان|شعير|بسكويت|بيتزا|سندوتش|ساندوتش'),
  soy: rx('\\bsoy|tofu|edamame|tempeh|miso|صويا|توفو'),
  sesame: rx('sesame|tahini|tahina|hummus|houmous|baba ghan|za\'?atar|dukkah|halawa|halva|حلاوه طحينيه|سمسم|طحينه|طحينيه|حمص|بابا غنوج|زعتر'),
}

const MEAT_RE = rx('chicken|meat|beef|lamb|mutton|veal|kofta|kebab|kebda|liver|sausage|sujuk|turkey|duck|goat|rabbit|pigeon|hamam|steak|burger|shawarma|\\bham\\b|bacon|mince|hawawshi|bone broth|gelatin|دجاج|فراخ|لحم|كفته|كبده|حمام|ضان|عجل|سجق|شاورما|برجر|ستيك|مفروم|حواوشي|ديك رومي|خروف|كباب')
const HONEY_RE = rx('honey|gelatin|gelatine|عسل|جيلاتين')

/** Allergen categories named in one phrase the client typed. */
export function allergenCategories(phrase) {
  const s = normText(phrase)
  const out = new Set()
  for (const [cat, re] of Object.entries(ALLERGEN_INPUT)) if (re.test(s)) out.add(cat)
  // "seafood" means fish and shellfish; the regexes above already list it under both.
  return out
}

// ── Diet ────────────────────────────────────────────────────────────────────

const DIET_NONE = rx('no[ _-]?(restriction|preference)s?|none|balanced|normal|regular|omnivore|anything|everything|standard|egyptian|mediterranean|halal|حلال|عادي|متوازن|بدون قيود|لا يوجد')
const DIET_FREE = rx('free|without|خالي|بدون|no ')

/**
 * Reads the diet text into flags. Vegan is its own restriction (stricter than vegetarian).
 * @returns {{ vegan: boolean, vegetarian: boolean, pescatarian: boolean, highProtein: boolean, lowCarb: boolean,
 *            excluded: Set<string>, unrecognized: string[] }}
 */
export function parseDiet(value) {
  const out = { vegan: false, vegetarian: false, pescatarian: false, highProtein: false, lowCarb: false, excluded: new Set(), unrecognized: [] }
  for (const part of splitList(Array.isArray(value) ? value : String(value ?? '').replace(/_/g, ' '))) {
    const s = normText(part.replace(/_/g, ' '))
    if (!s || isNothing(s)) continue
    const free = DIET_FREE.test(s) ? allergenCategories(s) : new Set()
    if (free.size > 0) { free.forEach((c) => out.excluded.add(c)); continue }
    if (/\bnon[- ]?veg/.test(s) || DIET_NONE.test(s)) continue
    if (/vegan|plant[- ]based|فيجان|نباتي صرف|نباتي بحت/.test(s)) out.vegan = true
    else if (/pesc[ae]tarian|pesco|بيسكتاريان/.test(s)) out.pescatarian = true
    else if (/veg|ovo|lacto|نباتي|خضري/.test(s)) out.vegetarian = true
    else if (/protein|بروتين/.test(s)) out.highProtein = true
    else if (/low[ -]?carb|keto|atkins|كيتو|لو كارب|قليل الكربوهيدرات/.test(s)) out.lowCarb = true
    else out.unrecognized.push(part)
  }
  return out
}

// ── Restrictions ────────────────────────────────────────────────────────────

/**
 * Builds the food restrictions from the plan input.
 * `unrecognizedAllergies` and `diet.unrecognized` hold what we could not understand; the caller flags them.
 */
export function buildRestrictions(input) {
  const categories = new Set()
  const allergies = []
  const unrecognizedAllergies = []
  for (const entry of splitList(input?.allergies)) {
    if (isNothing(entry)) continue
    allergies.push(entry)
    const cats = allergenCategories(entry)
    if (cats.size === 0) unrecognizedAllergies.push(entry)
    cats.forEach((c) => categories.add(c))
  }
  const diet = parseDiet(input?.diet ?? input?.dietStyle)
  diet.excluded.forEach((c) => categories.add(c))

  const disliked = []
  const dislikedCategories = new Set()
  for (const entry of splitList(input?.dislikedFoods)) {
    if (isNothing(entry)) continue
    disliked.push(normText(entry))
    allergenCategories(entry).forEach((c) => dislikedCategories.add(c))
  }

  return {
    allergies,
    categories,
    unrecognizedAllergies,
    disliked,
    dislikedCategories,
    diet,
    vegetarian: diet.vegetarian || diet.vegan, // kept for older callers
  }
}

/**
 * Returns a reason string when the meal clashes with the client's restrictions, else null.
 * @param {object} meal { title, tags?, avoidFor? }
 */
export function mealConflict(meal, restrictions) {
  const title = normText(meal.title)
  const labels = [...(meal.tags || []), ...(meal.avoidFor || [])].map((s) => normText(s))

  for (const cat of restrictions.categories) {
    if (labels.includes(cat) || ALLERGEN_FOODS[cat]?.test(title)) return `allergy_${cat}`
  }
  // Allergies we could not classify are still matched word for word.
  for (const raw of restrictions.allergies) {
    const r = normText(raw)
    if (r && title.includes(r)) return 'allergy_other'
  }
  for (const d of restrictions.disliked) {
    if (title.includes(d)) return 'disliked'
  }
  for (const cat of restrictions.dislikedCategories) {
    if (ALLERGEN_FOODS[cat]?.test(title)) return 'disliked'
  }

  const { diet } = restrictions
  const isMeat = MEAT_RE.test(title)
  const isFish = ALLERGEN_FOODS.fish.test(title) || ALLERGEN_FOODS.shellfish.test(title)
  if (diet.vegan) {
    if (isMeat || isFish || ALLERGEN_FOODS.dairy.test(title) || ALLERGEN_FOODS.eggs.test(title) || HONEY_RE.test(title)) return 'vegan'
  } else if (diet.vegetarian) {
    if (isMeat || isFish) return 'vegetarian'
  } else if (diet.pescatarian) {
    if (isMeat) return 'pescatarian'
  }
  return null
}

/**
 * Everything in the input that we could not understand or that needs a human, as review reasons.
 * @returns {{ code: string, items?: string[] }[]}
 */
export function inputReviewReasons(input) {
  const reasons = []
  const restrictions = buildRestrictions(input)
  if (restrictions.unrecognizedAllergies.length) reasons.push({ code: 'unrecognized_allergy', items: restrictions.unrecognizedAllergies })
  if (restrictions.diet.unrecognized.length) reasons.push({ code: 'unrecognized_diet', items: restrictions.diet.unrecognized })
  const { unknownAreas, notesUnmatched, maxPain } = collectInjuries(input)
  if (unknownAreas.length) reasons.push({ code: 'unrecognized_injury_area', items: unknownAreas })
  if (notesUnmatched) reasons.push({ code: 'injury_notes_unmatched', items: [String(input.injuryNotes).trim().slice(0, 200)] })
  if (maxPain >= 7) reasons.push({ code: 'severe_pain' })
  return reasons
}

/**
 * A calorie top-up snack that is safe for nut, gluten, dairy, egg and fish allergies,
 * and for every diet above (vegan included). Fruit only.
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

// ── Goal and equipment ──────────────────────────────────────────────────────

export const GOALS = ['lose_fat', 'build_muscle', 'recover_injury', 'stay_healthy']

const GOAL_PATTERNS = [
  ['recover_injury', rx('recover|rehab|injur|pain|تاهيل|اصابه|الم')],
  ['lose_fat', rx('lose fat|fat loss|weight loss|lose weight|slim|تخسيس|خسارة|حرق|دهون')],
  ['build_muscle', rx('muscle|hypertroph|bulk|strength|strong|تضخيم|عضل|قوه')],
  ['stay_healthy', rx('healthy|health|general|maintain|fitness|صحه|لياقه')],
]

/** Turns the profile goal (lose_fat, ...) or an older label ("Lose fat") into the profile enum, or null. */
export function normalizeGoal(value) {
  const s = normText(String(value ?? '').replace(/[_-]+/g, ' '))
  if (!s) return null
  for (const [goal, re] of GOAL_PATTERNS) if (re.test(s)) return goal
  return null
}

const EQUIPMENT_PATTERNS = [
  ['full_gym', rx('full gym|\\bgym\\b|commercial|fitness cent|barbell|kettlebell|machine|cable|جيم|نادي')],
  ['dumbbells', rx('dumb?bell|free weights|دمبل|دامبل')],
  ['bands', rx('band|resistance|باند|مطاط')],
  ['bodyweight', rx('body ?weight|no equipment|none|\\bhome\\b|calisthenic|وزن الجسم|بدون ادوات|بدون معدات|منزل|البيت')],
]

/**
 * Reads the equipment the client has.
 * @returns {{ available: Set<string>, unrecognized: string[] }} available always includes bodyweight.
 */
export function parseEquipment(value) {
  const available = new Set(['bodyweight'])
  const unrecognized = []
  for (const part of splitList(value)) {
    const s = normText(part)
    let hit = false
    for (const [eq, re] of EQUIPMENT_PATTERNS) if (re.test(s)) { available.add(eq); hit = true }
    if (!hit) unrecognized.push(part)
  }
  return { available, unrecognized }
}
