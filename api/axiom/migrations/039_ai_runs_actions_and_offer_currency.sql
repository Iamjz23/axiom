-- Migration 039: admit all eight served skills in ai_runs.action CHECK (removing
-- the PRAGMA ignore_check_constraints shim) and enforce one currency across
-- scoped_offer and signed_order as well as invoices, receipts and refunds.

CREATE TEMP TABLE ai_runs_old AS
SELECT request_id, blueprint_id, request_hash, action, budget_day, reserved_microusd, charged_microusd, status
FROM ai_runs;

DROP TABLE ai_runs;

CREATE TABLE ai_runs (
  request_id TEXT PRIMARY KEY,
  blueprint_id TEXT REFERENCES blueprints(id) ON DELETE SET NULL,
  request_hash TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('deconstruct','challenge','rewire','drill','battle-card','audit','stress','teach-defend')),
  budget_day TEXT NOT NULL,
  reserved_microusd INTEGER NOT NULL CHECK (reserved_microusd >= 0),
  charged_microusd INTEGER CHECK (charged_microusd >= 0),
  status TEXT NOT NULL CHECK (status IN ('reserved','uncertain','settled')),
  CHECK (status = 'settled' AND charged_microusd IS NOT NULL
      OR status <> 'settled' AND charged_microusd IS NULL)
) STRICT;

INSERT INTO ai_runs(request_id, blueprint_id, request_hash, action, budget_day, reserved_microusd, charged_microusd, status)
SELECT request_id, blueprint_id, request_hash, action, budget_day, reserved_microusd, charged_microusd, status
FROM ai_runs_old;

DROP TABLE ai_runs_old;
CREATE INDEX ai_runs_by_day ON ai_runs(budget_day);

DROP TRIGGER IF EXISTS commercial_artifacts_money;
CREATE TRIGGER commercial_artifacts_money BEFORE INSERT ON commercial_artifacts
WHEN (NEW.currency IS NOT NULL AND EXISTS (
    SELECT 1 FROM commercial_artifacts e
    WHERE e.engagement_id = NEW.engagement_id AND e.kind IN ('scoped_offer', 'signed_order', 'invoice', 'cash_receipt', 'refund')
      AND e.currency <> NEW.currency))
  OR (NEW.kind = 'refund' AND CAST(NEW.amount_minor AS INTEGER) > (
    SELECT COALESCE(SUM(CASE e.kind WHEN 'cash_receipt' THEN CAST(e.amount_minor AS INTEGER)
                                    WHEN 'refund' THEN -CAST(e.amount_minor AS INTEGER) END), 0)
    FROM commercial_artifacts e
    WHERE e.engagement_id = NEW.engagement_id AND e.kind IN ('cash_receipt', 'refund')))
BEGIN
  SELECT RAISE(ABORT, 'one currency per engagement, and a refund cannot exceed what was settled');
END;
