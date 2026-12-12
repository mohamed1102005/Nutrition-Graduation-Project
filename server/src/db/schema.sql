-- =====================================================================
-- Rebound database schema (SQLite) — with Phase 0 approved additions:
--   client_profiles : phone
--   specialists     : focus_tags, photo_url, city
--   bookings        : notes
--   users           : last_active_at
-- =====================================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------
-- Organizations (B2B)
-- ---------------------------------------------------------------------
CREATE TABLE organizations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  type        TEXT    NOT NULL CHECK (type IN ('company', 'university', 'gym', 'other')),
  logo_url    TEXT,
  invite_code TEXT    NOT NULL UNIQUE,
  seat_limit  INTEGER NOT NULL CHECK (seat_limit >= 1),
  seat_price_egp INTEGER NOT NULL DEFAULT 250 CHECK (seat_price_egp >= 0),  -- monthly platform fee per used seat
  status      TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  -- A self-registered organization is 'pending' until a platform admin approves it. Seeded ones are approved.
  approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  reviewed_at TEXT,
  review_note TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- ---------------------------------------------------------------------
-- Users and roles
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT    NOT NULL,
  email           TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash   TEXT    NOT NULL,
  role            TEXT    NOT NULL CHECK (role IN ('client', 'specialist', 'admin', 'org_admin', 'finance')),
  organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  status          TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  last_active_at  TEXT,                 -- updated on authenticated requests, at most once a minute
  token_version   INTEGER NOT NULL DEFAULT 0,   -- a JWT is valid only while its `tv` equals this; bumped on password change/reset
  must_change_password INTEGER NOT NULL DEFAULT 0, -- 1 = temporary password: only /auth/me and /account/password work until it is changed
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Onboarding answers for clients (one row per client)
CREATE TABLE client_profiles (
  user_id              INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  goal                 TEXT CHECK (goal IN ('lose_fat', 'build_muscle', 'recover_injury', 'stay_healthy')),
  secondary_goals      TEXT,                 -- the other goals ticked in onboarding, comma-separated
  days_per_week        INTEGER CHECK (days_per_week BETWEEN 1 AND 7),
  age                  INTEGER CHECK (age BETWEEN 16 AND 100),
  height_cm            REAL,
  weight_kg            REAL,
  activity_level       TEXT CHECK (activity_level IN ('sedentary', 'light', 'moderate', 'active')),
  diet_style           TEXT,                 -- e.g. 'no_preference', 'vegetarian', 'high_protein'
  allergies            TEXT,                 -- comma-separated, e.g. 'peanuts,shellfish'
  meals_per_day        INTEGER CHECK (meals_per_day BETWEEN 1 AND 8),
  disliked_foods       TEXT,
  phone                TEXT,                 -- stored in profile so specialists can contact the client
  plan_start_date      TEXT,                 -- 'YYYY-MM-DD', used to compute "week 3 of 8"
  program_weeks        INTEGER NOT NULL DEFAULT 8,
  onboarding_completed INTEGER NOT NULL DEFAULT 0 CHECK (onboarding_completed IN (0, 1)),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Pain / injury areas chosen in onboarding (one row per body area)
CREATE TABLE injuries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body_area   TEXT NOT NULL CHECK (body_area IN
                ('neck', 'shoulder', 'upper_back', 'lower_back', 'elbow_wrist', 'hip', 'knee', 'ankle_foot')),
  pain_level  INTEGER NOT NULL CHECK (pain_level BETWEEN 0 AND 10),
  duration    TEXT CHECK (duration IN ('days', 'weeks', 'months', 'years')),
  doctor_seen INTEGER NOT NULL DEFAULT 0 CHECK (doctor_seen IN (0, 1)),
  note        TEXT,
  UNIQUE (client_id, body_area)
);

