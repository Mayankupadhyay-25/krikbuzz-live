import crypto from 'node:crypto';
import http from 'node:http';
import type { QueryResult, QueryResultRow } from 'pg';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { runTransaction, type TransactionClient } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import type { MatchRepository } from '../src/repositories/match.repository.js';
import {
  cancelPendingInningsPredictions,
  settleOverPredictions,
  submitPredictionWithLock,
  type LeaderboardResponse,
  type PredictionRecord,
  type PredictionRepository,
  type SubmitPredictionInput,
  type UserPredictionsResponse,
} from '../src/repositories/prediction.repository.js';
import { postgresSimulatorRepository } from '../src/repositories/simulator.repository.js';
import type {
  CreateUserInput,
  UserRepository,
} from '../src/repositories/user.repository.js';
import { createSimulatorService } from '../src/services/simulator.service.js';
import {
  BallEventPublisher,
  createScoreSnapshot,
  serializeBallEvent,
  type LeaderboardEntry,
  type MatchLiveEvent,
  type PlayerRoleHint,
  type SerializedBallEvent,
} from '../src/simulator/index.js';
import type { UserRecord, UserRole } from '../src/types/auth.types.js';
import { AppError } from '../src/utils/errors.js';
import {
  calculatePredictionPoints,
  getActualBucket,
  scorePrediction,
  type PredictionPoints,
} from '../src/utils/prediction.scoring.js';
import type { PredictionBucket } from '../src/utils/prediction.validation.js';
import { createWebSocketServer } from '../src/websocket/wsServer.js';

interface FakeSettlementDb {
  users: Map<string, UserRecord>;
  matches: Array<{
    id: string;
    title: string;
    team_a: string;
    team_b: string;
    format: string;
    status: 'scheduled' | 'live' | 'completed';
    current_cycle_id: string | null;
    last_sequence_number: number;
  }>;
  match_cycles: Array<{
    id: string;
    match_id: string;
    cycle_number: number;
    status: 'live' | 'completed';
    winner_team: string | null;
    result_summary: string | null;
  }>;
  players: Array<{
    id: string;
    match_id: string;
    team_name: string;
    player_name: string;
    batting_order: number;
    role_hint: PlayerRoleHint;
  }>;
  innings: Array<{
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
    status: 'pending' | 'in_progress' | 'completed';
    striker_id: string | null;
    non_striker_id: string | null;
    next_batsman_order: number;
    is_free_hit: boolean;
  }>;
  overs: Array<{
    id: string;
    innings_id: string;
    over_number: number;
    total_runs: number;
    legal_deliveries: number;
    status: 'pending' | 'in_progress' | 'completed';
    bowler_id: string | null;
  }>;
  balls: Array<{
    id: string;
    match_id: string;
    match_cycle_id: string;
    innings_id: string;
    over_id: string;
    sequence_number: number;
    delivery_number: number;
    is_legal_delivery: boolean;
    batsman_id: string;
    bowler_id: string;
    bat_runs: number;
    extra_runs: number;
    extra_type: 'wide' | 'no_ball' | 'bye' | 'leg_bye' | null;
    total_runs: number;
    is_wicket: boolean;
    dismissed_player_id: string | null;
    dismissal_type: string | null;
    is_bowler_wicket: boolean;
    score_runs: number;
    score_wickets: number;
    score_legal_balls: number;
    created_at: Date;
  }>;
  predictions: Array<{
    id: string;
    user_id: string;
    match_cycle_id: string;
    innings_id: string;
    over_id: string;
    status: 'pending' | 'settled' | 'cancelled';
    predicted_bucket: PredictionBucket;
    actual_bucket: PredictionBucket | null;
    points: PredictionPoints | null;
    created_at: Date;
    settled_at: Date | null;
    cancelled_at: Date | null;
  }>;
}

