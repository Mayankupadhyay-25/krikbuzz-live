import crypto from 'node:crypto';
import type { TransactionClient } from '../config/database.js';
import type {
  LeaderboardEntry,
  SettledPredictionRecord,
} from '../simulator/events.js';
import {
  createInitialMatchState,
  createScoreSnapshot,
  selectNextBowler,
  type BallEvent,
  type BatsmanStats,
  type BowlerStats,
  type DismissalType,
  type ExtraType,
  type InningsState,
  type InningsStatus,
  type MatchSquads,
  type MatchState,
  type OverStatus,
  type PlayerProfile,
  type PlayerRoleHint,
} from '../simulator/index.js';
import { AppError } from '../utils/errors.js';
import type { PredictionBucket } from '../utils/prediction.validation.js';
import {
  cancelPendingInningsPredictions,
  queryCycleLeaderboard,
  settleOverPredictions,
} from './prediction.repository.js';

interface MatchDbRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  format: string;
  status: 'scheduled' | 'live' | 'completed';
  current_cycle_id: string | null;
  last_sequence_number: number;
}

interface CycleDbRow {
  id: string;
  match_id: string;
  cycle_number: number;
  status: 'live' | 'completed';
}

interface PlayerDbRow {
  id: string;
  match_id: string;
  team_name: string;
  player_name: string;
  batting_order: number | null;
  role_hint: PlayerRoleHint;
}

interface InningsDbRow {
  id: string;
  match_id: string;
  match_cycle_id: string;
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
  next_batsman_order: number;
  is_free_hit: boolean;
}

interface OverDbRow {
  id: string;
  innings_id: string;
  over_number: number;
  total_runs: number;
  legal_deliveries: number;
  status: OverStatus;
  bowler_id: string | null;
}

interface BallDbRow {
  id: string;
  over_id: string;
  sequence_number: number;
  delivery_number: number;
  is_legal_delivery: boolean;
  batsman_id: string;
  bowler_id: string;
  bat_runs: number;
  extra_runs: number;
  extra_type: ExtraType | null;
  total_runs: number;
  is_wicket: boolean;
  dismissed_player_id: string | null;
  dismissal_type: DismissalType | null;
  is_bowler_wicket: boolean;
}

export interface LoadedMatchContext {
  matchState: MatchState;
  squads: MatchSquads;
  cycleId: string;
  cycleNumber: number;
  activeInningsId: string;
  activeOverId: string;
  activeOverTotalRuns: number;
  activeOverLegalDeliveries: number;
  playerNamesById: Record<string, string>;
}

export interface OverSettlementSummary {
  overId: string;
  overNumber: number;
  overTotalRuns: number;
  actualBucket: PredictionBucket;
  settlements: SettledPredictionRecord[];
  cancelledPredictionIds: string[];
}

export interface PersistTransitionResult {
  ballId: string;
  nextCycleId: string | null;
  nextCycleNumber: number | null;
  settlement: OverSettlementSummary | null;
  leaderboard: LeaderboardEntry[];
}

function mapPlayersToSquads(
  players: readonly PlayerDbRow[],
  teamA: string,
  teamB: string,
): { squads: MatchSquads; playerNamesById: Record<string, string> } {
  const playerNamesById: Record<string, string> = {};
  const teamAPlayers: PlayerProfile[] = [];
  const teamBPlayers: PlayerProfile[] = [];

  for (const row of players) {
    playerNamesById[row.id] = row.player_name;
    const profile: PlayerProfile = {
      id: row.id,
      teamName: row.team_name,
      playerName: row.player_name,
      battingOrder: row.batting_order ?? 99,
      roleHint: row.role_hint,
    };

    if (row.team_name === teamA) {
      teamAPlayers.push(profile);
    } else if (row.team_name === teamB) {
      teamBPlayers.push(profile);
    }
  }

  teamAPlayers.sort((a, b) => a.battingOrder - b.battingOrder);
  teamBPlayers.sort((a, b) => a.battingOrder - b.battingOrder);

  return {
    squads: {
      teamA: teamAPlayers,
      teamB: teamBPlayers,
    },
    playerNamesById,
  };
}