-- ---------------------------------------------------------------------
-- Specialists
-- ---------------------------------------------------------------------
CREATE TABLE specialists (
  user_id            INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  organization_id    INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  type               TEXT NOT NULL CHECK (type IN ('trainer', 'nutritionist', 'physical_therapist')),
  credentials        TEXT NOT NULL,          -- e.g. 'Licensed physical therapist, MSc Sports Rehab'
  bio                TEXT,
  focus_tags         TEXT,                   -- comma-separated focus areas, e.g. 'Strength,Fat loss'
  photo_url          TEXT,                   -- Unsplash URL for the demo
  city               TEXT,                   -- city shown on admin approvals screen
  years_experience   INTEGER NOT NULL DEFAULT 0,
  languages          TEXT NOT NULL DEFAULT 'Arabic,English',
  rate_egp           INTEGER NOT NULL CHECK (rate_egp >= 0),   -- price per session
  sessions_completed INTEGER NOT NULL DEFAULT 0,
  approval_status    TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  credential_doc     TEXT,                   -- file name only (demo, no real upload)
  national_id        TEXT,                   -- Egyptian National ID or Passport Number
  syndicate_id       TEXT,                   -- Medical / Syndicate practice license registration ID
  documents          TEXT,                   -- JSON array of legal paper attachments
  org_deactivated    INTEGER NOT NULL DEFAULT 0,  -- 1 when an org admin (not the platform) switched this specialist off
  rejection_reason   TEXT,                   -- why an admin rejected the application (shown to the specialist)
  reviewed_by        INTEGER,                -- admin who made the last approval decision
  reviewed_at        TEXT
);

CREATE TABLE specialist_packages (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  specialist_id  INTEGER NOT NULL REFERENCES specialists(user_id) ON DELETE CASCADE,
  name           TEXT NOT NULL,              -- e.g. '4-session rehab block'
  description    TEXT,
  sessions_count INTEGER NOT NULL CHECK (sessions_count >= 1),
  price_egp      INTEGER NOT NULL CHECK (price_egp >= 0)
);

-- Bookable time slots (generated by the seed script for the next 14 days)
CREATE TABLE availability_slots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  specialist_id INTEGER NOT NULL REFERENCES specialists(user_id) ON DELETE CASCADE,
  starts_at     TEXT NOT NULL,
  ends_at       TEXT NOT NULL,
  is_booked     INTEGER NOT NULL DEFAULT 0 CHECK (is_booked IN (0, 1)),
  UNIQUE (specialist_id, starts_at)
);

-- Times a specialist removed from their calendar. Deleting a slot leaves no row behind, so without
-- this the daily top-up would reopen it. Default slots are never created for a blocked time.
CREATE TABLE blocked_slots (
  specialist_id INTEGER NOT NULL REFERENCES specialists(user_id) ON DELETE CASCADE,
  starts_at     TEXT    NOT NULL,
  PRIMARY KEY (specialist_id, starts_at)
);

-- Which specialists work with which client (assignments linking a member to a specialist)
CREATE TABLE care_team (
  client_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  specialist_id INTEGER NOT NULL REFERENCES specialists(user_id) ON DELETE CASCADE,
  status        TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  ended_at      TEXT,
  -- Why an assignment ended. 'complaint' keeps that specialist from ever being matched to the client again.
  end_reason    TEXT    CHECK (end_reason IS NULL OR end_reason IN ('changed', 'complaint', 'plan_change', 'unavailable')),
  PRIMARY KEY (client_id, specialist_id)
);

