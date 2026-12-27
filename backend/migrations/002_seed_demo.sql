-- 002_seed_demo.sql
-- Seed the initial demo match, 22 fictional players, cycle 1, innings 1, and pending over 1.

INSERT INTO matches (id, title, team_a, team_b, format, status, last_sequence_number)
VALUES ('demo', 'India vs Australia', 'India', 'Australia', 'T20', 'live', 0)
ON CONFLICT (id) DO NOTHING;

INSERT INTO match_cycles (id, match_id, cycle_number, status)
VALUES (
  '10000000-0000-4000-8000-000000000001',
  'demo',
  1,
  'live'
)
ON CONFLICT (match_id, cycle_number) DO NOTHING;

UPDATE matches
SET current_cycle_id = '10000000-0000-4000-8000-000000000001',
    updated_at = NOW()
WHERE id = 'demo'
  AND current_cycle_id IS NULL;

INSERT INTO players (id, match_id, team_name, player_name, batting_order, role_hint)
VALUES
  -- India (11 fictional players)
  ('40000000-0000-4000-8000-000000000001', 'demo', 'India', 'Aarav Sharma', 1, 'batsman'),
  ('40000000-0000-4000-8000-000000000002', 'demo', 'India', 'Vikram Nair', 2, 'batsman'),
  ('40000000-0000-4000-8000-000000000003', 'demo', 'India', 'Rohan Verma', 3, 'batsman'),
  ('40000000-0000-4000-8000-000000000004', 'demo', 'India', 'Karthik Iyer', 4, 'wicket_keeper'),
  ('40000000-0000-4000-8000-000000000005', 'demo', 'India', 'Siddharth Rao', 5, 'batsman'),
  ('40000000-0000-4000-8000-000000000006', 'demo', 'India', 'Arjun Kulkarni', 6, 'all_rounder'),
  ('40000000-0000-4000-8000-000000000007', 'demo', 'India', 'Devansh Patel', 7, 'all_rounder'),
  ('40000000-0000-4000-8000-000000000008', 'demo', 'India', 'Pranav Joshi', 8, 'bowler'),
  ('40000000-0000-4000-8000-000000000009', 'demo', 'India', 'Ishaan Deshmukh', 9, 'bowler'),
  ('40000000-0000-4000-8000-000000000010', 'demo', 'India', 'Nikhil Reddy', 10, 'bowler'),
  ('40000000-0000-4000-8000-000000000011', 'demo', 'India', 'Varun Menon', 11, 'bowler'),
  -- Australia (11 fictional players)
  ('40000000-0000-4000-8000-000000000101', 'demo', 'Australia', 'Liam Mercer', 1, 'batsman'),
  ('40000000-0000-4000-8000-000000000102', 'demo', 'Australia', 'Jack Thornton', 2, 'batsman'),
  ('40000000-0000-4000-8000-000000000103', 'demo', 'Australia', 'Noah Hargreaves', 3, 'batsman'),
  ('40000000-0000-4000-8000-000000000104', 'demo', 'Australia', 'Ethan Gallagher', 4, 'wicket_keeper'),
  ('40000000-0000-4000-8000-000000000105', 'demo', 'Australia', 'Lucas Whitaker', 5, 'batsman'),
  ('40000000-0000-4000-8000-000000000106', 'demo', 'Australia', 'Sam Brennan', 6, 'all_rounder'),
  ('40000000-0000-4000-8000-000000000107', 'demo', 'Australia', 'Cooper Lawson', 7, 'all_rounder'),
  ('40000000-0000-4000-8000-000000000108', 'demo', 'Australia', 'Toby Callahan', 8, 'bowler'),
  ('40000000-0000-4000-8000-000000000109', 'demo', 'Australia', 'Max McAllister', 9, 'bowler'),
  ('40000000-0000-4000-8000-000000000110', 'demo', 'Australia', 'Owen Sinclair', 10, 'bowler'),
  ('40000000-0000-4000-8000-000000000111', 'demo', 'Australia', 'Dylan Brooks', 11, 'bowler')
ON CONFLICT (match_id, team_name, player_name) DO NOTHING;

INSERT INTO innings (
  id,
  match_id,
  match_cycle_id,
  innings_number,
  batting_team,
  bowling_team,
  total_runs,
  wickets,
  legal_balls,
  max_overs,
  target_runs,
  status,
  started_at
)
VALUES (
  '20000000-0000-4000-8000-000000000001',
  'demo',
  '10000000-0000-4000-8000-000000000001',
  1,
  'India',
  'Australia',
  0,
  0,
  0,
  20,
  NULL,
  'in_progress',
  NOW()
)
ON CONFLICT (match_cycle_id, innings_number) DO NOTHING;

INSERT INTO overs (
  id,
  innings_id,
  over_number,
  total_runs,
  legal_deliveries,
  status
)
VALUES (
  '30000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001',
  1,
  0,
  0,
  'pending'
)
ON CONFLICT (innings_id, over_number) DO NOTHING;
