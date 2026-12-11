-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- W6c / D-72 (schema 35): one dated friction record and the information it bought.
--
-- The record is written as an observation, not a complaint: the actor, the case,
-- the task, the consequence and who paid are all named, the observation type is
-- one of four honest states, and the rival explanation stays standing. Permission
-- is a stored column, so a record cannot be invented without a named permitter.
--
-- The information purchase is stored as JSON because it is a read-once receipt:
-- its question, answerer, evidence cost, candidate answers with their stated
-- priors and the next action. The ranking and the three alternatives are derived
-- from these two facts, never stored as a second copy that could drift.
CREATE TABLE friction_records (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
  case_ref TEXT NOT NULL CHECK (length(trim(case_ref)) > 0),
  task TEXT NOT NULL CHECK (length(trim(task)) > 0),
  consequence TEXT NOT NULL CHECK (length(trim(consequence)) > 0),
  paid_by TEXT NOT NULL CHECK (length(trim(paid_by)) > 0),
  source_version TEXT NOT NULL CHECK (length(trim(source_version)) > 0),
  -- An ISO date or timestamp, as friction.FrictionRecord validates in Python.
  observed_on TEXT NOT NULL CHECK (
    length(observed_on) >= 10
    AND observed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'),
  observation_type TEXT NOT NULL CHECK (
    observation_type IN ('observed','reported','assumed','measured')),
  rival TEXT NOT NULL CHECK (length(trim(rival)) > 0),
  -- D-72: the observation is only recorded with the permission of a named person.
  permitted_by TEXT NOT NULL CHECK (length(trim(permitted_by)) > 0),
  purchases_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(purchases_json) AND json_type(purchases_json) = 'array'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id)
) STRICT;

CREATE INDEX friction_records_by_blueprint ON friction_records(blueprint_id, created_at);
