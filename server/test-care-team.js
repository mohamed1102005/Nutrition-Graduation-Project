// test-care-team.js — the platform suggests an individual client's care team, the client can pick.
//
// Covers: matching by plan, load balancing, the options list and the client's own picks (first
// purchase, Starter, invalid picks), booking only your own team, changing a specialist at renewal,
// an upheld complaint (never offered again, sessions refunded), organization members, and a
// specialist who becomes unavailable.
//
// Run `npm run db:reset` first. This suite mutates the database.

import assert from 'node:assert'
import app from './src/app.js'
import db from './src/db/connection.js'

const PORT = Number(process.env.TEST_PORT) || 4011
const base = `http://localhost:${PORT}/api`
let server
const ok = (m) => console.log(`  ✓ ${m}`)

async function call(method, path, token, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, json: await res.json() }
}
const login = async (email) => (await call('POST', '/auth/login', null, { email, password: 'demo1234' })).json.data
const signup = async (label, goal) => {
  const reg = await call('POST', '/auth/register', null, { name: label, email: `${label.replace(/\s/g, '').toLowerCase()}${Date.now()}@demo.com`, password: 'demo1234' })
  const client = reg.json.data
  if (goal) await call('PUT', '/profile', client.token, { goals: [goal] })
  return client
}
const team = (clientId) =>
  db
    .prepare(
      `SELECT ct.specialist_id AS id, s.type, ct.end_reason AS reason, ct.status
       FROM care_team ct JOIN specialists s ON s.user_id = ct.specialist_id WHERE ct.client_id = ?`
    )
    .all(clientId)
const activeTeam = (clientId) => team(clientId).filter((r) => r.status === 'active')
const fieldsOf = (rows) => rows.map((r) => r.type).sort()
const farSlot = async (token, specialistId) =>
  (await call('GET', `/specialists/${specialistId}/slots`, token)).json.data.slots.find(
    (s) => new Date(s.startsAt).getTime() > Date.now() + 14 * 3600000
  )

