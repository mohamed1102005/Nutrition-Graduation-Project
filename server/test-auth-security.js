// test-auth-security.js — auth hardening: reset token exposure, token versions, email re-auth,
// zero rates and prices, must-change-password, masked IDs, rate limits.
//
// Run `npm run db:reset` first (or point DB_PATH at a scratch database). This suite mutates the database.

import assert from 'node:assert'
import app from './src/app.js'
import db from './src/db/connection.js'
import { createBooking } from './src/services/booking.js'

const PORT = Number(process.env.TEST_PORT) || 4012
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
const stamp = Date.now()
const mail = (label) => `${label}${stamp}@demo.com`
const login = async (email, password = 'demo1234') => (await call('POST', '/auth/login', null, { email, password })).json.data
const signup = async (label, extra = {}) => {
  const r = await call('POST', '/auth/register', null, { name: label, email: mail(label), password: 'demo1234', ...extra })
  assert.strictEqual(r.status, 201, JSON.stringify(r.json))
  return r.json.data
}

async function run() {
  server = app.listen(PORT)
  const savedEnv = { flag: process.env.EXPOSE_RESET_TOKEN, node: process.env.NODE_ENV }
  try {
    // ── Schema guard ─────────────────────────────────────────────────────────
    console.log('--- Columns ---')
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name)
    assert(cols.includes('token_version') && cols.includes('must_change_password'))
    ok('users has token_version and must_change_password')

    // ── Reset token is never exposed unless explicitly in dev ────────────────
    console.log('--- Reset token exposure ---')
    const client = await signup('resetme')
    const forgot = (email = mail('resetme')) => call('POST', '/auth/forgot-password', null, { email })

    process.env.NODE_ENV = 'test'
    delete process.env.EXPOSE_RESET_TOKEN
    let r = await forgot()
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.resetToken, undefined)
    ok('flag unset: no token in the response')

    process.env.EXPOSE_RESET_TOKEN = 'false'
    r = await forgot()
    assert.strictEqual(r.json.data.resetToken, undefined)
    assert(!JSON.stringify(r.json).includes('eyJ'))
    ok('flag false: no token in the response')

    process.env.EXPOSE_RESET_TOKEN = 'true'
    process.env.NODE_ENV = 'production'
    r = await forgot()
    assert.strictEqual(r.json.data.resetToken, undefined)
    ok('flag true but NODE_ENV=production: ignored, no token')

    // A token captured in dev mode works once, and ends the old sessions.
    process.env.NODE_ENV = 'development'
    process.env.EXPOSE_RESET_TOKEN = 'true'
    r = await forgot()
    const resetToken = r.json.data.resetToken
    assert(resetToken, 'the dev-only path still works when the flag is explicit')
    ok('flag true in development: token returned (local demo path)')
    process.env.EXPOSE_RESET_TOKEN = 'false'

    r = await call('POST', '/auth/reset-password', null, { token: resetToken, newPassword: 'newpass123' })
    assert.strictEqual(r.status, 200)
    assert.strictEqual((await call('GET', '/auth/me', client.token)).status, 401)
    ok('reset ends the sessions signed in before it')
    r = await call('POST', '/auth/reset-password', null, { token: resetToken, newPassword: 'another123' })
    assert.strictEqual(r.status, 400)
    ok('a reset token works only once')
    assert((await login(mail('resetme'), 'newpass123')).token)
    ok('login works with the new password')

    // unknown email answers like a known one
    r = await forgot('nobody-here@demo.com')
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.message, 'If that email exists, a reset link has been sent.')
    ok('unknown email gets the same answer')

    // ── Old tokens die with a password change ────────────────────────────────
    console.log('--- Token version ---')
    const sara = await signup('tokenuser')
    const stolen = sara.token
    r = await call('PUT', '/account/password', sara.token, { currentPassword: 'demo1234', newPassword: 'changed1234' })
    assert.strictEqual(r.status, 200)
    assert(r.json.data.token && r.json.data.token !== stolen)
    assert.strictEqual((await call('GET', '/auth/me', stolen)).status, 401)
    ok('the old token is rejected after a password change')
    assert.strictEqual((await call('GET', '/auth/me', r.json.data.token)).status, 200)
    ok('the fresh token returned by the change works')
    r = await call('PUT', '/account/password', r.json.data.token, { currentPassword: 'changed1234', newPassword: 'changed1234' })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'SAME_PASSWORD')
    ok('new password must differ from the current one')

    // ── Email change needs the password; guesses are limited ────────────────
    console.log('--- Email change ---')
    const me = await login(mail('tokenuser'), 'changed1234')
    r = await call('PUT', '/account', me.token, { email: mail('moved') })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.json.error.code, 'PASSWORD_REQUIRED')
    ok('email change without the password is refused')
    r = await call('PUT', '/account', me.token, { email: mail('moved'), currentPassword: 'wrong-wrong' })
    assert.strictEqual(r.json.error.code, 'WRONG_PASSWORD')
    ok('email change with a wrong password is refused')
    r = await call('PUT', '/account', me.token, { name: 'Renamed', email: mail('tokenuser') })
    assert.strictEqual(r.status, 200)
    ok('name change, and the unchanged email sent back along with it, need no password')
    r = await call('PUT', '/account', me.token, { email: mail('moved'), currentPassword: 'changed1234' })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.user.email, mail('moved'))
    ok('email change with the right password works')
    let limited = null
    for (let i = 0; i < 7 && !limited; i++) {
      const g = await call('PUT', '/account/password', me.token, { currentPassword: `guess-${i}-guess`, newPassword: 'whatever123' })
      if (g.status === 429) limited = g
    }
    assert(limited, 'wrong currentPassword guesses are limited')
    ok('wrong currentPassword guesses are limited (429)')
    r = await call('PUT', '/account', me.token, { email: mail('moved2'), currentPassword: 'changed1234' })
    assert.strictEqual(r.status, 429)
    ok('the limit is shared with the email change')

    // ── Zero rates and prices ────────────────────────────────────────────────
    console.log('--- Rates and prices ---')
    const mona = await login('mona@demo.com')
    r = await call('PUT', '/account/specialist-profile', mona.token, { rateEgp: 0 })
    assert.strictEqual(r.status, 400)
    ok('platform specialist cannot set a rate of 0')
    r = await call('PUT', '/account/specialist-profile', mona.token, { bio: 'Updated bio.' })
    assert.strictEqual(r.status, 200)
    ok('profile saves without sending a rate')

    const base = { name: 'Spec', password: 'demo1234', role: 'specialist', type: 'trainer', credentials: 'Certified' }
    r = await call('POST', '/auth/register', null, { ...base, email: mail('s0'), rateEgp: 0 })
    assert.strictEqual(r.status, 400)
    ok('registration with a rate of 0 is refused')
    r = await call('POST', '/auth/register', null, { ...base, email: mail('p0'), packages: [{ name: 'Free', sessionsCount: 4, priceEgp: 0 }] })
    assert.strictEqual(r.status, 400)
    r = await call('POST', '/auth/register', null, { ...base, email: mail('p1'), packages: [{ name: 'Huge', sessionsCount: 5000, priceEgp: 100 }] })
    assert.strictEqual(r.status, 400)
    ok('0-price and absurd-size packages are refused')

    // org specialist: profile saves, rate cannot change
    const orgSpec = db
      .prepare("SELECT u.email FROM users u JOIN specialists s ON s.user_id = u.id WHERE u.organization_id IS NOT NULL AND u.status = 'active' LIMIT 1")
      .get()
    if (orgSpec) {
      const o = await login(orgSpec.email)
      r = await call('PUT', '/account/specialist-profile', o.token, { bio: 'Org bio.', city: 'Cairo' })
      assert.strictEqual(r.status, 200)
      r = await call('PUT', '/account/specialist-profile', o.token, { rateEgp: 9999 })
      assert.strictEqual(r.status, 403)
      ok('org specialist saves a profile without a rate; changing the rate is still refused')
    }

    // booking-time guard: a platform specialist whose rate became 0
    const sara2 = await login('sara@demo.com')
    const spRow = db
      .prepare("SELECT s.user_id, s.rate_egp FROM specialists s JOIN care_team ct ON ct.specialist_id = s.user_id WHERE s.organization_id IS NULL AND ct.client_id = ? AND ct.status = 'active' LIMIT 1")
      .get(sara2.user.id)
    if (spRow) {
      const slot = db.prepare('SELECT id FROM availability_slots WHERE specialist_id = ? AND is_booked = 0 AND starts_at > ? LIMIT 1').get(spRow.user_id, new Date(Date.now() + 14 * 3600000).toISOString())
      db.prepare('UPDATE specialists SET rate_egp = 0 WHERE user_id = ?').run(spRow.user_id)
      try {
        assert(slot)
        let err
        try {
          createBooking(sara2.user.id, { specialistId: spRow.user_id, slotId: slot.id, sessionType: 'video', paymentMethod: 'card' })
        } catch (e) {
          err = e
        }
        assert.strictEqual(err?.code, 'SPECIALIST_RATE_NOT_SET', String(err))
        ok('booking a specialist whose rate is 0 fails with SPECIALIST_RATE_NOT_SET')
      } finally {
        db.prepare('UPDATE specialists SET rate_egp = ? WHERE user_id = ?').run(spRow.rate_egp, spRow.user_id)
      }
    }

    // ── Must change password ─────────────────────────────────────────────────
    console.log('--- Must change password ---')
    const temp = await signup('tempuser')
    db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(temp.user.id)
    const tl = await login(mail('tempuser'))
    assert.strictEqual(tl.user.mustChangePassword, true)
    ok('login exposes mustChangePassword')
    r = await call('GET', '/auth/me', tl.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.user.mustChangePassword, true)
    ok('/auth/me exposes it')
    for (const path of ['/profile', '/account', '/notifications', '/bookings']) {
      const x = await call('GET', path, tl.token)
      assert.strictEqual(x.status, 403, `${path} -> ${x.status}`)
      assert.strictEqual(x.json.error.code, 'PASSWORD_CHANGE_REQUIRED')
    }
    ok('every other endpoint answers 403 PASSWORD_CHANGE_REQUIRED')
    r = await call('PUT', '/account/password', tl.token, { currentPassword: 'demo1234', newPassword: 'ownchoice123' })
    assert.strictEqual(r.status, 200)
    assert.strictEqual(r.json.data.mustChangePassword, false)
    r = await call('GET', '/profile', r.json.data.token)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(db.prepare('SELECT must_change_password AS m FROM users WHERE id = ?').get(temp.user.id).m, 0)
    ok('changing the password clears the flag and the app works again')
    assert.strictEqual((await login(mail('tempuser'), 'ownchoice123')).user.mustChangePassword, false)

    // a reset also clears it
    const temp2 = await signup('tempuser2')
    db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(temp2.user.id)
    process.env.NODE_ENV = 'development'
    process.env.EXPOSE_RESET_TOKEN = 'true'
    const rt = (await forgot(mail('tempuser2'))).json.data.resetToken
    process.env.EXPOSE_RESET_TOKEN = 'false'
    await call('POST', '/auth/reset-password', null, { token: rt, newPassword: 'resetchoice1' })
    assert.strictEqual((await login(mail('tempuser2'), 'resetchoice1')).user.mustChangePassword, false)
    ok('a password reset clears it too')

    // ── Masked IDs ───────────────────────────────────────────────────────────
    console.log('--- Masked IDs ---')
    const sp = await signup('maskme', { ...base, nationalId: '29801011234567', syndicateId: 'SYN-778899', rateEgp: 300 })
    assert.strictEqual(sp.user.nationalId, '**********4567')
    assert.strictEqual(sp.user.syndicateId, '******8899')
    const meSp = (await call('GET', '/auth/me', sp.token)).json.data.user
    assert.strictEqual(meSp.nationalId, '**********4567')
    assert(!JSON.stringify(meSp).includes('2980101'))
    ok('/auth/me and the register/login responses mask national and syndicate IDs')

    // ── Login timing / suspended / invite code ───────────────────────────────
    console.log('--- Misc ---')
    r = await call('POST', '/auth/login', null, { email: 'ghost@nowhere.com', password: 'whatever12' })
    assert.strictEqual(r.status, 401)
    assert.strictEqual(r.json.error.code, 'INVALID_CREDENTIALS')
    ok('unknown email: same 401 as a wrong password')
    const { generateInviteCode } = await import('./src/routes/auth.js')
    assert(/^[2-9A-HJ-NP-Z]{8}$/.test(generateInviteCode()))
    ok('invite codes keep their format')

    // Last, because these exhaust the per-IP budgets.
    const flood = mail('flood')
    let last
    for (let i = 0; i < 7; i++) last = await call('POST', '/auth/forgot-password', null, { email: flood })
    assert.strictEqual(last.status, 429)
    ok('forgot-password is rate limited per email')
    let blocked = false
    for (let i = 0; i < 12 && !blocked; i++) {
      const x = await call('POST', '/auth/reset-password', null, { token: 'bad', newPassword: 'whatever12' })
      if (x.status === 429) blocked = true
    }
    assert(blocked)
    ok('reset-password is rate limited')

    console.log('\nAll auth-security checks passed.')
  } finally {
    if (savedEnv.flag === undefined) delete process.env.EXPOSE_RESET_TOKEN
    else process.env.EXPOSE_RESET_TOKEN = savedEnv.flag
    if (savedEnv.node === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = savedEnv.node
    server.close()
  }
}

run().catch((err) => {
  console.error('\nFAILED:', err)
  process.exit(1)
})
