import { query } from '../config/database.js';
import type { SerializedBallEvent } from '../simulator/events.js';
import {
  createScoreSnapshot,
  type DismissalType,
  type ExtraType,
  type ScoreSnapshot,
} from '../simulator/index.js';

export interface CommentaryTaskContext {
  ballId: string;
  matchId: string;
  seq: number;
  cycleNumber: number;
  inningsNumber: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  targetRuns: number | null;
  inningsCompleted: boolean;
  overNumber: number;
  deliveryNumber: number;
  overCompleted: boolean;
  batsmanName: string;
  bowlerName: string;
  dismissedPlayerName: string | null;
  batRuns: number;
  extraRuns: number;
  extraType: ExtraType | null;
  totalRuns: number;
  isLegalDelivery: boolean;
  isWicket: boolean;
  dismissalType: DismissalType | null;
  isFreeHitBall: boolean;
  score: ScoreSnapshot;
  matchCompleted: boolean;
  resultSummary: string | null;
}

export interface SaveCommentaryResultParams {
  ballId: string;
  commentary: string;
  status: 'completed' | 'failed';
}

export interface CommentaryRepository {
  claimBallForProcessing(ballId: string): Promise<boolean>;
  saveCommentaryResult(params: SaveCommentaryResultParams): Promise<boolean>;
  recoverPendingTasks(limit: number): Promise<CommentaryTaskContext[]>;
}

interface PendingBallRow {
  ball_id: string;
  match_id: string;
  sequence_number: number;
  cycle_number: number;
  cycle_status: 'live' | 'completed';
  result_summary: string | null;
  innings_number: 1 | 2;
  batting_team: string;
  bowling_team: string;
  target_runs: number | null;
  innings_status: 'pending' | 'in_progress' | 'completed';
  over_number: number;
  over_status: 'pending' | 'in_progress' | 'completed';
  delivery_number: number;
  batsman_name: string;
  bowler_name: string;
  dismissed_player_name: string | null;
  bat_runs: number;
  extra_runs: number;
  extra_type: ExtraType | null;
  total_runs: number;
  is_legal_delivery: boolean;
  is_wicket: boolean;
  dismissal_type: DismissalType | null;
  score_runs: number;
  score_wickets: number;
  score_legal_balls: number;
}

/**
 * Build grounded commentary task context directly from a committed ball event.
 */
export function buildCommentaryContextFromBallEvent(
  event: SerializedBallEvent,
): CommentaryTaskContext {
  return {
    ballId: event.delivery.ballId,
    matchId: event.matchId,
    seq: event.seq,
    cycleNumber: event.cycle.number,
    inningsNumber: event.innings.number,
    battingTeam: event.innings.battingTeam,
    bowlingTeam: event.innings.bowlingTeam,
    targetRuns: event.innings.targetRuns,
    inningsCompleted: event.innings.completed,
    overNumber: event.delivery.overNumber,
    deliveryNumber: event.delivery.deliveryNumber,
    overCompleted: event.delivery.overCompleted,
    batsmanName: event.delivery.batsmanName,
    bowlerName: event.delivery.bowlerName,
    dismissedPlayerName: event.delivery.dismissedPlayerName,
    batRuns: event.delivery.outcome.batRuns,
    extraRuns: event.delivery.outcome.extraRuns,
    extraType: event.delivery.outcome.extraType,
    totalRuns: event.delivery.outcome.totalRuns,
    isLegalDelivery: event.delivery.outcome.isLegalDelivery,
    isWicket: event.delivery.outcome.isWicket,
    dismissalType: event.delivery.outcome.dismissalType,
    isFreeHitBall: event.delivery.outcome.isFreeHitBall,
    score: event.score,
    matchCompleted: event.matchCompleted,
    resultSummary: event.matchResult?.summary ?? null,
  };
}

