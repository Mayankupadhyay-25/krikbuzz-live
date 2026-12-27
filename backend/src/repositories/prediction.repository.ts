import crypto from 'node:crypto';
import {
  query,
  type TransactionClient,
  withTransaction,
} from '../config/database.js';
import type {
  LeaderboardEntry,
  SettledPredictionRecord,
} from '../simulator/events.js';
import type { InningsStatus, OverStatus } from '../simulator/types.js';
import { AppError } from '../utils/errors.js';
import {
  calculatePredictionPoints,
  getActualBucket,
  type PredictionPoints,
} from '../utils/prediction.scoring.js';
import type { PredictionBucket } from '../utils/prediction.validation.js';

export type PredictionStatus = 'pending' | 'locked' | 'settled' | 'cancelled';

export interface PredictionRecord {
  id: string;
  matchId: string;
  cycleId: string;
  cycleNumber: number;
  inningsId: string;
  inningsNumber: 1 | 2;
  overId: string;
  overNumber: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  overStatus: OverStatus;
  actualBucket: PredictionBucket | null;
  points: PredictionPoints | null;
  createdAt: string;
  settledAt: string | null;
  cancelledAt: string | null;
}

export interface UserPredictionsResponse {
  matchId: string;
  cycleId: string | null;
  cycleNumber: number | null;
  activeInnings: {
    id: string;
    number: 1 | 2;
    maxOvers: number;
    status: InningsStatus;
  } | null;
  openOvers: number[];
  lockedOvers: number[];
  nextPredictableOver: number | null;
  predictions: PredictionRecord[];
}

export interface LeaderboardResponse {
  matchId: string;
  cycleId: string | null;
  cycleNumber: number | null;
  leaderboard: LeaderboardEntry[];
}

export interface SubmitPredictionInput {
  matchId: string;
  userId: string;
  inningsNumber: 1 | 2;
  overNumber: number;
  bucket: PredictionBucket;
}

export interface OverSettlementResult {
  actualBucket: PredictionBucket;
  settlements: SettledPredictionRecord[];
}

export interface PredictionRepository {
  submitPrediction(input: SubmitPredictionInput): Promise<PredictionRecord>;
  getUserPredictionsForMatch(
    matchId: string,
    userId: string,
  ): Promise<UserPredictionsResponse | null>;
  getLeaderboardForMatch(matchId: string): Promise<LeaderboardResponse | null>;
}

interface MatchLockRow {
  id: string;
  status: 'scheduled' | 'live' | 'completed';
  current_cycle_id: string | null;
}

interface CycleLockRow {
  id: string;
  cycle_number: number;
  status: 'live' | 'completed';
}

interface InningsLockRow {
  id: string;
  innings_number: 1 | 2;
  max_overs: number;
  status: InningsStatus;
}

interface OverLockRow {
  id: string;
  over_number: number;
  status: OverStatus;
  total_runs: number;
  legal_deliveries: number;
}

interface InsertedPredictionRow {
  id: string;
  predicted_bucket: PredictionBucket;
  actual_bucket: PredictionBucket | null;
  points: PredictionPoints | null;
  created_at: Date;
  settled_at: Date | null;
  cancelled_at: Date | null;
}

interface MatchCycleSummaryRow {
  id: string;
  current_cycle_id: string | null;
  cycle_number: number | null;
}

interface UserPredictionRow {
  id: string;
  match_cycle_id: string;
  cycle_number: number;
  innings_id: string;
  innings_number: 1 | 2;
  over_id: string;
  over_number: number;
  over_status: OverStatus;
  over_total_runs: number;
  over_legal_deliveries: number;
  over_has_balls: boolean;
  status: 'pending' | 'settled' | 'cancelled';
  predicted_bucket: PredictionBucket;
  actual_bucket: PredictionBucket | null;
  points: PredictionPoints | null;
  created_at: Date;
  settled_at: Date | null;
  cancelled_at: Date | null;
}

interface ActiveInningsRow {
  id: string;
  innings_number: 1 | 2;
  max_overs: number;
  status: InningsStatus;
}

interface InningsOverStatusRow {
  over_number: number;
  status: OverStatus;
  total_runs: number;
  legal_deliveries: number;
  has_balls: boolean;
}

interface SettledPredictionDbRow {
  id: string;
  user_id: string;
  predicted_bucket: PredictionBucket;
  actual_bucket: PredictionBucket;
  points: PredictionPoints;
}

interface LeaderboardDbRow {
  user_id: string;
  name: string;
  total_points: number;
  correct_predictions: number;
  settled_predictions: number;
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  if ((error as { code?: unknown }).code === '23505') {
    return true;
  }
  return error instanceof Error && error.message.includes('(code: 23505)');
}

/**
 * Execute prediction submission inside a transaction using the exact same lock hierarchy
 * as the simulator (matches -> match_cycles -> innings -> overs) to prevent deadlocks and races.
 */
