import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import type {
  ChatMessageRecord,
  ChatRepository,
  CreateChatMessageParams,
} from '../src/repositories/chat.repository.js';
import type { MatchRepository } from '../src/repositories/match.repository.js';
import type {
  CreateUserInput,
  UserRepository,
} from '../src/repositories/user.repository.js';
import {
  passThroughChatModerationService,
  type ChatModerationService,
} from '../src/services/chatModeration.service.js';
import {
  BallEventPublisher,
  createScoreSnapshot,
  serializeBallEvent,
  type MatchLiveEvent,
  type SerializedBallEvent,
} from '../src/simulator/index.js';
import type { UserRecord, UserRole } from '../src/types/auth.types.js';
import { AppError } from '../src/utils/errors.js';
import { createSlidingWindowRateLimiter } from '../src/utils/slidingWindowLimiter.js';
import { createWebSocketServer } from '../src/websocket/wsServer.js';

function createInMemoryStores(matchIds: string[] = ['demo', 'other']) {
  const usersById = new Map<string, UserRecord>();
  const usersByEmail = new Map<string, UserRecord>();
  const matches = new Set(matchIds);
  const messages: Array<ChatMessageRecord & { seqOrder: number }> = [];
  const ballsByMatch = new Map<string, SerializedBallEvent[]>();
  let orderCounter = 0;
  let delayBeforeInsertMs = 0;
  let failNextInsert = false;

  const userRepository: UserRepository = {
    findByEmail: async (email) =>
      usersByEmail.get(email.trim().toLowerCase()) ?? null,
    findById: async (id) => usersById.get(id) ?? null,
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
      usersById.set(user.id, user);
      usersByEmail.set(user.email, user);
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
      usersById.set(user.id, user);
      usersByEmail.set(user.email, user);
      return user;
    },
    getUserRoleById: async (id) => usersById.get(id)?.role ?? null,
  };

  const matchRepository: MatchRepository = {
    listMatches: async () => [],
    getMatchDetail: async () => null,
    matchExists: async (matchId) => matches.has(matchId),
    getBallsSince: async (matchId, sinceSeq) =>
      (ballsByMatch.get(matchId) ?? [])
        .filter((b) => b.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq),
    getReplaySnapshot: async (matchId, sinceSeq) => {
      const list = ballsByMatch.get(matchId) ?? [];
      const highWaterMark = list.reduce((max, b) => Math.max(max, b.seq), 0);
      return {
        highWaterMark,
        balls: list.filter((b) => b.seq > sinceSeq),
      };
    },
  };

  const chatRepository: ChatRepository = {
    async createMessage({ matchId, userId, text }: CreateChatMessageParams) {
      if (delayBeforeInsertMs > 0) {
        await new Promise((r) => setTimeout(r, delayBeforeInsertMs));
      }
      if (failNextInsert) {
        failNextInsert = false;
        throw new Error('Simulated chat DB failure');
      }
      const user = usersById.get(userId);
      if (!user) {
        throw new Error('User not found');
      }
      orderCounter += 1;
      const record: ChatMessageRecord & { seqOrder: number } = {
        id: crypto.randomUUID(),
        matchId,
        userId,
        senderName: user.name,
        text: text.trim(),
        timestamp: new Date(Date.now() + orderCounter).toISOString(),
        seqOrder: orderCounter,
      };
      messages.push(record);
      const { seqOrder: _ignored, ...publicRecord } = record;
      return publicRecord;
    },

    async getRecentMessages(matchId: string, limit = 50) {
      return messages
        .filter((m) => m.matchId === matchId)
        .sort((a, b) => a.seqOrder - b.seqOrder)
        .slice(-limit)
        .map(({ seqOrder: _ignored, ...rest }) => rest);
    },
  };

  return {
    userRepository,
    matchRepository,
    chatRepository,
    setUserRole(id: string, role: UserRole) {
      const u = usersById.get(id);
      if (u) u.role = role;
    },
    setDelayBeforeInsert(ms: number) {
      delayBeforeInsertMs = ms;
    },
    failNextInsert() {
      failNextInsert = true;
    },
    addBall(matchId: string, seq: number) {
      const list = ballsByMatch.get(matchId) ?? [];
      list.push(
        serializeBallEvent({
          matchId,
          seq,
          cycleId: 'cycle-1',
          cycleNumber: 1,
          nextCycleId: null,
          nextCycleNumber: null,
          inningsId: 'innings-1',
          inningsNumber: 1,
          battingTeam: 'India',
          bowlingTeam: 'Australia',
          targetRuns: null,
          inningsCompleted: false,
          ballId: `ball-${seq}`,
          overId: 'over-1',
          overNumber: 1,
          deliveryNumber: seq,
          batsmanId: 'ind-1',
          batsmanName: 'Aarav Sharma',
          bowlerId: 'aus-11',
          bowlerName: 'Dylan Brooks',
          dismissedPlayerId: null,
          dismissedPlayerName: null,
          outcome: {
            batRuns: 1,
            extraRuns: 0,
            extraType: null,
            totalRuns: 1,
            isLegalDelivery: true,
            isWicket: false,
            dismissalType: null,
            isBowlerWicket: false,
            isFreeHitBall: false,
            nextBallIsFreeHit: false,
          },
          overCompleted: false,
          commentary: null,
          commentaryStatus: 'pending',
          score: createScoreSnapshot(seq, 0, seq),
          matchCompleted: false,
          matchResult: null,
          timestamp: new Date().toISOString(),
        }),
      );
      ballsByMatch.set(matchId, list);
    },
    getAllStoredMessages: () => messages,
  };
}

