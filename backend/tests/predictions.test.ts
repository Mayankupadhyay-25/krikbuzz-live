import crypto from 'node:crypto';
import type { QueryResult, QueryResultRow } from 'pg';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { runTransaction, type TransactionClient } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import {
  submitPredictionWithLock,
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
  type PlayerRoleHint,
} from '../src/simulator/index.js';
import type { UserRecord, UserRole } from '../src/types/auth.types.js';
import { AppError } from '../src/utils/errors.js';
import type { PredictionBucket } from '../src/utils/prediction.validation.js';

interface FakePredictionDb {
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
  }>;
  predictions: Array<{
    id: string;
    user_id: string;
    match_cycle_id: string;
    innings_id: string;
    over_id: string;
    predicted_bucket: PredictionBucket;
    actual_bucket: PredictionBucket | null;
    points: 0 | 3 | 10 | null;
    created_at: Date;
    settled_at: Date | null;
  }>;
}

function createSeededPredictionDb(maxOvers = 3): FakePredictionDb {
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

  const players = [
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
  ];

  return {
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
    players,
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

function createFakePredictionStore(maxOvers = 3) {
  let committed = createSeededPredictionDb(maxOvers);
  let lockChain = Promise.resolve();
  let delayAfterLockMs = 0;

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
          if (delayAfterLockMs > 0 && trimmed.includes('FOR UPDATE')) {
            await new Promise((r) => setTimeout(r, delayAfterLockMs));
          }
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
            const err = new Error('duplicate key value violates unique constraint') as Error & {
              code?: string;
            };
            err.code = '23505';
            throw err;
          }
          const created = {
            id: String(params[0]),
            user_id: userId,
            match_cycle_id: String(params[2]),
            innings_id: String(params[3]),
            over_id: overId,
            predicted_bucket: params[5] as PredictionBucket,
            actual_bucket: null,
            points: null,
            created_at: new Date(),
            settled_at: null,
          };
          working.predictions.push(created);
          return { rows: [created], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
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
            extra_type: params[12] as FakePredictionDb['balls'][number]['extra_type'],
            total_runs: Number(params[13]),
            is_wicket: Boolean(params[14]),
            dismissed_player_id: (params[15] as string | null) ?? null,
            dismissal_type: (params[16] as string | null) ?? null,
            is_bowler_wicket: Boolean(params[17]),
          });
          return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
        }

        if (trimmed.startsWith('UPDATE overs')) {
          const over = working.overs.find((o) => o.id === params[0]);
          if (over) {
            over.total_runs = Number(params[1]);
            over.legal_deliveries = Number(params[2]);
            over.status = params[3] as FakePredictionDb['overs'][number]['status'];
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
            inn.status = params[4] as FakePredictionDb['innings'][number]['status'];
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

        if (trimmed.startsWith('UPDATE predictions') && trimmed.includes("SET status = 'settled'")) {
          const overId = String(params[0]);
          const actualBucket = params[1] as PredictionBucket;
          const ptsByBucket: Record<PredictionBucket, 0 | 3 | 10> = {
            '0-5': params[2] as 0 | 3 | 10,
            '6-10': params[3] as 0 | 3 | 10,
            '11+': params[4] as 0 | 3 | 10,
          };
          const updated: Array<{
            id: string;
            user_id: string;
            predicted_bucket: PredictionBucket;
            actual_bucket: PredictionBucket;
            points: 0 | 3 | 10;
          }> = [];
          const now = new Date();
          for (const p of working.predictions) {
            if (p.over_id === overId && p.settled_at === null) {
              p.actual_bucket = actualBucket;
              p.points = ptsByBucket[p.predicted_bucket];
              p.settled_at = now;
              updated.push({
                id: p.id,
                user_id: p.user_id,
                predicted_bucket: p.predicted_bucket,
                actual_bucket: actualBucket,
                points: p.points,
              });
            }
          }
          return { rows: updated, rowCount: updated.length, command: 'UPDATE', oid: 0, fields: [] } as never;
        }

        if (trimmed.startsWith('UPDATE predictions') && trimmed.includes("SET status = 'cancelled'")) {
          return { rows: [], rowCount: 0, command: 'UPDATE', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM predictions p')) {
          return { rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [] } as never;
        }

        throw new Error(`Unhandled SQL in fake prediction DB: ${trimmed}`);
      },
      release: vi.fn(),
    };

    try {
      return await runTransaction({ connect: async () => client }, callback);
    } finally {
      release();
    }
  };

  const predictionRepository: PredictionRepository = {
    async submitPrediction(input: SubmitPredictionInput): Promise<PredictionRecord> {
      return transactionRunner((client) => submitPredictionWithLock(client, input));
    },

    async getUserPredictionsForMatch(
      matchId: string,
      userId: string,
    ): Promise<UserPredictionsResponse | null> {
      const match = committed.matches.find((m) => m.id === matchId);
      if (!match) {
        return null;
      }
      const cycle = committed.match_cycles.find(
        (c) => c.id === match.current_cycle_id,
      );
      if (!cycle) {
        return {
          matchId: match.id,
          cycleId: null,
          cycleNumber: null,
          activeInnings: null,
          openOvers: [],
          lockedOvers: [],
          nextPredictableOver: null,
          predictions: [],
        };
      }

      const activeInnings =
        committed.innings.find(
          (i) => i.match_cycle_id === cycle.id && i.status === 'in_progress',
        ) ?? null;

      const openOvers: number[] = [];
      const lockedOvers: number[] = [];

      if (activeInnings) {
        for (let overNum = 1; overNum <= activeInnings.max_overs; overNum++) {
          const overRow = committed.overs.find(
            (o) => o.innings_id === activeInnings.id && o.over_number === overNum,
          );
          const hasBalls =
            overRow !== undefined &&
            committed.balls.some((b) => b.over_id === overRow.id);
          const isLocked =
            overRow !== undefined &&
            (overRow.status !== 'pending' ||
              hasBalls ||
              overRow.legal_deliveries > 0 ||
              overRow.total_runs > 0);
          if (isLocked) {
            lockedOvers.push(overNum);
          } else {
            openOvers.push(overNum);
          }
        }
      }

      const predictions: PredictionRecord[] = committed.predictions
        .filter((p) => p.match_cycle_id === cycle.id && p.user_id === userId)
        .map((p) => {
          const inn = committed.innings.find((i) => i.id === p.innings_id)!;
          const over = committed.overs.find((o) => o.id === p.over_id)!;
          const hasBalls = committed.balls.some((b) => b.over_id === over.id);
          const status =
            p.settled_at !== null
              ? 'settled'
              : over.status !== 'pending' ||
                  hasBalls ||
                  over.legal_deliveries > 0 ||
                  over.total_runs > 0
                ? 'locked'
                : 'pending';
          return {
            id: p.id,
            matchId: match.id,
            cycleId: cycle.id,
            cycleNumber: cycle.cycle_number,
            inningsId: inn.id,
            inningsNumber: inn.innings_number,
            overId: over.id,
            overNumber: over.over_number,
            bucket: p.predicted_bucket,
            status,
            overStatus: over.status,
            actualBucket: p.actual_bucket,
            points: p.points,
            createdAt: p.created_at.toISOString(),
            settledAt: p.settled_at ? p.settled_at.toISOString() : null,
          };
        })
        .sort(
          (a, b) =>
            a.inningsNumber - b.inningsNumber || a.overNumber - b.overNumber,
        );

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
  };

  const simulatorService = createSimulatorService({
    repository: postgresSimulatorRepository,
    transactionRunner,
    eventPublisher: new BallEventPublisher(),
  });

  return {
    predictionRepository,
    simulatorService,
    getState: () => committed,
    setDelayAfterLock: (ms: number) => {
      delayAfterLockMs = ms;
    },
  };
}