async function run() {
  server = app.listen(PORT)
  try {
    const admin = await login('admin@demo.com')

    // ── Matching follows the plan ──────────────────────────────────────────
    console.log('--- Matching by plan ---')
    const minLoad = (type) =>
      Math.min(
        ...db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM care_team ct WHERE ct.specialist_id = s.user_id AND ct.status = 'active') AS load
             FROM specialists s JOIN users u ON u.id = s.user_id
             WHERE s.type = ? AND s.approval_status = 'approved' AND u.status = 'active' AND s.organization_id IS NULL`
          )
          .all(type)
          .map((r) => r.load)
      )
    const trainerFloor = minLoad('trainer')

    const plus = await signup('Plus Client')
    let r = await call('POST', '/checkout', plus.token, { planName: 'Plus', method: 'card' })
    assert.strictEqual(r.status, 201)
    assert.deepStrictEqual(fieldsOf(activeTeam(plus.user.id)), ['nutritionist', 'trainer'])
    assert.strictEqual(r.json.data.careTeam.specialists.length, 2)
    const orgCount = db
      .prepare(`SELECT COUNT(*) AS c FROM care_team ct JOIN specialists s ON s.user_id = ct.specialist_id WHERE ct.client_id = ? AND s.organization_id IS NOT NULL`)
      .get(plus.user.id).c
    assert.strictEqual(orgCount, 0, 'individuals are only matched to platform specialists')
    ok('Plus gets a trainer and a dietitian from the platform, no organization specialists')

    const trainer = activeTeam(plus.user.id).find((x) => x.type === 'trainer')
    const load = db.prepare(`SELECT COUNT(*) AS c FROM care_team WHERE specialist_id = ? AND status = 'active'`).get(trainer.id).c
    assert.strictEqual(load - 1, trainerFloor, 'the least-loaded trainer was chosen')
    ok('Matching picks the least-loaded specialist in the field')

    r = await call('GET', '/my/specialists', plus.token)
    assert.strictEqual(r.json.data.specialists.length, 2)
    assert.strictEqual(r.json.data.hasMembership, true)
    ok('GET /my/specialists shows the assigned team and the membership state')

    const starterFat = await signup('Starter Fat', 'lose_fat')
    r = await call('POST', '/checkout', starterFat.token, { planName: 'Starter', method: 'card' })
    assert.deepStrictEqual(fieldsOf(activeTeam(starterFat.user.id)), ['nutritionist'])
    const starterMuscle = await signup('Starter Muscle', 'build_muscle')
    await call('POST', '/checkout', starterMuscle.token, { planName: 'Starter', method: 'card' })
    assert.deepStrictEqual(fieldsOf(activeTeam(starterMuscle.user.id)), ['trainer'])
    ok('Starter gets one specialist, a dietitian for fat loss and a trainer otherwise')

    const full = await signup('Full Client')
    await call('POST', '/checkout', full.token, { planName: 'Full Team', method: 'card' })
    assert.deepStrictEqual(fieldsOf(activeTeam(full.user.id)), ['nutritionist', 'physical_therapist', 'trainer'])
    ok('Full Team gets a trainer, a dietitian and a physical therapist')

    // ── The client can pick ────────────────────────────────────────────────
    console.log('--- Choosing ---')
    const chooser = await signup('Chooser Client')
    r = await call('GET', '/my/care-team/options?plan=Full%20Team', chooser.token)
    assert.strictEqual(r.status, 200)
    const opts = r.json.data
    assert.strictEqual(opts.pickOne, false)
    assert.deepStrictEqual(opts.fields.map((x) => x.field), ['move', 'eat', 'recover'])
    assert.ok(opts.fields.every((x) => x.specialists.length >= 2), 'there is a real choice in every field')
    for (const x of opts.fields) assert.strictEqual(opts.defaultChoices[x.field], x.specialists[0].id, 'the suggestion is the best match')
    ok('The options list offers every eligible specialist per field and marks the platform suggestion')

    const notSuggested = opts.fields.find((x) => x.field === 'move').specialists.find((x) => !x.suggested)
    r = await call('POST', '/checkout', chooser.token, { planName: 'Full Team', method: 'card', choices: { move: notSuggested.id } })
    assert.strictEqual(r.status, 201, JSON.stringify(r.json))
    const chooserTeam = activeTeam(chooser.user.id)
    assert.strictEqual(chooserTeam.find((x) => x.type === 'trainer').id, notSuggested.id, 'the trainer they picked, not the suggestion')
    assert.strictEqual(chooserTeam.length, 3, 'the fields they left alone got the suggestion')
    ok('A client can pick their own trainer and the rest of the team is suggested')

    const badPick = await signup('Bad Pick')
    const pt = db.prepare("SELECT user_id AS id FROM specialists WHERE type = 'physical_therapist' AND organization_id IS NULL AND approval_status = 'approved' LIMIT 1").get()
    const orgTrainer = db.prepare("SELECT user_id AS id FROM specialists WHERE type = 'trainer' AND organization_id IS NOT NULL LIMIT 1").get()
    r = await call('POST', '/checkout', badPick.token, { planName: 'Plus', method: 'card', choices: { move: pt.id } })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'SPECIALIST_UNAVAILABLE')
    r = await call('POST', '/checkout', badPick.token, { planName: 'Plus', method: 'card', choices: { move: orgTrainer.id } })
    assert.strictEqual(r.status, 409)
    r = await call('POST', '/checkout', badPick.token, { planName: 'Plus', method: 'card', choices: { recover: pt.id } })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'INVALID_CHOICE')
    assert.strictEqual((await call('GET', '/checkout/current', badPick.token)).json.data.subscription, null, 'a refused pick charges nothing')
    ok('A wrong-field, organization or out-of-plan pick is refused and nothing is charged')

    const starter = await signup('Starter Pick', 'build_muscle')
    r = await call('GET', '/my/care-team/options?plan=Starter', starter.token)
    assert.strictEqual(r.json.data.pickOne, true)
    assert.deepStrictEqual(Object.keys(r.json.data.defaultChoices), ['move'], 'the suggestion follows their goal')
    const dietitianPick = r.json.data.fields.find((x) => x.field === 'eat').specialists[0]
    const trainerPick = r.json.data.fields.find((x) => x.field === 'move').specialists[0]
    r = await call('POST', '/checkout', starter.token, { planName: 'Starter', method: 'card', choices: { move: trainerPick.id, eat: dietitianPick.id } })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'INVALID_CHOICE')
    r = await call('POST', '/checkout', starter.token, { planName: 'Starter', method: 'card', choices: { eat: dietitianPick.id } })
    assert.strictEqual(r.status, 201)
    assert.deepStrictEqual(activeTeam(starter.user.id).map((x) => x.id), [dietitianPick.id])
    ok('Starter lets the client pick one specialist, a trainer or a dietitian')

    // ── Booking is limited to your team ────────────────────────────────────
    console.log('--- Booking ---')
    const fullTrainer = activeTeam(full.user.id).find((x) => x.type === 'trainer')
    const otherTrainer = db
      .prepare(`SELECT s.user_id AS id FROM specialists s WHERE s.type = 'trainer' AND s.organization_id IS NULL AND s.approval_status = 'approved' AND s.user_id != ?`)
      .get(fullTrainer.id)
    let slot = await farSlot(full.token, otherTrainer.id)
    r = await call('POST', '/bookings', full.token, { specialistId: otherTrainer.id, slotId: slot.id, sessionType: 'video', paymentMethod: 'card' })
    assert.strictEqual(r.status, 403)
    assert.strictEqual(r.json.error.code, 'NOT_ON_CARE_TEAM')
    slot = await farSlot(full.token, fullTrainer.id)
    r = await call('POST', '/bookings', full.token, { specialistId: fullTrainer.id, slotId: slot.id, sessionType: 'video', paymentMethod: 'card' })
    assert.strictEqual(r.status, 201)
    const upcoming = r.json.data.booking
    ok('A client can book their assigned specialist and nobody else')

    // ── Changing at renewal ────────────────────────────────────────────────
    console.log('--- Renewal ---')
    db.prepare("UPDATE subscriptions SET expires_at = '2000-01-01T00:00:00Z' WHERE client_id = ?").run(full.user.id)
    r = await call('POST', '/checkout', full.token, { planName: 'Full Team', method: 'card', choices: { move: otherTrainer.id } })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'UPCOMING_SESSION')
    const liveSubs = db.prepare(`SELECT COUNT(*) AS c FROM subscriptions WHERE client_id = ? AND expires_at > strftime('%Y-%m-%dT%H:%M:%SZ','now')`).get(full.user.id).c
    assert.strictEqual(liveSubs, 0, 'a refused change cancels the whole renewal')
    ok('Changing a specialist with a session still booked is refused and nothing is charged')

    r = await call('PATCH', `/bookings/${upcoming.id}/cancel`, full.token)
    assert.strictEqual(r.status, 200)
    r = await call('POST', '/checkout', full.token, { planName: 'Full Team', method: 'card', choices: { move: otherTrainer.id } })
    assert.strictEqual(r.status, 201)
    const afterTrainer = activeTeam(full.user.id).find((x) => x.type === 'trainer')
    assert.strictEqual(afterTrainer.id, otherTrainer.id, 'the trainer they picked')
    const oldRow = team(full.user.id).find((x) => x.id === fullTrainer.id)
    assert.strictEqual(oldRow.status, 'ended')
    assert.strictEqual(oldRow.reason, 'changed')
    assert.strictEqual(activeTeam(full.user.id).length, 3, 'the other two specialists are kept')
    ok('At renewal the client can pick a different specialist and keep the rest')

    // ── An upheld complaint ────────────────────────────────────────────────
    console.log('--- Complaint ---')
    const dietitian = activeTeam(full.user.id).find((x) => x.type === 'nutritionist')
    slot = await farSlot(full.token, dietitian.id)
    r = await call('POST', '/bookings', full.token, { specialistId: dietitian.id, slotId: slot.id, sessionType: 'video', paymentMethod: 'card' })
    assert.strictEqual(r.status, 201)
    const sessionWithComplained = r.json.data.booking

    r = await call('POST', '/support/tickets', full.token, {
      category: 'specialist_conduct',
      subject: 'Unprofessional behaviour',
      description: 'My dietitian was dismissive and ignored my allergy list.',
      targetUserId: dietitian.id,
    })
    assert.strictEqual(r.status, 201)
    const ticketId = r.json.data.ticket.id

    r = await call('POST', `/support/tickets/${ticketId}/messages`, full.token, { message: 'Adding detail.' })
    r = await call('POST', `/support/admin/tickets/${ticketId}/action`, full.token, { action: 'reassign_specialist' })
    assert.strictEqual(r.status, 403)
    ok('Only an admin can uphold a complaint')

    r = await call('POST', `/support/admin/tickets/${ticketId}/action`, admin.token, { action: 'reassign_specialist', reason: 'Verified by support' })
    assert.strictEqual(r.status, 200, JSON.stringify(r.json))
    const nowDietitian = activeTeam(full.user.id).find((x) => x.type === 'nutritionist')
    assert.notStrictEqual(nowDietitian.id, dietitian.id)
    assert.strictEqual(team(full.user.id).find((x) => x.id === dietitian.id).reason, 'complaint')
    const refunded = db.prepare('SELECT status FROM bookings WHERE id = ?').get(sessionWithComplained.id)
    assert.strictEqual(refunded.status, 'cancelled')
    assert.strictEqual(db.prepare('SELECT status FROM payments WHERE booking_id = ?').get(sessionWithComplained.id).status, 'refunded')
    const ticket = (await call('GET', `/support/tickets/${ticketId}`, full.token)).json.data
    assert.strictEqual(ticket.ticket.status, 'resolved')
    assert.ok(ticket.messages.some((m) => /changed your/i.test(m.message)), 'the client is told in the ticket thread')
    ok('An upheld complaint swaps the specialist, refunds the booked session and resolves the ticket')

    // The complained-about specialist is never matched to this client again, even when they ask for a change.
    r = await call('POST', `/support/tickets`, full.token, {
      category: 'specialist_conduct', subject: 'Second problem', description: 'The replacement is also a problem for me.', targetUserId: nowDietitian.id,
    })
    r = await call('POST', `/support/admin/tickets/${r.json.data.ticket.id}/action`, admin.token, { action: 'reassign_specialist' })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'NO_REPLACEMENT')
    assert.strictEqual(activeTeam(full.user.id).find((x) => x.type === 'nutritionist').id, nowDietitian.id)
    r = await call('GET', '/my/care-team/options?plan=Full%20Team', full.token)
    assert.ok(!r.json.data.fields.find((x) => x.field === 'eat').specialists.some((x) => x.id === dietitian.id), 'never offered again')
    r = await call('POST', '/checkout', full.token, { planName: 'Full Team', method: 'card', choices: { eat: dietitian.id } })
    assert.strictEqual(r.status, 409, 'cannot be picked again either')
    ok('With nobody else available, nothing changes (409 NO_REPLACEMENT) and the complained specialist is never offered or accepted again')

    // ── Organization members ───────────────────────────────────────────────
    console.log('--- Organization members ---')
    const member = await login('member1@apex.com')
    const orgSpecialist = db.prepare(`SELECT user_id AS id FROM specialists WHERE organization_id IS NOT NULL LIMIT 1`).get()
    r = await call('POST', '/support/tickets', member.token, {
      category: 'specialist_conduct', subject: 'Org specialist issue', description: 'This is an issue with my assigned specialist.', targetUserId: orgSpecialist.id,
    })
    r = await call('POST', `/support/admin/tickets/${r.json.data.ticket.id}/action`, admin.token, { action: 'reassign_specialist' })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'ORG_MEMBER')
    ok("An organization member's team is left to their organization (409 ORG_MEMBER)")

    // ── A specialist stops being available ─────────────────────────────────
    console.log('--- Unavailable specialist ---')
    const victim = activeTeam(starterMuscle.user.id)[0]
    r = await call('PATCH', `/admin/users/${victim.id}/status`, admin.token, { status: 'suspended' })
    assert.strictEqual(r.status, 200, JSON.stringify(r.json))
    const replacement = activeTeam(starterMuscle.user.id)[0]
    assert.ok(replacement && replacement.id !== victim.id && replacement.type === 'trainer')
    assert.strictEqual(team(starterMuscle.user.id).find((x) => x.id === victim.id).reason, 'unavailable')
    ok('A suspended specialist is replaced for their individual clients')

    console.log('\nAll care team checks passed.')
  } finally {
    server.close()
  }
}

run().catch((err) => {
  console.error('\nFAILED:', err)
  process.exit(1)
})
