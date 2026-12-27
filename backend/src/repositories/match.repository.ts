import { query } from '../config/database.js';
import {
  serializeBallEvent,
  type CommentaryStatus,
  type SerializedBallEvent,
} from '../simulator/events.js';
import {
  createScoreSnapshot,
  type BatsmanStats,
  type BowlerStats,
  type DismissalType,
  type ExtraType,
  type InningsStatus,
  type MatchResult,
  type OverStatus,
  type PlayerRoleHint,
  type ScoreSnapshot,
} from '../simulator/index.js';

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  format: string;
  status: 'scheduled' | 'live' | 'completed';
  currentCycleId: string | null;
  currentCycleNumber: number | null;
  currentInnings: {
    id: string;
    number: 1 | 2;
    battingTeam: string;
    bowlingTeam: string;
    status: InningsStatus;
    maxOvers: number;
  } | null;
  score: ScoreSnapshot | null;
  targetRuns: number | null;
  lastSequenceNumber: number;
}

export interface InningsScorecard {
  id: string;
  inningsNumber: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  status: InningsStatus;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  oversNotation: string;
  currentRunRate: number;
  maxOvers: number;
  targetRuns: number | null;
  batting: BatsmanStats[];
  bowling: BowlerStats[];
}

export interface MatchDetail {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  format: string;
  status: 'scheduled' | 'live' | 'completed';
  lastSequenceNumber: number;
  currentCycle: {
    id: string;
    number: number;
    status: 'live' | 'completed';
  } | null;
  currentInnings: {
    id: string;
    number: 1 | 2;
    battingTeam: string;
    bowlingTeam: string;
    status: InningsStatus;
    maxOvers: number;
    targetRuns: number | null;
    isFreeHit: boolean;
  } | null;
  currentOver: {
    id: string;
    number: number;
    totalRuns: number;
    legalDeliveries: number;
    status: OverStatus;
    bowlerId: string | null;
    bowlerName: string | null;
  } | null;
  score: ScoreSnapshot | null;
  targetRuns: number | null;
  activeBatsmen: {
    striker: BatsmanStats | null;
    nonStriker: BatsmanStats | null;
  };
  currentBowler: BowlerStats | null;
  scorecard: {
    innings: InningsScorecard[];
  };
  recentResult: {
    cycleNumber: number;
    winnerTeam: string | null;
    resultSummary: string | null;
    endedAt: string | null;
  } | null;
}

export interface ReplaySnapshot {
  highWaterMark: number;
  balls: SerializedBallEvent[];
}

export interface MatchRepository {
  listMatches(): Promise<MatchSummary[]>;
  getMatchDetail(matchId: string): Promise<MatchDetail | null>;
  matchExists(matchId: string): Promise<boolean>;
  getBallsSince(matchId: string, sinceSeq: number): Promise<SerializedBallEvent[]>;
  getReplaySnapshot(matchId: string, sinceSeq: number): Promise<ReplaySnapshot>;
}

interface MatchSummaryRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  format: string;
  status: 'scheduled' | 'live' | 'completed';
  last_sequence_number: number;
  current_cycle_id: string | null;
  current_cycle_number: number | null;
  innings_id: string | null;
  innings_number: 1 | 2 | null;
  batting_team: string | null;
  bowling_team: string | null;
  innings_status: InningsStatus | null;
  max_overs: number | null;
  total_runs: number | null;
  wickets: number | null;
  legal_balls: number | null;
  target_runs: number | null;
}

interface MatchDetailRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  format: string;
  status: 'scheduled' | 'live' | 'completed';
  last_sequence_number: number;
  current_cycle_id: string | null;
  cycle_number: number | null;
  cycle_status: 'live' | 'completed' | null;
}

interface PlayerRow {
  id: string;
  team_name: string;
  player_name: string;
  batting_order: number | null;
  role_hint: PlayerRoleHint;
}

interface InningsRow {
  id: string;
  innings_number: 1 | 2;
  batting_team: string;
  bowling_team: string;
  total_runs: number;
  wickets: number;
  legal_balls: number;
  max_overs: number;
  target_runs: number | null;
  status: InningsStatus;
  striker_id: string | null;
  non_striker_id: string | null;
  is_free_hit: boolean;
}

interface OverRow {
  id: string;
  innings_id: string;
  over_number: number;
  total_runs: number;
  legal_deliveries: number;
  status: OverStatus;
  bowler_id: string | null;
}