function createInMemoryUsers() {
  const usersById = new Map<string, UserRecord>();
  const usersByEmail = new Map<string, UserRecord>();

  const insert = (input: CreateUserInput, role: UserRole): UserRecord => {
    const email = input.email.trim().toLowerCase();
    if (usersByEmail.has(email)) {
      throw AppError.conflict('Duplicate email');
    }
    const now = new Date();
    const user: UserRecord = {
      id: crypto.randomUUID(),
      email,
      name: input.name,
      passwordHash: input.passwordHash,
      role,
      createdAt: now,
      updatedAt: now,
    };
    usersById.set(user.id, user);
    usersByEmail.set(email, user);
    return user;
  };

  const repo: UserRepository = {
    findByEmail: async (email) => usersByEmail.get(email.trim().toLowerCase()) ?? null,
    findById: async (id) => usersById.get(id) ?? null,
    createFanUser: async (input) => insert(input, 'fan'),
    createAdminUser: async (input) => insert(input, 'admin'),
    getUserRoleById: async (id) => usersById.get(id)?.role ?? null,
  };

  return {
    repo,
    setRole: (id: string, role: UserRole) => {
      const user = usersById.get(id);
      if (user) {
        user.role = role;
      }
    },
  };
}

async function signupUser(
  app: ReturnType<typeof createApp>,
  email: string,
): Promise<{ id: string; token: string }> {
  const res = await request(app).post('/api/auth/signup').send({
    email,
    password: 'ExamplePassword123',
    name: 'Test User',
  });
  expect(res.status).toBe(201);
  return { id: res.body.user.id as string, token: res.body.token as string };
}

