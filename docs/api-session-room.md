# API endpoints added for the session room

The full request list lives in `server/api.http`. This file documents the session room (mock video or chat). There is no real video provider: the browser shows the local camera, and the other person appears as an avatar once they have joined.

All responses use the usual envelope: `{ data }` on success, `{ error: { code, message } }` on failure.

## Rules

- A booking is **joinable** from 10 minutes before the slot starts until it ends, while its status is `confirmed`.
- Only the booking's client, its specialist and an admin can open it. Admins are read only.
- Ending a session reuses `PATCH /api/specialist/bookings/:id/complete` (specialist only, after the start time). Nothing else completes a booking.

## `GET /api/bookings/:id/session`

Session details for the client, the specialist or an admin.

```json
{ "data": { "session": {
  "bookingId": 6, "status": "confirmed", "phase": "open",
  "startsAt": "2026-12-12T11:00:08Z", "endsAt": "2026-12-12T11:30:08Z",
  "joinableFrom": "2026-12-12T10:50:08.000Z",
  "sessionType": "video", "topic": "Knee review, week 3",
  "specialist": { "id": 13, "name": "Dr. Mona Fathy, PT", "type": "physical_therapist" },
  "client": { "id": 1, "name": "Sara Hassan" }
} } }
```

`phase` is `early`, `open`, `ended`, `cancelled` or `pending`. Errors: `404 NOT_FOUND`, `403 FORBIDDEN`.

## `/api/sessions`

| Method and path | Who | What it does |
|---|---|---|
| `GET /current` | client, specialist | `{ bookingId, next }`. `bookingId` is the confirmed booking joinable now (earliest first), or `null`. `next` is the next confirmed booking when there is none. |
| `GET /:bookingId/status` | client, specialist, admin | A snapshot (below). Read only. |
| `POST /:bookingId/join` | client, specialist | Marks the caller as here and returns a snapshot. `409 TOO_EARLY` (with `joinableFrom`), `409 SESSION_ENDED`, `409 SESSION_CANCELLED`, `409 NOT_CONFIRMED`. |
| `POST /:bookingId/heartbeat` | client, specialist | Refreshes presence (only if joined and not left) and returns a snapshot. The room calls it every 4 seconds. Someone with no heartbeat for 20 seconds counts as gone. |
| `POST /:bookingId/leave` | client, specialist | Records `left_at`. Joining again starts a new stay. |
| `POST /:bookingId/notes` | client, specialist | Body `{ body, kind }`, `kind` is `note` (default, shared notes) or `chat`. Max 2000 characters. Only while the room is open. Returns a snapshot. |

A specialist's `note` is also saved to the client's `notes` table (visible to the client), the same record the specialist portal writes. Chat messages stay in the room.

Snapshot:

```json
{ "session": { "...": "same as above" },
  "presence": { "client": { "here": true, "joinedAt": "…", "leftAt": null },
                "specialist": { "here": false, "joinedAt": null, "leftAt": null } },
  "notes":    [ { "id": 1, "authorId": 13, "authorName": "…", "authorRole": "specialist", "body": "…", "createdAt": "…", "mine": false } ],
  "messages": [ ],
  "serverTime": "…" }
```

Errors on every route: `404 NOT_FOUND`, `403 FORBIDDEN` (not part of the booking), `403 READ_ONLY` (an admin tried to take part).

## Trying it without waiting for a slot

```powershell
npm run dev:session                 # confirmed video booking that started 2 minutes ago (Sara with Dr. Mona)
npm run dev:session -- 5 chat       # starts in 5 minutes, chat
npm run dev:session -- 45           # starts in 45 minutes: "too early"
```

The script only inserts rows. The app has no bypass.
