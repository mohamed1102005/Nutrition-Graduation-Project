// reference.js — unique, unguessable reference codes for receipts (DEMO-8F2K41, SES-…, PKG-…).
//
// Random bytes (not Math.random) and a check against the table, so two payments can never share a
// code. The table also has a UNIQUE index, so a collision could never be stored even by accident.

import { randomInt } from 'node:crypto'
import db from '../db/connection.js'

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O/1/I/L: easy to read out over the phone

const TABLES = { payments: 'payments', subscriptions: 'subscriptions' }

export function uniqueReference(prefix, table) {
  const t = TABLES[table]
  if (!t) throw new Error(`uniqueReference: unknown table ${table}`)
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = ''
    for (let i = 0; i < 8; i++) code += ALPHABET[randomInt(ALPHABET.length)]
    const ref = `${prefix}-${code}`
    if (!db.prepare(`SELECT 1 FROM ${t} WHERE reference = ?`).get(ref)) return ref
  }
  throw new Error('Could not generate a unique reference')
}
