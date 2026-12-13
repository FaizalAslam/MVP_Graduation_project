-- Phase 4: durable scheduler metadata and an independently retryable inbox outbox.
ALTER TABLE check_in_cycles ADD COLUMN follow_up_required INTEGER NOT NULL DEFAULT 0 CHECK (follow_up_required IN (0,1));
ALTER TABLE call_attempts ADD COLUMN planned_outcome TEXT NOT NULL DEFAULT 'unanswered'
  CHECK (planned_outcome IN ('unanswered','answered','busy','failed'));
ALTER TABLE call_attempts ADD COLUMN stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0,1));
CREATE TABLE reliability_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  fail_inbox_delivery INTEGER NOT NULL DEFAULT 0 CHECK (fail_inbox_delivery IN (0,1))
) STRICT;
INSERT INTO reliability_settings(singleton) VALUES (1);