beforeAll(() => {
  if (!env.JWT_SECRET) {
    (env as { JWT_SECRET?: string }).JWT_SECRET = 'test-only-jwt-secret';
  }
});

describe('Fan predictions, validation, locking, and retrieval', () => {
  it('allows authenticated fans to submit predictions, ignores client userId/cycleId, and retrieves status', async () => {
    const store = createFakePredictionStore(3);
    const users = createInMemoryUsers();
    const app = createApp({
      userRepository: users.repo,
      predictionRepository: store.predictionRepository,
      simulatorService: store.simulatorService,
    });

    const fan = await signupUser(app, 'fan1@example.com');

    const submitRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({
        innings: 1,
        over: 2,
        bucket: '6-10',
        userId: 'spoofed-user',
        cycleId: 'spoofed-cycle',
      });

    expect(submitRes.status).toBe(201);
    expect(submitRes.body.prediction).toMatchObject({
      matchId: 'demo',
      cycleId: 'cycle-1',
      cycleNumber: 1,
      inningsNumber: 1,
      overNumber: 2,
      bucket: '6-10',
      status: 'pending',
      actualBucket: null,
      points: null,
    });

    // Future over 2 was pre-created without assigning a premature bowler
    const preCreatedOver2 = store
      .getState()
      .overs.find((o) => o.innings_id === 'innings-1' && o.over_number === 2);
    expect(preCreatedOver2?.bowler_id).toBeNull();
    expect(preCreatedOver2?.status).toBe('pending');

    const meRes = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${fan.token}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body).toMatchObject({
      matchId: 'demo',
      cycleNumber: 1,
      openOvers: [1, 2, 3],
      lockedOvers: [],
      nextPredictableOver: 1,
    });
    expect(meRes.body.predictions).toHaveLength(1);
    expect(meRes.body.predictions[0].overNumber).toBe(2);
  });

  it('enforces auth, fan-only role, input validation, and 404 for unknown matches', async () => {
    const store = createFakePredictionStore(3);
    const users = createInMemoryUsers();
    const app = createApp({
      userRepository: users.repo,
      predictionRepository: store.predictionRepository,
      simulatorService: store.simulatorService,
    });

    const fan = await signupUser(app, 'fan-role@example.com');
    const admin = await signupUser(app, 'admin-role@example.com');
    users.setRole(admin.id, 'admin');

    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .send({ innings: 1, over: 1, bucket: '0-5' })
      ).status,
    ).toBe(401);

    expect(
      (await request(app).get('/api/matches/demo/predictions/me')).status,
    ).toBe(401);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ innings: 1, over: 1, bucket: '0-5' })
      ).status,
    ).toBe(403);

    for (const invalidBody of [
      { innings: 3, over: 1, bucket: '0-5' },
      { innings: 1, over: 0, bucket: '0-5' },
      { innings: 1, over: 1.5, bucket: '0-5' },
      { innings: 1, over: 1, bucket: '20+' },
      { innings: 1, over: 4, bucket: '6-10' }, // > maxOvers (3)
      {},
    ]) {
      const bad = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send(invalidBody);
      expect(bad.status).toBe(400);
    }

    // Predicting innings 2 while innings 1 is active returns 409
    const inactiveInnings = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 2, over: 1, bucket: '0-5' });
    expect(inactiveInnings.status).toBe(409);

    expect(
      (
        await request(app)
          .post('/api/matches/nonexistent/predictions')
          .set('Authorization', `Bearer ${fan.token}`)
          .send({ innings: 1, over: 1, bucket: '0-5' })
      ).status,
    ).toBe(404);

    expect(
      (
        await request(app)
          .get('/api/matches/nonexistent/predictions/me')
          .set('Authorization', `Bearer ${fan.token}`)
      ).status,
    ).toBe(404);
  });

  it('rejects duplicate and concurrent duplicate predictions with HTTP 409', async () => {
    const store = createFakePredictionStore(3);
    const users = createInMemoryUsers();
    const app = createApp({
      userRepository: users.repo,
      predictionRepository: store.predictionRepository,
      simulatorService: store.simulatorService,
    });

    const fan = await signupUser(app, 'dup-fan@example.com');

    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 1, bucket: '0-5' }),
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 1, bucket: '11+' }),
    ]);

    expect([resA.status, resB.status].sort((a, b) => a - b)).toEqual([201, 409]);
    expect(store.getState().predictions).toHaveLength(1);
  });

  it('locks predictions immediately after first delivery including wides/no-balls and handles simulator race cleanly', async () => {
    const store = createFakePredictionStore(3);
    const users = createInMemoryUsers();
    const app = createApp({
      userRepository: users.repo,
      predictionRepository: store.predictionRepository,
      simulatorService: store.simulatorService,
    });

    const fan1 = await signupUser(app, 'race-fan1@example.com');
    const fan2 = await signupUser(app, 'race-fan2@example.com');

    // Fan 1 predicts over 2 before over 1 starts; Fan 2 tries to predict over 1 concurrently with a wide delivery
    const preOver2 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan1.token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(preOver2.status).toBe(201);
    const preCreatedOver2Id = preOver2.body.prediction.overId as string;

    // Bowl a wide as the very first delivery of over 1 (0 legal deliveries, but over is now started!)
    await store.simulatorService.simulateNextBall('demo', { kind: 'wide' });

    const afterWide = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(afterWide.status).toBe(409);

    // Bowl a no-ball on over 2 after over 1 finishes -> verify pre-created over 2 row is reused without duplicates
    for (let i = 0; i < 6; i++) {
      await store.simulatorService.simulateNextBall('demo', { kind: 'dot' });
    }
    const oversInnings1 = store
      .getState()
      .overs.filter((o) => o.innings_id === 'innings-1' && o.over_number === 2);
    expect(oversInnings1).toHaveLength(1);
    expect(oversInnings1[0]?.id).toBe(preCreatedOver2Id);
    expect(oversInnings1[0]?.bowler_id).not.toBeNull();

    // First ball of over 2 is a no-ball -> locks over 2 immediately
    await store.simulatorService.simulateNextBall('demo', { kind: 'no_ball' });

    const afterNoBallOver2 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({ innings: 1, over: 2, bucket: '11+' });
    expect(afterNoBallOver2.status).toBe(409);

    // GET /predictions/me for fan1 shows over 2 as locked and over 3 as open
    const meRes = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${fan1.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.openOvers).toEqual([3]);
    expect(meRes.body.lockedOvers).toEqual([1, 2]);
    expect(meRes.body.nextPredictableOver).toBe(3);
    expect(meRes.body.predictions[0].status).toBe('locked');

    // Concurrent simulator vs prediction race on over 3: whichever acquires match lock first determines outcome cleanly
    store.setDelayAfterLock(15);
    const [simFinish, racePredict] = await Promise.all([
      (async () => {
        for (let i = 0; i < 6; i++) {
          await store.simulatorService.simulateNextBall('demo', { kind: 'dot' });
        }
      })(),
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan2.token}`)
        .send({ innings: 1, over: 3, bucket: '0-5' }),
    ]);
    expect(simFinish).toBeUndefined();
    expect([201, 409]).toContain(racePredict.status);
  });

  it('isolates predictions across match cycles', async () => {
    const store = createFakePredictionStore(1);
    const users = createInMemoryUsers();
    const app = createApp({
      userRepository: users.repo,
      predictionRepository: store.predictionRepository,
      simulatorService: store.simulatorService,
    });

    const fan = await signupUser(app, 'cycle-fan@example.com');

    // Predict over 1 of cycle 1
    const c1Pred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(c1Pred.status).toBe(201);
    expect(c1Pred.body.prediction.cycleNumber).toBe(1);

    // Complete cycle 1 (innings 1: 6 dots; innings 2: four -> ends cycle 1 and starts cycle 2)
    for (let i = 0; i < 6; i++) {
      await store.simulatorService.simulateNextBall('demo', { kind: 'dot' });
    }
    await store.simulatorService.simulateNextBall('demo', { kind: 'four' });

    // In cycle 2, /predictions/me shows empty predictions for cycle 2 and open over 1
    const c2Me = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${fan.token}`);
    expect(c2Me.status).toBe(200);
    expect(c2Me.body.cycleNumber).toBe(2);
    expect(c2Me.body.predictions).toEqual([]);
    expect(c2Me.body.openOvers).toEqual([1]);

    // Fan can predict over 1 in cycle 2 without colliding with cycle 1
    const c2Pred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(c2Pred.status).toBe(201);
    expect(c2Pred.body.prediction.cycleNumber).toBe(2);
    expect(store.getState().predictions).toHaveLength(2);
  });
});