interface CycleBallStatsRow {
  innings_id: string;
  over_id: string;
  batsman_id: string;
  bowler_id: string;
  bat_runs: number;
  extra_runs: number;
  extra_type: ExtraType | null;
  total_runs: number;
  is_legal_delivery: boolean;
  is_wicket: boolean;
  dismissed_player_id: string | null;
  dismissal_type: DismissalType | null;
  is_bowler_wicket: boolean;
}

interface RecentResultRow {
  cycle_number: number;
  winner_team: string | null;
  result_summary: string | null;
  ended_at: Date | null;
}

interface BallHistoryRow {
  id: string;
  match_id: string;
  sequence_number: number;
  match_cycle_id: string;
  cycle_number: number;
  cycle_status: 'live' | 'completed';
  winner_team: string | null;
  result_summary: string | null;
  next_cycle_id: string | null;
  next_cycle_number: number | null;
  innings_id: string;
  innings_number: 1 | 2;
  batting_team: string;
  bowling_team: string;
  target_runs: number | null;
  innings_status: InningsStatus;
  over_id: string;
  over_number: number;
  over_status: OverStatus;
  delivery_number: number;
  is_legal_delivery: boolean;
  batsman_id: string;
  batsman_name: string;
  bowler_id: string;
  bowler_name: string;
  dismissed_player_id: string | null;
  dismissed_player_name: string | null;
  bat_runs: number;
  extra_runs: number;
  extra_type: ExtraType | null;
  total_runs: number;
  is_wicket: boolean;
  dismissal_type: DismissalType | null;
  is_bowler_wicket: boolean;
  score_runs: number;
  score_wickets: number;
  score_legal_balls: number;
  ai_commentary: string | null;
  commentary_status: CommentaryStatus;
  created_at: Date;
  over_last_seq: number;
  innings_last_seq: number;
  cycle_last_seq: number;
}

function buildInningsScorecard(
  innings: InningsRow,
  players: readonly PlayerRow[],
  overs: readonly OverRow[],
  balls: readonly CycleBallStatsRow[],
): InningsScorecard {
  const battingPlayers = players
    .filter((p) => p.team_name === innings.batting_team)
    .sort((a, b) => (a.batting_order ?? 99) - (b.batting_order ?? 99));
  const bowlingPlayers = players
    .filter((p) => p.team_name === innings.bowling_team)
    .sort((a, b) => (a.batting_order ?? 99) - (b.batting_order ?? 99));

  const batsmenMap = new Map<string, BatsmanStats>();
  for (const p of battingPlayers) {
    batsmenMap.set(p.id, {
      playerId: p.id,
      playerName: p.player_name,
      battingOrder: p.batting_order ?? 99,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      isOut: false,
      dismissalType: null,
    });
  }

  const bowlersMap = new Map<string, BowlerStats>();
  for (const p of bowlingPlayers) {
    bowlersMap.set(p.id, {
      playerId: p.id,
      playerName: p.player_name,
      legalDeliveries: 0,
      oversCompleted: 0,
      runsConceded: 0,
      wickets: 0,
      wides: 0,
      noBalls: 0,
    });
  }

  for (const ball of balls) {
    if (ball.innings_id !== innings.id) {
      continue;
    }

    const batsman = batsmenMap.get(ball.batsman_id);
    if (batsman) {
      batsman.runs += ball.bat_runs;
      batsman.ballsFaced += ball.extra_type === 'wide' ? 0 : 1;
      batsman.fours += ball.bat_runs === 4 ? 1 : 0;
      batsman.sixes += ball.bat_runs === 6 ? 1 : 0;
    }

    if (ball.is_wicket && ball.dismissed_player_id) {
      const dismissed = batsmenMap.get(ball.dismissed_player_id);
      if (dismissed) {
        dismissed.isOut = true;
        dismissed.dismissalType = ball.dismissal_type;
      }
    }

    const bowler = bowlersMap.get(ball.bowler_id);
    if (bowler) {
      bowler.legalDeliveries += ball.is_legal_delivery ? 1 : 0;
      bowler.runsConceded +=
        ball.extra_type === 'bye' || ball.extra_type === 'leg_bye'
          ? 0
          : ball.total_runs;
      bowler.wickets += ball.is_bowler_wicket ? 1 : 0;
      bowler.wides += ball.extra_type === 'wide' ? 1 : 0;
      bowler.noBalls += ball.extra_type === 'no_ball' ? 1 : 0;
    }
  }

  for (const over of overs) {
    if (
      over.innings_id === innings.id &&
      over.status === 'completed' &&
      over.bowler_id
    ) {
      const bowler = bowlersMap.get(over.bowler_id);
      if (bowler) {
        bowler.oversCompleted += 1;
      }
    }
  }

  const snapshot = createScoreSnapshot(
    innings.total_runs,
    innings.wickets,
    innings.legal_balls,
  );

  return {
    id: innings.id,
    inningsNumber: innings.innings_number,
    battingTeam: innings.batting_team,
    bowlingTeam: innings.bowling_team,
    status: innings.status,
    totalRuns: innings.total_runs,
    wickets: innings.wickets,
    legalBalls: innings.legal_balls,
    oversNotation: snapshot.oversNotation,
    currentRunRate: snapshot.currentRunRate,
    maxOvers: innings.max_overs,
    targetRuns: innings.target_runs,
    batting: Array.from(batsmenMap.values()),
    bowling: Array.from(bowlersMap.values()).filter(
      (b) => b.legalDeliveries > 0 || b.wides > 0 || b.noBalls > 0 || b.runsConceded > 0,
    ),
  };
}

