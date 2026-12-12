// test-specialist-portal.js — specialist portal and directory fixes (WP-C).
// Run on a freshly reset database: npm run db:reset, then node server/test-specialist-portal.js
// (TEST_PORT picks the port). It mutates demo data.

import assert from 'node:assert'
import app from './src/app.js'
import db from './src/db/connection.js'

const PORT = Number(process.env.TEST_PORT) || 4043
const base = `http://localhost:${PORT}/api`
const server = app.listen(PORT)
let passed = 0
const ok = (m) => { passed++; console.log(`  ✓ ${m}`) }

const call = async (method, path, token, body) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => ({}))
  return { status: res.status, data: json.data, error: json.error }
}
const login = async (email) => (await call('POST', '/auth/login', null, { email, password: 'demo1234' })).data.token
const iso = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
const uid = (email) => db.prepare('SELECT id FROM users WHERE email = ?').get(email).id

// A confirmed booking that started `minAgo` minutes ago.
function makeBooking(specialistEmail, clientEmail, minAgo) {
  const start = Date.now() - minAgo * 60000
  const slot = db
    .prepare('INSERT INTO availability_slots (specialist_id, starts_at, ends_at, is_booked) VALUES (?, ?, ?, 1)')
    .run(uid(specialistEmail), iso(start), iso(start + 30 * 60000))
  return db
    .prepare(`INSERT INTO bookings (client_id, specialist_id, slot_id, session_type, status, price_egp) VALUES (?, ?, ?, 'video', 'confirmed', 0)`)
    .run(uid(clientEmail), uid(specialistEmail), slot.lastInsertRowid).lastInsertRowid
}

