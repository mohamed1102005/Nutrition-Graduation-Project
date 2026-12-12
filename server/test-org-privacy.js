// test-org-privacy.js — WP-B: what an organization admin can and cannot see or do.
//
//  1. Cohort funnel and /org/stats are suppressed below MIN_COHORT (= 5).
//  2. /org/members does not say which care field a named member uses.
//  3. A self-registered organization is 'pending': it cannot take members or change anything
//     until a platform admin approves it (reject works too). Seeded orgs stay approved.
//  4. An org admin cannot undo a platform suspension by re-activating a specialist.
//  5. Seat billing is per seat-day from the join / leave history.
//  6. An org specialist is created with a server-made temporary password and
//     must_change_password = 1; the admin's own mailbox (and look-alikes) are refused.
//  7. The startup guard is idempotent (safe on a database that already has everything).
//
// Run `npm run db:demo` first (DB_PATH=<abs path> to use a scratch database, TEST_PORT for
// the port). Mutates the database.

import assert from 'node:assert'
import app from './src/app.js'
import db from './src/db/connection.js'
import { suppressFunnel } from './src/analytics/metrics.js'
import { MIN_COHORT } from './src/analytics/privacy.js'
import { ensureOrgBillingSchema } from './src/services/orgBilling.js'

const PORT = Number(process.env.TEST_PORT) || 4043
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
const login = async (email, password = 'demo1234') => {
  const r = await call('POST', '/auth/login', null, { email, password })
  assert.strictEqual(r.status, 200, `login ${email}`)
  return r.json.data
}
const ts = Date.now()

