-- PRD v2: shared persistent state. All instants are canonical UTC ISO strings.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('customer','professional')),
  display_name TEXT NOT NULL,
  normalised_email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
) STRICT;
CREATE TABLE customer_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  contact_preference TEXT,
  phone TEXT
) STRICT;
CREATE TABLE service_areas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
) STRICT;
CREATE TABLE services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  quote_version INTEGER NOT NULL DEFAULT 1 CHECK (quote_version > 0)
) STRICT;
CREATE TABLE providers (
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE REFERENCES users(id),
  name TEXT NOT NULL,
  demo_only INTEGER NOT NULL CHECK (demo_only IN (0,1))
) STRICT;
CREATE TABLE provider_services (
  provider_id TEXT NOT NULL REFERENCES providers(id),
  service_id TEXT NOT NULL REFERENCES services(id),
  PRIMARY KEY (provider_id, service_id)
) STRICT;
CREATE TABLE provider_service_areas (
  provider_id TEXT NOT NULL REFERENCES providers(id),
  service_area_id TEXT NOT NULL REFERENCES service_areas(id),
  PRIMARY KEY (provider_id, service_area_id)
) STRICT;
CREATE TABLE provider_availability (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES providers(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
  travel_buffer_minutes INTEGER NOT NULL DEFAULT 0 CHECK (travel_buffer_minutes >= 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
) STRICT;
CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES users(id),
  service_id TEXT NOT NULL REFERENCES services(id),
  address_snapshot TEXT NOT NULL CHECK (json_valid(address_snapshot)),
  service_area_id TEXT NOT NULL REFERENCES service_areas(id),
  scheduled_start_at TEXT NOT NULL,
  scheduled_end_at TEXT NOT NULL CHECK (scheduled_end_at > scheduled_start_at),
  schedule_revision INTEGER NOT NULL DEFAULT 1 CHECK (schedule_revision > 0),
  active_assignment_id TEXT,
  lifecycle TEXT NOT NULL CHECK (lifecycle IN (
    'pending_provider','confirmed','needs_recovery','in_service','completed','cancelled_by_customer')),
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'INR'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY (active_assignment_id, id) REFERENCES assignments(id, booking_id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE booking_schedule_history (
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  schedule_revision INTEGER NOT NULL CHECK (schedule_revision > 0),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
  reason TEXT NOT NULL,
  confirmed_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (booking_id, schedule_revision)
) STRICT;
CREATE TABLE assignments (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  provider_id TEXT NOT NULL REFERENCES providers(id),
  schedule_revision INTEGER NOT NULL CHECK (schedule_revision > 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  state TEXT NOT NULL CHECK (state IN ('offered','accepted','declined','cancelled_by_provider',
    'unassigned_unresponsive','superseded','completed')),
  offered_at TEXT NOT NULL,
  accepted_at TEXT,
  ended_at TEXT,
  end_reason_code TEXT,
  customer_visible_reason TEXT,
  eta_at TEXT,
  eta_revision INTEGER NOT NULL DEFAULT 0 CHECK (eta_revision >= 0),
  check_in_response_at TEXT,
  arrival_reported_at TEXT,
  UNIQUE (id, booking_id),
  UNIQUE (id, booking_id, provider_id),
  CHECK (state NOT IN ('declined','cancelled_by_provider') OR (
    length(trim(coalesce(end_reason_code,''))) > 0 AND
    length(trim(coalesce(customer_visible_reason,''))) > 0))
) STRICT;
CREATE UNIQUE INDEX one_active_assignment ON assignments(booking_id)
  WHERE state IN ('offered','accepted');
CREATE TABLE reservations (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  assignment_id TEXT NOT NULL,
  provider_id TEXT NOT NULL REFERENCES providers(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
  status TEXT NOT NULL CHECK (status IN ('active','released')),
  FOREIGN KEY (assignment_id, booking_id, provider_id)
    REFERENCES assignments(id, booking_id, provider_id)
) STRICT;
CREATE INDEX provider_capacity ON reservations(provider_id, starts_at, ends_at)
  WHERE status = 'active';
CREATE TRIGGER reject_capacity_overlap_insert BEFORE INSERT ON reservations
  WHEN NEW.status = 'active'
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CAPACITY_CONFLICT') WHERE EXISTS (
    SELECT 1 FROM reservations WHERE provider_id = NEW.provider_id AND status = 'active'
      AND starts_at < NEW.ends_at AND ends_at > NEW.starts_at);
END;
CREATE TRIGGER reject_capacity_overlap_update BEFORE UPDATE ON reservations
  WHEN NEW.status = 'active'
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CAPACITY_CONFLICT') WHERE EXISTS (
    SELECT 1 FROM reservations WHERE id != NEW.id AND provider_id = NEW.provider_id
      AND status = 'active' AND starts_at < NEW.ends_at AND ends_at > NEW.starts_at);
END;
CREATE TABLE check_in_cycles (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  assignment_id TEXT NOT NULL,
  schedule_revision INTEGER NOT NULL CHECK (schedule_revision > 0),
  first_prompt_at TEXT NOT NULL,
  required_at TEXT NOT NULL,
  reminder_at TEXT NOT NULL,
  escalation_at TEXT NOT NULL,
  responded_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('not_requested','pending','on_time','delayed','closed')),
  FOREIGN KEY (assignment_id, booking_id) REFERENCES assignments(id, booking_id),
  UNIQUE (assignment_id, schedule_revision)
) STRICT;
CREATE TABLE scheduled_jobs (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES check_in_cycles(id),
  stage TEXT NOT NULL,
  due_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','running','succeeded','cancelled','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  executed_at TEXT,
  UNIQUE (cycle_id, stage)
) STRICT;
CREATE INDEX due_jobs ON scheduled_jobs(state, due_at);
CREATE TABLE call_attempts (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES check_in_cycles(id),
  sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 3),
  scheduled_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('scheduled','ringing','unanswered','answered','busy','failed','cancelled')),
  simulated INTEGER NOT NULL CHECK (simulated IN (0,1)),
  UNIQUE (cycle_id, sequence)
) STRICT;
CREATE TABLE replacement_searches (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  schedule_revision INTEGER NOT NULL CHECK (schedule_revision > 0),
  source_assignment_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  state TEXT NOT NULL CHECK (state IN ('open','assigned','cancelled','expired')),
  opened_at TEXT NOT NULL,
  window_end_at TEXT NOT NULL,
  FOREIGN KEY (source_assignment_id, booking_id) REFERENCES assignments(id, booking_id)
) STRICT;
CREATE UNIQUE INDEX one_open_search ON replacement_searches(booking_id) WHERE state = 'open';
CREATE TABLE replacement_offers (
  id TEXT PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES replacement_searches(id),
  provider_id TEXT NOT NULL REFERENCES providers(id),
  proposed_arrival_at TEXT NOT NULL,
  proposed_end_at TEXT NOT NULL CHECK (proposed_end_at > proposed_arrival_at),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  state TEXT NOT NULL CHECK (state IN ('open','accepted','declined','expired','withdrawn')),
  expires_at TEXT NOT NULL,
  UNIQUE (search_id, provider_id)
) STRICT;
CREATE UNIQUE INDEX one_winning_offer ON replacement_offers(search_id) WHERE state = 'accepted';
CREATE TABLE customer_decisions (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  assignment_id TEXT,
  schedule_revision INTEGER NOT NULL CHECK (schedule_revision > 0),
  eta_revision INTEGER,
  type TEXT NOT NULL CHECK (type IN ('wait_for_eta','keep_open_eta_unknown','reschedule','cancel','start_service_now')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (assignment_id, booking_id) REFERENCES assignments(id, booking_id)
) STRICT;
CREATE TABLE support_requests (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  customer_id TEXT NOT NULL REFERENCES users(id),
  channel TEXT NOT NULL CHECK (channel IN ('human_chat','human_callback')),
  state TEXT NOT NULL CHECK (state IN ('requested','queued','connected','callback_requested','closed','failed')),
  simulated INTEGER NOT NULL CHECK (simulated IN (0,1)),
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE domain_events (
  id TEXT PRIMARY KEY,
  booking_id TEXT REFERENCES bookings(id),
  aggregate_version INTEGER NOT NULL CHECK (aggregate_version > 0),
  actor TEXT NOT NULL CHECK (actor IN ('customer','professional','system','demo_operator')),
  actor_id TEXT,
  simulated_actor_id TEXT,
  type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  recipient_user_id TEXT REFERENCES users(id),
  recipient_provider_id TEXT REFERENCES providers(id),
  booking_id TEXT REFERENCES bookings(id),
  event_id TEXT NOT NULL REFERENCES domain_events(id),
  type TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  delivery_state TEXT NOT NULL CHECK (delivery_state IN ('queued','inbox_delivered','failed')),
  read_at TEXT,
  CHECK ((recipient_user_id IS NOT NULL) != (recipient_provider_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX unique_user_notification ON notifications(event_id, type, recipient_user_id)
  WHERE recipient_user_id IS NOT NULL;
CREATE UNIQUE INDEX unique_provider_notification ON notifications(event_id, type, recipient_provider_id)
  WHERE recipient_provider_id IS NOT NULL;
CREATE TABLE notification_outbox (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL UNIQUE REFERENCES notifications(id),
  state TEXT NOT NULL CHECK (state IN ('pending','delivering','delivered','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL,
  last_error TEXT
) STRICT;
CREATE TABLE idempotency_records (
  actor_scope TEXT NOT NULL,
  command TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result TEXT NOT NULL CHECK (json_valid(result)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_scope, command, key)
) STRICT;
CREATE TABLE demo_clock (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  mode TEXT NOT NULL CHECK (mode IN ('wall','controlled')),
  now_at TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0)
) STRICT;