const BALL_HISTORY_SELECT = `
  SELECT
    b.id,
    b.match_id,
    b.sequence_number,
    b.match_cycle_id,
    mc.cycle_number,
    mc.status AS cycle_status,
    mc.winner_team,
    mc.result_summary,
    next_mc.id AS next_cycle_id,
    next_mc.cycle_number AS next_cycle_number,
    b.innings_id,
    i.innings_number,
    i.batting_team,
    i.bowling_team,
    i.target_runs,
    i.status AS innings_status,
    b.over_id,
    o.over_number,
    o.status AS over_status,
    b.delivery_number,
    b.is_legal_delivery,
    b.batsman_id,
    bat.player_name AS batsman_name,
    b.bowler_id,
    bowl.player_name AS bowler_name,
    b.dismissed_player_id,
    dis.player_name AS dismissed_player_name,
    b.bat_runs,
    b.extra_runs,
    b.extra_type,
    b.total_runs,
    b.is_wicket,
    b.dismissal_type,
    b.is_bowler_wicket,
    b.score_runs,
    b.score_wickets,
    b.score_legal_balls,
    b.ai_commentary,
    b.commentary_status,
    b.created_at,
    MAX(b.sequence_number) OVER (PARTITION BY b.over_id) AS over_last_seq,
    MAX(b.sequence_number) OVER (PARTITION BY b.innings_id) AS innings_last_seq,
    MAX(b.sequence_number) OVER (PARTITION BY b.match_cycle_id) AS cycle_last_seq
  FROM balls b
  INNER JOIN match_cycles mc ON mc.id = b.match_cycle_id
  LEFT JOIN match_cycles next_mc
    ON next_mc.match_id = b.match_id
   AND next_mc.cycle_number = mc.cycle_number + 1
  INNER JOIN innings i ON i.id = b.innings_id
  INNER JOIN overs o ON o.id = b.over_id
  INNER JOIN players bat ON bat.id = b.batsman_id
  INNER JOIN players bowl ON bowl.id = b.bowler_id
  LEFT JOIN players dis ON dis.id = b.dismissed_player_id
`;