async function signup(
  app: ReturnType<typeof createApp>,
  email: string,
  name: string,
) {
  const res = await request(app).post('/api/auth/signup').send({
    email,
    password: 'ExamplePassword123',
    name,
  });
  expect(res.status).toBe(201);
  return { id: res.body.user.id as string, token: res.body.token as string };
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

describe('Fan chat persistence, validation, rate limiting, and WebSocket broadcasts', () => {
  it('enforces authentication, fan-only role, validation, and 404 handling without leaking private info', async () => {
    const stores = createInMemoryStores(['demo']);
    const publisher = new BallEventPublisher();
    const app = createApp({
      userRepository: stores.userRepository,
      matchRepository: stores.matchRepository,
      chatRepository: stores.chatRepository,
      chatModerationService: passThroughChatModerationService,
      eventPublisher: publisher,
    });

    const fan = await signup(app, 'chatfan@example.com', 'Chat Fan');
    const admin = await signup(app, 'chatadmin@example.com', 'Admin User');
    stores.setUserRole(admin.id, 'admin');

    expect(
      (
        await request(app)
          .post('/api/matches/demo/chat')
          .send({ text: 'Hello' })
      ).status,
    ).toBe(401);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ text: 'Hello' })
      ).status,
    ).toBe(403);

    for (const invalidText of ['', '   ', 'x'.repeat(501)]) {
      expect(
        (
          await request(app)
            .post('/api/matches/demo/chat')
            .set('Authorization', `Bearer ${fan.token}`)
            .send({ text: invalidText })
        ).status,
      ).toBe(400);
    }

    expect(
      (
        await request(app)
          .post('/api/matches/missing/chat')
          .set('Authorization', `Bearer ${fan.token}`)
          .send({ text: 'Great shot!' })
      ).status,
    ).toBe(404);

    expect((await request(app).get('/api/matches/missing/chat')).status).toBe(404);
    expect(
      (await request(app).get('/api/matches/demo/chat?limit=0')).status,
    ).toBe(400);

    // Server resolves sender identity even if spoofed userId is passed
    const postRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: '  Great shot!  ', userId: 'spoofed-id' });

    expect(postRes.status).toBe(201);
    expect(postRes.body.message).toMatchObject({
      matchId: 'demo',
      userId: fan.id,
      senderName: 'Chat Fan',
      text: 'Great shot!',
    });
    expect(postRes.body.message).not.toHaveProperty('email');
    expect(postRes.body.message).not.toHaveProperty('passwordHash');

    const historyRes = await request(app).get('/api/matches/demo/chat');
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.messages).toHaveLength(1);
    expect(historyRes.body.messages[0]).toEqual(postRes.body.message);
  });

  it('enforces strict 5-per-10s sliding-window rate limit including concurrent requests and window expiry', async () => {
    const stores = createInMemoryStores(['demo']);
    let currentTime = 1_700_000_000_000;
    const rateLimiter = createSlidingWindowRateLimiter({
      windowMs: 10_000,
      maxRequests: 5,
      maxTrackedKeys: 3,
      now: () => currentTime,
    });
    const app = createApp({
      userRepository: stores.userRepository,
      matchRepository: stores.matchRepository,
      chatRepository: stores.chatRepository,
      chatModerationService: passThroughChatModerationService,
      chatRateLimiter: rateLimiter,
    });

    const fan1 = await signup(app, 'limit1@example.com', 'Fan One');
    const fan2 = await signup(app, 'limit2@example.com', 'Fan Two');

    // Fire 8 concurrent requests at once: strictly 5 must succeed and 3 must be rejected with 429
    stores.setDelayBeforeInsert(20);
    const concurrentResults = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fan1.token}`)
          .send({ text: `Concurrent msg ${idx + 1}` }),
      ),
    );
    stores.setDelayBeforeInsert(0);

    const okCount = concurrentResults.filter((r) => r.status === 201).length;
    const rateLimitedCount = concurrentResults.filter((r) => r.status === 429).length;
    expect(okCount).toBe(5);
    expect(rateLimitedCount).toBe(3);

    // Different fan has an independent rate-limit window
    const fan2Res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({ text: 'Fan 2 allowed' });
    expect(fan2Res.status).toBe(201);

    // Advance clock 9999ms (still within 10s window) -> fan1 still blocked
    currentTime += 9_999;
    const stillBlocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan1.token}`)
      .send({ text: 'Still inside 10s' });
    expect(stillBlocked.status).toBe(429);
    expect(Number(stillBlocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Advance clock past 10s window -> fan1 allowed again
    currentTime += 2;
    const allowedAgain = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan1.token}`)
      .send({ text: 'Window reopened' });
    expect(allowedAgain.status).toBe(201);
    expect(rateLimiter.size()).toBeLessThanOrEqual(3);
  });

  it('returns latest 50 messages chronologically and isolates history by match', async () => {
    const stores = createInMemoryStores(['demo', 'other']);
    // Bypass rate limit with high maxRequests for seeding 55 messages
    const rateLimiter = createSlidingWindowRateLimiter({
      windowMs: 10_000,
      maxRequests: 100,
    });
    const app = createApp({
      userRepository: stores.userRepository,
      matchRepository: stores.matchRepository,
      chatRepository: stores.chatRepository,
      chatModerationService: passThroughChatModerationService,
      chatRateLimiter: rateLimiter,
    });

    const fan = await signup(app, 'hist@example.com', 'History Fan');

    for (let i = 1; i <= 55; i++) {
      await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: `Message ${i}` });
    }

    await request(app)
      .post('/api/matches/other/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'Other match chat' });

    const demoHist = await request(app).get('/api/matches/demo/chat');
    expect(demoHist.status).toBe(200);
    expect(demoHist.body.messages).toHaveLength(50);
    expect(demoHist.body.messages[0].text).toBe('Message 6');
    expect(demoHist.body.messages[49].text).toBe('Message 55');

    const otherHist = await request(app).get('/api/matches/other/chat');
    expect(otherHist.status).toBe(200);
    expect(otherHist.body.messages).toHaveLength(1);
    expect(otherHist.body.messages[0].text).toBe('Other match chat');
  });

  it('respects injectable moderation interface, avoids broadcasting on failure, and isolates WS chat by match without altering ball cursors', async () => {
    const stores = createInMemoryStores(['demo', 'other']);
    const publisher = new BallEventPublisher();
    const moderationService: ChatModerationService = {
      async moderateMessage({ text }) {
        if (text.toLowerCase().includes('spam')) {
          return { allowed: false, reason: 'Blocked by moderation' };
        }
        return { allowed: true };
      },
    };

    const app = createApp({
      userRepository: stores.userRepository,
      matchRepository: stores.matchRepository,
      chatRepository: stores.chatRepository,
      chatModerationService: moderationService,
      eventPublisher: publisher,
    });

    const httpServer = http.createServer(app);
    const wsServer = createWebSocketServer({
      httpServer,
      matchRepository: stores.matchRepository,
      eventPublisher: publisher,
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as { port: number }).port;
    cleanupQueue.push(async () => {
      await wsServer.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });

    stores.addBall('demo', 1);

    const demoEvents: MatchLiveEvent[] = [];
    const otherEvents: MatchLiveEvent[] = [];

    const wsDemo = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    wsDemo.on('message', (raw) =>
      demoEvents.push(JSON.parse(raw.toString()) as MatchLiveEvent),
    );
    const wsOther = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=other&since=0`);
    wsOther.on('message', (raw) =>
      otherEvents.push(JSON.parse(raw.toString()) as MatchLiveEvent),
    );

    await Promise.all([
      new Promise<void>((resolve, reject) => {
        wsDemo.once('open', resolve);
        wsDemo.once('error', reject);
      }),
      new Promise<void>((resolve, reject) => {
        wsOther.once('open', resolve);
        wsOther.once('error', reject);
      }),
    ]);
    await new Promise((r) => setTimeout(r, 40));

    const fan = await signup(app, 'ws-chat@example.com', 'WS Chatter');

    // Rejected by moderation -> 422, not persisted, not broadcast
    const modReject = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'Buy spam now' });
    expect(modReject.status).toBe(422);

    // Simulated DB insert error -> 500, not broadcast
    stores.failNextInsert();
    const dbErrRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'Will fail DB' });
    expect(dbErrRes.status).toBe(500);

    // Valid message -> 201 and broadcast only to demo WS subscribers
    const okRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'What a six!' });
    expect(okRes.status).toBe(201);

    await new Promise((r) => setTimeout(r, 40));

    expect(demoEvents.map((e) => e.type)).toEqual(['ball', 'chat']);
    expect(demoEvents[1]).toMatchObject({
      type: 'chat',
      matchId: 'demo',
      message: {
        senderName: 'WS Chatter',
        text: 'What a six!',
      },
    });
    expect(otherEvents).toHaveLength(0);

    // Subsequent ball delivery seq=2 is delivered cleanly in order after chat event
    stores.addBall('demo', 2);
    const ball2 = (await stores.matchRepository.getBallsSince('demo', 1))[0]!;
    publisher.publish(ball2);
    await new Promise((r) => setTimeout(r, 40));

    expect(demoEvents.map((e) => e.type)).toEqual(['ball', 'chat', 'ball']);
    expect((demoEvents[2] as SerializedBallEvent).seq).toBe(2);

    wsDemo.close();
    wsOther.close();
  });
});
