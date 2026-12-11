-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- W3b / value ledger and offers. The cash side of a buyer engagement stays in
-- commercial_artifacts (an invoice is not cash, a receipt is, a refund is its own
-- row); this adds the rest of the bridge: the external costs paid against the
-- engagement (each cites a source version), the operator's imputed labour (always
-- an assumption, its amount derived from minutes and a rate), and the buyer
-- experiments and offers of the business model. Money is whole minor units held
-- as digit text. A total is never stored: the ledger is read from these rows, and
-- a correction is a new row that names the one it corrects.

CREATE TABLE ledger_entries (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  engagement_id TEXT NOT NULL,
  entry_kind TEXT NOT NULL CHECK (entry_kind IN ('external_cost', 'imputed_labor')),
  category TEXT NOT NULL CHECK (length(trim(category)) > 0),
  amount_minor TEXT NOT NULL CHECK (
    length(amount_minor) BETWEEN 1 AND 15 AND amount_minor NOT GLOB '*[^0-9]*'
    AND (amount_minor = '0' OR amount_minor NOT GLOB '0*')),
  currency TEXT NOT NULL CHECK (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*'),
  incurred_on TEXT,
  evidence_source_id TEXT,
  labor_minutes INTEGER CHECK (labor_minutes IS NULL OR labor_minutes BETWEEN 0 AND 9999999),
  labor_rate_minor_per_hour INTEGER CHECK (
    labor_rate_minor_per_hour IS NULL OR labor_rate_minor_per_hour BETWEEN 0 AND 999999999),
  assumption_note TEXT,
  paid_costs_include_labor INTEGER CHECK (paid_costs_include_labor IS NULL OR paid_costs_include_labor = 0),
  supersedes_id TEXT,
  correction_reason TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, engagement_id) REFERENCES commercial_artifacts(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, evidence_source_id) REFERENCES sources(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES ledger_entries(blueprint_id, id),
  CHECK (entry_kind <> 'external_cost' OR (
    labor_minutes IS NULL AND labor_rate_minor_per_hour IS NULL
    AND assumption_note IS NULL AND paid_costs_include_labor IS NULL
    AND (evidence_source_id IS NOT NULL OR (amount_minor = '0' AND supersedes_id IS NOT NULL)))),
  CHECK (entry_kind <> 'imputed_labor' OR (
    labor_minutes IS NOT NULL AND labor_rate_minor_per_hour IS NOT NULL
    AND length(trim(COALESCE(assumption_note, ''))) > 0
    AND paid_costs_include_labor = 0
    AND CAST(amount_minor AS INTEGER) = (labor_minutes * labor_rate_minor_per_hour + 30) / 60)),
  CHECK (supersedes_id IS NOT NULL OR amount_minor <> '0'),
  CHECK ((supersedes_id IS NULL AND correction_reason IS NULL)
    OR (supersedes_id IS NOT NULL AND supersedes_id <> id
        AND length(trim(COALESCE(correction_reason, ''))) > 0))
) STRICT;

CREATE INDEX ledger_entries_by_engagement ON ledger_entries(engagement_id, created_at);
CREATE UNIQUE INDEX ledger_entries_one_successor
  ON ledger_entries(supersedes_id) WHERE supersedes_id IS NOT NULL;
-- One imputed-labour assumption per engagement; a changed one corrects it, so the
-- same hours can never be subtracted twice.
CREATE UNIQUE INDEX ledger_entries_one_labor
  ON ledger_entries(engagement_id) WHERE entry_kind = 'imputed_labor' AND supersedes_id IS NULL;

CREATE TRIGGER ledger_entries_engagement BEFORE INSERT ON ledger_entries
WHEN NOT EXISTS (
  SELECT 1 FROM commercial_artifacts h
  WHERE h.id = NEW.engagement_id AND h.blueprint_id = NEW.blueprint_id
    AND h.seq = 1 AND h.track = 'buyer')
BEGIN
  SELECT RAISE(ABORT, 'a ledger entry belongs to a buyer engagement of this notebook');
END;

-- Entries and payments of one engagement share one currency.
CREATE TRIGGER ledger_entries_currency BEFORE INSERT ON ledger_entries
WHEN EXISTS (
    SELECT 1 FROM commercial_artifacts e
    WHERE e.engagement_id = NEW.engagement_id AND e.currency IS NOT NULL AND e.currency <> NEW.currency)
  OR EXISTS (
    SELECT 1 FROM ledger_entries l
    WHERE l.engagement_id = NEW.engagement_id AND l.currency <> NEW.currency)
BEGIN
  SELECT RAISE(ABORT, 'ledger entries and payments of an engagement share one currency');
END;

CREATE TRIGGER commercial_artifacts_ledger_currency BEFORE INSERT ON commercial_artifacts
WHEN NEW.currency IS NOT NULL AND EXISTS (
  SELECT 1 FROM ledger_entries l
  WHERE l.engagement_id = NEW.engagement_id AND l.currency <> NEW.currency)
BEGIN
  SELECT RAISE(ABORT, 'ledger entries and payments of an engagement share one currency');
END;

-- A correction names an earlier entry of the same engagement and kind.
CREATE TRIGGER ledger_entries_supersede BEFORE INSERT ON ledger_entries
WHEN NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM ledger_entries p
  WHERE p.id = NEW.supersedes_id AND p.engagement_id = NEW.engagement_id
    AND p.entry_kind = NEW.entry_kind)
