-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 12 to schema 13: parent/child object links.
--
-- Handbook section 4 line 191: "Store parent/child object relationships when one
-- application has multiple offers or one purchase order has multiple items."
-- Handbook section 5 line 266: "Use two object types linked by parent ID. A
-- second offer increases offer workload on an existing application ... Importing
-- interrelated views must preserve source event identity and prevent duplicate
-- aggregation."
--
-- The parent is a key, not a foreign key: the parent may live in a different
-- file (the application log and the offer view are separate imports), so a hard
-- reference would refuse a legitimate link that arrives later.

ALTER TABLE case_events ADD COLUMN parent_key TEXT;
ALTER TABLE case_events ADD COLUMN object_type TEXT NOT NULL DEFAULT 'case';

CREATE INDEX case_events_by_parent ON case_events(blueprint_id, parent_key);
