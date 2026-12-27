-- 001_initial_schema.sql
-- Normalized PostgreSQL schema for Krikbuzz Live

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  email TEXT NOT NULL UNIQUE CHECK (
    email = lower(btrim(email))
    AND char_length(email) BETWEEN 3 AND 254
  ),
  password_hash TEXT NOT NULL CHECK (char_length(password_hash) > 0),
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE matches (
  id TEXT PRIMARY KEY CHECK (char_length(btrim(id)) BETWEEN 1 AND 64),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) > 0),
  team_a TEXT NOT NULL CHECK (char_length(btrim(team_a)) > 0),
  team_b TEXT NOT NULL CHECK (char_length(btrim(team_b)) > 0),
  format TEXT NOT NULL CHECK (char_length(btrim(format)) BETWEEN 1 AND 20),
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('scheduled', 'live', 'completed')),
  current_cycle_id UUID,
  -- 32-bit signed INTEGER stays well within JS Number.MAX_SAFE_INTEGER and pg returns it as a JS number.
  last_sequence_number INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence_number >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (team_a <> team_b)
);

CREATE TABLE match_cycles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE RESTRICT,
  cycle_number INTEGER NOT NULL CHECK (cycle_number >= 1),
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'completed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  winner_team TEXT,
  result_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, cycle_number),
  UNIQUE (match_id, id),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);

ALTER TABLE matches
  ADD CONSTRAINT matches_current_cycle_fk
  FOREIGN KEY (id, current_cycle_id)
  REFERENCES match_cycles(match_id, id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE players (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  team_name TEXT NOT NULL CHECK (char_length(btrim(team_name)) > 0),
  player_name TEXT NOT NULL CHECK (char_length(btrim(player_name)) > 0),
  batting_order SMALLINT CHECK (batting_order IS NULL OR batting_order BETWEEN 1 AND 11),
  role_hint TEXT NOT NULL DEFAULT 'all_rounder' CHECK (
    role_hint IN ('batsman', 'bowler', 'all_rounder', 'wicket_keeper')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, team_name, player_name),
  UNIQUE (match_id, team_name, batting_order),
  UNIQUE (match_id, id)
);

CREATE TABLE innings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE RESTRICT,
  match_cycle_id UUID NOT NULL,
  innings_number SMALLINT NOT NULL CHECK (innings_number IN (1, 2)),
  batting_team TEXT NOT NULL CHECK (char_length(btrim(batting_team)) > 0),
  bowling_team TEXT NOT NULL CHECK (char_length(btrim(bowling_team)) > 0),
  total_runs INTEGER NOT NULL DEFAULT 0 CHECK (total_runs >= 0),
  wickets SMALLINT NOT NULL DEFAULT 0 CHECK (wickets BETWEEN 0 AND 10),
  legal_balls INTEGER NOT NULL DEFAULT 0 CHECK (legal_balls >= 0),
  max_overs SMALLINT NOT NULL DEFAULT 20 CHECK (max_overs > 0),
  target_runs INTEGER CHECK (target_runs IS NULL OR target_runs > 0),
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (
    status IN ('pending', 'in_progress', 'completed')
  ),
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (match_id, match_cycle_id)
    REFERENCES match_cycles(match_id, id)
    ON DELETE RESTRICT,
  UNIQUE (match_cycle_id, innings_number),
  UNIQUE (match_id, match_cycle_id, id),
  UNIQUE (match_cycle_id, id),
  CHECK (batting_team <> bowling_team),
  CHECK (legal_balls <= max_overs * 6),
  CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at)
);

CREATE TABLE overs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  innings_id UUID NOT NULL REFERENCES innings(id) ON DELETE RESTRICT,
  -- 1-based over number (1..max_overs)
  over_number SMALLINT NOT NULL CHECK (over_number >= 1),
  total_runs INTEGER NOT NULL DEFAULT 0 CHECK (total_runs >= 0),
  legal_deliveries SMALLINT NOT NULL DEFAULT 0 CHECK (legal_deliveries BETWEEN 0 AND 6),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'in_progress', 'completed')
  ),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (innings_id, over_number),
  UNIQUE (innings_id, id),
  CHECK (completed_at IS NULL OR started_at IS NULL OR completed_at >= started_at),
  CHECK (status <> 'pending' OR (legal_deliveries = 0 AND total_runs = 0))
);