function createSeededState(maxOvers = 3): FakeSettlementDb {
  const roles: PlayerRoleHint[] = [
    'batsman',
    'batsman',
    'batsman',
    'wicket_keeper',
    'batsman',
    'all_rounder',
    'all_rounder',
    'bowler',
    'bowler',
    'bowler',
    'bowler',
  ];

  return {
    users: new Map(),
    matches: [
      {
        id: 'demo',
        title: 'India vs Australia',
        team_a: 'India',
        team_b: 'Australia',
        format: 'T20',
        status: 'live',
        current_cycle_id: 'cycle-1',
        last_sequence_number: 0,
      },
    ],
    match_cycles: [
      {
        id: 'cycle-1',
        match_id: 'demo',
        cycle_number: 1,
        status: 'live',
        winner_team: null,
        result_summary: null,
      },
    ],
    players: [
      ...roles.map((role_hint, i) => ({
        id: `ind-${i + 1}`,
        match_id: 'demo',
        team_name: 'India',
        player_name: `India Player ${i + 1}`,
        batting_order: i + 1,
        role_hint,
      })),
      ...roles.map((role_hint, i) => ({
        id: `aus-${i + 1}`,
        match_id: 'demo',
        team_name: 'Australia',
        player_name: `Australia Player ${i + 1}`,
        batting_order: i + 1,
        role_hint,
      })),
    ],
    innings: [
      {
        id: 'innings-1',
        match_id: 'demo',
        match_cycle_id: 'cycle-1',
        innings_number: 1,
        batting_team: 'India',
        bowling_team: 'Australia',
        total_runs: 0,
        wickets: 0,
        legal_balls: 0,
        max_overs: maxOvers,
        target_runs: null,
        status: 'in_progress',
        striker_id: 'ind-1',
        non_striker_id: 'ind-2',
        next_batsman_order: 3,
        is_free_hit: false,
      },
    ],
    overs: [
      {
        id: 'over-1',
        innings_id: 'innings-1',
        over_number: 1,
        total_runs: 0,
        legal_deliveries: 0,
        status: 'pending',
        bowler_id: 'aus-11',
      },
    ],
    balls: [],
    predictions: [],
  };
}