export async function submitPredictionWithLock(
  client: TransactionClient,
  input: SubmitPredictionInput,
): Promise<PredictionRecord> {
  // 1. Lock match row
  const matchRes = await client.query<MatchLockRow>(
    `SELECT id, status, current_cycle_id
     FROM matches
     WHERE id = $1
     FOR UPDATE`,
    [input.matchId],
  );
  const matchRow = matchRes.rows[0];
  if (!matchRow) {
    throw AppError.notFound(`Match "${input.matchId}" not found`);
  }
  if (matchRow.status !== 'live' || !matchRow.current_cycle_id) {
    throw AppError.conflict('Match is not currently accepting predictions');
  }

  // 2. Lock active cycle row
  const cycleRes = await client.query<CycleLockRow>(
    `SELECT id, cycle_number, status
     FROM match_cycles
     WHERE id = $1
     FOR UPDATE`,
    [matchRow.current_cycle_id],
  );
  const cycleRow = cycleRes.rows[0];
  if (!cycleRow || cycleRow.status !== 'live') {
    throw AppError.conflict('Active match cycle is not accepting predictions');
  }

  // 3. Lock target innings row and ensure it is the active in-progress innings
  const inningsRes = await client.query<InningsLockRow>(
    `SELECT id, innings_number, max_overs, status
     FROM innings
     WHERE match_cycle_id = $1
       AND innings_number = $2
     FOR UPDATE`,
    [cycleRow.id, input.inningsNumber],
  );
  const inningsRow = inningsRes.rows[0];
  if (!inningsRow || inningsRow.status !== 'in_progress') {
    throw AppError.conflict(
      'Predictions are only allowed for the active in-progress innings',
    );
  }

  if (input.overNumber < 1 || input.overNumber > inningsRow.max_overs) {
    throw AppError.badRequest(
      `Over number must be between 1 and ${inningsRow.max_overs}`,
    );
  }

  // 4. Ensure pending over row exists without assigning a premature bowler, then lock it
  await client.query(
    `INSERT INTO overs (
       id, innings_id, over_number, total_runs, legal_deliveries, status, bowler_id
     ) VALUES ($1, $2, $3, 0, 0, 'pending', NULL)
     ON CONFLICT (innings_id, over_number) DO NOTHING`,
    [crypto.randomUUID(), inningsRow.id, input.overNumber],
  );

  const overRes = await client.query<OverLockRow>(
    `SELECT id, over_number, status, total_runs, legal_deliveries
     FROM overs
     WHERE innings_id = $1
       AND over_number = $2
     FOR UPDATE`,
    [inningsRow.id, input.overNumber],
  );
  const overRow = overRes.rows[0];
  if (!overRow) {
    throw new Error('Failed to lock target over');
  }

  // 5. Verify over has not started and has zero deliveries (including wides/no-balls)
  if (
    overRow.status !== 'pending' ||
    overRow.legal_deliveries > 0 ||
    overRow.total_runs > 0
  ) {
    throw AppError.conflict('Predictions are locked once the over has started');
  }

  const ballsRes = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM balls WHERE over_id = $1) AS exists`,
    [overRow.id],
  );
  if (ballsRes.rows[0]?.exists) {
    throw AppError.conflict(
      'Predictions are locked once the first delivery has occurred',
    );
  }

  // 6. Insert prediction (database UNIQUE (user_id, over_id) prevents concurrent duplicates)
  try {
    const insertRes = await client.query<InsertedPredictionRow>(
      `INSERT INTO predictions (
         id, user_id, match_cycle_id, innings_id, over_id, predicted_bucket, status
       ) VALUES ($1, $2, $3, $4, $5, $6, 'pending')
       RETURNING id, predicted_bucket, actual_bucket, points, created_at, settled_at, cancelled_at`,
      [
        crypto.randomUUID(),
        input.userId,
        cycleRow.id,
        inningsRow.id,
        overRow.id,
        input.bucket,
      ],
    );
    const created = insertRes.rows[0];
    if (!created) {
      throw new Error('Failed to persist prediction');
    }

    return {
      id: created.id,
      matchId: matchRow.id,
      cycleId: cycleRow.id,
      cycleNumber: cycleRow.cycle_number,
      inningsId: inningsRow.id,
      inningsNumber: inningsRow.innings_number,
      overId: overRow.id,
      overNumber: overRow.over_number,
      bucket: created.predicted_bucket,
      status: 'pending',
      overStatus: 'pending',
      actualBucket: created.actual_bucket,
      points: created.points,
      createdAt: created.created_at.toISOString(),
      settledAt: created.settled_at ? created.settled_at.toISOString() : null,
      cancelledAt: created.cancelled_at ? created.cancelled_at.toISOString() : null,
    };
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw AppError.conflict(
        'You have already submitted a prediction for this over',
      );
    }
    throw error;
  }
}

/**
 * Idempotently settle all pending predictions for a completed or partially played final over.
 */
export async function settleOverPredictions(
  client: TransactionClient,
  overId: string,
  overTotalRuns: number,
): Promise<OverSettlementResult> {
  const actualBucket = getActualBucket(overTotalRuns);
  const points05 = calculatePredictionPoints('0-5', actualBucket);
  const points610 = calculatePredictionPoints('6-10', actualBucket);
  const points11 = calculatePredictionPoints('11+', actualBucket);

  const res = await client.query<SettledPredictionDbRow>(
    `UPDATE predictions
     SET status = 'settled',
         actual_bucket = $2,
         points = CASE predicted_bucket
           WHEN '0-5' THEN $3::smallint
           WHEN '6-10' THEN $4::smallint
           ELSE $5::smallint
         END,
         settled_at = NOW()
     WHERE over_id = $1
       AND status = 'pending'
       AND settled_at IS NULL
     RETURNING id, user_id, predicted_bucket, actual_bucket, points`,
    [overId, actualBucket, points05, points610, points11],
  );

  return {
    actualBucket,
    settlements: res.rows.map((row) => ({
      predictionId: row.id,
      userId: row.user_id,
      predictedBucket: row.predicted_bucket,
      actualBucket: row.actual_bucket,
      points: row.points,
    })),
  };
}

/**
 * Cancel any remaining pending predictions in a completed innings for unplayed future overs.
 */
export async function cancelPendingInningsPredictions(
  client: TransactionClient,
  inningsId: string,
): Promise<string[]> {
  const res = await client.query<{ id: string }>(
    `UPDATE predictions
     SET status = 'cancelled',
         cancelled_at = NOW()
     WHERE innings_id = $1
       AND status = 'pending'
       AND settled_at IS NULL
       AND cancelled_at IS NULL
     RETURNING id`,
    [inningsId],
  );

  return res.rows.map((row) => row.id);
}

/**
 * Query deterministic cycle-scoped leaderboard rankings without exposing private user info.
 */
export async function queryCycleLeaderboard(
  queryable: { query: TransactionClient['query'] },
  cycleId: string,
): Promise<LeaderboardEntry[]> {
  const res = await queryable.query<LeaderboardDbRow>(
    `SELECT
       u.id AS user_id,
       u.name,
       COALESCE(SUM(p.points), 0)::int AS total_points,
       COUNT(*) FILTER (WHERE p.points = 10)::int AS correct_predictions,
       COUNT(*)::int AS settled_predictions
     FROM predictions p
     INNER JOIN users u ON u.id = p.user_id
     WHERE p.match_cycle_id = $1
       AND p.status = 'settled'
       AND p.settled_at IS NOT NULL
     GROUP BY u.id, u.name
     ORDER BY
       total_points DESC,
       correct_predictions DESC,
       settled_predictions DESC,
       u.id ASC`,
    [cycleId],
  );

  return res.rows.map((row, index) => ({
    rank: index + 1,
    userId: row.user_id,
    name: row.name,
    totalPoints: row.total_points,
    correctPredictions: row.correct_predictions,
    settledPredictions: row.settled_predictions,
  }));
}

function resolvePredictionStatus(row: UserPredictionRow): PredictionStatus {
  if (row.status === 'cancelled' || row.cancelled_at !== null) {
    return 'cancelled';
  }
  if (row.status === 'settled' || row.settled_at !== null) {
    return 'settled';
  }
  if (
    row.over_status !== 'pending' ||
    row.over_has_balls ||
    row.over_legal_deliveries > 0 ||
    row.over_total_runs > 0
  ) {
    return 'locked';
  }
  return 'pending';
}

export const postgresPredictionRepository: PredictionRepository = {
  async submitPrediction(input: SubmitPredictionInput): Promise<PredictionRecord> {
    return withTransaction((client) => submitPredictionWithLock(client, input));
  },

  async getUserPredictionsForMatch(
    matchId: string,
    userId: string,
  ): Promise<UserPredictionsResponse | null> {
    const matchRes = await query<MatchCycleSummaryRow>(
      `SELECT m.id, m.current_cycle_id, mc.cycle_number
       FROM matches m
       LEFT JOIN match_cycles mc ON mc.id = m.current_cycle_id
       WHERE m.id = $1`,
      [matchId],
    );
    const matchRow = matchRes.rows[0];
    if (!matchRow) {
      return null;
    }

    if (!matchRow.current_cycle_id || matchRow.cycle_number === null) {
      return {
        matchId: matchRow.id,
        cycleId: null,
        cycleNumber: null,
        activeInnings: null,
        openOvers: [],
        lockedOvers: [],
        nextPredictableOver: null,
        predictions: [],
      };
    }

    const [predictionsRes, activeInningsRes] = await Promise.all([
      query<UserPredictionRow>(
        `SELECT
           p.id,
           p.match_cycle_id,
           mc.cycle_number,
           p.innings_id,
           i.innings_number,
           p.over_id,
           o.over_number,
           o.status AS over_status,
           o.total_runs AS over_total_runs,
           o.legal_deliveries AS over_legal_deliveries,
           EXISTS (SELECT 1 FROM balls b WHERE b.over_id = o.id) AS over_has_balls,
           p.status,
           p.predicted_bucket,
           p.actual_bucket,
           p.points,
           p.created_at,
           p.settled_at,
           p.cancelled_at
         FROM predictions p
         INNER JOIN match_cycles mc ON mc.id = p.match_cycle_id
         INNER JOIN innings i ON i.id = p.innings_id
         INNER JOIN overs o ON o.id = p.over_id
         WHERE p.match_cycle_id = $1
           AND p.user_id = $2
         ORDER BY i.innings_number ASC, o.over_number ASC`,
        [matchRow.current_cycle_id, userId],
      ),
      query<ActiveInningsRow>(
        `SELECT id, innings_number, max_overs, status
         FROM innings
         WHERE match_cycle_id = $1
           AND status = 'in_progress'
         ORDER BY innings_number DESC
         LIMIT 1`,
        [matchRow.current_cycle_id],
      ),
    ]);

    const activeInningsRow = activeInningsRes.rows[0] ?? null;
    const openOvers: number[] = [];
    const lockedOvers: number[] = [];

    if (activeInningsRow) {
      const oversRes = await query<InningsOverStatusRow>(
        `SELECT
           o.over_number,
           o.status,
           o.total_runs,
           o.legal_deliveries,
           EXISTS (SELECT 1 FROM balls b WHERE b.over_id = o.id) AS has_balls
         FROM overs o
         WHERE o.innings_id = $1
         ORDER BY o.over_number ASC`,
        [activeInningsRow.id],
      );

      const overByNumber = new Map<number, InningsOverStatusRow>(
        oversRes.rows.map((o) => [o.over_number, o]),
      );

      for (let overNum = 1; overNum <= activeInningsRow.max_overs; overNum++) {
        const existing = overByNumber.get(overNum);
        const isLocked =
          existing !== undefined &&
          (existing.status !== 'pending' ||
            existing.has_balls ||
            existing.legal_deliveries > 0 ||
            existing.total_runs > 0);
        if (isLocked) {
          lockedOvers.push(overNum);
        } else {
          openOvers.push(overNum);
        }
      }
    }

    const predictions: PredictionRecord[] = predictionsRes.rows.map((row) => ({
      id: row.id,
      matchId: matchRow.id,
      cycleId: row.match_cycle_id,
      cycleNumber: row.cycle_number,
      inningsId: row.innings_id,
      inningsNumber: row.innings_number,
      overId: row.over_id,
      overNumber: row.over_number,
      bucket: row.predicted_bucket,
      status: resolvePredictionStatus(row),
      overStatus: row.over_status,
      actualBucket: row.actual_bucket,
      points: row.points,
      createdAt: row.created_at.toISOString(),
      settledAt: row.settled_at ? row.settled_at.toISOString() : null,
      cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    }));

    return {
      matchId: matchRow.id,
      cycleId: matchRow.current_cycle_id,
      cycleNumber: matchRow.cycle_number,
      activeInnings: activeInningsRow
        ? {
            id: activeInningsRow.id,
            number: activeInningsRow.innings_number,
            maxOvers: activeInningsRow.max_overs,
            status: activeInningsRow.status,
          }
        : null,
      openOvers,
      lockedOvers,
      nextPredictableOver: openOvers[0] ?? null,
      predictions,
    };
  },

  async getLeaderboardForMatch(matchId: string): Promise<LeaderboardResponse | null> {
    const matchRes = await query<MatchCycleSummaryRow>(
      `SELECT m.id, m.current_cycle_id, mc.cycle_number
       FROM matches m
       LEFT JOIN match_cycles mc ON mc.id = m.current_cycle_id
       WHERE m.id = $1`,
      [matchId],
    );
    const matchRow = matchRes.rows[0];
    if (!matchRow) {
      return null;
    }

    if (!matchRow.current_cycle_id || matchRow.cycle_number === null) {
      return {
        matchId: matchRow.id,
        cycleId: null,
        cycleNumber: null,
        leaderboard: [],
      };
    }

    const leaderboard = await queryCycleLeaderboard(
      { query },
      matchRow.current_cycle_id,
    );

    return {
      matchId: matchRow.id,
      cycleId: matchRow.current_cycle_id,
      cycleNumber: matchRow.cycle_number,
      leaderboard,
    };
  },
};
