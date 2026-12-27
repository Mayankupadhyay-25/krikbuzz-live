-- 004_prediction_cancellation.sql
-- Support explicit pending, settled, and cancelled prediction statuses for unplayed future overs.

ALTER TABLE predictions
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

UPDATE predictions
SET status = 'settled'
WHERE settled_at IS NOT NULL
  AND status = 'pending';

ALTER TABLE predictions
  ADD CONSTRAINT predictions_status_values_chk
  CHECK (status IN ('pending', 'settled', 'cancelled'));

ALTER TABLE predictions
  ADD CONSTRAINT predictions_status_consistency_chk
  CHECK (
    (
      status = 'pending'
      AND settled_at IS NULL
      AND cancelled_at IS NULL
      AND actual_bucket IS NULL
      AND points IS NULL
    )
    OR (
      status = 'settled'
      AND settled_at IS NOT NULL
      AND cancelled_at IS NULL
      AND actual_bucket IS NOT NULL
      AND points IS NOT NULL
    )
    OR (
      status = 'cancelled'
      AND cancelled_at IS NOT NULL
      AND settled_at IS NULL
      AND actual_bucket IS NULL
      AND points IS NULL
    )
  );

CREATE INDEX IF NOT EXISTS idx_predictions_over_pending
  ON predictions (over_id)
  WHERE status = 'pending';