-- ---------------------------------------------------------------------
-- Bookings
-- ---------------------------------------------------------------------
CREATE TABLE bookings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  specialist_id INTEGER NOT NULL REFERENCES specialists(user_id),
  slot_id       INTEGER NOT NULL REFERENCES availability_slots(id),
  package_id    INTEGER REFERENCES specialist_packages(id),
  session_type  TEXT NOT NULL CHECK (session_type IN ('video', 'chat')),
  status        TEXT NOT NULL DEFAULT 'confirmed'
                CHECK (status IN ('pending', 'confirmed', 'completed', 'cancelled', 'no_show')),
  price_egp     INTEGER NOT NULL CHECK (price_egp >= 0),
  -- Money split snapshotted when the booking is made, so a later commission change
  -- never rewrites history. NULL (old/seeded rows) falls back to the default commission.
  platform_fee_egp   INTEGER CHECK (platform_fee_egp IS NULL OR platform_fee_egp >= 0),
  specialist_net_egp INTEGER CHECK (specialist_net_egp IS NULL OR specialist_net_egp >= 0),
  package_purchase_id INTEGER REFERENCES package_purchases(id),  -- set when a package credit paid for this session
  notes         TEXT,                        -- short topic/description visible to client and specialist
  completed_at  TEXT,
  cancelled_at  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- A slot can have only ONE active booking (cancelled bookings don't count).
CREATE UNIQUE INDEX idx_bookings_active_slot
  ON bookings (slot_id) WHERE status IN ('pending', 'confirmed');

-- ---------------------------------------------------------------------
-- Session room (mock video/chat): presence and in-session notes
-- ---------------------------------------------------------------------
-- One row per person per booking. last_seen_at is refreshed by a heartbeat while the
-- room page is open; left_at is set when they leave. joined_at is the first join.
CREATE TABLE session_presence (
  booking_id   INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  left_at      TEXT,
  PRIMARY KEY (booking_id, user_id)
);

-- Things typed in the room: shared notes (kind 'note') and chat messages (kind 'chat').
-- A specialist's note is also copied into the client's notes (note_id) so it shows up
-- in their record; chat messages stay in the room only.
CREATE TABLE session_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  author_id  INTEGER NOT NULL REFERENCES users(id),
  kind       TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'chat')),
  body       TEXT NOT NULL,
  note_id    INTEGER REFERENCES notes(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX idx_session_notes_booking ON session_notes (booking_id, id);

-- ---------------------------------------------------------------------
-- Plans (one active plan per client per service)
-- ---------------------------------------------------------------------
CREATE TABLE plans (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service    TEXT NOT NULL CHECK (service IN ('move', 'eat', 'recover')),
  author_id  INTEGER REFERENCES users(id),   -- the specialist; NULL for an AI draft not yet reviewed
  source     TEXT NOT NULL DEFAULT 'specialist' CHECK (source IN ('specialist', 'ai')),
  status     TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  title      TEXT NOT NULL,
  summary    TEXT,                           -- the "how this fits together" sentence for this service
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE UNIQUE INDEX idx_plans_one_active
  ON plans (client_id, service) WHERE status = 'active';

-- One row per exercise (move / recover) or per meal (eat)
CREATE TABLE plan_items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id        INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  day_of_week    INTEGER NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),   -- 1 = Monday
  position       INTEGER NOT NULL DEFAULT 0,                              -- order inside the day
  time_of_day    TEXT,                                                    -- 'HH:MM'
  title          TEXT NOT NULL,
  instructions   TEXT,

  -- move / recover
  sets           INTEGER,
  reps           TEXT,                       -- text so it can be '8-10' or '30 sec'
  tempo          TEXT,                       -- e.g. '3-1-1'
  rest_sec       INTEGER,
  duration_min   INTEGER,
  pain_limit     INTEGER CHECK (pain_limit BETWEEN 0 AND 10),             -- "stop if pain goes above N"
  pt_cleared     INTEGER NOT NULL DEFAULT 0 CHECK (pt_cleared IN (0, 1)), -- shows the "Knee-safe" badge
  safety_note    TEXT,

  -- eat
  meal_type      TEXT CHECK (meal_type IN ('breakfast', 'lunch', 'dinner', 'snack')),
  kcal           INTEGER,
  protein_g      INTEGER,
  carbs_g        INTEGER,
  fat_g          INTEGER
);

-- The client's check-offs on the Today screen
CREATE TABLE item_completions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_item_id INTEGER NOT NULL REFERENCES plan_items(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,                -- 'YYYY-MM-DD'
  status       TEXT NOT NULL CHECK (status IN ('done', 'skipped')),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (client_id, plan_item_id, date)
);

