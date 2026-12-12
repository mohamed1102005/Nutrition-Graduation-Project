// test-checkout-booking.js — checkout + booking as one safe purchase.
//
// Covers: prices and discounts come from the server (plans, quote); a membership and its first
// session are bought in one transaction; every way that can fail (taken slot, past slot, a specialist
// the client did not choose, an unavailable specialist) leaves nothing behind and the retry works;
// double submits and retries with an Idempotency-Key never pay twice; unique references; packages
// (the first booking buys, later ones spend credits, cancelling returns a credit); the 12-hour
// window as the server reports it; org members (sponsored, 0 EGP); Cairo-time default slots; and calendars
// that ran dry (an old database) being topped up without touching blocked, hand-made or booked slots.
//
// Run `npm run db:reset` first. This suite mutates the database.
// Port: TEST_PORT (default 4012).

import assert from 'node:assert'
import app from './src/app.js'
import db from './src/db/connection.js'
import { generateDefaultSlotsForSpecialist, refillAllSpecialistSlots, recordBlockedSlot, cairoWallTimeToUtc } from './src/services/slots.js'
import { addDays, cairoToday } from './src/utils/time.js'

const PORT = Number(process.env.TEST_PORT) || 4012
const base = `http://localhost:${PORT}/api`
let server
const ok = (m) => console.log(`  ✓ ${m}`)

async function call(method, path, token, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, headers: res.headers, json: await res.json() }
}
const login = async (email) => (await call('POST', '/auth/login', null, { email, password: 'demo1234' })).json.data
const register = async (name) =>
  (await call('POST', '/auth/register', null, { name, email: `cb${Date.now()}${Math.floor(Math.random() * 1e6)}@demo.com`, password: 'demo1234' })).json.data

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
const hoursFromNow = (h) => Date.now() + h * 3600000
let keyCounter = 0
const newKey = () => `test-key-${Date.now()}-${++keyCounter}`

const count = (sql, ...params) => db.prepare(sql).get(...params).c
const counts = (clientId) => ({
  subs: count('SELECT COUNT(*) c FROM subscriptions WHERE client_id = ?', clientId),
  team: count('SELECT COUNT(*) c FROM care_team WHERE client_id = ?', clientId),
  bookings: count('SELECT COUNT(*) c FROM bookings WHERE client_id = ?', clientId),
  payments: count('SELECT COUNT(*) c FROM payments WHERE client_id = ?', clientId),
})

/** A fresh, open slot for a specialist, far enough ahead to be cancellable. */
let slotSeq = 0
function freshSlot(specialistId, hoursAhead = 48) {
  const start = hoursFromNow(hoursAhead) + ++slotSeq * 1000 // one second apart: never collides with another slot
  const id = db
    .prepare('INSERT INTO availability_slots (specialist_id, starts_at, ends_at, is_booked) VALUES (?, ?, ?, 0)')
    .run(specialistId, iso(start), iso(start + 30 * 60000)).lastInsertRowid
  return Number(id)
}