CREATE TABLE balls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE RESTRICT,
  match_cycle_id UUID NOT NULL,
  innings_id UUID NOT NULL,
  over_id UUID NOT NULL,
  sequence_number INTEGER NOT NULL CHECK (sequence_number >= 1),
  delivery_number SMALLINT NOT NULL CHECK (delivery_number >= 1),
  is_legal_delivery BOOLEAN NOT NULL,
  batsman_id UUID NOT NULL,
  bowler_id UUID NOT NULL,
  bat_runs SMALLINT NOT NULL DEFAULT 0 CHECK (bat_runs >= 0),
  extra_runs SMALLINT NOT NULL DEFAULT 0 CHECK (extra_runs >= 0),
  extra_type TEXT CHECK (
    extra_type IS NULL OR extra_type IN ('wide', 'no_ball', 'bye', 'leg_bye')
  ),
  total_runs SMALLINT NOT NULL CHECK (total_runs >= 0),
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  dismissed_player_id UUID,
  dismissal_type TEXT CHECK (
    dismissal_type IS NULL
    OR dismissal_type IN ('bowled', 'caught', 'lbw', 'run_out', 'stumped', 'hit_wicket')
  ),
  is_bowler_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  score_runs INTEGER NOT NULL CHECK (score_runs >= 0),
  score_wickets SMALLINT NOT NULL CHECK (score_wickets BETWEEN 0 AND 10),
  score_legal_balls INTEGER NOT NULL CHECK (score_legal_balls >= 0),
  ai_commentary TEXT,
  commentary_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    commentary_status IN ('pending', 'processing', 'completed', 'failed')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (match_id, match_cycle_id, innings_id)
    REFERENCES innings(match_id, match_cycle_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (innings_id, over_id)
    REFERENCES overs(innings_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (match_id, batsman_id)
    REFERENCES players(match_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (match_id, bowler_id)
    REFERENCES players(match_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (match_id, dismissed_player_id)
    REFERENCES players(match_id, id)
    ON DELETE RESTRICT,
  UNIQUE (match_id, sequence_number),
  CHECK (batsman_id <> bowler_id),
  CHECK (total_runs = bat_runs + extra_runs),
  CHECK (
    (extra_type IS NULL AND extra_runs = 0)
    OR (extra_type IS NOT NULL AND extra_runs > 0)
  ),
  CHECK (
    (extra_type IN ('wide', 'no_ball') AND is_legal_delivery = FALSE)
    OR ((extra_type IS NULL OR extra_type IN ('bye', 'leg_bye')) AND is_legal_delivery = TRUE)
  ),
  CHECK (
    (
      is_wicket = FALSE
      AND dismissed_player_id IS NULL
      AND dismissal_type IS NULL
      AND is_bowler_wicket = FALSE
    )
    OR (
      is_wicket = TRUE
      AND dismissed_player_id IS NOT NULL
      AND dismissal_type IS NOT NULL
    )
  ),
  CHECK (is_bowler_wicket = FALSE OR dismissal_type <> 'run_out')
);

CREATE TABLE predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_cycle_id UUID NOT NULL,
  innings_id UUID NOT NULL,
  over_id UUID NOT NULL,
  predicted_bucket TEXT NOT NULL CHECK (predicted_bucket IN ('0-5', '6-10', '11+')),
  actual_bucket TEXT CHECK (
    actual_bucket IS NULL OR actual_bucket IN ('0-5', '6-10', '11+')
  ),
  points SMALLINT CHECK (points IS NULL OR points IN (0, 3, 10)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ,
  FOREIGN KEY (match_cycle_id, innings_id)
    REFERENCES innings(match_cycle_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (innings_id, over_id)
    REFERENCES overs(innings_id, id)
    ON DELETE RESTRICT,
  UNIQUE (user_id, over_id),
  CHECK (
    (settled_at IS NULL AND actual_bucket IS NULL AND points IS NULL)
    OR (settled_at IS NOT NULL AND actual_bucket IS NOT NULL AND points IS NOT NULL)
  )
);

CREATE TABLE chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_text TEXT NOT NULL CHECK (char_length(btrim(message_text)) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE innings_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  innings_id UUID NOT NULL UNIQUE REFERENCES innings(id) ON DELETE CASCADE,
  summary_text TEXT,
  highlights JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(highlights) = 'array'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'completed', 'failed')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Non-redundant query indexes
-- Note: (match_id, sequence_number) replay queries use the UNIQUE (match_id, sequence_number) index on balls.
CREATE INDEX idx_balls_innings_sequence
  ON balls (innings_id, sequence_number);

CREATE INDEX idx_balls_over_delivery
  ON balls (over_id, delivery_number);

CREATE INDEX idx_balls_cycle_batsman
  ON balls (match_cycle_id, batsman_id);

CREATE INDEX idx_balls_cycle_bowler
  ON balls (match_cycle_id, bowler_id);

CREATE INDEX idx_balls_pending_commentary
  ON balls (created_at, id)
  WHERE commentary_status IN ('pending', 'processing');

CREATE INDEX idx_predictions_over_settled
  ON predictions (over_id, settled_at);

CREATE INDEX idx_predictions_cycle_user_points
  ON predictions (match_cycle_id, user_id, points)
  WHERE settled_at IS NOT NULL;

CREATE INDEX idx_chat_messages_match_created
  ON chat_messages (match_id, created_at DESC, id DESC);

CREATE INDEX idx_chat_messages_user_created
  ON chat_messages (user_id, created_at DESC);