-- ---------------------------------------------------------------------
-- Progress, notes, AI, checkout
-- ---------------------------------------------------------------------
CREATE TABLE progress_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,                -- 'YYYY-MM-DD'
  weight_kg    REAL,
  workout_done INTEGER NOT NULL DEFAULT 0 CHECK (workout_done IN (0, 1)),
  pain_level   INTEGER CHECK (pain_level BETWEEN 0 AND 10),
  note         TEXT,
  UNIQUE (client_id, date)
);

-- Notes written by specialists about a client
CREATE TABLE notes (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id         INTEGER NOT NULL REFERENCES users(id),
  body              TEXT NOT NULL,
  visible_to_client INTEGER NOT NULL DEFAULT 1 CHECK (visible_to_client IN (0, 1)),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Every AI plan the client generates (input, output, and what happened to it)
CREATE TABLE ai_plan_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  input_json  TEXT NOT NULL,
  output_json TEXT,
  provider    TEXT,                          -- which model answered, or 'fallback'
  status      TEXT NOT NULL DEFAULT 'generated' CHECK (status IN ('generated', 'sent', 'failed')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  -- Why the rule-based generator answered instead of the AI model: no_key, unsupported_provider, timeout, provider_error, invalid_output. NULL when the AI answered.
  fallback_reason TEXT
);

-- Which version of the AI notice each client accepted (health data may go to an outside AI provider).
CREATE TABLE ai_consents (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  accepted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Mock checkout: records a "paid" or "sponsored" subscription. No real payment is processed.
CREATE TABLE subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_name  TEXT NOT NULL,                  -- 'Starter' | 'Plus' | 'Full Team' | 'Sponsored'
  price_egp  INTEGER NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('card', 'fawry', 'vodafone_cash', 'instapay')),
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  source     TEXT NOT NULL DEFAULT 'self' CHECK (source IN ('self', 'organization')),
  reference  TEXT NOT NULL,                  -- fake reference like 'DEMO-8F2K41' or 'ORG-APEX2026-...'
  expires_at TEXT,                           -- paid memberships last 30 days; NULL = no expiry (sponsored)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- A POST that moves money or books (checkout, booking) carries an Idempotency-Key. The first
-- successful answer is stored here, so a double click or a retry after a timeout gets the same
-- answer back instead of paying or booking twice.
CREATE TABLE idempotency_keys (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key          TEXT    NOT NULL,
  endpoint     TEXT    NOT NULL,
  request_hash TEXT    NOT NULL,
  status_code  INTEGER NOT NULL,
  response     TEXT    NOT NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (user_id, key)
);

-- Session payments. One row per paid session or per bought package (mock checkout:
-- nothing is really charged, but every EGP the platform says it collected is recorded here).
CREATE TABLE payments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  specialist_id INTEGER REFERENCES specialists(user_id),
  kind        TEXT NOT NULL CHECK (kind IN ('session', 'package')),
  booking_id  INTEGER REFERENCES bookings(id),          -- set for single sessions
  package_purchase_id INTEGER REFERENCES package_purchases(id),  -- set for packages
  amount_egp  INTEGER NOT NULL CHECK (amount_egp >= 0),
  method      TEXT NOT NULL CHECK (method IN ('card', 'fawry', 'vodafone_cash', 'instapay')),
  status      TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'refunded')),
  reference   TEXT NOT NULL,
  refunded_at TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- A bought package: N prepaid sessions with one specialist.
CREATE TABLE package_purchases (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  specialist_id  INTEGER NOT NULL REFERENCES specialists(user_id),
  package_id     INTEGER NOT NULL REFERENCES specialist_packages(id),
  sessions_total INTEGER NOT NULL CHECK (sessions_total >= 1),
  sessions_used  INTEGER NOT NULL DEFAULT 0 CHECK (sessions_used >= 0),
  price_egp      INTEGER NOT NULL CHECK (price_egp >= 0),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Monthly invoices the platform issues to organizations (seats used x seat price).
CREATE TABLE org_invoices (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  period_start  TEXT NOT NULL,               -- 'YYYY-MM-DD'
  period_end    TEXT NOT NULL,
  seats_billed  INTEGER NOT NULL CHECK (seats_billed >= 0),
  seat_price_egp INTEGER NOT NULL CHECK (seat_price_egp >= 0),
  amount_egp    INTEGER NOT NULL CHECK (amount_egp >= 0),
  status        TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'paid')),
  reference     TEXT NOT NULL,
  issued_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  paid_at       TEXT,
  seat_days     INTEGER,                     -- seat-days used in the month (see services/orgBilling.js)
  days_in_period INTEGER,
  paid_by       INTEGER,                     -- finance user who marked it paid
  paid_reference TEXT,                       -- transfer reference they entered
  UNIQUE (organization_id, period_start)
);