async function run() {
  server = app.listen(PORT)
  try {
    const karim = await login('karim@demo.com') // trainer (Move)
    const karimId = karim.user.id
    const karimSpec = (await call('GET', `/specialists/${karimId}`, karim.token)).json.data.specialist
    const rate = karimSpec.rateEgp
    const pkg = karimSpec.packages.find((p) => p.sessionsCount > 1)
    assert.ok(rate > 0 && pkg, 'seed gives Karim a rate and a package')

    // ── Prices and policy come from the server ───────────────────────────
    console.log('--- Server-side prices ---')
    const a = await register('Alpha Client')
    let r = await call('GET', '/checkout/plans', a.token)
    assert.strictEqual(r.status, 200)
    const cfg = r.json.data
    assert.deepStrictEqual(cfg.plans.map((p) => [p.name, p.priceEgp]), [['Starter', 399], ['Plus', 899], ['Full Team', 1499]])
    assert.strictEqual(cfg.chatSessionFactor, 0.6)
    assert.strictEqual(cfg.cancelWindowHours, 12)
    assert.deepStrictEqual(cfg.paymentMethods, ['card', 'fawry', 'vodafone_cash', 'instapay'])
    ok('GET /checkout/plans lists prices, payment methods, the chat discount and the cancel window')

    r = await call('POST', '/checkout/quote', a.token, { planName: 'Plus', booking: { specialistId: karimId, sessionType: 'video' } })
    assert.strictEqual(r.json.data.membership.priceEgp, 899)
    assert.strictEqual(r.json.data.session.chargeEgp, rate)
    assert.strictEqual(r.json.data.totalEgp, 899 + rate)
    r = await call('POST', '/checkout/quote', a.token, { planName: 'Plus', booking: { specialistId: karimId, sessionType: 'Chat check-in' } })
    assert.strictEqual(r.json.data.session.chargeEgp, Math.round(rate * 0.6))
    r = await call('POST', '/checkout/quote', a.token, { planName: 'Plus', booking: { specialistId: karimId, sessionType: 'video', packageId: pkg.id } })
    assert.strictEqual(r.json.data.session.kind, 'package')
    assert.strictEqual(r.json.data.session.chargeEgp, pkg.priceEgp)
    ok('Quote = membership + session (chat is 60%, a first package session costs the whole package)')

    // ── Atomic checkout + booking ────────────────────────────────────────
    console.log('--- Checkout and booking in one step ---')
    const slotA = freshSlot(karimId)
    const bookingA = { specialistId: karimId, slotId: slotA, sessionType: 'video' }
    let before = counts(a.user.id)
    r = await call('POST', '/checkout', a.token, { planName: 'Plus', method: 'instapay', choices: {}, booking: bookingA })
    assert.strictEqual(r.status, 201, JSON.stringify(r.json))
    const rc = r.json.data.receipt
    assert.strictEqual(rc.lines[0].kind, 'membership')
    assert.strictEqual(rc.lines[0].amountEgp, 899)
    assert.strictEqual(rc.lines[1].kind, 'session')
    assert.strictEqual(rc.lines[1].amountEgp, rate)
    assert.strictEqual(rc.totalEgp, 899 + rate)
    assert.strictEqual(r.json.data.booking.specialist.id, karimId)
    assert.strictEqual(r.json.data.booking.canCancel, true)
    const after = counts(a.user.id)
    assert.strictEqual(after.subs - before.subs, 1)
    assert.strictEqual(after.bookings - before.bookings, 1)
    assert.strictEqual(after.payments - before.payments, 1) // the session; the membership lives in subscriptions
    assert.strictEqual(db.prepare('SELECT is_booked FROM availability_slots WHERE id = ?').get(slotA).is_booked, 1)
    assert.ok(db.prepare("SELECT 1 FROM care_team WHERE client_id = ? AND specialist_id = ? AND status = 'active'").get(a.user.id, karimId), 'booked specialist is on the care team')
    assert.strictEqual(rc.lines[1].reference, db.prepare('SELECT reference FROM payments WHERE client_id = ?').get(a.user.id).reference)
    ok('One request creates the membership, the care team (with the booked specialist) and the booking; the receipt shows what was charged')

    r = await call('POST', '/checkout', a.token, { planName: 'Plus', method: 'card', booking: { ...bookingA, slotId: freshSlot(karimId) } })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'ALREADY_SUBSCRIBED')
    ok('A second purchase without an idempotency key is refused (ALREADY_SUBSCRIBED)')

    // ── Every failure rolls everything back ──────────────────────────────
    console.log('--- Failure rollback ---')
    const b = await register('Bravo Client')
    const opts = (await call('GET', '/my/care-team/options?plan=Plus', b.token)).json.data
    const moveOptions = opts.fields.find((f) => f.field === 'move').specialists
    assert.ok(moveOptions.length >= 2, 'two trainers to choose between')
    const wanted = moveOptions[moveOptions.length - 1] // the one being booked
    const other = moveOptions[0] // the one the picker kept
    const failures = [
      ['BOOKING_SPECIALIST_NOT_CHOSEN', 409, { specialistId: wanted.id, slotId: freshSlot(wanted.id), sessionType: 'video' }, { move: other.id }],
      ['SLOT_TAKEN', 409, (() => { const id = freshSlot(wanted.id); db.prepare('UPDATE availability_slots SET is_booked = 1 WHERE id = ?').run(id); return { specialistId: wanted.id, slotId: id, sessionType: 'video' } })(), {}],
      ['PAST_SLOT', 400, { specialistId: wanted.id, slotId: freshSlot(wanted.id, -5), sessionType: 'video' }, {}],
      ['SPECIALIST_UNAVAILABLE', 400, { specialistId: 999999, slotId: freshSlot(wanted.id), sessionType: 'video' }, {}],
      ['INVALID_SLOT', 400, { specialistId: wanted.id, slotId: freshSlot(other.id), sessionType: 'video' }, {}],
      ['SLOT_NOT_FOUND', 404, { specialistId: wanted.id, slotId: 99999999, sessionType: 'video' }, {}],
    ]
    const clean = counts(b.user.id)
    for (const [code, status, booking, choices] of failures) {
      r = await call('POST', '/checkout', b.token, { planName: 'Plus', method: 'card', choices, booking })
      assert.strictEqual(r.status, status, `${code}: ${JSON.stringify(r.json)}`)
      assert.strictEqual(r.json.error.code, code)
      assert.deepStrictEqual(counts(b.user.id), clean, `${code} leaves nothing behind`)
      assert.strictEqual((await call('GET', '/checkout/current', b.token)).json.data.subscription, null, `${code}: no membership was bought`)
    }
    ok('Taken slot, past time, a specialist the client did not choose, an unavailable specialist, a wrong slot: nobody is charged and no care team is created')

    const good = { specialistId: wanted.id, slotId: freshSlot(wanted.id), sessionType: 'video' }
    r = await call('POST', '/checkout', b.token, { planName: 'Plus', method: 'card', choices: { move: wanted.id }, booking: good })
    assert.strictEqual(r.status, 201, JSON.stringify(r.json))
    assert.strictEqual(r.json.data.booking.specialist.id, wanted.id)
    ok('After a failure the same client can pay and book straight away (no ALREADY_SUBSCRIBED trap)')

    // ── Double submit ────────────────────────────────────────────────────
    console.log('--- Idempotency ---')
    const c = await register('Charlie Client')
    const cSlot = freshSlot(karimId)
    const cBody = { planName: 'Starter', method: 'card', choices: { move: karimId }, booking: { specialistId: karimId, slotId: cSlot, sessionType: 'video' } }
    const key = newKey()
    const [r1, r2] = await Promise.all([call('POST', '/checkout', c.token, cBody, { 'Idempotency-Key': key }), call('POST', '/checkout', c.token, cBody, { 'Idempotency-Key': key })])
    assert.deepStrictEqual([r1.status, r2.status], [201, 201])
    assert.strictEqual(r1.json.data.subscription.reference, r2.json.data.subscription.reference)
    assert.strictEqual(r1.json.data.booking.id, r2.json.data.booking.id)
    assert.ok(r1.headers.get('idempotent-replay') === 'true' || r2.headers.get('idempotent-replay') === 'true')
    const cc = counts(c.user.id)
    assert.deepStrictEqual([cc.subs, cc.bookings, cc.payments], [1, 1, 1], 'one subscription, one booking, one payment')
    ok('Two simultaneous submits with one key create one subscription, one booking and one payment')

    r = await call('POST', '/checkout', c.token, { ...cBody, planName: 'Plus' }, { 'Idempotency-Key': key })
    assert.strictEqual(r.status, 422)
    assert.strictEqual(r.json.error.code, 'IDEMPOTENCY_KEY_REUSED')
    r = await call('POST', '/checkout', c.token, cBody, { 'Idempotency-Key': 'short' })
    assert.strictEqual(r.status, 400)
    ok('Reusing a key for a different request is refused; a malformed key is refused')

    // A booking double click for a client who already has a membership
    const d = await call('POST', '/bookings', c.token, { specialistId: karimId, slotId: freshSlot(karimId), sessionType: 'video' }, { 'Idempotency-Key': newKey() })
    assert.strictEqual(d.status, 201)
    const dSlot = freshSlot(karimId)
    const dKey = newKey()
    const dBody = { specialistId: karimId, slotId: dSlot, sessionType: 'video', paymentMethod: 'fawry' }
    const [d1, d2] = await Promise.all([call('POST', '/bookings', c.token, dBody, { 'Idempotency-Key': dKey }), call('POST', '/bookings', c.token, dBody, { 'Idempotency-Key': dKey })])
    assert.deepStrictEqual([d1.status, d2.status], [201, 201])
    assert.strictEqual(d1.json.data.booking.id, d2.json.data.booking.id)
    assert.strictEqual(count('SELECT COUNT(*) c FROM bookings WHERE slot_id = ?', dSlot), 1)
    assert.strictEqual(count('SELECT COUNT(*) c FROM payments WHERE booking_id = ?', d1.json.data.booking.id), 1)
    ok('A double-clicked booking creates one booking and one payment')
    const noKey = await call('POST', '/bookings', c.token, dBody)
    assert.strictEqual(noKey.status, 409)
    assert.strictEqual(noKey.json.error.code, 'SLOT_TAKEN')
    ok('Without a key the slot lock still stops a second booking of the same slot')

    // ── References are unique ────────────────────────────────────────────
    const dupSubs = count('SELECT COUNT(*) c FROM (SELECT reference FROM subscriptions GROUP BY reference HAVING COUNT(*) > 1)')
    const dupPays = count('SELECT COUNT(*) c FROM (SELECT reference FROM payments GROUP BY reference HAVING COUNT(*) > 1)')
    assert.deepStrictEqual([dupSubs, dupPays], [0, 0])
    assert.throws(() => db.prepare("INSERT INTO payments (client_id, kind, amount_egp, method, reference) VALUES (?, 'session', 1, 'card', ?)").run(c.user.id, rc.lines[1].reference), /UNIQUE/)
    assert.ok(/^SES-[A-Z2-9]{8}$/.test(rc.lines[1].reference) && /^DEMO-[A-Z2-9]{8}$/.test(rc.lines[0].reference))
    ok('References are random, 8 characters, and the database refuses a duplicate')

    // ── Payment methods ──────────────────────────────────────────────────
    console.log('--- Payment methods ---')
    for (const method of ['card', 'fawry', 'vodafone_cash', 'instapay']) {
      r = await call('POST', '/bookings', c.token, { specialistId: karimId, slotId: freshSlot(karimId), sessionType: 'video', paymentMethod: method })
      assert.strictEqual(r.status, 201)
      assert.strictEqual(db.prepare('SELECT method FROM payments WHERE booking_id = ?').get(r.json.data.booking.id).method, method)
    }
    r = await call('POST', '/bookings', c.token, { specialistId: karimId, slotId: freshSlot(karimId), sessionType: 'video', paymentMethod: 'bitcoin' })
    assert.strictEqual(r.status, 400)
    r = await call('POST', '/checkout', (await register('Method Tester')).token, { planName: 'Starter', method: 'cash' })
    assert.strictEqual(r.status, 400)
    r = await call('POST', '/checkout', (await register('Plan Tester')).token, { planName: 'Platinum', method: 'card' })
    assert.strictEqual(r.status, 400)
    ok('Card, Fawry, Vodafone Cash and InstaPay are recorded; any other method or plan is refused')

    // ── Packages ─────────────────────────────────────────────────────────
    console.log('--- Packages ---')
    const e = await register('Echo Client')
    r = await call('POST', '/checkout', e.token, { planName: 'Starter', method: 'card', choices: { move: karimId } })
    assert.strictEqual(r.status, 201)
    const e1 = await call('POST', '/bookings', e.token, { specialistId: karimId, slotId: freshSlot(karimId), sessionType: 'video', packageId: pkg.id, paymentMethod: 'card' })
    assert.strictEqual(e1.status, 201)
    assert.strictEqual(e1.json.data.receipt.lines[0].kind, 'package')
    assert.strictEqual(e1.json.data.receipt.lines[0].amountEgp, pkg.priceEgp)
    assert.strictEqual(count("SELECT COUNT(*) c FROM payments WHERE client_id = ? AND kind = 'package'", e.user.id), 1)
    let purchase = db.prepare('SELECT * FROM package_purchases WHERE client_id = ?').get(e.user.id)
    assert.strictEqual(purchase.sessions_used, 1)
    ok('The first booking of a package buys the package (charged once) and spends a credit')

    r = await call('POST', '/checkout/quote', e.token, { booking: { specialistId: karimId, sessionType: 'video', packageId: pkg.id } })
    assert.strictEqual(r.json.data.session.kind, 'credit')
    assert.strictEqual(r.json.data.session.chargeEgp, 0)
    assert.strictEqual(r.json.data.session.creditsLeft, pkg.sessionsCount - 1)
    const e2 = await call('POST', '/bookings', e.token, { specialistId: karimId, slotId: freshSlot(karimId), sessionType: 'video', packageId: pkg.id })
    assert.strictEqual(e2.status, 201)
    assert.deepStrictEqual(e2.json.data.receipt.lines.map((l) => [l.kind, l.amountEgp]), [['credit', 0]])
    assert.strictEqual(count("SELECT COUNT(*) c FROM payments WHERE client_id = ?", e.user.id), 1, 'no second charge')
    assert.strictEqual(db.prepare('SELECT sessions_used FROM package_purchases WHERE id = ?').get(purchase.id).sessions_used, 2)
    ok('Later bookings spend credits: the quote and the receipt say 0 EGP and no payment is added')

    r = await call('PATCH', `/bookings/${e2.json.data.booking.id}/cancel`, e.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.refund.creditReturned, true)
    assert.strictEqual(db.prepare('SELECT sessions_used FROM package_purchases WHERE id = ?').get(purchase.id).sessions_used, 1)
    ok('Cancelling a package session returns the credit (the package stays paid)')

    r = await call('PATCH', `/bookings/${e2.json.data.booking.id}/cancel`, e.token)
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'INVALID_STATUS')
    assert.strictEqual(db.prepare('SELECT sessions_used FROM package_purchases WHERE id = ?').get(purchase.id).sessions_used, 1, 'a double cancel returns the credit once')
    ok('A second cancel is refused and does not return the credit twice')

    // ── Cancel and reschedule rules the server reports ───────────────────
    console.log('--- Cancel and reschedule window ---')
    const single = await call('POST', '/bookings', e.token, { specialistId: karimId, slotId: freshSlot(karimId), sessionType: 'chat', paymentMethod: 'card' })
    assert.strictEqual(single.json.data.booking.priceEgp, Math.round(rate * 0.6))
    const soon = await call('POST', '/bookings', e.token, { specialistId: karimId, slotId: freshSlot(karimId, 5), sessionType: 'video', paymentMethod: 'card' })
    assert.strictEqual(soon.status, 201)
    const list = (await call('GET', '/bookings?tab=upcoming', e.token)).json.data
    assert.strictEqual(list.policy.cancelWindowHours, 12)
    const bySoon = list.bookings.find((x) => x.id === soon.json.data.booking.id)
    const bySingle = list.bookings.find((x) => x.id === single.json.data.booking.id)
    assert.strictEqual(bySoon.canCancel, false)
    assert.strictEqual(bySoon.canReschedule, false)
    assert.strictEqual(bySingle.canCancel, true)
    assert.ok(bySingle.reference.startsWith('SES-'))
    ok('GET /bookings says which bookings can still be cancelled or rescheduled (and the real payment reference)')

    r = await call('PATCH', `/bookings/${soon.json.data.booking.id}/cancel`, e.token)
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'TOO_LATE_TO_CANCEL')
    r = await call('PATCH', `/bookings/${soon.json.data.booking.id}/reschedule`, e.token, { slotId: freshSlot(karimId) })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'TOO_LATE_TO_RESCHEDULE')
    ok('Inside 12 hours the server refuses both (TOO_LATE_TO_CANCEL, TOO_LATE_TO_RESCHEDULE)')

    r = await call('PATCH', `/bookings/${single.json.data.booking.id}/cancel`, e.token)
    assert.strictEqual(r.status, 200)
    assert.deepStrictEqual([r.json.data.refund.refunded, r.json.data.refund.amountEgp], [true, single.json.data.booking.priceEgp])
    assert.strictEqual(db.prepare('SELECT status FROM payments WHERE booking_id = ?').get(single.json.data.booking.id).status, 'refunded')
    ok('Cancelling a single session refunds exactly what was charged')

    // ── Org member: sponsored ────────────────────────────────────────────
    console.log('--- Organization member ---')
    const member = await login('member1@apex.com')
    const orgSpec = db
      .prepare("SELECT ct.specialist_id AS id FROM care_team ct WHERE ct.client_id = ? AND ct.status = 'active' ORDER BY ct.specialist_id LIMIT 1")
      .get(member.user.id)
    assert.ok(orgSpec, 'the seeded org member has an assigned specialist')
    r = await call('POST', '/checkout/quote', member.token, { planName: 'Plus', booking: { specialistId: orgSpec.id, sessionType: 'video' } })
    assert.strictEqual(r.json.data.sponsored, true)
    assert.strictEqual(r.json.data.membership, null)
    assert.strictEqual(r.json.data.totalEgp, 0)
    r = await call('POST', '/checkout', member.token, { planName: 'Plus', method: 'card' })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'ALREADY_SPONSORED')
    const memberPaymentsBefore = count('SELECT COUNT(*) c FROM payments WHERE client_id = ?', member.user.id)
    r = await call('POST', '/bookings', member.token, { specialistId: orgSpec.id, slotId: freshSlot(orgSpec.id), sessionType: 'video' }, { 'Idempotency-Key': newKey() })
    assert.strictEqual(r.status, 201, JSON.stringify(r.json))
    assert.strictEqual(r.json.data.booking.priceEgp, 0)
    assert.strictEqual(r.json.data.receipt.totalEgp, 0)
    assert.strictEqual(count('SELECT COUNT(*) c FROM payments WHERE client_id = ?', member.user.id), memberPaymentsBefore, 'a sponsored session records no payment')
    ok('An org member books at 0 EGP, skips payment, and cannot start a self-paid checkout')

    r = await call('POST', '/bookings', member.token, { specialistId: karimId, slotId: freshSlot(karimId), sessionType: 'video' })
    assert.strictEqual(r.status, 403)
    ok('An org member cannot book a platform specialist')

    // ── Slots are Cairo clock times ──────────────────────────────────────
    console.log('--- Cairo-time default slots ---')
    db.prepare('DELETE FROM availability_slots WHERE specialist_id = ? AND is_booked = 0').run(orgSpec.id)
    const added = generateDefaultSlotsForSpecialist(orgSpec.id, 14)
    assert.ok(added > 10)
    const cairo = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    const rows = db.prepare('SELECT starts_at FROM availability_slots WHERE specialist_id = ? AND is_booked = 0').all(orgSpec.id)
    const times = new Set()
    for (const row of rows) {
      const parts = Object.fromEntries(cairo.formatToParts(new Date(row.starts_at)).map((p) => [p.type, p.value]))
      assert.notStrictEqual(parts.weekday, 'Fri', 'Friday is the day off in Cairo')
      times.add(`${parts.hour}:${parts.minute}`)
    }
    assert.ok([...times].every((t) => ['10:00', '12:30', '15:00', '17:30'].includes(t)), `slot times in Cairo: ${[...times]}`)
    ok('Default slots are 10:00 / 12:30 / 15:00 / 17:30 on Cairo clocks and never on a Cairo Friday')

    // ── A database whose calendars ran dry ───────────────────────────────
    console.log('--- Stale calendars ---')
    const nowIso = () => iso(Date.now())
    const approved = db
      .prepare("SELECT s.user_id AS id, s.organization_id AS org FROM specialists s JOIN users u ON u.id = s.user_id WHERE s.approval_status = 'approved' AND u.status = 'active'")
      .all()
    assert.ok(approved.length >= 6 && approved.some((x) => x.org) && approved.some((x) => !x.org), 'platform and organization specialists in the seed')
    const futureFree = (id) => count('SELECT COUNT(*) c FROM availability_slots WHERE specialist_id = ? AND is_booked = 0 AND starts_at > ?', id, nowIso())

    // Simulate an old database: every free future slot is gone (a seed that ran weeks ago).
    db.prepare('DELETE FROM availability_slots WHERE is_booked = 0 AND starts_at > ? AND id NOT IN (SELECT slot_id FROM bookings)').run(nowIso())
    // (a freed slot of a cancelled booking cannot be deleted: it ages into the past instead)
    db.prepare("UPDATE availability_slots SET starts_at = strftime('%Y-%m-%dT%H:%M:%SZ', starts_at, '-60 days'), ends_at = strftime('%Y-%m-%dT%H:%M:%SZ', ends_at, '-60 days') WHERE is_booked = 0 AND starts_at > ?").run(nowIso())
    for (const sp of approved) assert.strictEqual(futureFree(sp.id), 0)

    // Karim: one booked slot, one day he took off (a blocked time), one day he built by hand.
    const bookedSlot = freshSlot(karimId, 30)
    db.prepare('UPDATE availability_slots SET is_booked = 1 WHERE id = ?').run(bookedSlot)
    const bookedBefore = db.prepare('SELECT * FROM availability_slots WHERE id = ?').get(bookedSlot)
    const notFriday = (from) => {
      let d = addDays(cairoToday(), from)
      while (new Date(`${d}T12:00:00Z`).getUTCDay() === 5) d = addDays(d, 1)
      return d
    }
    const offDay = notFriday(3)
    let ownDay = notFriday(5)
    if (ownDay === offDay) ownDay = notFriday(6)
    recordBlockedSlot(karimId, iso(cairoWallTimeToUtc(offDay, '10:00').getTime()))
    const ownStart = cairoWallTimeToUtc(ownDay, '11:07')
    db.prepare('INSERT INTO availability_slots (specialist_id, starts_at, ends_at, is_booked) VALUES (?, ?, ?, 0)').run(karimId, iso(ownStart.getTime()), iso(ownStart.getTime() + 30 * 60000))
    const dayRows = (id, day) =>
      count(
        'SELECT COUNT(*) c FROM availability_slots WHERE specialist_id = ? AND starts_at >= ? AND starts_at < ?',
        id,
        iso(cairoWallTimeToUtc(day, '00:00').getTime()),
        iso(cairoWallTimeToUtc(addDays(day, 1), '00:00').getTime())
      )

    const topUp = refillAllSpecialistSlots()
    assert.ok(topUp > 100, `the top-up added slots (${topUp})`)
    for (const sp of approved) {
      assert.ok(futureFree(sp.id) >= 8, `specialist ${sp.id} has free future slots after the top-up`)
      const last = db.prepare('SELECT MAX(starts_at) AS m FROM availability_slots WHERE specialist_id = ?').get(sp.id).m
      assert.ok(new Date(last).getTime() > Date.now() + 11 * 86400000, `specialist ${sp.id} has slots about 14 days ahead`)
    }
    ok('Every approved specialist (platform and organization) has free slots 14 days ahead again')

    assert.deepStrictEqual(db.prepare('SELECT * FROM availability_slots WHERE id = ?').get(bookedSlot), bookedBefore)
    assert.strictEqual(dayRows(karimId, offDay), 0, 'a day with a blocked time stays closed')
    assert.strictEqual(dayRows(karimId, ownDay), 1, 'a day the specialist built by hand is left as it is')
    assert.strictEqual(refillAllSpecialistSlots(), 0, 'a second top-up adds nothing')
    ok('Booked, blocked and hand-made slots are untouched, and the top-up is repeatable')

    const pending = db.prepare("SELECT user_id AS id FROM specialists WHERE approval_status != 'approved' LIMIT 1").get()
    if (pending) assert.strictEqual(count('SELECT COUNT(*) c FROM availability_slots WHERE specialist_id = ? AND starts_at > ?', pending.id, nowIso()), 0)
    ok('A specialist who is not approved gets no slots')

    // A client opening the calendar of a specialist who ran dry (a long-running server) tops it up on the spot.
    const dryId = approved.find((x) => x.id !== karimId && !x.org).id
    db.prepare('DELETE FROM availability_slots WHERE specialist_id = ? AND is_booked = 0 AND starts_at > ? AND id NOT IN (SELECT slot_id FROM bookings)').run(dryId, nowIso())
    db.prepare("UPDATE availability_slots SET starts_at = strftime('%Y-%m-%dT%H:%M:%SZ', starts_at, '-60 days'), ends_at = strftime('%Y-%m-%dT%H:%M:%SZ', ends_at, '-60 days') WHERE specialist_id = ? AND is_booked = 0 AND starts_at > ?").run(dryId, nowIso())
    assert.strictEqual(futureFree(dryId), 0)
    r = await call('GET', `/specialists/${dryId}/slots`, a.token)
    assert.strictEqual(r.status, 200)
    assert.ok(r.json.data.slots.length >= 8, 'the slots endpoint tops up an empty calendar')
    ok('GET /specialists/:id/slots tops up a specialist whose calendar ran dry')

    // A time a specialist blocks through the portal is remembered and never reopened.
    const karimLogin = await login('karim@demo.com')
    const blockMe = db.prepare('SELECT id, starts_at FROM availability_slots WHERE specialist_id = ? AND is_booked = 0 AND starts_at > ? ORDER BY starts_at LIMIT 1').get(karimId, nowIso())
    r = await call('DELETE', `/specialist/schedule/slots/${blockMe.id}`, karimLogin.token)
    assert.strictEqual(r.status, 200)
    refillAllSpecialistSlots()
    assert.strictEqual(count('SELECT COUNT(*) c FROM availability_slots WHERE specialist_id = ? AND starts_at = ?', karimId, blockMe.starts_at), 0)
    r = await call('POST', '/specialist/schedule/slots', karimLogin.token, { startsAt: blockMe.starts_at })
    assert.strictEqual(r.status, 201)
    assert.strictEqual(count('SELECT COUNT(*) c FROM blocked_slots WHERE specialist_id = ? AND starts_at = ?', karimId, blockMe.starts_at), 0)
    ok('A slot removed in the specialist portal stays removed; opening it again clears the block')

    console.log('\nAll checkout + booking checks passed.')
  } finally {
    server.close()
  }
}

run().catch((err) => {
  console.error('\n✗ FAILED:', err)
  process.exitCode = 1
  server?.close()
})
