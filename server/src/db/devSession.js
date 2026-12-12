// Dev helper: creates a confirmed booking for the demo client and specialist so the
// session room can be tried without waiting for a real slot. It only writes rows, the
// app itself has no bypass. Run on a demo database (npm run db:reset first).
//
//   npm run dev:session                      starts 2 minutes ago, video (joinable now)
//   npm run dev:session -- 5 chat            starts in 5 minutes, chat
//   npm run dev:session -- 45                starts in 45 minutes (too early to join)
//   npm run dev:session -- -90               started 90 minutes ago (already over)
//   npm run dev:session -- 0 video mona@demo.com sara@demo.com   specialist, client

import db from './connection.js'

const [offsetArg = '-2', type = 'video', specialistEmail = 'mona@demo.com', clientEmail = 'sara@demo.com'] = process.argv.slice(2)
const offsetMin = Number(offsetArg)
if (!Number.isFinite(offsetMin) || !['video', 'chat'].includes(type)) {
  console.error('Usage: dev:session [minutesFromNow=-2] [video|chat] [specialistEmail] [clientEmail]')
  process.exit(1)
}

const user = (email) => db.prepare('SELECT id, name FROM users WHERE email = ?').get(email)
const specialist = user(specialistEmail)
const client = user(clientEmail)
if (!specialist || !client) {
  console.error('Unknown specialist or client email. Did you run npm run db:reset?')
  process.exit(1)
}

// Whole seconds in ISO form, like the seeded slots.
const iso = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
const start = Date.now() + offsetMin * 60000

const create = db.transaction(() => {
  const slot = db
    .prepare('INSERT INTO availability_slots (specialist_id, starts_at, ends_at, is_booked) VALUES (?, ?, ?, 1)')
    .run(specialist.id, iso(start), iso(start + 30 * 60000))
  const booking = db
    .prepare(
      `INSERT INTO bookings (client_id, specialist_id, slot_id, session_type, status, price_egp, notes)
       VALUES (?, ?, ?, ?, 'confirmed', 0, 'Dev session')`
    )
    .run(client.id, specialist.id, slot.lastInsertRowid, type)
  return booking.lastInsertRowid
})

const id = create()
console.log(`Booking ${id}: ${client.name} with ${specialist.name}, ${type}, starts ${iso(start)}`)
console.log(`Open /session?booking=${id}`)