-- Specialist Payouts (disbursements for completed sessions and commissions)
CREATE TABLE payouts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  specialist_id    INTEGER NOT NULL REFERENCES specialists(user_id) ON DELETE CASCADE,
  amount_egp       INTEGER NOT NULL CHECK (amount_egp >= 0),
  platform_cut_egp INTEGER NOT NULL DEFAULT 0 CHECK (platform_cut_egp >= 0),
  net_payout_egp   INTEGER NOT NULL CHECK (net_payout_egp >= 0),
  period_start     TEXT NOT NULL,
  period_end       TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  reference        TEXT,
  paid_at          TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- In-app notifications (one row per recipient)
CREATE TABLE notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,                  -- e.g. 'booking_created', 'plan_updated'
  title      TEXT NOT NULL,
  body       TEXT,
  link       TEXT,                           -- optional in-app route to open
  read_at    TEXT,                           -- NULL = unread
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX idx_notifications_user ON notifications (user_id, read_at, created_at);

-- Specialist Ratings & Reviews
CREATE TABLE specialist_reviews (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  specialist_id INTEGER NOT NULL REFERENCES specialists(user_id) ON DELETE CASCADE,
  client_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating        INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment       TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (specialist_id, client_id)
);

-- Support Tickets and Incident Reports
CREATE TABLE support_tickets (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_number   TEXT NOT NULL UNIQUE,
  reporter_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category        TEXT NOT NULL CHECK (category IN (
                    'session_dispute',
                    'specialist_conduct',
                    'client_conduct',
                    'billing_refund',
                    'technical_issue',
                    'general_inquiry'
                  )),
  priority        TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  subject         TEXT NOT NULL,
  description     TEXT NOT NULL,
  booking_id      INTEGER REFERENCES bookings(id) ON DELETE SET NULL,
  target_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_to     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolution_note TEXT,
  resolved_at     TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Message Thread for Each Support Ticket
CREATE TABLE ticket_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id   INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  sender_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message     TEXT NOT NULL,
  is_internal INTEGER NOT NULL DEFAULT 0 CHECK (is_internal IN (0, 1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Audit trail of staff actions (admin, finance, support). Written by services/adminAudit.js.
CREATE TABLE admin_audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name  TEXT,
  actor_role  TEXT,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   INTEGER,
  details     TEXT,                          -- JSON
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX idx_admin_audit_created ON admin_audit (created_at DESC, id DESC);

-- ---------------------------------------------------------------------
-- Indexes for the queries the screens run most
-- ---------------------------------------------------------------------
CREATE INDEX idx_injuries_client          ON injuries (client_id);
CREATE INDEX idx_slots_specialist_time    ON availability_slots (specialist_id, starts_at);
CREATE INDEX idx_bookings_client          ON bookings (client_id, status);
CREATE INDEX idx_bookings_specialist      ON bookings (specialist_id, status);
CREATE INDEX idx_plans_client             ON plans (client_id, service, status);
CREATE INDEX idx_items_plan_day           ON plan_items (plan_id, day_of_week, position);
CREATE INDEX idx_completions_client_date  ON item_completions (client_id, date);
CREATE INDEX idx_progress_client_date     ON progress_logs (client_id, date);
CREATE INDEX idx_notes_client             ON notes (client_id, created_at);
CREATE INDEX idx_payouts_specialist       ON payouts (specialist_id, status);
CREATE INDEX idx_reviews_specialist       ON specialist_reviews (specialist_id, rating);
CREATE INDEX idx_reviews_client           ON specialist_reviews (client_id);
CREATE INDEX idx_tickets_reporter         ON support_tickets (reporter_id, status);
CREATE INDEX idx_tickets_status           ON support_tickets (status, priority);
CREATE INDEX idx_tickets_category         ON support_tickets (category);
CREATE INDEX idx_messages_ticket          ON ticket_messages (ticket_id, created_at);
CREATE INDEX idx_care_team_active         ON care_team (client_id, specialist_id) WHERE status = 'active';
CREATE INDEX idx_care_team_specialist     ON care_team (specialist_id, status);
CREATE INDEX idx_users_org                ON users (organization_id);
CREATE INDEX idx_specialists_org          ON specialists (organization_id);

-- Analytics & timeseries range query indexes
CREATE INDEX idx_completions_date         ON item_completions (date);
CREATE INDEX idx_progress_date            ON progress_logs (date);
CREATE INDEX idx_bookings_created_at      ON bookings (created_at);
CREATE INDEX idx_bookings_slot            ON bookings (slot_id, status);
CREATE INDEX idx_slots_starts_at          ON availability_slots (starts_at);
CREATE INDEX idx_users_created_at         ON users (created_at, role);
CREATE INDEX idx_plans_updated_at         ON plans (updated_at, status);
CREATE INDEX idx_care_team_created_at     ON care_team (created_at, status);
CREATE INDEX idx_subscriptions_created_at ON subscriptions (created_at, source, status);
CREATE INDEX idx_tickets_resolved_at      ON support_tickets (resolved_at, created_at);
CREATE INDEX idx_payments_client          ON payments (client_id, status);
CREATE UNIQUE INDEX idx_payments_reference ON payments (reference);
CREATE UNIQUE INDEX idx_subscriptions_reference ON subscriptions (reference);
CREATE INDEX idx_payments_booking         ON payments (booking_id);
CREATE INDEX idx_payments_created_at      ON payments (created_at, status);
CREATE INDEX idx_package_purchases_client ON package_purchases (client_id, specialist_id, package_id);
CREATE INDEX idx_org_invoices_org         ON org_invoices (organization_id, period_start);

-- ---------------------------------------------------------------------
-- Org seat history. Kept current by the triggers below whenever users.organization_id
-- changes, and billed per seat-day (services/orgBilling.js). Also created at startup on
-- databases made before it existed.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS org_memberships (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  joined_at       TEXT NOT NULL,
  left_at         TEXT
);
CREATE INDEX IF NOT EXISTS idx_org_memberships_org  ON org_memberships (organization_id, joined_at);
CREATE INDEX IF NOT EXISTS idx_org_memberships_user ON org_memberships (user_id, left_at);

CREATE TRIGGER IF NOT EXISTS trg_org_membership_insert AFTER INSERT ON users
WHEN NEW.organization_id IS NOT NULL AND NEW.role = 'client'
BEGIN
  INSERT INTO org_memberships (user_id, organization_id, joined_at)
  VALUES (NEW.id, NEW.organization_id, NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_org_membership_change AFTER UPDATE OF organization_id ON users
WHEN NEW.role = 'client' AND IFNULL(OLD.organization_id, 0) != IFNULL(NEW.organization_id, 0)
BEGIN
  UPDATE org_memberships SET left_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE user_id = NEW.id AND left_at IS NULL;
  INSERT INTO org_memberships (user_id, organization_id, joined_at)
  SELECT NEW.id, NEW.organization_id, strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE NEW.organization_id IS NOT NULL;
END;

-- A change to a specialist's account status by anyone but the org route (the platform
-- suspending or reinstating them) clears the "the org did this" flag; the org route sets it
-- again right after its own write. This is how an org can never undo a platform suspension.
CREATE TRIGGER IF NOT EXISTS trg_specialist_status_clears_org_flag AFTER UPDATE OF status ON users
WHEN NEW.role = 'specialist'
BEGIN
  UPDATE specialists SET org_deactivated = 0 WHERE user_id = NEW.id;
END;