async function run() {
  server = app.listen(PORT)
  console.log(`org privacy suite on ${base}\n`)

  const admin = await login('admin@demo.com')
  const finance = await login('finance@demo.com')
  const apex = await login('admin@apex.com')
  const giza = await login('admin@giza.com') // 4 members: under MIN_COHORT

  // ── 1. Suppression ────────────────────────────────────────────────────────
  console.log('--- Suppression (MIN_COHORT = 5) ---')
  {
    const small = suppressFunnel({ joined: 4, onboarded: 4, assigned: 2, active: 1 })
    assert.deepStrictEqual(small, { joined: null, onboarded: null, assigned: null, active: null, suppressed: true })
    const mixed = suppressFunnel({ joined: 12, onboarded: 9, assigned: 3, active: 0 })
    assert.strictEqual(mixed.joined, 12)
    assert.strictEqual(mixed.assigned, null, 'a stage of 1..4 people is hidden')
    assert.strictEqual(mixed.active, 0, 'a true zero is kept')
    assert.strictEqual(mixed.suppressed, true)
    const big = suppressFunnel({ joined: 12, onboarded: 9, assigned: 7, active: 5 })
    assert.strictEqual(big.suppressed, false)
    ok('suppressFunnel hides small cohorts and small stages, keeps zeros and large counts')

    let r = await call('GET', '/analytics?range=90d', giza.token)
    assert.strictEqual(r.status, 200)
    const f = r.json.data.breakdowns.funnel
    assert.strictEqual(f.suppressed, true)
    assert.ok(f.joined === null && f.onboarded === null && f.assigned === null && f.active === null)
    ok('Giza (4 members): the analytics funnel is fully suppressed')

    r = await call('GET', '/analytics?range=90d', apex.token)
    const fa = r.json.data.breakdowns.funnel
    for (const k of ['joined', 'onboarded', 'assigned', 'active']) {
      assert.ok(fa[k] === null || fa[k] === 0 || fa[k] >= MIN_COHORT, `funnel.${k} = ${fa[k]} must be null, 0 or >= ${MIN_COHORT}`)
    }
    ok('Apex funnel never exposes a stage of 1 to 4 people')

    r = await call('GET', '/org/stats', giza.token)
    assert.strictEqual(r.status, 200)
    const s = r.json.data
    assert.strictEqual(s.totalMembers, 4, 'seat counts stay')
    assert.strictEqual(s.suppressed, true)
    for (const v of [s.membersWithAssignment, s.membersWithoutAssignment, s.activeMembersLast7Days, s.plansUpdatedLast7Days, s.assignmentsByField.move, s.assignmentsByField.eat, s.assignmentsByField.recover]) {
      assert.strictEqual(v, null)
    }
    ok('Giza /org/stats: behaviour and per-field counts are null')

    r = await call('GET', '/org/stats', apex.token)
    const a = r.json.data
    const all = [a.membersWithAssignment, a.membersWithoutAssignment, a.activeMembersLast7Days, a.plansUpdatedLast7Days, a.assignmentsByField.move, a.assignmentsByField.eat, a.assignmentsByField.recover]
    for (const v of all) assert.ok(v === null || v === 0 || v >= MIN_COHORT, `stat ${v} is a small non-zero count`)
    ok('Apex /org/stats: no count between 1 and 4')

    r = await call('GET', '/org/members', apex.token)
    for (const m of r.json.data.members) {
      for (const sp of m.assignedSpecialists) {
        assert.deepStrictEqual(Object.keys(sp).sort(), ['name', 'specialistId'])
      }
    }
    ok('/org/members lists specialist names only (no field, no type)')

    r = await call('GET', `/admin/orgs/${db.prepare("SELECT id FROM organizations WHERE name LIKE 'Giza%'").get().id}`, admin.token)
    assert.strictEqual(r.json.data.organization.activeMembersLast7Days, null, 'admin org detail is suppressed too')
    ok('Admin org detail applies the same suppression')
  }

  // ── 2. Pending organizations ──────────────────────────────────────────────
  console.log('\n--- Pending organizations ---')
  let newOrg
  {
    const seeded = db.prepare("SELECT COUNT(*) AS c FROM organizations WHERE approval_status != 'approved'").get().c
    assert.strictEqual(seeded, 0, 'seeded orgs stay approved')

    let r = await call('POST', '/auth/register-org', null, {
      organizationName: `Pending Co ${ts}`, type: 'company', seatLimit: 10,
      adminName: 'Pat Pending', email: `pat.${ts}@pending.test`, password: 'Password123!',
    })
    assert.strictEqual(r.status, 201)
    newOrg = { id: r.json.data.organization.id, token: r.json.data.token, code: r.json.data.organization.inviteCode, email: `pat.${ts}@pending.test` }
    assert.strictEqual(db.prepare('SELECT approval_status FROM organizations WHERE id = ?').get(newOrg.id).approval_status, 'pending')

    r = await call('GET', '/org/info', newOrg.token)
    assert.strictEqual(r.json.data.approvalStatus, 'pending')
    assert.strictEqual(r.json.data.inviteCode, null, 'a code that cannot be used is not shown')

    r = await call('POST', '/auth/join', null, { inviteCode: newOrg.code, name: 'Early', email: `early.${ts}@pending.test`, password: 'Password123!' })
    assert.strictEqual(r.status, 403)
    assert.strictEqual(r.json.error.code, 'ORGANIZATION_NOT_APPROVED')
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM users WHERE organization_id = ?').get(newOrg.id).c, 1, 'only the org admin exists')
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM subscriptions WHERE source = 'organization' AND client_id IN (SELECT id FROM users WHERE organization_id = ?)").get(newOrg.id).c, 0, 'nothing sponsored')

    r = await call('POST', '/org/specialists', newOrg.token, { name: 'X', email: `x.${ts}@pending.test`, type: 'trainer' })
    assert.strictEqual(r.status, 403)
    assert.strictEqual(r.json.error.code, 'ORGANIZATION_PENDING')
    r = await call('POST', '/org/invite-code/rotate', newOrg.token)
    assert.strictEqual(r.status, 403)
    ok('Pending org: no join, no sponsored seats, no specialists, no code rotation')

    r = await call('GET', '/admin/orgs?approval=pending', admin.token)
    assert.ok(r.json.data.organizations.some((o) => o.id === newOrg.id && o.approvalStatus === 'pending'))
    r = await call('POST', `/admin/orgs/${newOrg.id}/approve`, apex.token)
    assert.strictEqual(r.status, 403, 'an org admin cannot approve')
    r = await call('POST', `/admin/orgs/${newOrg.id}/approve`, admin.token, {})
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.organization.approvalStatus, 'approved')
    assert.ok(db.prepare("SELECT 1 FROM notifications WHERE user_id = (SELECT id FROM users WHERE email = ?) AND type = 'org_approved'").get(newOrg.email), 'org admin is told')

    r = await call('POST', '/auth/join', null, { inviteCode: newOrg.code, name: 'Member One', email: `m1.${ts}@pending.test`, password: 'Password123!' })
    assert.strictEqual(r.status, 201, 'after approval members can join')
    newOrg.member1 = r.json.data.user.id
    r = await call('POST', `/admin/orgs/${newOrg.id}/approve`, admin.token, {})
    assert.strictEqual(r.status, 409)
    r = await call('POST', `/admin/orgs/${newOrg.id}/reject`, admin.token, {})
    assert.strictEqual(r.status, 409, 'a live org cannot be rejected')
    ok('Approval opens the org; approved orgs cannot be re-approved or rejected')

    r = await call('POST', '/auth/register-org', null, {
      organizationName: `Rejected Co ${ts}`, type: 'gym', seatLimit: 5,
      adminName: 'Rey Ject', email: `rey.${ts}@pending.test`, password: 'Password123!',
    })
    const rej = { id: r.json.data.organization.id, token: r.json.data.token, code: r.json.data.organization.inviteCode }
    r = await call('POST', `/admin/orgs/${rej.id}/reject`, admin.token, { note: 'Could not verify the business.' })
    assert.strictEqual(r.json.data.organization.approvalStatus, 'rejected')
    r = await call('GET', '/org/info', rej.token)
    assert.strictEqual(r.json.data.approvalStatus, 'rejected')
    assert.strictEqual(r.json.data.reviewNote, 'Could not verify the business.')
    r = await call('POST', '/auth/join', null, { inviteCode: rej.code, name: 'No', email: `no.${ts}@pending.test`, password: 'Password123!' })
    assert.strictEqual(r.status, 403)
    r = await call('POST', '/org/specialists', rej.token, { name: 'X', email: `y.${ts}@pending.test`, type: 'trainer' })
    assert.strictEqual(r.json.error.code, 'ORGANIZATION_REJECTED')
    ok('Rejected org stays closed and sees the reason')
  }

  // ── 3. Specialist creation, temporary password ────────────────────────────
  console.log('\n--- Org specialist accounts ---')
  let sp
  {
    let r = await call('POST', '/org/specialists', apex.token, { name: 'Dr Self', email: 'ADMIN@apex.com', type: 'physical_therapist' })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'SPECIALIST_EMAIL_IS_ADMIN')
    r = await call('POST', '/org/specialists', apex.token, { name: 'Dr Self', email: 'admin+pt@apex.com', type: 'physical_therapist' })
    assert.strictEqual(r.json.error.code, 'SPECIALIST_EMAIL_IS_ADMIN', 'plus-addressing is the same mailbox')
    ok('The org admin cannot register their own mailbox (case or +tag) as a specialist')

    const email = `pt.${ts}@apex.com`
    r = await call('POST', '/org/specialists', apex.token, { name: 'Dr New PT', email, type: 'physical_therapist', password: 'AdminChose123' })
    assert.strictEqual(r.status, 201)
    sp = { id: r.json.data.specialist.specialistId, email, temp: r.json.data.temporaryPassword }
    assert.ok(sp.temp && sp.temp.length >= 12 && sp.temp !== 'AdminChose123', 'server makes the password; the admin cannot choose it')
    assert.strictEqual(r.json.data.mustChangePassword, true)
    assert.strictEqual(db.prepare('SELECT must_change_password AS m FROM users WHERE id = ?').get(sp.id).m, 1)
    assert.strictEqual((await call('POST', '/auth/login', null, { email, password: 'AdminChose123' })).status, 401)
    assert.strictEqual((await call('POST', '/auth/login', null, { email, password: sp.temp })).status, 200)

    r = await call('GET', '/org/specialists', apex.token)
    assert.strictEqual(r.json.data.specialists.find((s) => s.specialistId === sp.id).pendingFirstLogin, true)
    assert.ok(!JSON.stringify(r.json).includes(sp.temp), 'the temporary password is never listed again')
    ok('New org specialist: server-made temporary password, must_change_password = 1, chosen password ignored')

    const member = db.prepare("SELECT id FROM users WHERE organization_id = 1 AND role = 'client' ORDER BY id LIMIT 1 OFFSET 19").get().id
    r = await call('POST', '/org/assignments', apex.token, { memberId: member, specialistId: sp.id })
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'SPECIALIST_NOT_ACTIVATED')
    ok('No member can be assigned before the specialist has replaced the temporary password')

    // The specialist signs in and sets their own password (WP-A's flow clears the flag).
    db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(sp.id)
    r = await call('POST', '/org/assignments', apex.token, { memberId: member, specialistId: sp.id })
    assert.ok(r.status === 201 || r.status === 409 /* FIELD_ALREADY_ASSIGNED: member has a PT already */, `assign ${r.status}`)
    // Make sure there is an active client so the reset guard is exercised.
    db.prepare("INSERT OR REPLACE INTO care_team (client_id, specialist_id, status) VALUES (?, ?, 'active')").run(member, sp.id)
    r = await call('POST', `/org/specialists/${sp.id}/reset-password`, apex.token)
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'SPECIALIST_HAS_CLIENTS')
    db.prepare("DELETE FROM care_team WHERE specialist_id = ?").run(sp.id)
    r = await call('POST', `/org/specialists/${sp.id}/reset-password`, apex.token)
    assert.strictEqual(r.status, 200)
    assert.ok(r.json.data.temporaryPassword && r.json.data.temporaryPassword !== sp.temp)
    assert.strictEqual(db.prepare('SELECT must_change_password AS m FROM users WHERE id = ?').get(sp.id).m, 1)
    assert.ok(db.prepare("SELECT 1 FROM notifications WHERE type = 'org_specialist_password_reset' AND user_id = (SELECT id FROM users WHERE email = 'admin@demo.com')").get())
    ok('Reset: refused while members are assigned; otherwise a new temporary password, flag set, platform notified')
  }

  // ── 4. Platform suspension survives an org re-activate ────────────────────
  console.log('\n--- Suspension ---')
  {
    const spId = db.prepare("SELECT s.user_id AS id FROM specialists s WHERE s.organization_id = 1 AND s.user_id != ? ORDER BY s.user_id LIMIT 1").get(sp.id).id
    const status = () => db.prepare('SELECT status FROM users WHERE id = ?').get(spId).status

    let r = await call('PATCH', `/admin/users/${spId}/status`, admin.token, { status: 'suspended' })
    assert.strictEqual(r.status, 200)
    r = await call('POST', `/org/specialists/${spId}/activate`, apex.token)
    assert.strictEqual(r.status, 409)
    assert.strictEqual(r.json.error.code, 'SUSPENDED_BY_PLATFORM')
    assert.strictEqual(status(), 'suspended', 'the platform suspension is still in force')
    r = await call('POST', `/org/specialists/${spId}/deactivate`, apex.token)
    assert.strictEqual(r.json.error.code, 'SUSPENDED_BY_PLATFORM', 'org cannot take ownership of a platform suspension')
    r = await call('GET', '/org/specialists', apex.token)
    assert.strictEqual(r.json.data.specialists.find((s) => s.specialistId === spId).suspendedByPlatform, true)
    ok('Platform-suspended specialist: org activate refused with SUSPENDED_BY_PLATFORM')

    await call('PATCH', `/admin/users/${spId}/status`, admin.token, { status: 'active' })
    r = await call('POST', `/org/specialists/${spId}/deactivate`, apex.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(status(), 'suspended')
    // Platform suspends someone the org already switched off: the org may no longer undo it.
    await call('PATCH', `/admin/users/${spId}/status`, admin.token, { status: 'suspended' })
    r = await call('POST', `/org/specialists/${spId}/activate`, apex.token)
    assert.strictEqual(r.status, 409, 'a later platform suspension takes over from the org one')
    assert.strictEqual(status(), 'suspended')
    await call('PATCH', `/admin/users/${spId}/status`, admin.token, { status: 'active' })
    r = await call('POST', `/org/specialists/${spId}/deactivate`, apex.token)
    r = await call('POST', `/org/specialists/${spId}/activate`, apex.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(status(), 'active')
    ok('Org can still switch its own deactivation on and off; a later platform suspension wins')
  }

  // ── 5. Seat-day billing ───────────────────────────────────────────────────
  console.log('\n--- Seat-day billing ---')
  {
    // newOrg is approved with member1. Build exact history for February 2025 (28 days).
    db.prepare('UPDATE organizations SET seat_price_egp = 300, seat_limit = 50 WHERE id = ?').run(newOrg.id)
    const mk = (n) => {
      const r = db.prepare("INSERT INTO users (name, email, password_hash, role, organization_id) VALUES (?, ?, 'x', 'client', ?)").run(`Seat ${n}`, `seat${n}.${ts}@pending.test`, newOrg.id)
      return Number(r.lastInsertRowid)
    }
    db.prepare('DELETE FROM org_memberships WHERE organization_id = ?').run(newOrg.id)
    const A = mk('A'), B = mk('B'), C = mk('C'), D = mk('D'), E = mk('E')
    const set = (id, joined, left) =>
      db.prepare('DELETE FROM org_memberships WHERE user_id = ?').run(id) &&
      db.prepare('INSERT INTO org_memberships (user_id, organization_id, joined_at, left_at) VALUES (?, ?, ?, ?)').run(id, newOrg.id, joined, left)
    set(A, '2025-01-10T10:00:00Z', null) //                       whole month: 28
    set(B, '2025-02-15T10:00:00Z', '2025-02-20T10:00:00Z') //     15th..20th inclusive: 6
    set(C, '2025-03-05T10:00:00Z', null) //                       joined after: 0
    set(D, '2025-01-01T10:00:00Z', '2025-01-31T10:00:00Z') //     left before: 0
    set(E, '2025-02-28T10:00:00Z', null) //                       last day only: 1
    db.prepare('DELETE FROM org_memberships WHERE user_id = ?').run(newOrg.member1)
    // 28 + 6 + 1 = 35 seat-days; 35 x 300 / 28 = 375

    let r = await call('POST', '/finance/org-invoices', finance.token, { organizationId: newOrg.id, periodStart: '2025-02-01' })
    assert.strictEqual(r.status, 201, JSON.stringify(r.json))
    const inv = r.json.data.invoice
    assert.strictEqual(inv.seat_days, 35)
    assert.strictEqual(inv.days_in_period, 28)
    assert.strictEqual(inv.amount_egp, 375)
    assert.strictEqual(inv.seats_billed, 1, 'average seats held, rounded')
    ok('Join and leave inside the month: 28 + 6 + 1 = 35 seat-days x 300 / 28 = 375 EGP')

    // Old logic would have billed every current member (created_at <= month end): 5-6 seats.
    // A member who joined later is not billed for earlier months; one who left is billed for the days used.
    r = await call('POST', '/finance/org-invoices', finance.token, { organizationId: newOrg.id, periodStart: '2025-03-01' })
    assert.strictEqual(r.status, 201)
    // March: A all 31, C from the 5th = 27, E 31 = 89 seat-days.
    assert.strictEqual(r.json.data.invoice.seat_days, 31 + 27 + 31)
    assert.strictEqual(r.json.data.invoice.amount_egp, Math.round((89 * 300) / 31))
    ok('March: member joined on the 5th is billed 27 days, not the whole month')

    r = await call('POST', '/finance/org-invoices', finance.token, { organizationId: newOrg.id, periodStart: '2024-12-01' })
    assert.strictEqual(r.status, 409, 'no seat-days -> nothing to bill')
    ok('A month with no seat-days is not invoiced')

    // The real remove flow writes left_at; a re-join opens a new row.
    r = await call('POST', `/org/members/${A}/remove`, newOrg.token)
    assert.strictEqual(r.status, 200)
    const row = db.prepare('SELECT left_at FROM org_memberships WHERE user_id = ?').get(A)
    assert.ok(row.left_at, 'removal records left_at')
    db.prepare('UPDATE users SET organization_id = ? WHERE id = ?').run(newOrg.id, A)
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM org_memberships WHERE user_id = ?').get(A).c, 2)
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM org_memberships WHERE user_id = ? AND left_at IS NULL').get(A).c, 1)
    ok('Removal sets left_at; moving back in opens a new membership')

    // A real join through the API gets a membership dated now.
    r = await call('POST', '/auth/join', null, { inviteCode: newOrg.code, name: 'Real Join', email: `rj.${ts}@pending.test`, password: 'Password123!' })
    assert.strictEqual(r.status, 201)
    const m = db.prepare('SELECT joined_at FROM org_memberships WHERE user_id = ?').get(r.json.data.user.id)
    assert.ok(Math.abs(Date.parse(m.joined_at) - Date.now()) < 60_000)
    ok('POST /auth/join records the join time')

    r = await call('GET', '/org/billing', newOrg.token)
    assert.strictEqual(r.status, 200)
    const b = r.json.data
    assert.strictEqual(b.calculation.method, 'seat_days')
    assert.ok(b.calculation.currentMonth.daysInPeriod >= 28)
    const i = b.invoices.find((x) => x.periodStart === '2025-02-01')
    assert.strictEqual(i.seatDays, 35)
    assert.strictEqual(i.daysInPeriod, 28)
    ok('/org/billing returns the calculation inputs (seat-days, days in period, this month so far)')
  }

  // ── 6. Guard is idempotent ────────────────────────────────────────────────
  console.log('\n--- Startup guard ---')
  {
    ensureOrgBillingSchema() // the billing section above left hand-made rows behind: settle first
    const before = db.prepare('SELECT COUNT(*) AS c FROM org_memberships').get().c
    ensureOrgBillingSchema()
    ensureOrgBillingSchema()
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM org_memberships').get().c, before)
    // An existing client in an org with no membership row (a database from before the table) is backfilled.
    const lost = db.prepare("SELECT id FROM users WHERE role = 'client' AND organization_id = 1 LIMIT 1").get().id
    db.prepare('DELETE FROM org_memberships WHERE user_id = ?').run(lost)
    ensureOrgBillingSchema()
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM org_memberships WHERE user_id = ? AND left_at IS NULL').get(lost).c, 1)
    ok('ensureOrgBillingSchema() can run any number of times and backfills missing memberships')
  }

  console.log('\nAll org privacy tests passed.')
}

run()
  .catch((e) => {
    console.error('\nFAILED:', e)
    process.exitCode = 1
  })
  .finally(() => server?.close())
