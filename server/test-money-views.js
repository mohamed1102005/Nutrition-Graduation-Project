// test-money-views.js — the screens and rules added around the payment ledger:
// admin finance + organizations, org billing and lifecycle, onboarding saves, and the
// admin / review guards.
//
// Run `npm run db:demo` first (it needs the 90-day history: organizations with past
// invoices). This suite mutates the database.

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

const CLINICAL = ['goal', 'weightKg', 'painLevel', 'injuries', 'allergies', 'notes', 'plans', 'bodyArea']
function assertNoClinical(obj, path = '') {
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assert.ok(!CLINICAL.includes(k), `clinical key "${k}" leaked at ${path}`)
      assertNoClinical(v, `${path}.${k}`)
    }
  }
}

async function run() {
  server = app.listen(PORT)
  try {
    const admin = await login('admin@demo.com')
    const finance = await login('finance@demo.com')
    const apexAdmin = await login('admin@apex.com')
    const sara = await login('sara@demo.com')

    // ── Admin dashboard ────────────────────────────────────────────────────
    console.log('--- Admin finance and organizations ---')
    let r = await call('GET', '/admin/overview', admin.token)
    assert.strictEqual(r.status, 200)
    const ov = r.json.data
    assert.ok(typeof ov.finance.grossRevenue === 'number' && ov.finance.grossRevenue > 0)
    assert.strictEqual(ov.counts.pendingSpecialists, db.prepare("SELECT COUNT(*) AS c FROM specialists WHERE approval_status = 'pending'").get().c)
    const fin = (await call('GET', '/finance/overview', finance.token)).json.data.metrics
    assert.strictEqual(ov.finance.grossRevenue, fin.grossRevenue)
    assert.strictEqual(ov.finance.netPlatformProfit, fin.netPlatformProfit)
    ok('Admin overview shows the same money numbers as finance')

    r = await call('GET', '/finance/overview', admin.token)
    assert.strictEqual(r.status, 200)
    ok('An admin account can open the finance API')

    r = await call('GET', '/admin/orgs', admin.token)
    assert.strictEqual(r.status, 200)
    const orgs = r.json.data.organizations
    assert.ok(orgs.length >= 1)
    const apex = orgs.find((o) => o.name.includes('Apex'))
    assert.ok(apex.seatsUsed > 0 && apex.seatPriceEgp === 250)
    assert.strictEqual(apex.monthlyRunRateEgp, apex.seatsUsed * 250)
    assert.ok(apex.adminEmail === 'admin@apex.com')
    r = await call('GET', `/admin/orgs/${apex.id}`, admin.token)
    assert.strictEqual(r.status, 200)
    assert.ok(r.json.data.invoices.length >= 1)
    assertNoClinical(r.json.data)
    ok('Admin lists organizations with seats, run-rate and invoices (no clinical data)')

    r = await call('GET', '/admin/orgs', sara.token)
    assert.strictEqual(r.status, 403)
    r = await call('PATCH', `/admin/orgs/${apex.id}`, admin.token, { seatLimit: 1 })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'SEAT_LIMIT_BELOW_USAGE')
    r = await call('PATCH', `/admin/orgs/${apex.id}`, admin.token, { seatPriceEgp: 300 })
    assert.strictEqual(r.json.data.organization.seatPriceEgp, 300)
    ok('Only admins see orgs; seat limit cannot drop below usage; seat price is editable')

    // ── Org invoices and billing ───────────────────────────────────────────
    console.log('--- Organization billing ---')
    r = await call('POST', '/finance/org-invoices', finance.token, { organizationId: apex.id })
    assert.strictEqual(r.status, 409, 'last month is already invoiced by the seed')
    assert.strictEqual(r.json.error.code, 'INVOICE_EXISTS')
    r = await call('POST', '/finance/org-invoices', finance.token, { organizationId: apex.id, periodStart: '2999-01-01' })
    assert.strictEqual(r.status, 400)
    ok('A month is invoiced once, and only after it has ended')

    r = await call('GET', '/org/billing', apexAdmin.token)
    assert.strictEqual(r.status, 200)
    const bill = r.json.data
    assert.strictEqual(bill.seatPriceEgp, 300)
    assert.strictEqual(bill.monthlyRunRateEgp, bill.seatsUsed * 300)
    assert.ok(bill.invoices.length >= 1)
    assert.strictEqual(bill.totals.invoicedEgp, bill.invoices.reduce((a, i) => a + i.amountEgp, 0))
    assertNoClinical(bill)
    r = await call('GET', '/org/billing', sara.token)
    assert.strictEqual(r.status, 403)
    ok('Org admin sees their own bill; other roles cannot')

    const giza = await login('admin@giza.com').catch(() => null)
    if (giza?.token) {
      const gb = (await call('GET', '/org/billing', giza.token)).json.data
      assert.strictEqual(gb.usage.suppressed, true)
      assert.strictEqual(gb.usage.costPerActiveMemberEgp, null)
      ok('Tiny orgs (< 5 members) get no per-member averages')
    }

    r = await call('GET', '/analytics?range=30d', apexAdmin.token)
    assert.strictEqual(r.status, 200)
    assertNoClinical(r.json.data)
    r = await call('GET', '/analytics?range=30d&scope=all', apexAdmin.token)
    assert.ok(r.json.data.scope?.orgId === undefined || r.json.data.scope?.orgId === apex.id, 'org admin cannot widen scope')
    r = await call('GET', '/analytics?range=30d', sara.token)
    assert.strictEqual(r.status, 403)
    r = await call('GET', '/analytics?range=30d', admin.token)
    assert.strictEqual(r.status, 200)
    ok('Analytics are available to admins and org admins, scoped and free of clinical data')

    // ── Org lifecycle ──────────────────────────────────────────────────────
    console.log('--- Organization lifecycle ---')
    const members = (await call('GET', '/org/members', apexAdmin.token)).json.data.members
    const member = members.find((m) => m.assignedSpecialists.length > 0)
    const seatsBefore = (await call('GET', '/org/info', apexAdmin.token)).json.data.seatsUsed

    r = await call('POST', '/org/invite-code/rotate', apexAdmin.token)
    assert.strictEqual(r.status, 200)
    const newCode = r.json.data.inviteCode
    assert.notStrictEqual(newCode, 'APEX2026')
    const joinEmail = `join${Date.now()}@demo.com`
    r = await call('POST', '/auth/join', null, { inviteCode: 'APEX2026', name: 'Old Code', email: joinEmail, password: 'demo1234' })
    assert.strictEqual(r.status, 404, 'the old invite code stops working')
    r = await call('POST', '/auth/join', null, { inviteCode: newCode, name: 'New Member', email: joinEmail, password: 'demo1234' })
    assert.strictEqual(r.status, 201)
    const joined = r.json.data
    const adminNotes = (await call('GET', '/notifications', apexAdmin.token)).json.data.notifications
    assert.ok(adminNotes.some((n) => n.type === 'member_joined'))
    ok('Rotating the invite code works, and org admins are told when someone joins')

    // Assignment notifies both sides
    const salma = await login('salma.org@apex.com')
    r = await call('POST', '/org/assignments', apexAdmin.token, { memberId: joined.user.id, specialistId: salma.user.id })
    assert.strictEqual(r.status, 201)
    const memberNotes = (await call('GET', '/notifications', joined.token)).json.data.notifications
    assert.ok(memberNotes.some((n) => n.type === 'specialist_assigned'))
    const specNotes = (await call('GET', '/notifications', salma.token)).json.data.notifications
    assert.ok(specNotes.some((n) => n.type === 'client_assigned'))
    ok('Assigning a specialist notifies the member and the specialist')

    // Removing a member frees the seat and ends sponsorship
    r = await call('POST', `/org/members/${joined.user.id}/remove`, apexAdmin.token)
    assert.strictEqual(r.status, 200)
    const seatsAfterJoinRemove = (await call('GET', '/org/info', apexAdmin.token)).json.data.seatsUsed
    assert.strictEqual(seatsAfterJoinRemove, seatsBefore, 'seat is freed')
    const gone = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(joined.user.id)
    assert.strictEqual(gone.organization_id, null)
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM subscriptions WHERE client_id = ? AND status = 'active'").get(joined.user.id).c, 0)
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM care_team WHERE client_id = ? AND status = 'active'").get(joined.user.id).c, 0)
    r = await call('POST', `/org/members/${sara.user.id}/remove`, apexAdmin.token)
    assert.strictEqual(r.status, 404, 'cannot remove someone from another organization')
    ok('Removing a member frees the seat, ends sponsorship and assignments')

    // Suspended org accepts no new members
    r = await call('PATCH', `/admin/orgs/${apex.id}`, admin.token, { status: 'suspended' })
    r = await call('POST', '/auth/join', null, { inviteCode: newCode, name: 'Late', email: `late${Date.now()}@demo.com`, password: 'demo1234' })
    assert.strictEqual(r.status, 403)
    assert.strictEqual(r.json.error.code, 'ORGANIZATION_SUSPENDED')
    await call('PATCH', `/admin/orgs/${apex.id}`, admin.token, { status: 'active' })
    ok('A suspended organization accepts no new members')

    // Deactivating an org specialist cancels their sessions and ends assignments
    r = await call('POST', `/org/specialists/${salma.user.id}/deactivate`, apexAdmin.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM care_team WHERE specialist_id = ? AND status = 'active'").get(salma.user.id).c, 0)
    r = await call('POST', '/auth/login', null, { email: 'salma.org@apex.com', password: 'demo1234' })
    assert.strictEqual(r.status, 403)
    await call('POST', `/org/specialists/${salma.user.id}/activate`, apexAdmin.token)
    ok('Deactivating an org specialist ends their assignments and blocks login')

    // ── Admin guards ───────────────────────────────────────────────────────
    console.log('--- Admin guards ---')
    r = await call('PATCH', `/admin/users/${admin.user.id}/status`, admin.token, { status: 'suspended' })
    assert.strictEqual(r.status, 403)
    r = await call('PATCH', `/admin/users/${admin.user.id}/role`, admin.token, { role: 'client' })
    assert.strictEqual(r.status, 403)
    const mona = await login('mona@demo.com')
    r = await call('PATCH', `/admin/users/${mona.user.id}/role`, admin.token, { role: 'client' })
    assert.strictEqual(r.status, 403)
    assert.strictEqual(r.json.error.code, 'SPECIALIST_ROLE_LOCKED')
    r = await call('PATCH', `/admin/users/${joined.user.id}/role`, admin.token, { role: 'finance' })
    assert.strictEqual(r.status, 200)
    ok('Admins cannot suspend or demote themselves, or turn a specialist into another role')

    r = await call('POST', '/admin/users', admin.token, { name: 'Staff Trainer', email: `staff${Date.now()}@demo.com`, password: 'demo1234', role: 'specialist' })
    assert.strictEqual(r.status, 400)
    r = await call('POST', '/admin/users', admin.token, { name: 'Staff PT', email: `staffpt${Date.now()}@demo.com`, password: 'demo1234', role: 'specialist', type: 'physical_therapist', credentials: 'MSc PT', rateEgp: 450 })
    assert.strictEqual(r.status, 201)
    const staffId = r.json.data.user.id
    const staffSlots = db.prepare('SELECT COUNT(*) AS c FROM availability_slots WHERE specialist_id = ?').get(staffId).c
    assert.ok(staffSlots > 0, 'an admin-created specialist is bookable')
    ok('Admin-created specialists need type, credentials and a rate, and get bookable slots')

    const noRate = db.prepare("SELECT user_id FROM specialists WHERE approval_status = 'pending' AND organization_id IS NULL LIMIT 1").get()
    db.prepare('UPDATE specialists SET rate_egp = 0 WHERE user_id = ?').run(noRate.user_id)
    r = await call('PATCH', `/admin/specialists/${noRate.user_id}/approval`, admin.token, { status: 'approved' })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'RATE_REQUIRED')
    ok('A specialist without a session rate cannot be approved')

    // ── Reviews ────────────────────────────────────────────────────────────
    console.log('--- Reviews and ratings ---')
    const fresh = (await call('POST', '/auth/register', null, { name: 'Reviewer', email: `rev${Date.now()}@demo.com`, password: 'demo1234' })).json.data
    r = await call('POST', `/specialists/${mona.user.id}/reviews`, fresh.token, { rating: 5, comment: 'x' })
    assert.strictEqual(r.status, 403)
    const list = (await call('GET', '/specialists', fresh.token)).json.data.specialists
    assert.ok(list.every((s) => s.rating === null || (s.rating >= 1 && s.rating <= 5)))
    assert.ok(list.every((s) => s.reviewsCount > 0 || s.rating === null), 'no reviews means no invented rating')
    ok('Reviews need a completed session and unreviewed specialists show no fake rating')

    // ── Onboarding saves ───────────────────────────────────────────────────
    console.log('--- Onboarding ---')
    const kid = (await call('POST', '/auth/register', null, { name: 'Onboard Test', email: `ob${Date.now()}@demo.com`, password: 'demo1234' })).json.data
    r = await call('POST', '/profile/complete', kid.token)
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'ONBOARDING_INCOMPLETE')
    r = await call('PUT', '/profile', kid.token, { goal: 'banana' })
    assert.strictEqual(r.status, 400)
    r = await call('PUT', '/profile', kid.token, { activityLevel: 'extreme' })
    assert.strictEqual(r.status, 400)
    r = await call('PUT', '/profile', kid.token, { goals: ['Build muscle', 'Lose fat', 'Stay healthy'], daysPerWeek: 3 })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.profile.goal, 'build_muscle')
    assert.deepStrictEqual(r.json.data.profile.secondaryGoals, ['lose_fat', 'stay_healthy'])
    r = await call('PUT', '/profile', kid.token, { age: 30, heightCm: 175, weightKg: 80, activityLevel: 'Lightly active' })
    assert.strictEqual(r.status, 200)
    // The exact payload the food step sends: a LIST of disliked foods
    r = await call('PUT', '/profile', kid.token, { dietStyle: 'vegetarian', allergies: ['Nuts'], mealsPerDay: 3, dislikedFoods: ['okra', 'liver'] })
    assert.strictEqual(r.status, 200)
    assert.deepStrictEqual(r.json.data.profile.dislikedFoods, ['okra', 'liver'])
    r = await call('PUT', '/profile', kid.token, {
      injuries: [
        { bodyArea: 'Lower back', painLevel: 3 },
        { bodyArea: 'lower_back', painLevel: 6 },
      ],
    })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.injuries.length, 1)
    assert.strictEqual(r.json.data.injuries[0].painLevel, 6)
    r = await call('POST', '/profile/complete', kid.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.planStartDate, null)
    ok('Onboarding saves every step (including the food list), rejects bad values, and only completes when answers exist')

    console.log('\nAll money-view checks passed.')
  } finally {
    server.close()
  }
}

run().catch((err) => {
  console.error('\nFAILED:', err)
  process.exitCode = 1
  server?.close()
})