function mapBallHistoryRows(rows: readonly BallHistoryRow[]): SerializedBallEvent[] {
  return rows.map((row) => {
    const overCompleted =
      row.over_status === 'completed' &&
      row.sequence_number === row.over_last_seq &&
      row.is_legal_delivery &&
      row.score_legal_balls > 0 &&
      row.score_legal_balls % 6 === 0;
    const inningsCompleted =
      row.innings_status === 'completed' &&
      row.sequence_number === row.innings_last_seq;
    const matchCompleted =
      row.innings_number === 2 &&
      row.cycle_status === 'completed' &&
      row.sequence_number === row.cycle_last_seq;

    const matchResult: MatchResult | null = matchCompleted
      ? {
          winnerTeam: row.winner_team,
          isTie: row.winner_team === null,
          marginText: row.result_summary ?? '',
          summary: row.result_summary ?? '',
        }
      : null;

    return serializeBallEvent({
      matchId: row.match_id,
      seq: row.sequence_number,
      cycleId: row.match_cycle_id,
      cycleNumber: row.cycle_number,
      nextCycleId: matchCompleted ? row.next_cycle_id : null,
      nextCycleNumber: matchCompleted ? row.next_cycle_number : null,
      inningsId: row.innings_id,
      inningsNumber: row.innings_number,
      battingTeam: row.batting_team,
      bowlingTeam: row.bowling_team,
      targetRuns: row.target_runs,
      inningsCompleted,
      ballId: row.id,
      overId: row.over_id,
      overNumber: row.over_number,
      deliveryNumber: row.delivery_number,
      batsmanId: row.batsman_id,
      batsmanName: row.batsman_name,
      bowlerId: row.bowler_id,
      bowlerName: row.bowler_name,
      dismissedPlayerId: row.dismissed_player_id,
      dismissedPlayerName: row.dismissed_player_name,
      outcome: {
        batRuns: row.bat_runs,
        extraRuns: row.extra_runs,
        extraType: row.extra_type,
        totalRuns: row.total_runs,
        isLegalDelivery: row.is_legal_delivery,
        isWicket: row.is_wicket,
        dismissalType: row.dismissal_type,
        isBowlerWicket: row.is_bowler_wicket,
        isFreeHitBall: false,
        nextBallIsFreeHit: row.extra_type === 'no_ball',
      },
      overCompleted,
      commentary: row.ai_commentary,
      commentaryStatus: row.commentary_status,
      score: createScoreSnapshot(
        row.score_runs,
        row.score_wickets,
        row.score_legal_balls,
      ),
      matchCompleted,
      matchResult,
      timestamp: row.created_at.toISOString(),
    });
  });
}

interface ReplaySnapshotRow extends Omit<BallHistoryRow, 'id'> {
  high_water_mark: number;
  id: string | null;
}

