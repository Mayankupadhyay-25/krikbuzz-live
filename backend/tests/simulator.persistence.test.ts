import type { QueryResult, QueryResultRow } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { runTransaction, type TransactionClient } from '../src/config/database.js';
import { postgresSimulatorRepository } from '../src/repositories/simulator.repository.js';
import { createSimulatorService } from '../src/services/simulator.service.js';
import {
  BallEventPublisher,
  createSimulatorScheduler,
  type PlayerRoleHint,
} from '../src/simulator/index.js';

interface FakeDbState {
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
  }>;
}

function buildSeedState(maxOvers = 1): FakeDbState {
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
  };
}

function createFakeTransactionalDb(maxOvers = 1) {
  let committedState = buildSeedState(maxOvers);
  let lockChain = Promise.resolve();
  const auditLog: string[] = [];
  let failOnNextMatchUpdate = false;

  const transactionRunner = async <T>(
    callback: (client: TransactionClient) => Promise<T>,
  ): Promise<T> => {
    let releaseLock!: () => void;
    const prevLock = lockChain;
    lockChain = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await prevLock;

    let workingState: FakeDbState = structuredClone(committedState);

    const client: TransactionClient = {
      async query<R extends QueryResultRow = QueryResultRow>(
        sql: string,
        params: unknown[] = [],
      ): Promise<QueryResult<R>> {
        const trimmed = sql.trim();

        if (trimmed === 'BEGIN') {
          auditLog.push('BEGIN');
          return { rows: [], rowCount: 0, command: 'BEGIN', oid: 0, fields: [] } as never;
        }
        if (trimmed === 'COMMIT') {
          committedState = workingState;
          auditLog.push('COMMIT');
          return { rows: [], rowCount: 0, command: 'COMMIT', oid: 0, fields: [] } as never;
        }
        if (trimmed === 'ROLLBACK') {
          workingState = structuredClone(committedState);
          auditLog.push('ROLLBACK');
          return { rows: [], rowCount: 0, command: 'ROLLBACK', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM matches')) {
          const rows = workingState.matches.filter((m) => m.id === params[0]);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM match_cycles')) {
          const rows = workingState.match_cycles.filter((c) => c.id === params[0]);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM players')) {
          const rows = workingState.players.filter((p) => p.match_id === params[0]);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM innings')) {
          const rows = workingState.innings
            .filter((i) => i.match_cycle_id === params[0])
            .sort((a, b) => a.innings_number - b.innings_number);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM overs')) {
          const rows = workingState.overs
            .filter((o) => o.innings_id === params[0])
            .sort((a, b) => a.over_number - b.over_number);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM balls')) {
          const rows = workingState.balls
            .filter((b) => b.innings_id === params[0])
            .sort((a, b) => a.sequence_number - b.sequence_number);
          return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never;
        }

        if (trimmed.startsWith('INSERT INTO balls')) {
          const seq = Number(params[5]);
          if (
            workingState.balls.some(
              (b) => b.match_id === params[1] && b.sequence_number === seq,
            )
          ) {
            throw new Error('duplicate key value violates unique constraint');
          }
          workingState.balls.push({
            id: String(params[0]),
            match_id: String(params[1]),
            match_cycle_id: String(params[2]),
            innings_id: String(params[3]),
            over_id: String(params[4]),
            sequence_number: seq,
            delivery_number: Number(params[6]),
            is_legal_delivery: Boolean(params[7]),
            batsman_id: String(params[8]),
            bowler_id: String(params[9]),
            bat_runs: Number(params[10]),
            extra_runs: Number(params[11]),
            extra_type: params[12] as FakeDbState['balls'][number]['extra_type'],
            total_runs: Number(params[13]),
            is_wicket: Boolean(params[14]),
            dismissed_player_id: (params[15] as string | null) ?? null,
            dismissal_type: (params[16] as string | null) ?? null,
            is_bowler_wicket: Boolean(params[17]),
            score_runs: Number(params[18]),
            score_wickets: Number(params[19]),
            score_legal_balls: Number(params[20]),
          });
          return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
        }

        if (trimmed.startsWith('UPDATE overs')) {
          const over = workingState.overs.find((o) => o.id === params[0]);
          if (over) {
            over.total_runs = Number(params[1]);
            over.legal_deliveries = Number(params[2]);
            over.status = params[3] as FakeDbState['overs'][number]['status'];
            over.bowler_id = String(params[4]);
          }
          return { rows: [], rowCount: 1, command: 'UPDATE', oid: 0, fields: [] } as never;
        }

        if (trimmed.startsWith('UPDATE innings')) {
          const inn = workingState.innings.find((i) => i.id === params[0]);
          if (inn) {
            inn.total_runs = Number(params[1]);
            inn.wickets = Number(params[2]);
            inn.legal_balls = Number(params[3]);
            inn.status = params[4] as FakeDbState['innings'][number]['status'];
            inn.striker_id = (params[5] as string | null) ?? null;
            inn.non_striker_id = (params[6] as string | null) ?? null;
            inn.next_batsman_order = Number(params[7]);
            inn.is_free_hit = Boolean(params[8]);
          }
          return { rows: [], rowCount: 1, command: 'UPDATE', oid: 0, fields: [] } as never;
        }

        if (trimmed.startsWith('INSERT INTO overs')) {
          const inningsId = String(params[1]);
          const overNumber = Number(params[2]);
          const bowlerId = String(params[3]);
          const existing = workingState.overs.find(
            (o) => o.innings_id === inningsId && o.over_number === overNumber,
          );
          if (existing) {
            existing.bowler_id = existing.bowler_id ?? bowlerId;
          } else {
            workingState.overs.push({
              id: String(params[0]),
              innings_id: inningsId,
              over_number: overNumber,
              total_runs: 0,
              legal_deliveries: 0,
              status: 'pending',
              bowler_id: bowlerId,
            });
          }
          return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
        }

        if (trimmed.startsWith('INSERT INTO innings')) {
          const isSecond = trimmed.includes(', 2,');
          workingState.innings.push({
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
          const cycle = workingState.match_cycles.find((c) => c.id === params[0]);
          if (cycle) {
            cycle.status = 'completed';
            cycle.winner_team = (params[1] as string | null) ?? null;
            cycle.result_summary = (params[2] as string | null) ?? null;
          }
          return { rows: [], rowCount: 1, command: 'UPDATE', oid: 0, fields: [] } as never;
        }

        if (trimmed.startsWith('INSERT INTO match_cycles')) {
          workingState.match_cycles.push({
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
            throw new Error('Simulated DB write failure');
          }
          const match = workingState.matches.find((m) => m.id === params[0]);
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

        if (trimmed.startsWith('UPDATE predictions')) {
          return { rows: [], rowCount: 0, command: 'UPDATE', oid: 0, fields: [] } as never;
        }

        if (trimmed.includes('FROM predictions p')) {
          return { rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [] } as never;
        }

        throw new Error(`Unhandled SQL in fake DB: ${trimmed}`);
      },
      release: vi.fn(),
    };

    try {
      return await runTransaction({ connect: async () => client }, callback);
    } finally {
      releaseLock();
    }
  };

  return {
    transactionRunner,
    getState: () => committedState,
    getAuditLog: () => auditLog,
    failNextMatchUpdate: () => {
      failOnNextMatchUpdate = true;
    },
  };
}

describe('persistent simulator lifecycle and concurrency', () => {
  it('allocates consecutive sequences, serializes concurrent ticks, and publishes events only after commit', async () => {
    const db = createFakeTransactionalDb(20);
    const publisher = new BallEventPublisher();
    const publishedSeqs: number[] = [];

    publisher.subscribe((event) => {
      db.getAuditLog().push(`PUBLISH:${event.seq}`);
      publishedSeqs.push(event.seq);
    });

    const service = createSimulatorService({
      repository: postgresSimulatorRepository,
      transactionRunner: db.transactionRunner,
      eventPublisher: publisher,
    });

    const results = await Promise.all([
      service.simulateNextBall('demo', { kind: 'single' }),
      service.simulateNextBall('demo', { kind: 'four' }),
      service.simulateNextBall('demo', { kind: 'dot' }),
    ]);

    expect(results.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(publishedSeqs).toEqual([1, 2, 3]);
    expect(db.getState().matches[0]?.last_sequence_number).toBe(3);
    expect(db.getState().balls).toHaveLength(3);

    const log = db.getAuditLog();
    expect(log.indexOf('COMMIT')).toBeLessThan(log.indexOf('PUBLISH:1'));
  });

  it('rolls back partial writes without sequence gaps or event publication on failure', async () => {
    const db = createFakeTransactionalDb(20);
    const publisher = new BallEventPublisher();
    const published: number[] = [];
    publisher.subscribe((ev) => published.push(ev.seq));

    const service = createSimulatorService({
      repository: postgresSimulatorRepository,
      transactionRunner: db.transactionRunner,
      eventPublisher: publisher,
    });

    await service.simulateNextBall('demo', { kind: 'four' });
    db.failNextMatchUpdate();

    await expect(service.simulateNextBall('demo', { kind: 'six' })).rejects.toThrow(
      'Simulated DB write failure',
    );

    expect(db.getState().matches[0]?.last_sequence_number).toBe(1);
    expect(db.getState().balls).toHaveLength(1);
    expect(db.getState().innings[0]?.total_runs).toBe(4);
    expect(published).toEqual([1]);

    // Next ball continues cleanly at seq 2 with no gap
    const recovered = await service.simulateNextBall('demo', { kind: 'single' });
    expect(recovered.seq).toBe(2);
    expect(db.getState().matches[0]?.last_sequence_number).toBe(2);
  });

  it('handles over/innings transitions, automatic cycle rollover, sequence continuity, and restart recovery', async () => {
    const db = createFakeTransactionalDb(1);
    const publisher = new BallEventPublisher();
    const serviceA = createSimulatorService({
      repository: postgresSimulatorRepository,
      transactionRunner: db.transactionRunner,
      eventPublisher: publisher,
    });

    // Play 5 deliveries in Innings 1 including a no-ball (free hit) + wicket attempt on free hit
    await serviceA.simulateNextBall('demo', { kind: 'four' });
    await serviceA.simulateNextBall('demo', { kind: 'no_ball', runsOnExtra: 1 });
    await serviceA.simulateNextBall('demo', { kind: 'wicket', dismissalType: 'caught' }); // dot on free hit
    await serviceA.simulateNextBall('demo', { kind: 'single' });
    await serviceA.simulateNextBall('demo', { kind: 'dot' });

    // Simulate backend restart by creating a fresh service instance reading persisted DB state
    const serviceAfterRestart = createSimulatorService({
      repository: postgresSimulatorRepository,
      transactionRunner: db.transactionRunner,
      eventPublisher: publisher,
    });

    // 2 more dots finish Innings 1 (6 legal balls total: no-ball did not count as legal)
    await serviceAfterRestart.simulateNextBall('demo', { kind: 'dot' });
    const innings1Last = await serviceAfterRestart.simulateNextBall('demo', { kind: 'dot' });

    expect(innings1Last.innings.completed).toBe(true);
    expect(innings1Last.innings.number).toBe(1);
    expect(innings1Last.score.totalRuns).toBe(7);

    // Innings 2 should now be active with target 8
    const stateAfterInnings1 = db.getState();
    const innings2 = stateAfterInnings1.innings.find((i) => i.innings_number === 2);
    expect(innings2?.target_runs).toBe(8);
    expect(innings2?.batting_team).toBe('Australia');

    // Score 2 sixes in Innings 2 to complete the chase and trigger Cycle 2 automatically
    await serviceAfterRestart.simulateNextBall('demo', { kind: 'six' });
    const matchEndBall = await serviceAfterRestart.simulateNextBall('demo', { kind: 'six' });

    expect(matchEndBall.matchCompleted).toBe(true);
    expect(matchEndBall.matchResult?.winnerTeam).toBe('Australia');
    expect(matchEndBall.cycle.number).toBe(1);
    expect(matchEndBall.cycle.nextCycleNumber).toBe(2);

    const stateAfterCycleRollover = db.getState();
    expect(stateAfterCycleRollover.match_cycles).toHaveLength(2);
    expect(stateAfterCycleRollover.match_cycles[0]?.status).toBe('completed');
    expect(stateAfterCycleRollover.match_cycles[1]?.status).toBe('live');
    expect(stateAfterCycleRollover.matches[0]?.current_cycle_id).toBe(
      stateAfterCycleRollover.match_cycles[1]?.id,
    );
    const seqBeforeNewCycle = stateAfterCycleRollover.matches[0]!.last_sequence_number;

    // Historical balls from cycle 1 remain intact and seq never resets in cycle 2
    const cycle2Ball1 = await serviceAfterRestart.simulateNextBall('demo', { kind: 'single' });
    expect(cycle2Ball1.cycle.number).toBe(2);
    expect(cycle2Ball1.seq).toBe(seqBeforeNewCycle + 1);
    expect(db.getState().balls.filter((b) => b.match_cycle_id === 'cycle-1')).toHaveLength(9);
  });
});

describe('simulator scheduler', () => {
  it('runs immediately on start, prevents overlapping ticks, recovers from errors, and stops gracefully', async () => {
    let calls = 0;
    let resolveBlockedTick!: () => void;
    const errors: string[] = [];

    const mockService = {
      async simulateNextBall() {
        calls += 1;
        if (calls === 1) {
          throw new Error('Transient DB error');
        }
        if (calls === 2) {
          await new Promise<void>((resolve) => {
            resolveBlockedTick = resolve;
          });
        }
        return {} as never;
      },
    };

    const scheduler = createSimulatorScheduler({
      matchId: 'demo',
      intervalMs: 25,
      service: mockService,
      onError: (err) => errors.push(err.message),
    });

    scheduler.start();
    // Immediate tick runs and hits transient error
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errors).toEqual(['Transient DB error']);
    expect(calls).toBe(1);

    // Next interval starts tick 2 (which stays active across multiple 25ms intervals)
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(scheduler.isTickActive()).toBe(true);
    expect(calls).toBe(2); // Overlap prevented!

    // Graceful stop clears timer and waits for in-flight tick 2 to finish
    let stopped = false;
    const stopPromise = scheduler.stop().then(() => {
      stopped = true;
    });
    expect(stopped).toBe(false);
    resolveBlockedTick();
    await stopPromise;
    expect(stopped).toBe(true);
    expect(scheduler.isRunning()).toBe(false);
  });
});