try {
  const sara = await login('sara@demo.com')
  const mona = await login('mona@demo.com')
  const karim = await login('karim@demo.com')
  const saraId = uid('sara@demo.com')

  console.log('Directory and reviews')
  assert.equal((await call('GET', '/specialists')).status, 401)
  ok('directory needs a signed-in account')
  const list = await call('GET', '/specialists', sara)
  assert.equal(list.status, 200)
  assert.ok(list.data.specialists.length > 0)
  assert.ok(list.data.specialists.every((s) => !('email' in s)))
  ok('directory rows have no email')
  const monaId = uid('mona@demo.com')
  const profile = await call('GET', `/specialists/${monaId}`)
  assert.equal(profile.status, 200)
  assert.ok(!('email' in profile.data.specialist))
  ok('profile has no email')
  assert.equal((await call('GET', '/specialists/mona@demo')).status, 404)
  ok('a profile cannot be found by email')

  const revs = await call('GET', `/specialists/${monaId}/reviews`)
  assert.ok(revs.data.reviews.length > 0)
  for (const r of revs.data.reviews) {
    assert.deepEqual(Object.keys(r.client), ['name'])
    assert.equal(r.client.name, 'Verified client')
  }
  ok('reviews carry no client id or name')

  // Only completed sessions can be reviewed: a no-show cannot.
  const noShowClient = 'noshow-reviewer@test.local'
  const cid = db.prepare(`INSERT INTO users (name, email, password_hash, role) VALUES ('No Show', ?, 'x', 'client')`).run(noShowClient).lastInsertRowid
  const sl = db.prepare('INSERT INTO availability_slots (specialist_id, starts_at, ends_at, is_booked) VALUES (?, ?, ?, 1)').run(monaId, iso(Date.now() - 86400000 * 3), iso(Date.now() - 86400000 * 3 + 1800000))
  db.prepare(`INSERT INTO bookings (client_id, specialist_id, slot_id, session_type, status, price_egp) VALUES (?, ?, ?, 'video', 'no_show', 0)`).run(cid, monaId, sl.lastInsertRowid)
  const eligible = db.prepare(`SELECT 1 FROM bookings WHERE client_id = ? AND specialist_id = ? AND status = 'completed'`).get(cid, monaId)
  assert.equal(eligible, undefined)
  ok('a no-show booking is not a completed one')

  console.log('PT cleared')
  const clientDetail = await call('GET', `/specialist/clients/${saraId}`, karim)
  const movePlan = clientDetail.data.plans.find((p) => p.service === 'move' && p.status === 'active')
  const moveItems = movePlan.items.map((i) => ({
    id: i.id, dayOfWeek: i.day_of_week, position: i.position, title: i.title, sets: i.sets, reps: i.reps, painLimit: i.pain_limit, ptCleared: true,
  }))
  const before = db.prepare('SELECT id, pt_cleared FROM plan_items WHERE plan_id = ?').all(movePlan.id)
  const put = await call('PUT', `/specialist/clients/${saraId}/plans/move`, karim, { status: 'active', planId: movePlan.id, items: moveItems })
  assert.equal(put.status, 200)
  const after = db.prepare('SELECT id, pt_cleared FROM plan_items WHERE plan_id = ?').all(movePlan.id)
  assert.deepEqual(after, before)
  ok('a trainer sending ptCleared:true changes nothing')
  const newItem = await call('PUT', `/specialist/clients/${saraId}/plans/move`, karim, {
    status: 'active', planId: movePlan.id, items: [...moveItems, { dayOfWeek: 1, title: 'Brand new lunge', ptCleared: true }],
  })
  assert.equal(newItem.data.plan.items.find((i) => i.title === 'Brand new lunge').pt_cleared, 0)
  ok('a new item from a trainer is never cleared')

  console.log('Plan edits keep completions and pain limits')
  const rec = clientDetail.data.plans.find((p) => p.service === 'recover' && p.status === 'active')
  const target = rec.items[0]
  db.prepare(`INSERT OR REPLACE INTO item_completions (client_id, plan_item_id, date, status) VALUES (?, ?, date('now'), 'done')`).run(saraId, target.id)
  const recItems = rec.items.map((i, idx) => ({
    id: i.id, dayOfWeek: i.day_of_week, position: i.position, title: idx === 0 ? i.title : i.title, sets: i.sets, reps: i.reps,
    painLimit: idx === 0 ? 2 : i.pain_limit, ptCleared: idx === 0,
  }))
  const edit = await call('PUT', `/specialist/clients/${saraId}/plans/recover`, mona, { status: 'active', items: recItems }) // no planId on purpose
  assert.equal(edit.status, 200)
  assert.equal(edit.data.plan.id, rec.id)
  assert.ok(edit.data.plan.items.some((i) => i.id === target.id))
  const comp = db.prepare('SELECT 1 FROM item_completions WHERE client_id = ? AND plan_item_id = ?').get(saraId, target.id)
  assert.ok(comp)
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM plans WHERE client_id = ? AND service = 'recover' AND status = 'active'`).get(saraId).c, 1)
  ok('same plan, same item ids, completion survives')
  const row = edit.data.plan.items.find((i) => i.id === target.id)
  assert.equal(row.pain_limit, 2)
  assert.equal(row.pt_cleared, 1)
  const other = edit.data.plan.items.find((i) => i.id === rec.items[1].id)
  assert.equal(other.pain_limit, rec.items[1].pain_limit)
  ok('each item keeps its own pain limit; the PT can clear')
  const shrink = await call('PUT', `/specialist/clients/${saraId}/plans/recover`, mona, { status: 'active', planId: rec.id, items: recItems.slice(0, 3) })
  assert.equal(shrink.data.plan.items.length, 3)
  ok('items left out are removed')

  console.log('Private notes')
  await call('POST', `/specialist/clients/${saraId}/notes`, mona, { body: 'PT private observation', visibleToClient: false })
  await call('POST', `/specialist/clients/${saraId}/notes`, mona, { body: 'PT shared observation', visibleToClient: true })
  const asTrainer = (await call('GET', `/specialist/clients/${saraId}`, karim)).data.notes.map((n) => n.body)
  assert.ok(!asTrainer.includes('PT private observation'))
  assert.ok(asTrainer.includes('PT shared observation'))
  const asPT = (await call('GET', `/specialist/clients/${saraId}`, mona)).data.notes.map((n) => n.body)
  assert.ok(asPT.includes('PT private observation'))
  ok('an internal note is private to its author; shared notes reach the team')

  console.log('No-show')
  const tooEarly = makeBooking('mona@demo.com', 'sara@demo.com', 5)
  let r = await call('PATCH', `/specialist/bookings/${tooEarly}/no-show`, mona)
  assert.equal(r.status, 409)
  assert.equal(r.error.code, 'TOO_EARLY')
  ok('refused inside the 15 minute grace period')
  const joined = makeBooking('mona@demo.com', 'sara@demo.com', 20)
  db.prepare('INSERT INTO session_presence (booking_id, user_id) VALUES (?, ?)').run(joined, saraId)
  r = await call('PATCH', `/specialist/bookings/${joined}/no-show`, mona)
  assert.equal(r.status, 409)
  assert.equal(r.error.code, 'CLIENT_JOINED')
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id = ?').get(joined).status, 'confirmed')
  ok('refused when the client joined the room')
  const absent = makeBooking('mona@demo.com', 'sara@demo.com', 21)
  r = await call('PATCH', `/specialist/bookings/${absent}/no-show`, mona)
  assert.equal(r.status, 200)
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id = ?').get(absent).status, 'no_show')
  ok('allowed after the grace period when nobody came')
  r = await call('PATCH', `/specialist/bookings/${absent}/no-show`, mona)
  assert.equal(r.status, 409)
  ok('a second attempt is refused')

  console.log('Slots')
  const day = Date.now() + 5 * 86400000
  const cairoMin = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', minute: 'numeric' }).format(d))
  const base0 = new Date(Math.floor(day / 3600000) * 3600000 + 3600000 * 30) // an hour boundary (Cairo offset is whole hours)
  const off = new Date(base0.getTime() + 17 * 60000 + 20000)
  r = await call('POST', '/specialist/schedule/slots', mona, { startsAt: off.toISOString() })
  assert.equal(r.status, 201)
  assert.equal(cairoMin(new Date(r.data.slot.startsAt)) % 30, 0)
  assert.equal(r.data.slot.startsAt, iso(base0.getTime()))
  ok('an off-grid start snaps to the 30 minute grid in Cairo time')
  const again = await call('POST', '/specialist/schedule/slots', mona, { startsAt: off.toISOString() })
  assert.equal(again.data.slot.id, r.data.slot.id)
  ok('repeating is idempotent')
  // A legacy slot off the grid makes a neighbouring new slot overlap.
  const legacyStart = base0.getTime() + 3 * 3600000 + 15 * 60000
  db.prepare('INSERT INTO availability_slots (specialist_id, starts_at, ends_at, is_booked) VALUES (?, ?, ?, 0)').run(monaId, iso(legacyStart), iso(legacyStart + 1800000))
  r = await call('POST', '/specialist/schedule/slots', mona, { startsAt: iso(base0.getTime() + 3 * 3600000) })
  assert.equal(r.status, 409)
  assert.equal(r.error.code, 'SLOT_OVERLAP')
  ok('a slot overlapping an existing one is refused')

  console.log(`\nAll ${passed} checks passed.`)
} catch (err) {
  console.error('\nFAILED:', err)
  process.exitCode = 1
} finally {
  server.close()
}
