-- Phase 6: actual service times are separate from the promised schedule/history.
ALTER TABLE bookings ADD COLUMN service_started_at TEXT;
ALTER TABLE bookings ADD COLUMN service_completed_at TEXT;
CREATE TABLE recovery_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  support_available INTEGER NOT NULL DEFAULT 1 CHECK (support_available IN (0,1))
) STRICT;
INSERT INTO recovery_settings(singleton) VALUES (1);
CREATE INDEX booking_decision_revisions ON customer_decisions(booking_id, schedule_revision, assignment_id, eta_revision);