export const postgresMatchRepository: MatchRepository = {
  async listMatches(): Promise<MatchSummary[]> {
    const result = await query<MatchSummaryRow>(
      `SELECT
         m.id,
         m.title,
         m.team_a,
         m.team_b,
         m.format,
         m.status,
         m.last_sequence_number,
         m.current_cycle_id,
         mc.cycle_number AS current_cycle_number,
         i.id AS innings_id,
         i.innings_number,
         i.batting_team,
         i.bowling_team,
         i.status AS innings_status,
         i.max_overs,
         i.total_runs,
         i.wickets,
         i.legal_balls,
         i.target_runs
       FROM matches m
       LEFT JOIN match_cycles mc ON mc.id = m.current_cycle_id
       LEFT JOIN LATERAL (
         SELECT id, innings_number, batting_team, bowling_team, status,
                max_overs, total_runs, wickets, legal_balls, target_runs
         FROM innings
         WHERE match_cycle_id = m.current_cycle_id
         ORDER BY
           CASE WHEN status = 'in_progress' THEN 0 ELSE 1 END,
           innings_number DESC
         LIMIT 1
       ) i ON TRUE
       ORDER BY m.created_at ASC, m.id ASC`,
    );

    return result.rows.map((row) => {
      const hasInnings =
        row.innings_id !== null &&
        row.innings_number !== null &&
        row.batting_team !== null &&
        row.bowling_team !== null &&
        row.innings_status !== null &&
        row.max_overs !== null;

      const score =
        hasInnings &&
        row.total_runs !== null &&
        row.wickets !== null &&
        row.legal_balls !== null
          ? createScoreSnapshot(row.total_runs, row.wickets, row.legal_balls)
          : null;

      return {
        id: row.id,
        title: row.title,
        teamA: row.team_a,
        teamB: row.team_b,
        format: row.format,
        status: row.status,
        currentCycleId: row.current_cycle_id,
        currentCycleNumber: row.current_cycle_number,
        currentInnings: hasInnings
          ? {
              id: row.innings_id!,
              number: row.innings_number!,
              battingTeam: row.batting_team!,
              bowlingTeam: row.bowling_team!,
              status: row.innings_status!,
              maxOvers: row.max_overs!,
            }
          : null,
        score,
        targetRuns: row.target_runs,
        lastSequenceNumber: row.last_sequence_number,
      };
    });
  },

  async getMatchDetail(matchId: string): Promise<MatchDetail | null> {
    const matchRes = await query<MatchDetailRow>(
      `SELECT
         m.id,
         m.title,
         m.team_a,
         m.team_b,
         m.format,
         m.status,
         m.last_sequence_number,
         m.current_cycle_id,
         mc.cycle_number,
         mc.status AS cycle_status
       FROM matches m
       LEFT JOIN match_cycles mc ON mc.id = m.current_cycle_id
       WHERE m.id = $1`,
      [matchId],
    );
    const match = matchRes.rows[0];
    if (!match) {
      return null;
    }

    const recentResultRes = await query<RecentResultRow>(
      `SELECT cycle_number, winner_team, result_summary, ended_at
       FROM match_cycles
       WHERE match_id = $1 AND status = 'completed'
       ORDER BY cycle_number DESC
       LIMIT 1`,
      [matchId],
    );
    const recentRow = recentResultRes.rows[0];

    if (!match.current_cycle_id || match.cycle_number === null || !match.cycle_status) {
      return {
        id: match.id,
        title: match.title,
        teamA: match.team_a,
        teamB: match.team_b,
        format: match.format,
        status: match.status,
        lastSequenceNumber: match.last_sequence_number,
        currentCycle: null,
        currentInnings: null,
        currentOver: null,
        score: null,
        targetRuns: null,
        activeBatsmen: { striker: null, nonStriker: null },
        currentBowler: null,
        scorecard: { innings: [] },
        recentResult: recentRow
          ? {
              cycleNumber: recentRow.cycle_number,
              winnerTeam: recentRow.winner_team,
              resultSummary: recentRow.result_summary,
              endedAt: recentRow.ended_at ? recentRow.ended_at.toISOString() : null,
            }
          : null,
      };
    }

    const [playersRes, inningsRes, oversRes, ballsRes] = await Promise.all([
      query<PlayerRow>(
        `SELECT id, team_name, player_name, batting_order, role_hint
         FROM players
         WHERE match_id = $1
         ORDER BY team_name ASC, batting_order ASC NULLS LAST`,
        [matchId],
      ),
      query<InningsRow>(
        `SELECT id, innings_number, batting_team, bowling_team,
                total_runs, wickets, legal_balls, max_overs, target_runs,
                status, striker_id, non_striker_id, is_free_hit
         FROM innings
         WHERE match_cycle_id = $1
         ORDER BY innings_number ASC`,
        [match.current_cycle_id],
      ),
      query<OverRow>(
        `SELECT o.id, o.innings_id, o.over_number, o.total_runs,
                o.legal_deliveries, o.status, o.bowler_id
         FROM overs o
         INNER JOIN innings i ON i.id = o.innings_id
         WHERE i.match_cycle_id = $1
         ORDER BY i.innings_number ASC, o.over_number ASC`,
        [match.current_cycle_id],
      ),
      query<CycleBallStatsRow>(
        `SELECT innings_id, over_id, batsman_id, bowler_id,
                bat_runs, extra_runs, extra_type, total_runs,
                is_legal_delivery, is_wicket, dismissed_player_id,
                dismissal_type, is_bowler_wicket
         FROM balls
         WHERE match_cycle_id = $1
         ORDER BY sequence_number ASC`,
        [match.current_cycle_id],
      ),
    ]);

    const playerNameById = new Map(playersRes.rows.map((p) => [p.id, p.player_name]));

    const scorecards = inningsRes.rows.map((inn) =>
      buildInningsScorecard(inn, playersRes.rows, oversRes.rows, ballsRes.rows),
    );

    const activeInningsRow =
      inningsRes.rows.find((i) => i.status === 'in_progress') ??
      inningsRes.rows[inningsRes.rows.length - 1] ??
      null;
    const activeScorecard = activeInningsRow
      ? scorecards.find((sc) => sc.id === activeInningsRow.id) ?? null
      : null;

    const activeOvers = activeInningsRow
      ? oversRes.rows.filter((o) => o.innings_id === activeInningsRow.id)
      : [];
    const activeOverRow =
      activeOvers.find((o) => o.status !== 'completed') ??
      activeOvers[activeOvers.length - 1] ??
      null;

    const striker =
      activeInningsRow?.striker_id && activeScorecard
        ? activeScorecard.batting.find(
            (b) => b.playerId === activeInningsRow.striker_id,
          ) ?? null
        : null;
    const nonStriker =
      activeInningsRow?.non_striker_id && activeScorecard
        ? activeScorecard.batting.find(
            (b) => b.playerId === activeInningsRow.non_striker_id,
          ) ?? null
        : null;

    let currentBowler: BowlerStats | null = null;
    if (activeOverRow?.bowler_id && activeScorecard) {
      currentBowler =
        activeScorecard.bowling.find(
          (b) => b.playerId === activeOverRow.bowler_id,
        ) ?? {
          playerId: activeOverRow.bowler_id,
          playerName: playerNameById.get(activeOverRow.bowler_id) ?? 'Unknown',
          legalDeliveries: 0,
          oversCompleted: 0,
          runsConceded: 0,
          wickets: 0,
          wides: 0,
          noBalls: 0,
        };
    }

    return {
      id: match.id,
      title: match.title,
      teamA: match.team_a,
      teamB: match.team_b,
      format: match.format,
      status: match.status,
      lastSequenceNumber: match.last_sequence_number,
      currentCycle: {
        id: match.current_cycle_id,
        number: match.cycle_number,
        status: match.cycle_status,
      },
      currentInnings: activeInningsRow
        ? {
            id: activeInningsRow.id,
            number: activeInningsRow.innings_number,
            battingTeam: activeInningsRow.batting_team,
            bowlingTeam: activeInningsRow.bowling_team,
            status: activeInningsRow.status,
            maxOvers: activeInningsRow.max_overs,
            targetRuns: activeInningsRow.target_runs,
            isFreeHit: activeInningsRow.is_free_hit,
          }
        : null,
      currentOver: activeOverRow
        ? {
            id: activeOverRow.id,
            number: activeOverRow.over_number,
            totalRuns: activeOverRow.total_runs,
            legalDeliveries: activeOverRow.legal_deliveries,
            status: activeOverRow.status,
            bowlerId: activeOverRow.bowler_id,
            bowlerName: activeOverRow.bowler_id
              ? (playerNameById.get(activeOverRow.bowler_id) ?? null)
              : null,
          }
        : null,
      score: activeInningsRow
        ? createScoreSnapshot(
            activeInningsRow.total_runs,
            activeInningsRow.wickets,
            activeInningsRow.legal_balls,
          )
        : null,
      targetRuns: activeInningsRow?.target_runs ?? null,
      activeBatsmen: {
        striker,
        nonStriker,
      },
      currentBowler,
      scorecard: {
        innings: scorecards,
      },
      recentResult: recentRow
        ? {
            cycleNumber: recentRow.cycle_number,
            winnerTeam: recentRow.winner_team,
            resultSummary: recentRow.result_summary,
            endedAt: recentRow.ended_at ? recentRow.ended_at.toISOString() : null,
          }
        : null,
    };
  },

  async matchExists(matchId: string): Promise<boolean> {
    const result = await query<{ id: string }>(
      'SELECT id FROM matches WHERE id = $1',
      [matchId],
    );
    return result.rows.length > 0;
  },

  async getBallsSince(
    matchId: string,
    sinceSeq: number,
  ): Promise<SerializedBallEvent[]> {
    const result = await query<BallHistoryRow>(
      `${BALL_HISTORY_SELECT}
       WHERE b.match_id = $1
         AND b.sequence_number > $2
       ORDER BY b.sequence_number ASC`,
      [matchId, sinceSeq],
    );

    return mapBallHistoryRows(result.rows);
  },

  async getReplaySnapshot(
    matchId: string,
    sinceSeq: number,
  ): Promise<ReplaySnapshot> {
    // Single SQL SELECT executes on one consistent PostgreSQL MVCC snapshot in 1 round-trip.
    const result = await query<ReplaySnapshotRow>(
      `WITH target_match AS (
         SELECT id, last_sequence_number
         FROM matches
         WHERE id = $1
       ),
       filtered_balls AS (
         ${BALL_HISTORY_SELECT}
         WHERE b.match_id = $1
           AND b.sequence_number > $2
       )
       SELECT
         tm.last_sequence_number AS high_water_mark,
         fb.*
       FROM target_match tm
       LEFT JOIN filtered_balls fb
         ON fb.sequence_number <= tm.last_sequence_number
       ORDER BY fb.sequence_number ASC`,
      [matchId, sinceSeq],
    );

    const highWaterMark = result.rows[0]?.high_water_mark ?? 0;
    const ballRows = result.rows.filter(
      (row): row is ReplaySnapshotRow & { id: string } => row.id !== null,
    );

    return {
      highWaterMark,
      balls: mapBallHistoryRows(ballRows),
    };
  },
};
