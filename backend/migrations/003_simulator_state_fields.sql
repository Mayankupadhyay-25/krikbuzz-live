-- 003_simulator_state_fields.sql
-- Persist active crease state, free-hit flag, and assigned over bowler for restart recovery.

ALTER TABLE innings
  ADD COLUMN IF NOT EXISTS striker_id UUID,
  ADD COLUMN IF NOT EXISTS non_striker_id UUID,
  ADD COLUMN IF NOT EXISTS next_batsman_order SMALLINT NOT NULL DEFAULT 3 CHECK (next_batsman_order >= 3),
  ADD COLUMN IF NOT EXISTS is_free_hit BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE innings
  ADD CONSTRAINT innings_striker_player_fk
  FOREIGN KEY (match_id, striker_id)
  REFERENCES players(match_id, id)
  ON DELETE RESTRICT;

ALTER TABLE innings
  ADD CONSTRAINT innings_non_striker_player_fk
  FOREIGN KEY (match_id, non_striker_id)
  REFERENCES players(match_id, id)
  ON DELETE RESTRICT;

ALTER TABLE overs
  ADD COLUMN IF NOT EXISTS bowler_id UUID REFERENCES players(id) ON DELETE RESTRICT;

-- Backfill seeded demo innings 1 and over 1 if still uninitialized.
UPDATE innings
SET striker_id = '40000000-0000-4000-8000-000000000001',
    non_striker_id = '40000000-0000-4000-8000-000000000002',
    next_batsman_order = 3,
    is_free_hit = FALSE,
    updated_at = NOW()
WHERE id = '20000000-0000-4000-8000-000000000001'
  AND striker_id IS NULL;

UPDATE overs
SET bowler_id = '40000000-0000-4000-8000-000000000111',
    updated_at = NOW()
WHERE id = '30000000-0000-4000-8000-000000000001'
  AND bowler_id IS NULL;
