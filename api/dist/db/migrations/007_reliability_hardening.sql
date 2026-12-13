-- Failed scheduler transitions roll back independently and retain a retry deadline.
ALTER TABLE scheduled_jobs ADD COLUMN retry_at TEXT;
CREATE INDEX retryable_jobs ON scheduled_jobs(state, retry_at, due_at);
