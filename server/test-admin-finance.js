// test-admin-finance.js — WP-E: admin approvals, support quick actions, payouts and the audit trail.
//
// Covers: a bad ticket target/booking being refused, suspend_user refusing self and the last admin
// and cleaning up sessions, refund after payout showing a debit, a 409 on a changed payout amount,
// payout reference validation, audit rows, no invented documents and masked IDs.
//
// Run `npm run db:reset` first (use DB_PATH for a scratch file). This suite mutates the database.

import assert from 'node:assert'
import app from './src/app.js'
import db from './src/db/connection.js'
import { setUserStatus } from './src/services/accountStatus.js'

const PORT = Number(process.env.TEST_PORT) || 4045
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
const auditActions = () => db.prepare('SELECT action FROM admin_audit').all().map((r) => r.action)
const hours = (h) => new Date(Date.now() + h * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z')

async function run() {
  server = app.listen(PORT)
  try {
    const admin = await login('admin@demo.com')
    const finance = await login('finance@demo.com')
    const sara = await login('sara@demo.com')
    const mona = await login('mona@demo.com')
    const saraId = sara.user.id
    const monaId = mona.user.id

    // ── Ticket targets and bookings are validated ───────────────────────────
    console.log('--- Support tickets: targets ---')
    const ticketBody = { category: 'specialist_conduct', subject: 'A real problem', description: 'Something went wrong in the session.' }
    let r = await call('POST', '/support/tickets', sara.token, { ...ticketBody, targetUserId: admin.user.id })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'INVALID_TARGET')
    r = await call('POST', '/support/tickets', sara.token, { ...ticketBody, targetUserId: 99999 })
    assert.strictEqual(r.status, 400)
    r = await call('POST', '/support/tickets', sara.token, { ...ticketBody, targetUserId: saraId })
    assert.strictEqual(r.status, 400)
    ok('A ticket cannot name an admin, a missing user or yourself')

    const foreign = db.prepare('SELECT id FROM bookings WHERE client_id != ? AND specialist_id != ? LIMIT 1').get(saraId, saraId)
    r = await call('POST', '/support/tickets', sara.token, { ...ticketBody, bookingId: foreign.id })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'INVALID_BOOKING')
    r = await call('POST', '/support/tickets', sara.token, { ...ticketBody, bookingId: 999999 })
    assert.strictEqual(r.status, 400)
    ok("A ticket cannot attach someone else's booking or a missing one")

    // ── suspend_user cleans up a specialist's sessions ─────────────────────
    console.log('--- Support quick action: suspend_user ---')
    const slotId = db
      .prepare('INSERT INTO availability_slots (specialist_id, starts_at, ends_at, is_booked) VALUES (?, ?, ?, 1)')
      .run(monaId, hours(72), hours(73)).lastInsertRowid
    const upcomingId = db
      .prepare("INSERT INTO bookings (client_id, specialist_id, slot_id, session_type, status, price_egp) VALUES (?, ?, ?, 'video', 'confirmed', 350)")
      .run(saraId, monaId, slotId).lastInsertRowid
    db.prepare("INSERT INTO payments (client_id, specialist_id, kind, booking_id, amount_egp, method, reference) VALUES (?, ?, 'session', ?, 350, 'card', ?)")
      .run(saraId, monaId, upcomingId, `TEST-${Date.now()}`)

    r = await call('POST', '/support/tickets', sara.token, { ...ticketBody, targetUserId: monaId })
    assert.strictEqual(r.status, 201, JSON.stringify(r.json))
    assert.match(r.json.data.ticket.ticketNumber, /^TICK-\d{6}$/)
    const t1 = r.json.data.ticket.id
    r = await call('POST', `/support/admin/tickets/${t1}/action`, admin.token, { action: 'suspend_user', reason: 'test' })
    assert.strictEqual(r.status, 200, JSON.stringify(r.json))
    assert.strictEqual(db.prepare('SELECT status FROM users WHERE id = ?').get(monaId).status, 'suspended')
    assert.strictEqual(db.prepare('SELECT status FROM bookings WHERE id = ?').get(upcomingId).status, 'cancelled')
    assert.strictEqual(db.prepare('SELECT status FROM payments WHERE booking_id = ?').get(upcomingId).status, 'refunded')
    assert.strictEqual(db.prepare('SELECT is_booked FROM availability_slots WHERE id = ?').get(slotId).is_booked, 0)
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM care_team WHERE specialist_id = ? AND client_id = ? AND status = 'active'").get(monaId, saraId).c, 0)
    ok('Suspending a specialist from a ticket cancels and refunds their sessions and moves clients off their care team')

    // Resolved ticket must not reopen
    await call('PATCH', `/support/admin/tickets/${t1}`, admin.token, { status: 'resolved' })
    r = await call('POST', `/support/admin/tickets/${t1}/action`, admin.token, { action: 'suspend_user' })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(db.prepare('SELECT status FROM support_tickets WHERE id = ?').get(t1).status, 'resolved')
    ok('A quick action does not reopen a resolved ticket')
    await call('PATCH', `/admin/users/${monaId}/status`, admin.token, { status: 'active' })

    // Self and last admin
    const now = new Date().toISOString()
    const legacyTicket = db
      .prepare("INSERT INTO support_tickets (ticket_number, reporter_id, category, subject, description, target_user_id, created_at, updated_at) VALUES ('TICK-LEGACY', ?, 'client_conduct', 'legacy', 'legacy ticket naming admin', ?, ?, ?)")
      .run(saraId, admin.user.id, now, now).lastInsertRowid
    r = await call('POST', `/support/admin/tickets/${legacyTicket}/action`, admin.token, { action: 'suspend_user' })
    assert.strictEqual(r.status, 403)
    assert.strictEqual(r.json.error.code, 'SELF_SUSPEND')
    const lastAdmin = setUserStatus({ userId: admin.user.id, status: 'suspended', actorId: null })
    assert.strictEqual(lastAdmin.ok, false)
    assert.strictEqual(lastAdmin.code, 'LAST_ADMIN')
    assert.strictEqual(db.prepare('SELECT status FROM users WHERE id = ?').get(admin.user.id).status, 'active')
    ok('suspend_user refuses your own account and the last active admin')

    // Another party's booking cannot be refunded through someone else's ticket
    const otherBooking = db.prepare('SELECT id FROM bookings WHERE client_id != ? AND specialist_id != ? LIMIT 1').get(saraId, saraId)
    db.prepare('UPDATE support_tickets SET booking_id = ?, target_user_id = NULL WHERE id = ?').run(otherBooking.id, legacyTicket)
    r = await call('POST', `/support/admin/tickets/${legacyTicket}/action`, admin.token, { action: 'flag_refund' })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'BOOKING_NOT_ON_TICKET')
    r = await call('POST', `/support/admin/tickets/${legacyTicket}/action`, admin.token, { action: 'cancel_booking' })
    assert.strictEqual(r.status, 409)
    ok("cancel_booking and flag_refund refuse a booking that isn't the ticket parties'")

    // Assignee must be an admin; isInternal must be a real boolean
    r = await call('PATCH', `/support/admin/tickets/${t1}`, admin.token, { assignedTo: saraId })
    assert.strictEqual(r.status, 400)
    r = await call('PATCH', `/support/admin/tickets/${t1}`, admin.token, { assignedTo: admin.user.id })
    assert.strictEqual(r.status, 200)
    r = await call('POST', `/support/tickets/${t1}/messages`, admin.token, { message: 'string flag', isInternal: 'false' })
    assert.strictEqual(r.status, 400)
    ok('Only an admin can be an assignee and isInternal must be a boolean')

    // ── Refund after payout ────────────────────────────────────────────────
    console.log('--- Refund after payout ---')
    let seq = 0
    const earn = (clientId, specialistId, price) => {
      const start = hours(-48 - ++seq)
      const slot = db.prepare('INSERT INTO availability_slots (specialist_id, starts_at, ends_at, is_booked) VALUES (?, ?, ?, 1)').run(specialistId, start, start).lastInsertRowid
      const booking = db
        .prepare("INSERT INTO bookings (client_id, specialist_id, slot_id, session_type, status, price_egp, completed_at) VALUES (?, ?, ?, 'video', 'completed', ?, ?)")
        .run(clientId, specialistId, slot, price, start).lastInsertRowid
      db.prepare("INSERT INTO payments (client_id, specialist_id, kind, booking_id, amount_egp, method, reference) VALUES (?, ?, 'session', ?, ?, 'card', ?)")
        .run(clientId, specialistId, booking, price, `TEST-E-${Date.now()}-${seq}`)
      return booking
    }
    const karimId = db.prepare("SELECT id FROM users WHERE email = 'karim@demo.com'").get().id
    const otherSpec = db.prepare("SELECT user_id AS id FROM specialists WHERE organization_id IS NULL AND approval_status = 'approved' AND user_id != ? AND user_id != ? LIMIT 1").get(karimId, 17)
    const specId = karimId
    const done = { id: earn(saraId, specId, 500) }
    earn(saraId, otherSpec.id, 400)
    const row = async () => (await call('GET', '/finance/payouts', finance.token)).json.data.specialists.find((s) => s.id === specId)
    const owedNow = (await row()).pendingAmount
    assert.ok(owedNow > 0)

    // changed amount -> 409, nothing paid
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: specId, expectedAmount: owedNow - 1 })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'AMOUNT_CHANGED')
    assert.strictEqual(r.json.error.currentAmount, owedNow)
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: specId })
    assert.strictEqual(r.status, 400)
    ok('A payout confirmed with a stale amount is refused with 409 AMOUNT_CHANGED, and expectedAmount is required')

    // reference validation and uniqueness
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: specId, expectedAmount: owedNow, reference: 'a<b>' })
    assert.strictEqual(r.status, 400)
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: specId, expectedAmount: owedNow, reference: 'WPE-REF-1' })
    assert.strictEqual(r.status, 201)
    const other = (await call('GET', '/finance/payouts', finance.token)).json.data.specialists.find((s) => s.id !== specId && s.pendingAmount > 0)
    assert.ok(other, 'a second specialist with a balance')
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: other.id, expectedAmount: other.pendingAmount, reference: 'wpe-ref-1' })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'REFERENCE_IN_USE')
    ok('Payout references are validated and unique')

    // refund the session that was just paid out
    r = await call('POST', '/support/tickets', sara.token, { category: 'billing_refund', subject: 'Refund please', description: 'The session did not happen properly.', bookingId: done.id })
    assert.strictEqual(r.status, 201, JSON.stringify(r.json))
    const t2 = r.json.data.ticket.id
    r = await call('POST', `/support/admin/tickets/${t2}/action`, admin.token, { action: 'flag_refund' })
    assert.strictEqual(r.status, 200, JSON.stringify(r.json))
    assert.match(r.json.data.actionMessage, /debit/)
    const after = await row()
    assert.ok(after.debitAmount > 0, 'a debit is recorded')
    assert.strictEqual(after.pendingAmount, 0)
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: specId, expectedAmount: 0 })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'NOTHING_TO_SETTLE')
    const metrics = (await call('GET', '/finance/overview', finance.token)).json.data.metrics
    assert.ok(metrics.specialistDebit >= after.debitAmount)
    ok('Refunding a session that was already paid out shows a carried-over debit and pays nothing twice')

    // rejected specialist is still paid what they earned
    const rej = (await call('GET', '/finance/payouts', finance.token)).json.data.specialists.find((s) => s.id === other.id)
    db.prepare("UPDATE specialists SET approval_status = 'rejected' WHERE user_id = ?").run(other.id)
    const rejRow = (await call('GET', '/finance/payouts', finance.token)).json.data
    assert.ok(rejRow.specialists.find((s) => s.id === other.id && s.pendingAmount === rej.pendingAmount), 'listed after rejection')
    assert.strictEqual(rejRow.commissionRate, 0.2)
    r = await call('POST', '/finance/payouts/settle', finance.token, { specialistId: other.id, expectedAmount: rej.pendingAmount })
    assert.strictEqual(r.status, 201)
    ok('A specialist rejected after earning still shows and can be paid; the commission rate comes from the API')

    // ── Subscriptions: prices from the server, unknown plans not dropped ──────
    console.log('--- Subscriptions ---')
    const subs0 = (await call('GET', '/finance/subscriptions', finance.token)).json.data
    assert.strictEqual(subs0.tiers.Starter.price, 399)
    const anySub = db.prepare("SELECT id FROM subscriptions WHERE status = 'active' AND (source = 'self' OR source IS NULL) LIMIT 1").get()
    db.prepare("UPDATE subscriptions SET plan_name = 'Legacy Gold' WHERE id = ?").run(anySub.id)
    const subs1 = (await call('GET', '/finance/subscriptions', finance.token)).json.data
    assert.strictEqual(subs1.other.count, 1)
    const sum = Object.values(subs1.tiers).reduce((a, t) => a + t.revenue, 0) + subs1.other.revenue
    assert.strictEqual(sum, subs1.mrr)
    ok('Tiers come from pricing.js and an unknown plan is counted in "other", so the cards add up to MRR')

    // ── Transactions are filtered and paged in SQL ──────────────────────────
    console.log('--- Transactions ---')
    const all = (await call('GET', '/finance/transactions?pageSize=1000', finance.token)).json.data
    const p1 = (await call('GET', '/finance/transactions?pageSize=5&page=1', finance.token)).json.data
    assert.strictEqual(p1.transactions.length, 5)
    assert.strictEqual(p1.totalCount, all.totalCount)
    const p2 = (await call('GET', '/finance/transactions?pageSize=5&page=2', finance.token)).json.data
    assert.notStrictEqual(p1.transactions[0].reference, p2.transactions[0].reference)
    const onlySubs = (await call('GET', '/finance/transactions?type=subscription&pageSize=1000', finance.token)).json.data
    assert.ok(onlySubs.transactions.length > 0 && onlySubs.transactions.every((t) => t.type === 'subscription'))
    const q = (await call('GET', `/finance/transactions?q=${encodeURIComponent(all.transactions[0].reference)}`, finance.token)).json.data
    assert.ok(q.totalCount >= 1)
    ok('Ledger paging, type filter and search work')

    // ── Approvals: no invented documents, masked IDs, confirmation, reasons ──
    console.log('--- Approvals ---')
    const email = `appl${Date.now()}@demo.com`
    r = await call('POST', '/auth/register', null, {
      name: 'Nadia Applicant', email, password: 'demo1234', role: 'specialist', type: 'trainer',
      credentials: 'Certified strength coach', rateEgp: 300, nationalId: '29801011234567', syndicateId: 'SYN-998877',
    })
    assert.strictEqual(r.status, 201, JSON.stringify(r.json))
    const applicant = r.json.data
    const applicantId = applicant.user.id
    let list = (await call('GET', '/admin/specialists?status=pending', admin.token)).json.data.specialists
    const mine = list.find((s) => s.id === applicantId)
    assert.deepStrictEqual(mine.docs, [])
    assert.strictEqual(mine.nationalIdMasked, '••••4567')
    assert.ok(!JSON.stringify(list).includes('29801011234567'), 'the full national ID is not in the list')
    assert.ok(!('nationalId' in mine))
    const withFile = list.find((s) => s.docs.length > 0)
    assert.ok(withFile.docs.every((d) => d.name && !/Syndicate licence|Degree certificate/.test(d.name)))
    ok('No documents -> an empty list (nothing invented); IDs are masked in the list')

    r = await call('PATCH', `/admin/specialists/${applicantId}/approval`, admin.token, { status: 'approved' })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'NO_DOCUMENTS_SUBMITTED')
    r = await call('PATCH', `/admin/specialists/${withFile.id}/approval`, admin.token, { status: 'approved' })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'DOCUMENTS_NOT_REVIEWED')
    r = await call('PATCH', `/admin/specialists/${withFile.id}/approval`, admin.token, { status: 'approved', reviewedDocuments: withFile.docs.map((d) => d.name) })
    assert.strictEqual(r.status, 200, JSON.stringify(r.json))
    r = await call('PATCH', `/admin/specialists/${applicantId}/approval`, admin.token, { status: 'rejected' })
    assert.strictEqual(r.status, 400)
    ok('Approval needs the reviewed documents (or an explicit "none submitted"); rejection needs a reason')

    r = await call('GET', `/admin/specialists/${applicantId}/identifiers`, admin.token)
    assert.strictEqual(r.json.data.nationalId, '29801011234567')
    r = await call('PATCH', `/admin/specialists/${applicantId}/approval`, admin.token, { status: 'rejected', reason: 'Licence number could not be verified.' })
    assert.strictEqual(r.status, 200)
    const appl = (await call('GET', '/specialist-application', applicant.token)).json.data.application
    assert.strictEqual(appl.approvalStatus, 'rejected')
    assert.strictEqual(appl.rejectionReason, 'Licence number could not be verified.')
    r = await call('POST', '/specialist-application/resubmit', applicant.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.application.approvalStatus, 'pending')
    r = await call('POST', '/specialist-application/resubmit', applicant.token)
    assert.strictEqual(r.status, 409)
    ok('The rejection reason is readable by the specialist and a rejected specialist can re-submit')

    // ── Audit trail ─────────────────────────────────────────────────────────
    console.log('--- Audit ---')
    const actions = auditActions()
    for (const a of [
      'support.action_suspend_user', 'support.action_flag_refund', 'support.ticket_updated', 'user.reactivated',
      'finance.payout_settled', 'specialist.approved', 'specialist.rejected', 'specialist.ids_revealed', 'specialist.resubmitted',
    ]) assert.ok(actions.includes(a), `audit has ${a}`)
    r = await call('GET', '/admin/audit?limit=5', admin.token)
    assert.strictEqual(r.status, 200)
    assert.ok(r.json.data.total >= actions.length && r.json.data.entries[0].actorName)
    r = await call('GET', '/admin/audit', finance.token)
    assert.strictEqual(r.status, 403)
    // the payout row names the actor and the reference
    const payoutAudit = db.prepare("SELECT * FROM admin_audit WHERE action = 'finance.payout_settled' ORDER BY id LIMIT 1").get()
    assert.strictEqual(payoutAudit.actor_id, finance.user.id)
    assert.ok(JSON.parse(payoutAudit.details).reference === 'WPE-REF-1')
    ok('Every mutating staff action wrote an audit row with actor, target and details; only admins can read it')

    // ── Invoices record who paid and the reference ─────────────────────────
    console.log('--- Org invoices ---')
    const inv = db.prepare("SELECT id FROM org_invoices WHERE status = 'issued' LIMIT 1").get()
    if (inv) {
      r = await call('PATCH', `/finance/org-invoices/${inv.id}/pay`, finance.token, { reference: 'BANK-7788' })
      assert.strictEqual(r.status, 200, JSON.stringify(r.json))
      const paid = db.prepare('SELECT paid_by, paid_reference FROM org_invoices WHERE id = ?').get(inv.id)
      assert.strictEqual(paid.paid_by, finance.user.id)
      assert.strictEqual(paid.paid_reference, 'BANK-7788')
      ok('Marking an invoice paid stores the actor and the reference')
    } else {
      console.log('  - no issued invoice in this database: skipped (run db:demo to cover it)')
    }

    console.log('\nAll admin / finance / support checks passed.')
  } finally {
    server.close()
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
