CREATE TABLE replacement_provider_settings (
  provider_id TEXT PRIMARY KEY REFERENCES providers(id),
  arrival_offset_minutes INTEGER NOT NULL DEFAULT 0 CHECK (arrival_offset_minutes >= 0),
  travel_minutes INTEGER NOT NULL DEFAULT 5 CHECK (travel_minutes >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
) STRICT;
