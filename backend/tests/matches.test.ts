import crypto from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import type {
  MatchDetail,
  MatchRepository,
  MatchSummary,
} from '../src/repositories/match.repository.js';
import type {
  CreateUserInput,
  UserRepository,
} from '../src/repositories/user.repository.js';
import { createSimulatorService } from '../src/services/simulator.service.js';
import {
  BallEventPublisher,
  createInitialMatchState,
  createScoreSnapshot,
  serializeBallEvent,
  simulateNextDelivery,
  type MatchSquads,
  type MatchState,
  type PlayerProfile,
  type PlayerRoleHint,
  type SerializedBallEvent,
} from '../src/simulator/index.js';
import type { UserRecord, UserRole } from '../src/types/auth.types.js';
import { AppError } from '../src/utils/errors.js';

function createSquad(teamName: string): PlayerProfile[] {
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

  return roles.map((roleHint, idx) => ({
    id: `${teamName.toLowerCase()}-${idx + 1}`,
    teamName,
    playerName: `${teamName} Player ${idx + 1}`,
    battingOrder: idx + 1,
    roleHint,
  }));
}

function createInMemoryMatchStore(maxOvers = 1) {
  const squads: MatchSquads = {
    teamA: createSquad('India'),
    teamB: createSquad('Australia'),
  };
  const playerNames = new Map<string, string>(
    [...squads.teamA, ...squads.teamB].map((p) => [p.id, p.playerName]),
  );

  let cycleNumber = 1;
  let cycleId = 'cycle-1';
  let inningsIds: Record<number, string> = { 1: 'innings-1', 2: 'innings-2' };
  let state: MatchState = createInitialMatchState({
    matchId: 'demo',
    teamA: 'India',
    teamB: 'Australia',
    teamASquad: squads.teamA,
    teamBSquad: squads.teamB,
    maxOvers,
  });
  let recentResult: MatchDetail['recentResult'] = null;
  const ballHistory: SerializedBallEvent[] = [];
  const publisher = new BallEventPublisher();

  const matchRepository: MatchRepository = {
    async listMatches(): Promise<MatchSummary[]> {
      const inn = state.innings[state.currentInningsNumber - 1]!;
      return [
        {
          id: state.matchId,
          title: 'India vs Australia',
          teamA: state.teamA,
          teamB: state.teamB,
          format: 'T20',
          status: state.status,
          currentCycleId: cycleId,
          currentCycleNumber: cycleNumber,
          currentInnings: {
            id: inningsIds[inn.inningsNumber]!,
            number: inn.inningsNumber,
            battingTeam: inn.battingTeam,
            bowlingTeam: inn.bowlingTeam,
            status: inn.status,
            maxOvers: inn.maxOvers,
          },
          score: createScoreSnapshot(inn.totalRuns, inn.wickets, inn.legalBalls),
          targetRuns: inn.targetRuns,
          lastSequenceNumber: state.lastSequenceNumber,
        },
      ];
    },

    async getMatchDetail(matchId: string): Promise<MatchDetail | null> {
      if (matchId !== 'demo') {
        return null;
      }

      const activeInn = state.innings[state.currentInningsNumber - 1]!;
      return {
        id: state.matchId,
        title: 'India vs Australia',
        teamA: state.teamA,
        teamB: state.teamB,
        format: 'T20',
        status: state.status,
        lastSequenceNumber: state.lastSequenceNumber,
        currentCycle: {
          id: cycleId,
          number: cycleNumber,
          status: 'live',
        },
        currentInnings: {
          id: inningsIds[activeInn.inningsNumber]!,
          number: activeInn.inningsNumber,
          battingTeam: activeInn.battingTeam,
          bowlingTeam: activeInn.bowlingTeam,
          status: activeInn.status,
          maxOvers: activeInn.maxOvers,
          targetRuns: activeInn.targetRuns,
          isFreeHit: activeInn.isFreeHit,
        },
        currentOver: {
          id: `over-${activeInn.currentOver.overNumber}`,
          number: activeInn.currentOver.overNumber,
          totalRuns: activeInn.currentOver.totalRuns,
          legalDeliveries: activeInn.currentOver.legalDeliveries,
          status: activeInn.currentOver.status,
          bowlerId: activeInn.currentOver.bowlerId,
          bowlerName: playerNames.get(activeInn.currentOver.bowlerId) ?? null,
        },
        score: createScoreSnapshot(
          activeInn.totalRuns,
          activeInn.wickets,
          activeInn.legalBalls,
        ),
        targetRuns: activeInn.targetRuns,
        activeBatsmen: {
          striker: activeInn.batsmen[activeInn.strikerId] ?? null,
          nonStriker: activeInn.batsmen[activeInn.nonStrikerId] ?? null,
        },
        currentBowler: activeInn.bowlers[activeInn.currentOver.bowlerId] ?? null,
        scorecard: {
          innings: state.innings.map((inn) => ({
            id: inningsIds[inn.inningsNumber]!,
            inningsNumber: inn.inningsNumber,
            battingTeam: inn.battingTeam,
            bowlingTeam: inn.bowlingTeam,
            status: inn.status,
            totalRuns: inn.totalRuns,
            wickets: inn.wickets,
            legalBalls: inn.legalBalls,
            ...createScoreSnapshot(inn.totalRuns, inn.wickets, inn.legalBalls),
            maxOvers: inn.maxOvers,
            targetRuns: inn.targetRuns,
            batting: Object.values(inn.batsmen),
            bowling: Object.values(inn.bowlers).filter(
              (b) => b.legalDeliveries > 0 || b.runsConceded > 0,
            ),
          })),
        },
        recentResult,
      };
    },

    async matchExists(matchId: string): Promise<boolean> {
      return matchId === 'demo';
    },

    async getBallsSince(matchId: string, sinceSeq: number): Promise<SerializedBallEvent[]> {
      if (matchId !== 'demo') {
        return [];
      }
      return ballHistory
        .filter((b) => b.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq);
    },

    async getReplaySnapshot(matchId: string, sinceSeq: number) {
      const balls =
        matchId === 'demo'
          ? ballHistory.filter((b) => b.seq > sinceSeq).sort((a, b) => a.seq - b.seq)
          : [];
      return {
        highWaterMark: state.lastSequenceNumber,
        balls,
      };
    },
  };

  const simulatorService = createSimulatorService({
    eventPublisher: publisher,
    transactionRunner: async (callback) =>
      callback({
        query: async () => ({ rows: [], rowCount: 0, command: '', oid: 0, fields: [] }),
        release: () => undefined,
      } as never),
    repository: {
      loadMatchStateForUpdate: async (_client, matchId) => {
        if (matchId !== 'demo') {
          throw AppError.notFound(`Match "${matchId}" not found`);
        }
        const activeInn = state.innings[state.currentInningsNumber - 1]!;
        return {
          matchState: state,
          squads,
          cycleId,
          cycleNumber,
          activeInningsId: inningsIds[activeInn.inningsNumber]!,
          activeOverId: `over-${activeInn.currentOver.overNumber}`,
          activeOverTotalRuns: activeInn.currentOver.totalRuns,
          activeOverLegalDeliveries: activeInn.currentOver.legalDeliveries,
          playerNamesById: Object.fromEntries(playerNames.entries()),
        };
      },
      persistBallTransition: async (_client, { nextState, event }) => {
        const prevCycleId = cycleId;
        const prevCycleNum = cycleNumber;
        const activeInn = state.innings[event.inningsNumber - 1]!;
        const ballId = `ball-${event.sequenceNumber}`;
        let nextCycleId: string | null = null;
        let nextCycleNumber: number | null = null;

        if (event.matchCompleted) {
          recentResult = {
            cycleNumber,
            winnerTeam: nextState.result?.winnerTeam ?? null,
            resultSummary: nextState.result?.summary ?? null,
            endedAt: new Date().toISOString(),
          };
          cycleNumber += 1;
          cycleId = `cycle-${cycleNumber}`;
          nextCycleId = cycleId;
          nextCycleNumber = cycleNumber;
          inningsIds = {
            1: `cycle-${cycleNumber}-innings-1`,
            2: `cycle-${cycleNumber}-innings-2`,
          };
          const reset = createInitialMatchState({
            matchId: 'demo',
            teamA: 'India',
            teamB: 'Australia',
            teamASquad: squads.teamA,
            teamBSquad: squads.teamB,
            maxOvers,
          });
          state = {
            ...reset,
            lastSequenceNumber: nextState.lastSequenceNumber,
          };
        } else {
          state = nextState;
        }

        const serialized = serializeBallEvent({
          matchId: 'demo',
          seq: event.sequenceNumber,
          cycleId: prevCycleId,
          cycleNumber: prevCycleNum,
          nextCycleId,
          nextCycleNumber,
          inningsId: inningsIds[event.inningsNumber]!,
          inningsNumber: event.inningsNumber,
          battingTeam: activeInn.battingTeam,
          bowlingTeam: activeInn.bowlingTeam,
          targetRuns: activeInn.targetRuns,
          inningsCompleted: event.inningsCompleted,
          ballId,
          overId: `over-${event.overNumber}`,
          overNumber: event.overNumber,
          deliveryNumber: event.deliveryNumber,
          batsmanId: event.batsmanId,
          batsmanName: playerNames.get(event.batsmanId) ?? 'Unknown',
          bowlerId: event.bowlerId,
          bowlerName: playerNames.get(event.bowlerId) ?? 'Unknown',
          dismissedPlayerId: event.dismissedPlayerId,
          dismissedPlayerName: event.dismissedPlayerId
            ? (playerNames.get(event.dismissedPlayerId) ?? null)
            : null,
          outcome: event.outcome,
          overCompleted: event.overCompleted,
          commentary: null,
          commentaryStatus: 'pending',
          score: event.scoreAfter,
          matchCompleted: event.matchCompleted,
          matchResult: nextState.result,
          timestamp: new Date().toISOString(),
        });

        // Verify timestamp/payload consistency with published event by pushing serialized after commit
        ballHistory.push(serialized);

        return {
          ballId,
          nextCycleId,
          nextCycleNumber,
          settlement: null,
          leaderboard: [],
        };
      },
    },
    randomSource: () => 0.4, // deterministic single
  });

  // Helper to force specific delivery outcome into history for cross-cycle testing
  const playDirect = async (spec: Parameters<typeof simulateNextDelivery>[2]) => {
    const prevCycleId = cycleId;
    const prevCycleNum = cycleNumber;
    const activeInn = state.innings[state.currentInningsNumber - 1]!;
    const { nextState, event } = simulateNextDelivery(state, squads, spec);
    const ballId = `ball-${event.sequenceNumber}`;
    let nextCycleId: string | null = null;
    let nextCycleNumber: number | null = null;

    const currentInningsId = inningsIds[event.inningsNumber]!;
    if (event.matchCompleted) {
      recentResult = {
        cycleNumber,
        winnerTeam: nextState.result?.winnerTeam ?? null,
        resultSummary: nextState.result?.summary ?? null,
        endedAt: new Date().toISOString(),
      };
      cycleNumber += 1;
      cycleId = `cycle-${cycleNumber}`;
      nextCycleId = cycleId;
      nextCycleNumber = cycleNumber;
      inningsIds = {
        1: `cycle-${cycleNumber}-innings-1`,
        2: `cycle-${cycleNumber}-innings-2`,
      };
      state = {
        ...createInitialMatchState({
          matchId: 'demo',
          teamA: 'India',
          teamB: 'Australia',
          teamASquad: squads.teamA,
          teamBSquad: squads.teamB,
          maxOvers,
        }),
        lastSequenceNumber: nextState.lastSequenceNumber,
      };
    } else {
      state = nextState;
    }

    const serialized = serializeBallEvent({
      matchId: 'demo',
      seq: event.sequenceNumber,
      cycleId: prevCycleId,
      cycleNumber: prevCycleNum,
      nextCycleId,
      nextCycleNumber,
      inningsId: currentInningsId,
      inningsNumber: event.inningsNumber,
      battingTeam: activeInn.battingTeam,
      bowlingTeam: activeInn.bowlingTeam,
      targetRuns: activeInn.targetRuns,
      inningsCompleted: event.inningsCompleted,
      ballId,
      overId: `over-${event.overNumber}`,
      overNumber: event.overNumber,
      deliveryNumber: event.deliveryNumber,
      batsmanId: event.batsmanId,
      batsmanName: playerNames.get(event.batsmanId) ?? 'Unknown',
      bowlerId: event.bowlerId,
      bowlerName: playerNames.get(event.bowlerId) ?? 'Unknown',
      dismissedPlayerId: event.dismissedPlayerId,
      dismissedPlayerName: event.dismissedPlayerId
        ? (playerNames.get(event.dismissedPlayerId) ?? null)
        : null,
      outcome: event.outcome,
      overCompleted: event.overCompleted,
      commentary: null,
      commentaryStatus: 'pending',
      score: event.scoreAfter,
      matchCompleted: event.matchCompleted,
      matchResult: nextState.result,
      timestamp: new Date().toISOString(),
    });
    ballHistory.push(serialized);
    return serialized;
  };

  return { matchRepository, simulatorService, publisher, playDirect };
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
    promoteToAdmin: (id: string) => {
      const u = usersById.get(id);
      if (u) {
        u.role = 'admin';
      }
    },
  };
}