function createFakeSettlementHarness(maxOvers = 3) {
  let committed = createSeededState(maxOvers);
  let lockChain = Promise.resolve();
  let failOnNextMatchUpdate = false;
  const publisher = new BallEventPublisher();

  const computeLeaderboardRows = (
    state: FakeSettlementDb,
    cycleId: string,
  ): LeaderboardEntry[] => {
    const agg = new Map<
      string,
      { name: string; totalPoints: number; correct: number; settled: number }
    >();
    for (const p of state.predictions) {
      if (
        p.match_cycle_id !== cycleId ||
        p.status !== 'settled' ||
        p.settled_at === null ||
        p.points === null
      ) {
        continue;
      }
      const user = state.users.get(p.user_id);
      if (!user) {
        continue;
      }
      const cur = agg.get(p.user_id) ?? {
        name: user.name,
        totalPoints: 0,
        correct: 0,
        settled: 0,
      };
      cur.totalPoints += p.points;
      cur.correct += p.points === 10 ? 1 : 0;
      cur.settled += 1;
      agg.set(p.user_id, cur);
    }

    return Array.from(agg.entries())
      .sort((a, b) => {
        if (b[1].totalPoints !== a[1].totalPoints) {
          return b[1].totalPoints - a[1].totalPoints;
        }
        if (b[1].correct !== a[1].correct) {
          return b[1].correct - a[1].correct;
        }
        if (b[1].settled !== a[1].settled) {
          return b[1].settled - a[1].settled;
        }
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
      })
      .map(([userId, stats], idx) => ({
        rank: idx + 1,
        userId,
        name: stats.name,
        totalPoints: stats.totalPoints,
        correctPredictions: stats.correct,
        settledPredictions: stats.settled,
      }));
  };

  const transactionRunner = async <T>(
    callback: (client: TransactionClient) => Promise<T>,
  ): Promise<T> => {
    let release!: () => void;
    const prev = lockChain;
    lockChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;

    let working = structuredClone(committed);

    const client: TransactionClient = {
      async query<R extends QueryResultRow = QueryResultRow>(
        sql: string,
        params: unknown[] = [],
      ): Promise<QueryResult<R>> {
        const trimmed = sql.trim();

        if (trimmed === 'BEGIN') {
          return { rows: [], rowCount: 0, command: 'BEGIN', oid: 0, fields: [] } as never;
        }
        if (trimmed === 'COMMIT') {
          committed = working;
          return { rows: [], rowCount: 0, command: 'COMMIT', oid: 0, fields: [] } as never;
        }
        if (trimmed === 'ROLLBACK') {
          working = structuredClone(committed);
          return { rows: [], rowCount: 0, command: 'ROLLBACK', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM matches')) {
          const rows = working.matches.filter((m) => m.id === params[0]);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }
        if (trimmed.includes('FROM match_cycles')) {
          const rows = working.match_cycles.filter((c) => c.id === params[0]);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }
        if (trimmed.includes('FROM players')) {
          const rows = working.players.filter((p) => p.match_id === params[0]);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }
        if (trimmed.includes('FROM innings')) {
          const rows = working.innings
            .filter(
              (i) =>
                i.match_cycle_id === params[0] &&
                (params[1] === undefined || i.innings_number === params[1]),
            )
            .sort((a, b) => a.innings_number - b.innings_number);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }
        if (trimmed.includes('FROM overs')) {
          const rows = working.overs
            .filter(
              (o) =>
                o.innings_id === params[0] &&
                (params[1] === undefined || o.over_number === params[1]),
            )
            .sort((a, b) => a.over_number - b.over_number);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('SELECT EXISTS (SELECT 1 FROM balls WHERE over_id = $1)')) {
          const exists = working.balls.some((b) => b.over_id === params[0]);
          return { rows: [{ exists }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] } as never;
        }
        if (trimmed.includes('FROM balls')) {
          const rows = working.balls
            .filter((b) => b.innings_id === params[0])
            .sort((a, b) => a.sequence_number - b.sequence_number);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('INSERT INTO overs')) {
          const inningsId = String(params[1]);
          const overNumber = Number(params[2]);
          const bowlerId = (params[3] as string | undefined) ?? null;
          const existing = working.overs.find(
            (o) => o.innings_id === inningsId && o.over_number === overNumber,
          );
          if (existing) {
            if (trimmed.includes('DO UPDATE') && bowlerId) {
              existing.bowler_id = existing.bowler_id ?? bowlerId;
            }
            return { rows: [], rowCount: 0, command: 'INSERT', oid: 0, fields: [] } as never;
          }
          working.overs.push({
            id: String(params[0]),
            innings_id: inningsId,
            over_number: overNumber,
            total_runs: 0,
            legal_deliveries: 0,
            status: 'pending',
            bowler_id: bowlerId,
          });
          return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('INSERT INTO predictions')) {
          const userId = String(params[1]);
          const overId = String(params[4]);
          if (working.predictions.some((p) => p.user_id === userId && p.over_id === overId)) {
            const err = new Error('duplicate') as Error & { code?: string };
            err.code = '23505';
            throw err;
          }
          const created = {
            id: String(params[0]),
            user_id: userId,
            match_cycle_id: String(params[2]),
            innings_id: String(params[3]),
            over_id: overId,
            status: 'pending' as const,
            predicted_bucket: params[5] as PredictionBucket,
            actual_bucket: null,
            points: null,
            created_at: new Date(),
            settled_at: null,
            cancelled_at: null,
          };
          working.predictions.push(created);
          return { rows: [created], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('UPDATE predictions') && trimmed.includes("SET status = 'settled'")) {
          const overId = String(params[0]);
          const actualBucket = params[1] as PredictionBucket;
          const ptsByBucket: Record<PredictionBucket, PredictionPoints> = {
            '0-5': params[2] as PredictionPoints,
            '6-10': params[3] as PredictionPoints,
            '11+': params[4] as PredictionPoints,
          };
          const updatedRows: Array<{
            id: string;
            user_id: string;
            predicted_bucket: PredictionBucket;
            actual_bucket: PredictionBucket;
            points: PredictionPoints;
          }> = [];
          const now = new Date();
          for (const p of working.predictions) {
            if (p.over_id === overId && p.status === 'pending' && p.settled_at === null) {
              p.status = 'settled';
              p.actual_bucket = actualBucket;
              p.points = ptsByBucket[p.predicted_bucket];
              p.settled_at = now;
              updatedRows.push({
                id: p.id,
                user_id: p.user_id,
                predicted_bucket: p.predicted_bucket,
                actual_bucket: actualBucket,
                points: p.points,
              });
            }
          }
          return { rows: updatedRows, rowCount: updatedRows.length, command: 'UPDATE', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('UPDATE predictions') && trimmed.includes("SET status = 'cancelled'")) {
          const inningsId = String(params[0]);
          const now = new Date();
          const cancelledRows: Array<{ id: string }> = [];
          for (const p of working.predictions) {
            if (
              p.innings_id === inningsId &&
              p.status === 'pending' &&
              p.settled_at === null &&
              p.cancelled_at === null
            ) {
              p.status = 'cancelled';
              p.cancelled_at = now;
              cancelledRows.push({ id: p.id });
            }
          }
          return { rows: cancelledRows, rowCount: cancelledRows.length, command: 'UPDATE', oid: 0, fields: [] } as never;
        }
        if (trimmed.includes('FROM predictions p') && trimmed.includes('INNER JOIN users u')) {
          const cycleId = String(params[0]);
          const lb = computeLeaderboardRows(working, cycleId).map((entry) => ({
            user_id: entry.userId,
            name: entry.name,
            total_points: entry.totalPoints,
            correct_predictions: entry.correctPredictions,
            settled_predictions: entry.settledPredictions,
          }));
          return { rows: lb, rowCount: lb.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('INSERT INTO balls')) {
          working.balls.push({
            id: String(params[0]),
            match_id: String(params[1]),
            match_cycle_id: String(params[2]),
            innings_id: String(params[3]),
            over_id: String(params[4]),
            sequence_number: Number(params[5]),
            delivery_number: Number(params[6]),
            is_legal_delivery: Boolean(params[7]),
            batsman_id: String(params[8]),
            bowler_id: String(params[9]),
            bat_runs: Number(params[10]),
            extra_runs: Number(params[11]),
            extra_type: params[12] as FakeSettlementDb['balls'][number]['extra_type'],
            total_runs: Number(params[13]),
            is_wicket: Boolean(params[14]),
            dismissed_player_id: (params[15] as string | null) ?? null,
            dismissal_type: (params[16] as string | null) ?? null,
            is_bowler_wicket: Boolean(params[17]),
            score_runs: Number(params[18]),
            score_wickets: Number(params[19]),
            score_legal_balls: Number(params[20]),
            created_at: new Date(),
          });
          return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('UPDATE overs')) {
          const over = working.overs.find((o) => o.id === params[0]);
          if (over) {
            over.total_runs = Number(params[1]);
            over.legal_deliveries = Number(params[2]);
            over.status = params[3] as FakeSettlementDb['overs'][number]['status'];
            over.bowler_id = String(params[4]);
          }
          return { rows: [], rowCount: 1, command: 'UPDATE', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('UPDATE innings')) {
          const inn = working.innings.find((i) => i.id === params[0]);
          if (inn) {
            inn.total_runs = Number(params[1]);
            inn.wickets = Number(params[2]);
            inn.legal_balls = Number(params[3]);
            inn.status = params[4] as FakeSettlementDb['innings'][number]['status'];
            inn.striker_id = (params[5] as string | null) ?? null;
            inn.non_striker_id = (params[6] as string | null) ?? null;
            inn.next_batsman_order = Number(params[7]);
            inn.is_free_hit = Boolean(params[8]);
          }
          return { rows: [], rowCount: 1, command: 'UPDATE', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('INSERT INTO innings')) {
          const isSecond = trimmed.includes(', 2,');
          working.innings.push({
            id: String(params[0]),
            match_id: String(params[1]),
            match_cycle_id: String(params[2]),
            innings_number: isSecond ? 2 : 1,
            batting_team: String(params[3]),
            bowling_team: String(params[4]),
            total_runs: 0,
            wickets: 0,
            legal_balls: 0,
            max_overs: Number(params[5]),
            target_runs: isSecond ? Number(params[6]) : null,
            status: 'in_progress',
            striker_id: String(isSecond ? params[7] : params[6]),
            non_striker_id: String(isSecond ? params[8] : params[7]),
            next_batsman_order: Number(isSecond ? params[9] : params[8]),
            is_free_hit: false,
          });
          return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('UPDATE match_cycles')) {
          const cycle = working.match_cycles.find((c) => c.id === params[0]);
          if (cycle) {
            cycle.status = 'completed';
            cycle.winner_team = (params[1] as string | null) ?? null;
            cycle.result_summary = (params[2] as string | null) ?? null;
          }
          return { rows: [], rowCount: 1, command: 'UPDATE', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('INSERT INTO match_cycles')) {
          working.match_cycles.push({
            id: String(params[0]),
            match_id: String(params[1]),
            cycle_number: Number(params[2]),
            status: 'live',
            winner_team: null,
            result_summary: null,
          });
          return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
        }
        if (trimmed.startsWith('UPDATE matches')) {
          if (failOnNextMatchUpdate) {
            failOnNextMatchUpdate = false;
            throw new Error('Simulated settlement rollback error');
          }
          const match = working.matches.find((m) => m.id === params[0]);
          if (match) {
            if (trimmed.includes('current_cycle_id = $2')) {
              match.current_cycle_id = String(params[1]);
              match.last_sequence_number = Number(params[2]);
            } else {
              match.last_sequence_number = Number(params[1]);
            }
          }
          return { rows: [], rowCount: 1, command: 'UPDATE', oid: 0, fields: [] } as never;
        }

        throw new Error(`Unhandled SQL in settlement fake DB: ${trimmed}`);
      },
      release: vi.fn(),
    };

    try {
      return await runTransaction({ connect: async () => client }, callback);
    } finally {
      release();
    }
  };

  const userRepository: UserRepository = {
    findByEmail: async (email) => {
      const normalized = email.trim().toLowerCase();
      for (const user of committed.users.values()) {
        if (user.email === normalized) {
          return user;
        }
      }
      return null;
    },
    findById: async (id) => committed.users.get(id) ?? null,
    createFanUser: async (input: CreateUserInput) => {
      const now = new Date();
      const user: UserRecord = {
        id: crypto.randomUUID(),
        email: input.email.trim().toLowerCase(),
        name: input.name,
        passwordHash: input.passwordHash,
        role: 'fan',
        createdAt: now,
        updatedAt: now,
      };
      committed.users.set(user.id, user);
      return user;
    },
    createAdminUser: async (input: CreateUserInput) => {
      const now = new Date();
      const user: UserRecord = {
        id: crypto.randomUUID(),
        email: input.email.trim().toLowerCase(),
        name: input.name,
        passwordHash: input.passwordHash,
        role: 'admin',
        createdAt: now,
        updatedAt: now,
      };
      committed.users.set(user.id, user);
      return user;
    },
    getUserRoleById: async (id) => committed.users.get(id)?.role ?? null,
  };

  const predictionRepository: PredictionRepository = {
    submitPrediction(input: SubmitPredictionInput): Promise<PredictionRecord> {
      return transactionRunner((client) => submitPredictionWithLock(client, input));
    },
    async getUserPredictionsForMatch(
      matchId: string,
      userId: string,
    ): Promise<UserPredictionsResponse | null> {
      const match = committed.matches.find((m) => m.id === matchId);
      if (!match) return null;
      const cycle = committed.match_cycles.find((c) => c.id === match.current_cycle_id);
      if (!cycle) return null;
      const activeInnings =
        committed.innings.find(
          (i) => i.match_cycle_id === cycle.id && i.status === 'in_progress',
        ) ?? null;

      const openOvers: number[] = [];
      const lockedOvers: number[] = [];
      if (activeInnings) {
        for (let n = 1; n <= activeInnings.max_overs; n++) {
          const ov = committed.overs.find(
            (o) => o.innings_id === activeInnings.id && o.over_number === n,
          );
          const hasBalls = ov ? committed.balls.some((b) => b.over_id === ov.id) : false;
          if (ov && (ov.status !== 'pending' || hasBalls || ov.legal_deliveries > 0 || ov.total_runs > 0)) {
            lockedOvers.push(n);
          } else {
            openOvers.push(n);
          }
        }
      }

      const predictions: PredictionRecord[] = committed.predictions
        .filter((p) => p.match_cycle_id === cycle.id && p.user_id === userId)
        .map((p) => {
          const inn = committed.innings.find((i) => i.id === p.innings_id)!;
          const ov = committed.overs.find((o) => o.id === p.over_id)!;
          const hasBalls = committed.balls.some((b) => b.over_id === ov.id);
          const status =
            p.status === 'cancelled'
              ? 'cancelled'
              : p.status === 'settled'
                ? 'settled'
                : ov.status !== 'pending' || hasBalls || ov.legal_deliveries > 0 || ov.total_runs > 0
                  ? 'locked'
                  : 'pending';
          return {
            id: p.id,
            matchId: match.id,
            cycleId: cycle.id,
            cycleNumber: cycle.cycle_number,
            inningsId: inn.id,
            inningsNumber: inn.innings_number,
            overId: ov.id,
            overNumber: ov.over_number,
            bucket: p.predicted_bucket,
            status,
            overStatus: ov.status,
            actualBucket: p.actual_bucket,
            points: p.points,
            createdAt: p.created_at.toISOString(),
            settledAt: p.settled_at ? p.settled_at.toISOString() : null,
            cancelledAt: p.cancelled_at ? p.cancelled_at.toISOString() : null,
          };
        });

      return {
        matchId: match.id,
        cycleId: cycle.id,
        cycleNumber: cycle.cycle_number,
        activeInnings: activeInnings
          ? {
              id: activeInnings.id,
              number: activeInnings.innings_number,
              maxOvers: activeInnings.max_overs,
              status: activeInnings.status,
            }
          : null,
        openOvers,
        lockedOvers,
        nextPredictableOver: openOvers[0] ?? null,
        predictions,
      };
    },
    async getLeaderboardForMatch(matchId: string): Promise<LeaderboardResponse | null> {
      const match = committed.matches.find((m) => m.id === matchId);
      if (!match) return null;
      const cycle = committed.match_cycles.find((c) => c.id === match.current_cycle_id);
      if (!cycle) {
        return { matchId: match.id, cycleId: null, cycleNumber: null, leaderboard: [] };
      }
      return {
        matchId: match.id,
        cycleId: cycle.id,
        cycleNumber: cycle.cycle_number,
        leaderboard: computeLeaderboardRows(committed, cycle.id),
      };
    },
  };

  const matchRepository: MatchRepository = {
    listMatches: async () => [],
    getMatchDetail: async () => null,
    matchExists: async (matchId) => committed.matches.some((m) => m.id === matchId),
    getBallsSince: async (matchId, sinceSeq) =>
      committed.balls
        .filter((b) => b.match_id === matchId && b.sequence_number > sinceSeq)
        .sort((a, b) => a.sequence_number - b.sequence_number)
        .map((b) =>
          serializeBallEvent({
            matchId: b.match_id,
            seq: b.sequence_number,
            cycleId: b.match_cycle_id,
            cycleNumber:
              committed.match_cycles.find((c) => c.id === b.match_cycle_id)?.cycle_number ?? 1,
            nextCycleId: null,
            nextCycleNumber: null,
            inningsId: b.innings_id,
            inningsNumber: 1,
            battingTeam: 'India',
            bowlingTeam: 'Australia',
            targetRuns: null,
            inningsCompleted: false,
            ballId: b.id,
            overId: b.over_id,
            overNumber: 1,
            deliveryNumber: b.delivery_number,
            batsmanId: b.batsman_id,
            batsmanName: 'Batsman',
            bowlerId: b.bowler_id,
            bowlerName: 'Bowler',
            dismissedPlayerId: b.dismissed_player_id,
            dismissedPlayerName: null,
            outcome: {
              batRuns: b.bat_runs,
              extraRuns: b.extra_runs,
              extraType: b.extra_type,
              totalRuns: b.total_runs,
              isLegalDelivery: b.is_legal_delivery,
              isWicket: b.is_wicket,
              dismissalType: null,
              isBowlerWicket: b.is_bowler_wicket,
              isFreeHitBall: false,
              nextBallIsFreeHit: false,
            },
            overCompleted: false,
            commentary: null,
            commentaryStatus: 'pending',
            score: createScoreSnapshot(b.score_runs, b.score_wickets, b.score_legal_balls),
            matchCompleted: false,
            matchResult: null,
            timestamp: b.created_at.toISOString(),
          }),
        ),
    getReplaySnapshot: async (matchId, sinceSeq) => {
      const match = committed.matches.find((m) => m.id === matchId);
      const balls = await matchRepository.getBallsSince(matchId, sinceSeq);
      return {
        highWaterMark: match?.last_sequence_number ?? 0,
        balls,
      };
    },
  };

  const simulatorService = createSimulatorService({
    repository: postgresSimulatorRepository,
    transactionRunner,
    eventPublisher: publisher,
  });

  return {
    userRepository,
    predictionRepository,
    matchRepository,
    simulatorService,
    publisher,
    transactionRunner,
    getState: () => committed,
    failNextMatchUpdate: () => {
      failOnNextMatchUpdate = true;
    },
  };
}

const cleanupQueue: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupQueue.length > 0) {
    await cleanupQueue.pop()!();
  }
});

beforeAll(() => {
  if (!env.JWT_SECRET) {
    (env as { JWT_SECRET?: string }).JWT_SECRET = 'test-only-jwt-secret';
  }
});

describe('pure prediction scoring functions', () => {
  it('scores all 9 bucket combinations and boundary run counts accurately', () => {
    expect(getActualBucket(0)).toBe('0-5');
    expect(getActualBucket(5)).toBe('0-5');
    expect(getActualBucket(6)).toBe('6-10');
    expect(getActualBucket(10)).toBe('6-10');
    expect(getActualBucket(11)).toBe('11+');
    expect(getActualBucket(36)).toBe('11+');
    expect(() => getActualBucket(-1)).toThrow();

    const matrix: Array<[PredictionBucket, PredictionBucket, PredictionPoints]> = [
      ['0-5', '0-5', 10],
      ['0-5', '6-10', 3],
      ['0-5', '11+', 0],
      ['6-10', '0-5', 3],
      ['6-10', '6-10', 10],
      ['6-10', '11+', 3],
      ['11+', '0-5', 0],
      ['11+', '6-10', 3],
      ['11+', '11+', 10],
    ];

    for (const [predicted, actual, expectedPoints] of matrix) {
      expect(calculatePredictionPoints(predicted, actual)).toBe(expectedPoints);
    }

    expect(scorePrediction('6-10', 12)).toEqual({ actualBucket: '11+', points: 3 });
  });
});

describe('automatic settlement, cancellation, leaderboard, and WebSocket events', () => {
  it('settles over predictions including extras, enforces idempotency, and ranks leaderboard deterministically', async () => {
    const h = createFakeSettlementHarness(3);
    const app = createApp({
      userRepository: h.userRepository,
      predictionRepository: h.predictionRepository,
      matchRepository: h.matchRepository,
      simulatorService: h.simulatorService,
    });

    const fanA = await request(app).post('/api/auth/signup').send({
      email: 'a@example.com',
      password: 'ExamplePassword123',
      name: 'Alice',
    });
    const fanB = await request(app).post('/api/auth/signup').send({
      email: 'b@example.com',
      password: 'ExamplePassword123',
      name: 'Bob',
    });
    const fanC = await request(app).post('/api/auth/signup').send({
      email: 'c@example.com',
      password: 'ExamplePassword123',
      name: 'Charlie',
    });

    // Over 1: Alice predicts 11+, Bob predicts 6-10, Charlie predicts 0-5
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.body.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanB.body.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanC.body.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });

    // Over 1 includes extras: wide(1) + no_ball+4(5) + six(6) + 5 dots = 12 runs ('11+')
    await h.simulatorService.simulateNextBall('demo', { kind: 'wide' });
    await h.simulatorService.simulateNextBall('demo', { kind: 'no_ball', runsOnExtra: 4 });
    await h.simulatorService.simulateNextBall('demo', { kind: 'six' });
    for (let i = 0; i < 5; i++) {
      await h.simulatorService.simulateNextBall('demo', { kind: 'dot' });
    }

    // Verify Alice=10, Bob=3, Charlie=0 and idempotent re-settlement updates 0 rows
    const over1Id = h.getState().overs.find((o) => o.over_number === 1)!.id;
    const secondAttempt = await h.transactionRunner((client) =>
      settleOverPredictions(client, over1Id, 12),
    );
    expect(secondAttempt.settlements).toHaveLength(0);

    const lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.cycleNumber).toBe(1);
    expect(lbRes.body.leaderboard).toEqual([
      {
        rank: 1,
        userId: fanA.body.user.id,
        name: 'Alice',
        totalPoints: 10,
        correctPredictions: 1,
        settledPredictions: 1,
      },
      {
        rank: 2,
        userId: fanB.body.user.id,
        name: 'Bob',
        totalPoints: 3,
        correctPredictions: 0,
        settledPredictions: 1,
      },
      {
        rank: 3,
        userId: fanC.body.user.id,
        name: 'Charlie',
        totalPoints: 0,
        correctPredictions: 0,
        settledPredictions: 1,
      },
    ]);
    // Never expose private info
    for (const entry of lbRes.body.leaderboard) {
      expect(entry).not.toHaveProperty('email');
      expect(entry).not.toHaveProperty('passwordHash');
      expect(entry).not.toHaveProperty('role');
    }

    expect((await request(app).get('/api/matches/missing/leaderboard')).status).toBe(404);
  });

  it('settles partially played final overs, cancels future unplayed overs, and rolls back cleanly on failure', async () => {
    const h = createFakeSettlementHarness(3);
    const app = createApp({
      userRepository: h.userRepository,
      predictionRepository: h.predictionRepository,
      matchRepository: h.matchRepository,
      simulatorService: h.simulatorService,
    });

    const fan = await request(app).post('/api/auth/signup').send({
      email: 'partial@example.com',
      password: 'ExamplePassword123',
      name: 'Partial Fan',
    });

    // Predict Over 2 (will be partial final over when 10th wicket falls mid-over) and Over 3 (unplayed future over)
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ innings: 1, over: 3, bucket: '0-5' });

    // Complete Over 1 with 6 wickets, then Over 2 gets a six + 3 wickets (9 down, 4 balls in Over 2)
    for (let i = 0; i < 6; i++) {
      await h.simulatorService.simulateNextBall('demo', {
        kind: 'wicket',
        dismissalType: 'bowled',
      });
    }
    await h.simulatorService.simulateNextBall('demo', { kind: 'six' });
    for (let i = 0; i < 3; i++) {
      await h.simulatorService.simulateNextBall('demo', {
        kind: 'wicket',
        dismissalType: 'bowled',
      });
    }

    const publishedBeforeFailure: MatchLiveEvent[] = [];
    const unsub = h.publisher.subscribeMatchEvents((e) => publishedBeforeFailure.push(e));
    h.failNextMatchUpdate();

    await expect(
      h.simulatorService.simulateNextBall('demo', {
        kind: 'wicket',
        dismissalType: 'bowled',
      }),
    ).rejects.toThrow('Simulated settlement rollback error');
    unsub();

    // Nothing settled or cancelled and no events published on rollback
    expect(publishedBeforeFailure).toHaveLength(0);
    expect(h.getState().predictions.every((p) => p.status === 'pending')).toBe(true);

    // Retry 10th wicket: partial Over 2 (5 legal balls, 6 runs -> '6-10') settles for 10 pts, future Over 3 cancels!
    await h.simulatorService.simulateNextBall('demo', {
      kind: 'wicket',
      dismissalType: 'bowled',
    });

    const meRes = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${fan.body.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.predictions).toHaveLength(2);
    expect(meRes.body.predictions[0]).toMatchObject({
      overNumber: 2,
      status: 'settled',
      actualBucket: '6-10',
      points: 10,
    });
    expect(meRes.body.predictions[1]).toMatchObject({
      overNumber: 3,
      status: 'cancelled',
      actualBucket: null,
      points: null,
    });
    expect(meRes.body.predictions[1].cancelledAt).not.toBeNull();

    // Cancelled prediction is excluded from leaderboard, settled over 1 counts
    const lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.body.leaderboard[0]).toMatchObject({
      totalPoints: 10,
      correctPredictions: 1,
      settledPredictions: 1,
    });

    // Direct idempotency check for cancellation
    const innings1Id = h.getState().innings.find((i) => i.innings_number === 1)!.id;
    const secondCancel = await h.transactionRunner((client) =>
      cancelPendingInningsPredictions(client, innings1Id),
    );
    expect(secondCancel).toHaveLength(0);
  });

  it('publishes settlement, leaderboard, and cycle_reset WebSocket events without altering ball replay cursors', async () => {
    const h = createFakeSettlementHarness(1);
    const app = createApp({
      userRepository: h.userRepository,
      predictionRepository: h.predictionRepository,
      matchRepository: h.matchRepository,
      simulatorService: h.simulatorService,
    });

    const httpServer = http.createServer(app);
    const wsServer = createWebSocketServer({
      httpServer,
      matchRepository: h.matchRepository,
      eventPublisher: h.publisher,
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as { port: number }).port;
    cleanupQueue.push(async () => {
      await wsServer.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });

    const fan = await request(app).post('/api/auth/signup').send({
      email: 'ws-fan@example.com',
      password: 'ExamplePassword123',
      name: 'WS Fan',
    });

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });

    const received: MatchLiveEvent[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    ws.on('message', (raw) => {
      received.push(JSON.parse(raw.toString()) as MatchLiveEvent);
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    // Give WS server a tick to enter live mode
    await new Promise((r) => setTimeout(r, 40));

    // Complete 1-over innings 1 with 6 dots -> triggers prediction_settlement + leaderboard_update
    for (let i = 0; i < 6; i++) {
      await h.simulatorService.simulateNextBall('demo', { kind: 'dot' });
    }
    // Innings 2 chase with a four -> triggers cycle_reset + leaderboard_update(cycle_reset)
    await h.simulatorService.simulateNextBall('demo', { kind: 'four' });

    await new Promise((r) => setTimeout(r, 60));

    const types = received.map((e) => e.type);
    expect(types).toContain('ball');
    expect(types).toContain('prediction_settlement');
    expect(types).toContain('leaderboard_update');
    expect(types).toContain('cycle_reset');

    const settlementEvent = received.find((e) => e.type === 'prediction_settlement');
    expect(settlementEvent).toMatchObject({
      type: 'prediction_settlement',
      overNumber: 1,
      actualBucket: '0-5',
      settledCount: 1,
    });

    const resetLbEvent = received.find(
      (e) => e.type === 'leaderboard_update' && e.reason === 'cycle_reset',
    );
    expect(resetLbEvent).toMatchObject({
      type: 'leaderboard_update',
      cycleNumber: 2,
      leaderboard: [],
    });

    // Cycle 2 REST leaderboard starts empty
    const lbAfterReset = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbAfterReset.status).toBe(200);
    expect(lbAfterReset.body.cycleNumber).toBe(2);
    expect(lbAfterReset.body.leaderboard).toEqual([]);

    // Reconnecting from since=5 replays ONLY ball events 6 and 7 (non-ball events did not corrupt seq cursor)
    const reconnectedBalls: MatchLiveEvent[] = [];
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=5`);
    ws2.on('message', (raw) => {
      reconnectedBalls.push(JSON.parse(raw.toString()) as MatchLiveEvent);
    });
    await new Promise<void>((resolve, reject) => {
      ws2.once('open', resolve);
      ws2.once('error', reject);
    });
    await new Promise((r) => setTimeout(r, 50));

    expect(
      reconnectedBalls.map((e) => (e.type === 'ball' ? e.seq : null)),
    ).toEqual([6, 7]);

    ws.close();
    ws2.close();
  });
});
