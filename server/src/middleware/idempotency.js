// idempotency.js — makes a POST that moves money or books safe to send twice.
//
// The app sends an `Idempotency-Key` header with every checkout and booking request and keeps the
// same key while the user retries (double click, a request that timed out, a refresh). The first
// successful answer is stored; any later request with the same key and the same body gets that
// answer back, marked `Idempotent-Replay: true`, and nothing is paid or booked a second time.
//
// A request with the same key but a different body is a mistake in the caller: 422.
// Failed requests are not stored, so the user can fix the problem and try again with the same key.
// A request without the header behaves as before (the slot lock and ALREADY_SUBSCRIBED still apply).
//
// Handlers are synchronous, so two requests never run at the same moment: the lookup below and the
// handler that follows cannot be interleaved with another request from the same user.

import { createHash } from 'node:crypto'
import db from '../db/connection.js'

// A database created before this feature has no table for it (there are no migrations): add it.
db.exec(`CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key          TEXT    NOT NULL,
  endpoint     TEXT    NOT NULL,
  request_hash TEXT    NOT NULL,
  status_code  INTEGER NOT NULL,
  response     TEXT    NOT NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (user_id, key)
)`)

const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,120}$/

export function idempotent(endpoint) {
  return function checkIdempotency(req, res, next) {
    const key = req.get('Idempotency-Key')
    if (!key) return next()
    if (!KEY_PATTERN.test(key)) {
      return res.status(400).json({
        error: { code: 'INVALID_IDEMPOTENCY_KEY', message: 'Idempotency-Key must be 8 to 120 letters, digits or - _ . :' },
      })
    }

    const userId = req.user.id
    const hash = createHash('sha256').update(`${endpoint}:${JSON.stringify(req.body ?? {})}`).digest('hex')
    const saved = db.prepare('SELECT * FROM idempotency_keys WHERE user_id = ? AND key = ?').get(userId, key)

    if (saved) {
      if (saved.endpoint !== endpoint || saved.request_hash !== hash) {
        return res.status(422).json({
          error: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'This request key was already used for a different request.' },
        })
      }
      res.set('Idempotent-Replay', 'true')
      return res.status(saved.status_code).type('application/json').send(saved.response)
    }

    const send = res.json.bind(res)
    res.json = (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        try {
          db.prepare(
            `INSERT OR IGNORE INTO idempotency_keys (user_id, key, endpoint, request_hash, status_code, response)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(userId, key, endpoint, hash, res.statusCode, JSON.stringify(body))
        } catch (err) {
          console.error('idempotency store failed:', err.message)
        }
      }
      return send(body)
    }
    next()
  }
}