beforeAll(() => {
  if (!env.JWT_SECRET) {
    (env as { JWT_SECRET?: string }).JWT_SECRET = 'test-only-jwt-secret';
  }
});

describe('Match and ball history REST endpoints', () => {
  it('lists available matches including demo and returns match details with 404 for unknown matches', async () => {
    const store = createInMemoryMatchStore(20);
    const app = createApp({ matchRepository: store.matchRepository });

    await store.playDirect({ kind: 'four' });
    await store.playDirect({ kind: 'single' });

    const listRes = await request(app).get('/api/matches');
    expect(listRes.status).toBe(200);
    expect(listRes.body.matches).toHaveLength(1);
    expect(listRes.body.matches[0]).toMatchObject({
      id: 'demo',
      title: 'India vs Australia',
      teamA: 'India',
      teamB: 'Australia',
      format: 'T20',
      status: 'live',
      currentCycleNumber: 1,
      lastSequenceNumber: 2,
      score: {
        totalRuns: 5,
        wickets: 0,
        legalBalls: 2,
        oversNotation: '0.2',
        currentRunRate: 15,
      },
    });

    const detailRes = await request(app).get('/api/matches/demo');
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.match).toMatchObject({
      id: 'demo',
      lastSequenceNumber: 2,
      currentCycle: { number: 1, status: 'live' },
      currentInnings: { number: 1, battingTeam: 'India', bowlingTeam: 'Australia' },
      score: { totalRuns: 5, wickets: 0, legalBalls: 2, oversNotation: '0.2' },
    });
    expect(detailRes.body.match.activeBatsmen.striker).not.toBeNull();
    expect(detailRes.body.match.currentBowler).not.toBeNull();
    expect(detailRes.body.match.scorecard.innings).toHaveLength(1);

    const missingRes = await request(app).get('/api/matches/nonexistent');
    expect(missingRes.status).toBe(404);
  });

  it('returns strictly ordered ball history across cycles, supports since filtering, and validates query params', async () => {
    const store = createInMemoryMatchStore(1);
    const app = createApp({ matchRepository: store.matchRepository });

    // Complete 1-over innings 1 (6 dots -> 0 runs, target 1) then hit a four in innings 2 -> triggers cycle 2
    for (let i = 0; i < 6; i++) {
      await store.playDirect({ kind: 'dot' });
    }
    await store.playDirect({ kind: 'four' }); // completes cycle 1 at seq 7
    await store.playDirect({ kind: 'six' }); // cycle 2 seq 8

    const allBallsRes = await request(app).get('/api/matches/demo/balls');
    expect(allBallsRes.status).toBe(200);
    expect(allBallsRes.body.balls).toHaveLength(8);
    expect(allBallsRes.body.balls.map((b: SerializedBallEvent) => b.seq)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    // Includes historical cycle 1 balls AND new cycle 2 ball
    expect(allBallsRes.body.balls[6].cycle.number).toBe(1);
    expect(allBallsRes.body.balls[6].matchCompleted).toBe(true);
    expect(allBallsRes.body.balls[7].cycle.number).toBe(2);

    const sinceRes = await request(app).get('/api/matches/demo/balls?since=5');
    expect(sinceRes.status).toBe(200);
    expect(sinceRes.body.balls.map((b: SerializedBallEvent) => b.seq)).toEqual([6, 7, 8]);

    const emptyRes = await request(app).get('/api/matches/demo/balls?since=8');
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body).toEqual({ balls: [] });

    for (const invalid of ['-1', 'abc', '1.5', '', '999999999999999999999']) {
      const badRes = await request(app).get(
        `/api/matches/demo/balls?since=${encodeURIComponent(invalid)}`,
      );
      expect(badRes.status).toBe(400);
    }

    const multiSinceRes = await request(app).get('/api/matches/demo/balls?since=1&since=2');
    expect(multiSinceRes.status).toBe(400);

    const missingMatchRes = await request(app).get('/api/matches/unknown/balls?since=0');
    expect(missingMatchRes.status).toBe(404);
  });

  it('enforces auth/admin role on POST /api/matches/:id/simulate and aligns REST with published payloads', async () => {
    const store = createInMemoryMatchStore(20);
    const users = createInMemoryUsers();
    const published: SerializedBallEvent[] = [];
    store.publisher.subscribe((ev) => published.push(ev));

    const app = createApp({
      userRepository: users.repo,
      matchRepository: store.matchRepository,
      simulatorService: store.simulatorService,
    });

    // Unauthenticated rejected with 401
    expect((await request(app).post('/api/matches/demo/simulate')).status).toBe(401);

    // Fan rejected with 403
    const fanSignup = await request(app).post('/api/auth/signup').send({
      email: 'fan@example.com',
      password: 'ExamplePassword123',
      name: 'Fan User',
    });
    expect(
      (
        await request(app)
          .post('/api/matches/demo/simulate')
          .set('Authorization', `Bearer ${fanSignup.body.token}`)
      ).status,
    ).toBe(403);

    // Promote user to admin in repository -> 201 on demo, 404 on nonexistent match
    users.promoteToAdmin(fanSignup.body.user.id);
    const adminToken = fanSignup.body.token as string;

    const simRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(simRes.status).toBe(201);
    expect(simRes.body.type).toBe('ball');
    expect(simRes.body.matchId).toBe('demo');
    expect(simRes.body.seq).toBe(1);
    expect(published).toHaveLength(1);
    expect(simRes.body).toEqual({
      ...published[0],
      // Timestamp in REST response matches published event
    });

    const historyRes = await request(app).get('/api/matches/demo/balls?since=0');
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.balls).toHaveLength(1);
    // REST ball history shares the exact same contract & key structure as published events
    expect(Object.keys(historyRes.body.balls[0]).sort()).toEqual(
      Object.keys(published[0]!).sort(),
    );
    expect(historyRes.body.balls[0].seq).toBe(published[0]!.seq);
    expect(historyRes.body.balls[0].score).toEqual(published[0]!.score);
    expect(historyRes.body.balls[0].delivery.ballId).toBe(
      published[0]!.delivery.ballId,
    );

    const missingSim = await request(app)
      .post('/api/matches/nonexistent/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(missingSim.status).toBe(404);
  });
});
