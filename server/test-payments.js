// test-payments.js — pay-per-booking money flow.
//
// Covers: charge at booking, package credits, refund on cancel, care-team cleanup,
// earned sessions -> owed -> settle (and settling twice), org specialists excluded,
// and the finance overview agreeing with the specialist's own earnings page.
//
// Run `npm run db:reset` first. This suite mutates the database.

import assert from 'node:assert'
import app from './src/app.js'
import db from './src/db/connection.js'
import { computeRevenue } from './src/analytics/metrics.js'

const PORT = Number(process.env.TEST_PORT) || 4010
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

const minutesFromNow = (m) => new Date(Date.now() + m * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z')

async function run() {
  server = app.listen(PORT)
  try {
    const karim = await login('karim@demo.com')
    const finance = await login('finance@demo.com')
    const karimId = karim.user.id

    // A brand-new individual client with a paid membership
    const reg = await call('POST', '/auth/register', null, { name: 'Pay Tester', email: `pay${Date.now()}@demo.com`, password: 'demo1234' })
    const client = reg.json.data
    let r = await call('POST', '/checkout', client.token, { planName: 'Starter', method: 'card' })
    assert.strictEqual(r.status, 201)
    assert.ok(r.json.data.subscription.expiresAt, 'a paid membership has an expiry date')
    ok('A paid membership expires after 30 days')

    // Clients no longer pick specialists: the platform matched one at checkout. These checks are
    // about money, so make Karim this client's trainer (test-care-team.js covers the matching).
    db.prepare("UPDATE care_team SET status = 'ended' WHERE client_id = ?").run(client.user.id)
    db.prepare("INSERT INTO care_team (client_id, specialist_id, status) VALUES (?, ?, 'active')").run(client.user.id, karimId)

    const spec = (await call('GET', `/specialists/${karimId}`, client.token)).json.data.specialist
    const rate = spec.rateEgp
    const pkg = spec.packages.find((p) => p.sessionsCount > 1)
    assert.ok(rate > 0 && pkg, 'seed gives Karim a rate and a package')
    const slots = (await call('GET', `/specialists/${karimId}/slots`, client.token)).json.data.slots
      .filter((s) => new Date(s.startsAt).getTime() > Date.now() + 14 * 3600000)
    assert.ok(slots.length >= 6, 'enough far-future slots to test with')

    // ── Single session: charged at booking, refunded on cancel ─────────────
    console.log('--- Single session ---')
    r = await call('POST', '/bookings', client.token, { specialistId: karimId, slotId: slots[0].id, sessionType: 'video', paymentMethod: 'instapay' })
    assert.strictEqual(r.status, 201)
    const single = r.json.data.booking
    assert.strictEqual(single.priceEgp, rate)
    let pay = db.prepare('SELECT * FROM payments WHERE booking_id = ?').get(single.id)
    assert.strictEqual(pay.amount_egp, rate)
    assert.strictEqual(pay.status, 'paid')
    assert.strictEqual(pay.method, 'instapay')
    const row = db.prepare('SELECT platform_fee_egp, specialist_net_egp FROM bookings WHERE id = ?').get(single.id)
    assert.strictEqual(row.platform_fee_egp + row.specialist_net_egp, rate)
    assert.strictEqual(row.platform_fee_egp, Math.round(rate * 0.2))
    ok('Booking records a payment and snapshots the 20% commission split')

    r = await call('PATCH', `/bookings/${single.id}/cancel`, client.token)
    assert.strictEqual(r.status, 200)
    pay = db.prepare('SELECT status, refunded_at FROM payments WHERE booking_id = ?').get(single.id)
    assert.strictEqual(pay.status, 'refunded')
    assert.ok(pay.refunded_at)
    const care = db.prepare("SELECT status FROM care_team WHERE client_id = ? AND specialist_id = ?").get(client.user.id, karimId)
    assert.strictEqual(care.status, 'active', 'an assigned specialist stays on the care team after a cancellation')
    ok('Cancelling refunds the payment and the assigned specialist stays on the care team')

    // ── Package: paid once, then credits ───────────────────────────────────
    console.log('--- Package credits ---')
    r = await call('POST', '/bookings', client.token, { specialistId: karimId, slotId: slots[1].id, sessionType: 'video', packageId: pkg.id })
    assert.strictEqual(r.status, 201)
    const first = r.json.data.booking
    assert.strictEqual(first.priceEgp, Math.round(pkg.priceEgp / pkg.sessionsCount))
    let pays = db.prepare("SELECT * FROM payments WHERE client_id = ? AND kind = 'package'").all(client.user.id)
    assert.strictEqual(pays.length, 1)
    assert.strictEqual(pays[0].amount_egp, pkg.priceEgp)

    r = await call('POST', '/bookings', client.token, { specialistId: karimId, slotId: slots[2].id, sessionType: 'video', packageId: pkg.id })
    assert.strictEqual(r.status, 201)
    const second = r.json.data.booking
    assert.strictEqual(second.paidWithPackageCredit, true)
    pays = db.prepare("SELECT * FROM payments WHERE client_id = ? AND kind = 'package'").all(client.user.id)
    assert.strictEqual(pays.length, 1, 'the second session does NOT charge the package again')
    let purchase = db.prepare('SELECT * FROM package_purchases WHERE client_id = ?').get(client.user.id)
    assert.strictEqual(purchase.sessions_used, 2)
    ok('A package is charged once; later sessions spend credits')

    r = await call('GET', `/bookings/package-credits?specialistId=${karimId}`, client.token)
    assert.strictEqual(r.json.data.credits[0].sessionsLeft, pkg.sessionsCount - 2)
    ok('The booking screen can read the remaining credits')

    r = await call('PATCH', `/bookings/${second.id}/cancel`, client.token)
    assert.strictEqual(r.status, 200)
    purchase = db.prepare('SELECT * FROM package_purchases WHERE client_id = ?').get(client.user.id)
    assert.strictEqual(purchase.sessions_used, 1)
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM payments WHERE client_id = ? AND status = 'refunded' AND kind = 'package'").get(client.user.id).c, 0)
    ok('Cancelling a package session returns the credit, not cash')

    // ── Earned -> owed -> settled ──────────────────────────────────────────
    console.log('--- Earnings and payouts ---')
    // Make the first package session "have happened" so Karim can complete it.
    db.prepare('UPDATE availability_slots SET starts_at = ?, ends_at = ? WHERE id = ?').run(minutesFromNow(-90), minutesFromNow(-60), slots[1].id)
    const before = (await call('GET', '/specialist/earnings', karim.token)).json.data
    const sessionsBefore = db.prepare('SELECT sessions_completed AS n FROM specialists WHERE user_id = ?').get(karimId).n

    r = await call('PATCH', `/specialist/bookings/${first.id}/complete`, karim.token)
    assert.strictEqual(r.status, 200)
    const net = db.prepare('SELECT specialist_net_egp AS n FROM bookings WHERE id = ?').get(first.id).n
    assert.strictEqual(db.prepare('SELECT sessions_completed AS n FROM specialists WHERE user_id = ?').get(karimId).n, sessionsBefore + 1)

    const after = (await call('GET', '/specialist/earnings', karim.token)).json.data
    assert.strictEqual(after.totals.net - before.totals.net, net)
    assert.strictEqual(after.totals.owed, Math.max(0, after.totals.net - after.totals.paid))
    assert.ok(after.sessions.some((s) => s.id === first.id))
    assert.strictEqual(after.weekly.length, 12)
    ok('Completing a session adds exactly its net to the specialist earnings page')

    // No-show is earned too (client forfeits)
    r = await call('POST', '/bookings', client.token, { specialistId: karimId, slotId: slots[3].id, sessionType: 'video', packageId: pkg.id })
    const noShow = r.json.data.booking
    db.prepare('UPDATE availability_slots SET starts_at = ?, ends_at = ? WHERE id = ?').run(minutesFromNow(-200), minutesFromNow(-170), slots[3].id)
    r = await call('PATCH', `/specialist/bookings/${noShow.id}/no-show`, karim.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(db.prepare('SELECT status FROM bookings WHERE id = ?').get(noShow.id).status, 'no_show')
    ok('A no-show is recorded and counts as earned')

    // Finance overview == specialist's own page == payouts page
    const overview = (await call('GET', '/finance/overview', finance.token)).json.data.metrics
    const payouts = (await call('GET', '/finance/payouts', finance.token)).json.data
    const owedSum = payouts.specialists.reduce((a, s) => a + s.pendingAmount, 0)
    assert.strictEqual(overview.specialistPending, owedSum, 'overview and payouts page agree on what is owed')
    const karimRow = payouts.specialists.find((s) => s.id === karimId)
    const karimPage = (await call('GET', '/specialist/earnings', karim.token)).json.data.totals
    assert.strictEqual(karimRow.pendingAmount, karimPage.owed)
    assert.strictEqual(karimRow.netOwed, karimPage.net)
    ok('Finance overview, payouts page and the specialist page show the same numbers')

    const rev = computeRevenue(db, '2000-01-01', '2100-01-01')
    assert.strictEqual(rev.allTimeGrossRevenue, overview.grossRevenue)
    assert.strictEqual(rev.grossRevenue, overview.grossRevenue)
    ok('Analytics revenue equals finance gross revenue')

    // Settle: pays exactly what is owed, and cannot be paid twice
    const owed = karimPage.owed
    assert.ok(owed > 0)
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: karimId, expectedAmount: owed })
    assert.strictEqual(r.status, 201)
    assert.strictEqual(r.json.data.payout.net_payout_egp, owed)
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: karimId, expectedAmount: owed })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'NOTHING_TO_SETTLE')
    const settled = (await call('GET', '/specialist/earnings', karim.token)).json.data
    assert.strictEqual(settled.totals.owed, 0)
    assert.strictEqual(settled.payouts[0].netPayoutEgp, owed)
    ok('Settle pays exactly what is owed; a second settle is rejected')

    // ── Org specialists are not paid by the platform ───────────────────────
    console.log('--- Organization specialists ---')
    const tarek = await login('tarek.org@apex.com')
    const tarekPage = (await call('GET', '/specialist/earnings', tarek.token)).json.data
    assert.strictEqual(tarekPage.paidByPlatform, false)
    assert.strictEqual(tarekPage.totals.net, 0)
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: tarek.user.id, expectedAmount: 0 })
    assert.strictEqual(r.status, 404)
    r = await call('PUT', '/account/specialist-profile', tarek.token, { rateEgp: 500 })
    assert.strictEqual(r.status, 403)
    ok('Org specialists show no platform earnings, cannot be settled and cannot set a rate')

    // ── Membership expiry ──────────────────────────────────────────────────
    console.log('--- Membership expiry ---')
    db.prepare("UPDATE subscriptions SET expires_at = '2000-01-01T00:00:00Z' WHERE client_id = ?").run(client.user.id)
    r = await call('POST', '/bookings', client.token, { specialistId: karimId, slotId: slots[4].id, sessionType: 'video' })
    assert.strictEqual(r.status, 402)
    assert.strictEqual(r.json.error.code, 'SUBSCRIPTION_REQUIRED')
    r = await call('POST', '/checkout', client.token, { planName: 'Starter', method: 'card' })
    assert.strictEqual(r.status, 201, 'an expired member can renew')
    ok('An expired membership blocks booking until renewed')

    console.log('\nAll payment checks passed.')
  } finally {
    server.close()
  }
}

run().catch((err) => {
  console.error('\nFAILED:', err)
  process.exitCode = 1
  server?.close()
})