function reconstructInningsState(
  inningsRow: InningsDbRow,
  oversForInnings: readonly OverDbRow[],
  ballsForInnings: readonly BallDbRow[],
  battingSquad: readonly PlayerProfile[],
  bowlingSquad: readonly PlayerProfile[],
): InningsState {
  const batsmen: Record<string, BatsmanStats> = {};
  for (const player of battingSquad) {
    batsmen[player.id] = {
      playerId: player.id,
      playerName: player.playerName,
      battingOrder: player.battingOrder,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      isOut: false,
      dismissalType: null,
    };
  }

  const bowlers: Record<string, BowlerStats> = {};
  for (const player of bowlingSquad) {
    bowlers[player.id] = {
      playerId: player.id,
      playerName: player.playerName,
      legalDeliveries: 0,
      oversCompleted: 0,
      runsConceded: 0,
      wickets: 0,
      wides: 0,
      noBalls: 0,
    };
  }

  const dismissedPlayerIds: string[] = [];
  const deliveryCountByOverId = new Map<string, number>();

  for (const ball of ballsForInnings) {
    deliveryCountByOverId.set(
      ball.over_id,
      (deliveryCountByOverId.get(ball.over_id) ?? 0) + 1,
    );

    const batsman = batsmen[ball.batsman_id];
    if (batsman) {
      batsman.runs += ball.bat_runs;
      batsman.ballsFaced += ball.extra_type === 'wide' ? 0 : 1;
      batsman.fours += ball.bat_runs === 4 ? 1 : 0;
      batsman.sixes += ball.bat_runs === 6 ? 1 : 0;
    }

    if (ball.is_wicket && ball.dismissed_player_id) {
      dismissedPlayerIds.push(ball.dismissed_player_id);
      const dismissed = batsmen[ball.dismissed_player_id];
      if (dismissed) {
        dismissed.isOut = true;
        dismissed.dismissalType = ball.dismissal_type;
      }
    }

    const bowler = bowlers[ball.bowler_id];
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

  for (const over of oversForInnings) {
    if (over.status === 'completed' && over.bowler_id) {
      const bowler = bowlers[over.bowler_id];
      if (bowler) {
        bowler.oversCompleted += 1;
      }
    }
  }

  const activeOver =
    oversForInnings.find((o) => o.status !== 'completed') ??
    oversForInnings[oversForInnings.length - 1];
  if (!activeOver) {
    throw new Error(`No over found for innings ${inningsRow.id}`);
  }

  const previousOver = oversForInnings.find(
    (o) => o.over_number === activeOver.over_number - 1,
  );
  const previousOverBowlerId = previousOver?.bowler_id ?? null;

  const activeBowlerId =
    activeOver.bowler_id ??
    selectNextBowler(
      bowlingSquad,
      bowlers,
      previousOverBowlerId,
      inningsRow.max_overs,
    ).id;

  const strikerId = inningsRow.striker_id ?? battingSquad[0]?.id;
  const nonStrikerId = inningsRow.non_striker_id ?? battingSquad[1]?.id;
  if (!strikerId || !nonStrikerId) {
    throw new Error(`Missing openers for innings ${inningsRow.id}`);
  }

  return {
    inningsNumber: inningsRow.innings_number,
    battingTeam: inningsRow.batting_team,
    bowlingTeam: inningsRow.bowling_team,
    maxOvers: inningsRow.max_overs,
    targetRuns: inningsRow.target_runs,
    status: inningsRow.status,
    totalRuns: inningsRow.total_runs,
    wickets: inningsRow.wickets,
    legalBalls: inningsRow.legal_balls,
    strikerId,
    nonStrikerId,
    nextBatsmanOrder: inningsRow.next_batsman_order,
    dismissedPlayerIds,
    currentOver: {
      overNumber: activeOver.over_number,
      totalRuns: activeOver.total_runs,
      legalDeliveries: activeOver.legal_deliveries,
      deliveryCount: deliveryCountByOverId.get(activeOver.id) ?? 0,
      status: activeOver.status,
      bowlerId: activeBowlerId,
    },
    previousOverBowlerId,
    isFreeHit: inningsRow.is_free_hit,
    batsmen,
    bowlers,
  };
}

export interface SimulatorRepository {
  loadMatchStateForUpdate(
    client: TransactionClient,
    matchId: string,
  ): Promise<LoadedMatchContext>;
  persistBallTransition(
    client: TransactionClient,
    params: {
      context: LoadedMatchContext;
      nextState: MatchState;
      event: BallEvent;
    },
  ): Promise<PersistTransitionResult>;
}

export const postgresSimulatorRepository: SimulatorRepository = {
  async loadMatchStateForUpdate(
    client: TransactionClient,
    matchId: string,
  ): Promise<LoadedMatchContext> {
    const matchRes = await client.query<MatchDbRow>(
      `SELECT id, title, team_a, team_b, format, status, current_cycle_id, last_sequence_number
       FROM matches
       WHERE id = $1
       FOR UPDATE`,
      [matchId],
    );
    const matchRow = matchRes.rows[0];
    if (!matchRow) {
      throw AppError.notFound(`Match "${matchId}" not found`);
    }
    if (!matchRow.current_cycle_id) {
      throw new Error(`Match "${matchId}" does not have an active cycle`);
    }

    const cycleRes = await client.query<CycleDbRow>(
      `SELECT id, match_id, cycle_number, status
       FROM match_cycles
       WHERE id = $1
       FOR UPDATE`,
      [matchRow.current_cycle_id],
    );
    const cycleRow = cycleRes.rows[0];
    if (!cycleRow) {
      throw new Error(`Active cycle "${matchRow.current_cycle_id}" not found`);
    }

    const playersRes = await client.query<PlayerDbRow>(
      `SELECT id, match_id, team_name, player_name, batting_order, role_hint
       FROM players
       WHERE match_id = $1
       ORDER BY team_name ASC, batting_order ASC NULLS LAST`,
      [matchId],
    );
    const { squads, playerNamesById } = mapPlayersToSquads(
      playersRes.rows,
      matchRow.team_a,
      matchRow.team_b,
    );

    const inningsRes = await client.query<InningsDbRow>(
      `SELECT id, match_id, match_cycle_id, innings_number, batting_team, bowling_team,
              total_runs, wickets, legal_balls, max_overs, target_runs, status,
              striker_id, non_striker_id, next_batsman_order, is_free_hit
       FROM innings
       WHERE match_cycle_id = $1
       ORDER BY innings_number ASC
       FOR UPDATE`,
      [cycleRow.id],
    );
    if (inningsRes.rows.length === 0) {
      throw new Error(`No innings found for cycle "${cycleRow.id}"`);
    }

    const activeInningsRow =
      inningsRes.rows.find((row) => row.status === 'in_progress') ??
      inningsRes.rows[inningsRes.rows.length - 1]!;

    const activeOversRes = await client.query<OverDbRow>(
      `SELECT id, innings_id, over_number, total_runs, legal_deliveries, status, bowler_id
       FROM overs
       WHERE innings_id = $1
       ORDER BY over_number ASC
       FOR UPDATE`,
      [activeInningsRow.id],
    );
    const activeOverRow =
      activeOversRes.rows.find((row) => row.status !== 'completed') ??
      activeOversRes.rows[activeOversRes.rows.length - 1];
    if (!activeOverRow) {
      throw new Error(`No over found for innings "${activeInningsRow.id}"`);
    }

    const activeBallsRes = await client.query<BallDbRow>(
      `SELECT id, over_id, sequence_number, delivery_number, is_legal_delivery,
              batsman_id, bowler_id, bat_runs, extra_runs, extra_type, total_runs,
              is_wicket, dismissed_player_id, dismissal_type, is_bowler_wicket
       FROM balls
       WHERE innings_id = $1
       ORDER BY sequence_number ASC`,
      [activeInningsRow.id],
    );

    const getSquadForTeam = (teamName: string): readonly PlayerProfile[] =>
      teamName === matchRow.team_a ? squads.teamA : squads.teamB;

    const inningsStates: InningsState[] = [];
    for (const row of inningsRes.rows) {
      if (row.id === activeInningsRow.id) {
        inningsStates.push(
          reconstructInningsState(
            row,
            activeOversRes.rows,
            activeBallsRes.rows,
            getSquadForTeam(row.batting_team),
            getSquadForTeam(row.bowling_team),
          ),
        );
      } else {
        const priorOversRes = await client.query<OverDbRow>(
          `SELECT id, innings_id, over_number, total_runs, legal_deliveries, status, bowler_id
           FROM overs
           WHERE innings_id = $1
           ORDER BY over_number ASC`,
          [row.id],
        );
        const priorBallsRes = await client.query<BallDbRow>(
          `SELECT id, over_id, sequence_number, delivery_number, is_legal_delivery,
                  batsman_id, bowler_id, bat_runs, extra_runs, extra_type, total_runs,
                  is_wicket, dismissed_player_id, dismissal_type, is_bowler_wicket
           FROM balls
           WHERE innings_id = $1
           ORDER BY sequence_number ASC`,
          [row.id],
        );
        inningsStates.push(
          reconstructInningsState(
            row,
            priorOversRes.rows,
            priorBallsRes.rows,
            getSquadForTeam(row.batting_team),
            getSquadForTeam(row.bowling_team),
          ),
        );
      }
    }

    const tupleInnings =
      inningsStates.length >= 2
        ? ([inningsStates[0]!, inningsStates[1]!] as [InningsState, InningsState])
        : ([inningsStates[0]!] as [InningsState]);

    const matchState: MatchState = {
      matchId: matchRow.id,
      teamA: matchRow.team_a,
      teamB: matchRow.team_b,
      maxOvers: activeInningsRow.max_overs,
      status: 'live',
      currentInningsNumber: activeInningsRow.innings_number,
      lastSequenceNumber: matchRow.last_sequence_number,
      innings: tupleInnings,
      result: null,
    };

    return {
      matchState,
      squads,
      cycleId: cycleRow.id,
      cycleNumber: cycleRow.cycle_number,
      activeInningsId: activeInningsRow.id,
      activeOverId: activeOverRow.id,
      activeOverTotalRuns: activeOverRow.total_runs,
      activeOverLegalDeliveries: activeOverRow.legal_deliveries,
      playerNamesById,
    };
  },

  async persistBallTransition(
    client: TransactionClient,
    { context, nextState, event },
  ): Promise<PersistTransitionResult> {
    const ballId = crypto.randomUUID();
    const { outcome } = event;
    const updatedActiveInnings = nextState.innings[event.inningsNumber - 1]!;

    await client.query(
      `INSERT INTO balls (
        id, match_id, match_cycle_id, innings_id, over_id,
        sequence_number, delivery_number, is_legal_delivery,
        batsman_id, bowler_id, bat_runs, extra_runs, extra_type, total_runs,
        is_wicket, dismissed_player_id, dismissal_type, is_bowler_wicket,
        score_runs, score_wickets, score_legal_balls, commentary_status
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8,
        $9, $10, $11, $12, $13, $14,
        $15, $16, $17, $18,
        $19, $20, $21, 'pending'
      )`,
      [
        ballId,
        context.matchState.matchId,
        context.cycleId,
        context.activeInningsId,
        context.activeOverId,
        event.sequenceNumber,
        event.deliveryNumber,
        outcome.isLegalDelivery,
        event.batsmanId,
        event.bowlerId,
        outcome.batRuns,
        outcome.extraRuns,
        outcome.extraType,
        outcome.totalRuns,
        outcome.isWicket,
        event.dismissedPlayerId,
        outcome.dismissalType,
        outcome.isBowlerWicket,
        event.scoreAfter.totalRuns,
        event.scoreAfter.wickets,
        event.scoreAfter.legalBalls,
      ],
    );

    const completedOrInProgressOverStatus: OverStatus =
      event.overCompleted || event.inningsCompleted ? 'completed' : 'in_progress';
    const currentOverTotalRuns =
      context.activeOverTotalRuns + outcome.totalRuns;
    const currentOverLegalDeliveries =
      context.activeOverLegalDeliveries + (outcome.isLegalDelivery ? 1 : 0);

    await client.query(
      `UPDATE overs
       SET total_runs = $2,
           legal_deliveries = $3,
           status = $4,
           bowler_id = $5,
           started_at = COALESCE(started_at, NOW()),
           completed_at = CASE WHEN $4 = 'completed' THEN COALESCE(completed_at, NOW()) ELSE completed_at END,
           updated_at = NOW()
       WHERE id = $1`,
      [
        context.activeOverId,
        currentOverTotalRuns,
        currentOverLegalDeliveries,
        completedOrInProgressOverStatus,
        event.bowlerId,
      ],
    );

    await client.query(
      `UPDATE innings
       SET total_runs = $2,
           wickets = $3,
           legal_balls = $4,
           status = $5,
           striker_id = $6,
           non_striker_id = $7,
           next_batsman_order = $8,
           is_free_hit = $9,
           ended_at = CASE WHEN $5 = 'completed' THEN COALESCE(ended_at, NOW()) ELSE ended_at END,
           updated_at = NOW()
       WHERE id = $1`,
      [
        context.activeInningsId,
        updatedActiveInnings.totalRuns,
        updatedActiveInnings.wickets,
        updatedActiveInnings.legalBalls,
        updatedActiveInnings.status,
        updatedActiveInnings.strikerId,
        updatedActiveInnings.nonStrikerId,
        updatedActiveInnings.nextBatsmanOrder,
        updatedActiveInnings.isFreeHit,
      ],
    );

    if (event.overCompleted && !event.inningsCompleted) {
      await client.query(
        `INSERT INTO overs (
          id, innings_id, over_number, total_runs, legal_deliveries, status, bowler_id
        ) VALUES ($1, $2, $3, 0, 0, 'pending', $4)
        ON CONFLICT (innings_id, over_number) DO UPDATE
        SET bowler_id = COALESCE(overs.bowler_id, EXCLUDED.bowler_id),
            updated_at = NOW()`,
        [
          crypto.randomUUID(),
          context.activeInningsId,
          updatedActiveInnings.currentOver.overNumber,
          updatedActiveInnings.currentOver.bowlerId,
        ],
      );
    }

    let settlement: OverSettlementSummary | null = null;
    let leaderboard: LeaderboardEntry[] = [];

    if (event.overCompleted || event.inningsCompleted) {
      const settled = await settleOverPredictions(
        client,
        context.activeOverId,
        currentOverTotalRuns,
      );
      const cancelledPredictionIds = event.inningsCompleted
        ? await cancelPendingInningsPredictions(client, context.activeInningsId)
        : [];

      if (settled.settlements.length > 0 || cancelledPredictionIds.length > 0) {
        settlement = {
          overId: context.activeOverId,
          overNumber: event.overNumber,
          overTotalRuns: currentOverTotalRuns,
          actualBucket: settled.actualBucket,
          settlements: settled.settlements,
          cancelledPredictionIds,
        };
      }

      if (settled.settlements.length > 0 && !event.matchCompleted) {
        leaderboard = await queryCycleLeaderboard(client, context.cycleId);
      }
    }

    if (event.inningsCompleted && event.inningsNumber === 1) {
      const secondInnings = nextState.innings[1];
      if (!secondInnings) {
        throw new Error('Missing second innings state after first innings completion');
      }

      const secondInningsId = crypto.randomUUID();
      await client.query(
        `INSERT INTO innings (
          id, match_id, match_cycle_id, innings_number,
          batting_team, bowling_team, total_runs, wickets, legal_balls,
          max_overs, target_runs, status, started_at,
          striker_id, non_striker_id, next_batsman_order, is_free_hit
        ) VALUES (
          $1, $2, $3, 2,
          $4, $5, 0, 0, 0,
          $6, $7, 'in_progress', NOW(),
          $8, $9, $10, FALSE
        )`,
        [
          secondInningsId,
          context.matchState.matchId,
          context.cycleId,
          secondInnings.battingTeam,
          secondInnings.bowlingTeam,
          secondInnings.maxOvers,
          secondInnings.targetRuns,
          secondInnings.strikerId,
          secondInnings.nonStrikerId,
          secondInnings.nextBatsmanOrder,
        ],
      );

      await client.query(
        `INSERT INTO overs (
          id, innings_id, over_number, total_runs, legal_deliveries, status, bowler_id
        ) VALUES ($1, $2, $3, 0, 0, 'pending', $4)`,
        [
          crypto.randomUUID(),
          secondInningsId,
          secondInnings.currentOver.overNumber,
          secondInnings.currentOver.bowlerId,
        ],
      );
    }

    let nextCycleId: string | null = null;
    let nextCycleNumber: number | null = null;

    if (event.matchCompleted) {
      await client.query(
        `UPDATE match_cycles
         SET status = 'completed',
             ended_at = NOW(),
             winner_team = $2,
             result_summary = $3,
             updated_at = NOW()
         WHERE id = $1`,
        [
          context.cycleId,
          nextState.result?.winnerTeam ?? null,
          nextState.result?.summary ?? null,
        ],
      );

      nextCycleId = crypto.randomUUID();
      nextCycleNumber = context.cycleNumber + 1;

      await client.query(
        `INSERT INTO match_cycles (id, match_id, cycle_number, status)
         VALUES ($1, $2, $3, 'live')`,
        [nextCycleId, context.matchState.matchId, nextCycleNumber],
      );

      const freshCycleState = createInitialMatchState({
        matchId: context.matchState.matchId,
        teamA: context.matchState.teamA,
        teamB: context.matchState.teamB,
        teamASquad: context.squads.teamA,
        teamBSquad: context.squads.teamB,
        maxOvers: context.matchState.maxOvers,
      });
      const freshInnings1 = freshCycleState.innings[0];
      const freshInnings1Id = crypto.randomUUID();

      await client.query(
        `INSERT INTO innings (
          id, match_id, match_cycle_id, innings_number,
          batting_team, bowling_team, total_runs, wickets, legal_balls,
          max_overs, target_runs, status, started_at,
          striker_id, non_striker_id, next_batsman_order, is_free_hit
        ) VALUES (
          $1, $2, $3, 1,
          $4, $5, 0, 0, 0,
          $6, NULL, 'in_progress', NOW(),
          $7, $8, $9, FALSE
        )`,
        [
          freshInnings1Id,
          context.matchState.matchId,
          nextCycleId,
          freshInnings1.battingTeam,
          freshInnings1.bowlingTeam,
          freshInnings1.maxOvers,
          freshInnings1.strikerId,
          freshInnings1.nonStrikerId,
          freshInnings1.nextBatsmanOrder,
        ],
      );

      await client.query(
        `INSERT INTO overs (
          id, innings_id, over_number, total_runs, legal_deliveries, status, bowler_id
        ) VALUES ($1, $2, $3, 0, 0, 'pending', $4)`,
        [
          crypto.randomUUID(),
          freshInnings1Id,
          freshInnings1.currentOver.overNumber,
          freshInnings1.currentOver.bowlerId,
        ],
      );

      await client.query(
        `UPDATE matches
         SET current_cycle_id = $2,
             last_sequence_number = $3,
             status = 'live',
             updated_at = NOW()
         WHERE id = $1`,
        [context.matchState.matchId, nextCycleId, event.sequenceNumber],
      );
    } else {
      await client.query(
        `UPDATE matches
         SET last_sequence_number = $2,
             updated_at = NOW()
         WHERE id = $1`,
        [context.matchState.matchId, event.sequenceNumber],
      );
    }

    return {
      ballId,
      nextCycleId,
      nextCycleNumber,
      settlement,
      leaderboard,
    };
  },
};

export { createScoreSnapshot };
