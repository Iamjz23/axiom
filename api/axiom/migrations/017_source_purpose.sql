-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- DATA-3: every source states why it was collected, where it applies, who
-- owns it and when it must be refreshed. Text in a notebook without that
-- context cannot support a claim about a period or a place.
ALTER TABLE sources ADD COLUMN purpose TEXT;
ALTER TABLE sources ADD COLUMN region TEXT;
ALTER TABLE sources ADD COLUMN applicable_period TEXT;
ALTER TABLE sources ADD COLUMN owner_role TEXT;
ALTER TABLE sources ADD COLUMN refresh_policy TEXT;

-- Many-to-many object links: one event can identify several business objects
-- (a shipment handling event covering two orders), and one object can be seen
-- by several events. The link table is the grain, not a duplicated event.
CREATE TABLE event_objects (
  event_id TEXT NOT NULL REFERENCES case_events(id) ON DELETE CASCADE,
  import_id TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_key TEXT NOT NULL,
  relationship TEXT NOT NULL DEFAULT 'involves',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (event_id, object_type, object_key)
) STRICT;

CREATE INDEX event_objects_by_object ON event_objects(object_type, object_key);