BEGIN
  SELECT RAISE(ABORT, 'a ledger correction names an earlier entry of the same engagement and kind');
END;

CREATE TRIGGER ledger_entries_no_update BEFORE UPDATE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'a ledger entry is append-only; record a correction that names it');
END;

CREATE TRIGGER ledger_entries_no_delete BEFORE DELETE ON ledger_entries
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a ledger entry is append-only; record a correction that names it');
END;

-- ------------------------------------------------------- buyer experiments, offers
-- One experiment per payer and paid unit. An offer that changes either opens a
-- separate experiment and says what it departed from; offers are compared only
-- inside one. A quoted fee is a proposal and never a collection.
CREATE TABLE buyer_experiments (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  payer TEXT NOT NULL CHECK (length(trim(payer)) > 0),
  paid_unit TEXT NOT NULL CHECK (length(trim(paid_unit)) > 0),
  payer_key TEXT NOT NULL CHECK (length(payer_key) > 0),
  paid_unit_key TEXT NOT NULL CHECK (length(paid_unit_key) > 0),
  opened_reason TEXT NOT NULL CHECK (opened_reason IN (
    'first', 'payer_changed', 'paid_unit_changed', 'payer_and_paid_unit_changed')),
  prior_experiment_id TEXT,
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  UNIQUE (blueprint_id, payer_key, paid_unit_key),
  FOREIGN KEY (blueprint_id, prior_experiment_id) REFERENCES buyer_experiments(blueprint_id, id),
  CHECK ((opened_reason = 'first') = (prior_experiment_id IS NULL))
) STRICT;

CREATE TRIGGER buyer_experiments_no_update BEFORE UPDATE ON buyer_experiments
BEGIN
  SELECT RAISE(ABORT, 'a buyer experiment is append-only; a changed payer opens another');
END;

CREATE TRIGGER buyer_experiments_no_delete BEFORE DELETE ON buyer_experiments
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a buyer experiment is append-only; a changed payer opens another');
END;

CREATE TABLE offer_records (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  experiment_id TEXT NOT NULL,
  shape TEXT NOT NULL CHECK (shape IN ('diagnostic', 'workflow_fix', 'recurring')),
  payer TEXT NOT NULL CHECK (length(trim(payer)) >= 2),
  paid_unit TEXT NOT NULL CHECK (length(trim(paid_unit)) >= 12),
  buyer_alternative TEXT NOT NULL CHECK (length(trim(buyer_alternative)) >= 12),
  switching_cost TEXT NOT NULL CHECK (length(trim(switching_cost)) >= 12),
  purchase_authority TEXT NOT NULL CHECK (length(trim(purchase_authority)) >= 12),
  quoted_scope TEXT NOT NULL CHECK (length(trim(quoted_scope)) >= 12),
  kill_question TEXT NOT NULL CHECK (length(trim(kill_question)) >= 12),
  fee_minor TEXT CHECK (
    fee_minor IS NULL
    OR (length(fee_minor) BETWEEN 1 AND 15 AND fee_minor NOT GLOB '*[^0-9]*'
        AND (fee_minor = '0' OR fee_minor NOT GLOB '0*'))),
  currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*')),
  engagement_id TEXT,
  supersedes_id TEXT,
  correction_reason TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, experiment_id) REFERENCES buyer_experiments(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, engagement_id) REFERENCES commercial_artifacts(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES offer_records(blueprint_id, id),
  CHECK ((fee_minor IS NULL) = (currency IS NULL)),
  CHECK ((supersedes_id IS NULL AND correction_reason IS NULL)
    OR (supersedes_id IS NOT NULL AND supersedes_id <> id
        AND length(trim(COALESCE(correction_reason, ''))) > 0))
) STRICT;

CREATE INDEX offer_records_by_experiment ON offer_records(experiment_id, created_at);
CREATE UNIQUE INDEX offer_records_one_successor
  ON offer_records(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER offer_records_engagement BEFORE INSERT ON offer_records
WHEN NEW.engagement_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM commercial_artifacts h
  WHERE h.id = NEW.engagement_id AND h.blueprint_id = NEW.blueprint_id
    AND h.seq = 1 AND h.track = 'buyer')
BEGIN
  SELECT RAISE(ABORT, 'an offer links a buyer engagement of this notebook');
END;

CREATE TRIGGER offer_records_no_update BEFORE UPDATE ON offer_records
BEGIN
  SELECT RAISE(ABORT, 'an offer record is append-only; record a correction that names it');
END;

CREATE TRIGGER offer_records_no_delete BEFORE DELETE ON offer_records
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an offer record is append-only; record a correction that names it');
END;