export const postgresCommentaryRepository: CommentaryRepository = {
  async claimBallForProcessing(ballId: string): Promise<boolean> {
    const result = await query<{ id: string }>(
      `UPDATE balls
       SET commentary_status = 'processing'
       WHERE id = $1
         AND commentary_status = 'pending'
       RETURNING id`,
      [ballId],
    );
    return result.rows.length > 0;
  },

  async saveCommentaryResult({
    ballId,
    commentary,
    status,
  }: SaveCommentaryResultParams): Promise<boolean> {
    const result = await query<{ id: string }>(
      `UPDATE balls
       SET ai_commentary = $2,
           commentary_status = $3
       WHERE id = $1
         AND commentary_status IN ('pending', 'processing')
       RETURNING id`,
      [ballId, commentary, status],
    );
    return result.rows.length > 0;
  },

  async recoverPendingTasks(limit: number): Promise<CommentaryTaskContext[]> {
    const safeLimit = Math.max(1, Math.min(Math.trunc(limit), 100));

    // Requeue interrupted in-flight rows from any prior unclean shutdown before selecting pending work.
    await query(
      `UPDATE balls
       SET commentary_status = 'pending'
       WHERE commentary_status = 'processing'`,
    );

    const result = await query<PendingBallRow>(
      `SELECT
         b.id AS ball_id,
         b.match_id,
         b.sequence_number,
         mc.cycle_number,
         mc.status AS cycle_status,
         mc.result_summary,
         i.innings_number,
         i.batting_team,
         i.bowling_team,
         i.target_runs,
         i.status AS innings_status,
         o.over_number,
         o.status AS over_status,
         b.delivery_number,
         bat.player_name AS batsman_name,
         bowl.player_name AS bowler_name,
         dis.player_name AS dismissed_player_name,
         b.bat_runs,
         b.extra_runs,
         b.extra_type,
         b.total_runs,
         b.is_legal_delivery,
         b.is_wicket,
         b.dismissal_type,
         b.score_runs,
         b.score_wickets,
         b.score_legal_balls
       FROM balls b
       INNER JOIN match_cycles mc ON mc.id = b.match_cycle_id
       INNER JOIN innings i ON i.id = b.innings_id
       INNER JOIN overs o ON o.id = b.over_id
       INNER JOIN players bat ON bat.id = b.batsman_id
       INNER JOIN players bowl ON bowl.id = b.bowler_id
       LEFT JOIN players dis ON dis.id = b.dismissed_player_id
       WHERE b.commentary_status = 'pending'
       ORDER BY b.created_at DESC, b.sequence_number DESC
       LIMIT $1`,
      [safeLimit],
    );

    return result.rows
      .slice()
      .reverse()
      .map((row) => {
        const overCompleted =
          row.over_status === 'completed' &&
          row.is_legal_delivery &&
          row.score_legal_balls > 0 &&
          row.score_legal_balls % 6 === 0;
        const inningsCompleted = row.innings_status === 'completed';
        const matchCompleted =
          row.innings_number === 2 && row.cycle_status === 'completed';

        return {
          ballId: row.ball_id,
          matchId: row.match_id,
          seq: row.sequence_number,
          cycleNumber: row.cycle_number,
          inningsNumber: row.innings_number,
          battingTeam: row.batting_team,
          bowlingTeam: row.bowling_team,
          targetRuns: row.target_runs,
          inningsCompleted,
          overNumber: row.over_number,
          deliveryNumber: row.delivery_number,
          overCompleted,
          batsmanName: row.batsman_name,
          bowlerName: row.bowler_name,
          dismissedPlayerName: row.dismissed_player_name,
          batRuns: row.bat_runs,
          extraRuns: row.extra_runs,
          extraType: row.extra_type,
          totalRuns: row.total_runs,
          isLegalDelivery: row.is_legal_delivery,
          isWicket: row.is_wicket,
          dismissalType: row.dismissal_type,
          isFreeHitBall: false,
          score: createScoreSnapshot(
            row.score_runs,
            row.score_wickets,
            row.score_legal_balls,
          ),
          matchCompleted,
          resultSummary: matchCompleted ? row.result_summary : null,
        };
      });
  },
};
