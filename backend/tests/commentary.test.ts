import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type {
  CommentaryRepository,
  CommentaryTaskContext,
} from '../src/repositories/commentary.repository.js';
import type { MatchRepository } from '../src/repositories/match.repository.js';
import {
  buildDeterministicFallbackCommentary,
  createCommentaryService,
  type CommentaryService,
} from '../src/services/commentary.service.js';
import {
  createGeminiService,
  GeminiServiceError,
  type GeminiService,
} from '../src/services/gemini.service.js';
import {
  BallEventPublisher,
  createScoreSnapshot,
  serializeBallEvent,
  type MatchLiveEvent,
  type SerializedBallEvent,
} from '../src/simulator/index.js';
import {
  createWebSocketServer,
  type LiveWebSocketServer,
} from '../src/websocket/wsServer.js';

function makeBallEvent(seq: number, overrides: Partial<SerializedBallEvent['delivery']['outcome']> = {}): SerializedBallEvent {
  const outcome = {
    batRuns: 4,
    extraRuns: 0,
    extraType: null,
    totalRuns: 4,
    isLegalDelivery: true,
    isWicket: false,
    dismissalType: null,
    isBowlerWicket: false,
    isFreeHitBall: false,
    nextBallIsFreeHit: false,
    ...overrides,
  };

  return serializeBallEvent({
    matchId: 'demo',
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
    overNumber: Math.floor((seq - 1) / 6) + 1,
    deliveryNumber: ((seq - 1) % 6) + 1,
    batsmanId: 'ind-1',
    batsmanName: 'Aarav Sharma',
    bowlerId: 'aus-11',
    bowlerName: 'Mitchell Reid',
    dismissedPlayerId: outcome.isWicket ? 'ind-1' : null,
    dismissedPlayerName: outcome.isWicket ? 'Aarav Sharma' : null,
    outcome,
    overCompleted: seq % 6 === 0,
    commentary: null,
    commentaryStatus: 'pending',
    score: createScoreSnapshot(seq * 4, outcome.isWicket ? 1 : 0, seq),
    matchCompleted: false,
    matchResult: null,
    timestamp: new Date().toISOString(),
  });
}

function createInMemoryCommentaryRepo(initialTasks: CommentaryTaskContext[] = []) {
  const rows = new Map<
    string,
    {
      context?: CommentaryTaskContext;
      status: 'pending' | 'processing' | 'completed' | 'failed';
      commentary: string | null;
    }
  >();

  for (const task of initialTasks) {
    rows.set(task.ballId, { context: task, status: 'pending', commentary: null });
  }

  const ensureRow = (ballId: string) => {
    let row = rows.get(ballId);
    if (!row) {
      row = { status: 'pending', commentary: null };
      rows.set(ballId, row);
    }
    return row;
  };

  const repository: CommentaryRepository = {
    async claimBallForProcessing(ballId: string): Promise<boolean> {
      const row = ensureRow(ballId);
      if (row.status !== 'pending') {
        return false;
      }
      row.status = 'processing';
      return true;
    },

    async saveCommentaryResult({ ballId, commentary, status }): Promise<boolean> {
      const row = ensureRow(ballId);
      if (row.status !== 'pending' && row.status !== 'processing') {
        return false;
      }
      row.commentary = commentary;
      row.status = status;
      return true;
    },

    async recoverPendingTasks(limit: number): Promise<CommentaryTaskContext[]> {
      return initialTasks.slice(0, limit);
    },
  };

  return { repository, rows };
}

async function waitForMessageCount(
  messages: MatchLiveEvent[],
  count: number,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (messages.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

describe('Asynchronous AI ball commentary service', () => {
  const cleanupFns: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanupFns.length > 0) {
      const fn = cleanupFns.pop()!;
      await fn();
    }
  });

  it('processes commentary asynchronously without delaying ball broadcasts, persists results, and emits commentary_update over WebSocket', async () => {
    const publisher = new BallEventPublisher();
    const { repository, rows } = createInMemoryCommentaryRepo();

    let geminiPromptCaptured = '';
    let resolveGemini!: () => void;
    const geminiGate = new Promise<void>((resolve) => {
      resolveGemini = resolve;
    });

    const mockGemini: GeminiService = {
      getModel: () => 'gemini-3.1-flash-lite',
      generateStructuredJson: (async (req) => {
        geminiPromptCaptured = req.userPrompt;
        await geminiGate;
        return {
          data: {
            commentary: 'Crisp boundary through cover by Aarav Sharma off Mitchell Reid!',
          },
          model: 'gemini-3.1-flash-lite',
          latencyMs: 45,
        };
      }) as GeminiService['generateStructuredJson'],
    };

    const commentaryService: CommentaryService = createCommentaryService({
      repository,
      geminiService: mockGemini,
      eventPublisher: publisher,
      recoverOnStart: false,
    });
    cleanupFns.push(() => commentaryService.stop());

    const mockMatchRepo = {
      matchExists: async (id: string) => id === 'demo',
      getReplaySnapshot: async () => ({ highWaterMark: 0, balls: [] }),
    } as unknown as MatchRepository;

    const server = http.createServer();
    const wsServer: LiveWebSocketServer = createWebSocketServer({
      httpServer: server,
      matchRepository: mockMatchRepo,
      eventPublisher: publisher,
    });
    cleanupFns.push(async () => {
      await wsServer.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`);
    cleanupFns.push(() => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    });

    const received: MatchLiveEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (data) => {
      received.push(JSON.parse(data.toString()) as MatchLiveEvent);
    });

    // Wait briefly so client finishes initial empty replay and switches to live mode.
    await new Promise((resolve) => setTimeout(resolve, 40));

    commentaryService.start();

    const publishStart = Date.now();
    publisher.publish(makeBallEvent(1));
    await waitForMessageCount(received, 1);
    const ballBroadcastMs = Date.now() - publishStart;

    // Ball event arrives immediately with pending commentary before Gemini finishes.
    expect(ballBroadcastMs).toBeLessThan(200);
    expect(received[0]?.type).toBe('ball');
    if (received[0]?.type === 'ball') {
      expect(received[0].seq).toBe(1);
      expect(received[0].delivery.commentary).toBeNull();
      expect(received[0].delivery.commentaryStatus).toBe('pending');
    }

    // Grounded facts were forwarded to Gemini.
    expect(geminiPromptCaptured).toContain('Aarav Sharma');
    expect(geminiPromptCaptured).toContain('Mitchell Reid');
    expect(geminiPromptCaptured).toContain('"runs":4');

    // Now let Gemini resolve and wait for async persistence + commentary_update event.
    resolveGemini();
    await commentaryService.waitForIdle();
    await waitForMessageCount(received, 2);

    expect(rows.get('ball-1')).toEqual({
      status: 'completed',
      commentary: 'Crisp boundary through cover by Aarav Sharma off Mitchell Reid!',
    });

    expect(received[1]).toEqual(
      expect.objectContaining({
        type: 'commentary_update',
        matchId: 'demo',
        seq: 1,
        ballId: 'ball-1',
        commentary: 'Crisp boundary through cover by Aarav Sharma off Mitchell Reid!',
        commentaryStatus: 'completed',
        isFallback: false,
      }),
    );

    // Subsequent ball still streams with seq=2 cleanly (commentary_update did not alter seq cursor).
    publisher.publish(makeBallEvent(2));
    await commentaryService.waitForIdle();
    await waitForMessageCount(received, 4);
    expect(received.filter((e) => e.type === 'ball').map((e) => e.seq)).toEqual([1, 2]);
  });

  it('persists clearly labeled deterministic fallback as failed when Gemini times out or hits quota', async () => {
    const publisher = new BallEventPublisher();
    const { repository, rows } = createInMemoryCommentaryRepo();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('quota', { status: 429 }))
      .mockImplementationOnce((_input, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      });

    const failingGemini = createGeminiService({
      apiKey: 'fake-test-key',
      model: 'gemini-3.1-flash-lite',
      timeoutMs: 25,
      fetchImpl: fetchMock,
    });

    const commentaryService = createCommentaryService({
      repository,
      geminiService: failingGemini,
      eventPublisher: publisher,
      recoverOnStart: false,
      concurrency: 1,
      timeoutMs: 25,
    });
    cleanupFns.push(() => commentaryService.stop());

    const emitted: MatchLiveEvent[] = [];
    const unsubscribe = publisher.subscribeMatchEvents((e) => emitted.push(e));
    cleanupFns.push(unsubscribe);

    commentaryService.start();
    publisher.publish(makeBallEvent(1));
    publisher.publish(
      makeBallEvent(2, {
        batRuns: 0,
        totalRuns: 0,
        isWicket: true,
        dismissalType: 'bowled',
        isBowlerWicket: true,
      }),
    );

    await commentaryService.waitForIdle();

    const row1 = rows.get('ball-1');
    const row2 = rows.get('ball-2');
    expect(row1?.status).toBe('failed');
    expect(row1?.commentary).toContain('[Auto-summary - AI unavailable]');
    expect(row1?.commentary).toContain('FOUR runs!');
    expect(row2?.status).toBe('failed');
    expect(row2?.commentary).toContain('[Auto-summary - AI unavailable]');
    expect(row2?.commentary).toContain('WICKET (bowled)');

    const updates = emitted.filter((e) => e.type === 'commentary_update');
    expect(updates).toHaveLength(2);
    expect(updates[0]).toEqual(
      expect.objectContaining({
        type: 'commentary_update',
        matchId: 'demo',
        seq: 1,
        commentaryStatus: 'failed',
        isFallback: true,
      }),
    );
  });

  it('bounds the queue, deduplicates balls, and recovers pending deliveries on startup', async () => {
    const publisher = new BallEventPublisher();
    const pendingTask = {
      ballId: 'recovered-ball-10',
      matchId: 'demo',
      seq: 10,
      cycleNumber: 1,
      inningsNumber: 1 as const,
      battingTeam: 'India',
      bowlingTeam: 'Australia',
      targetRuns: null,
      inningsCompleted: false,
      overNumber: 2,
      deliveryNumber: 4,
      overCompleted: false,
      batsmanName: 'Rohan Iyer',
      bowlerName: 'Liam Marsh',
      dismissedPlayerName: null,
      batRuns: 6,
      extraRuns: 0,
      extraType: null,
      totalRuns: 6,
      isLegalDelivery: true,
      isWicket: false,
      dismissalType: null,
      isFreeHitBall: false,
      score: createScoreSnapshot(58, 1, 10),
      matchCompleted: false,
      resultSummary: null,
    };

    const { repository, rows } = createInMemoryCommentaryRepo([pendingTask]);

    let releaseFirst!: () => void;
    let calls = 0;
    const mockGemini: GeminiService = {
      getModel: () => 'gemini-3.1-flash-lite',
      generateStructuredJson: (async () => {
        calls += 1;
        if (calls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return {
          data: { commentary: 'Massive hit over deep midwicket!' },
          model: 'gemini-3.1-flash-lite',
          latencyMs: 12,
        };
      }) as GeminiService['generateStructuredJson'],
    };

    const commentaryService = createCommentaryService({
      repository,
      geminiService: mockGemini,
      eventPublisher: publisher,
      maxQueueSize: 1,
      concurrency: 1,
      recoverOnStart: true,
    });
    cleanupFns.push(() => commentaryService.stop());

    const emitted: MatchLiveEvent[] = [];
    const unsubscribe = publisher.subscribeMatchEvents((e) => emitted.push(e));
    cleanupFns.push(unsubscribe);

    commentaryService.start();
    // Allow startup recovery promise to pick up recovered-ball-10 (which blocks on releaseFirst).
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(commentaryService.getStats().activeCount).toBe(1);

    // Enqueue duplicate + 2 queued items against maxQueueSize=1.
    const ball11 = makeBallEvent(11);
    const ball12 = makeBallEvent(12);
    publisher.publish(ball11);
    publisher.publish(ball11); // duplicate ignored
    publisher.publish(ball12); // overflows maxQueueSize=1 -> deterministic fallback immediately

    expect(commentaryService.getStats().queuedCount).toBeLessThanOrEqual(1);

    releaseFirst();
    await commentaryService.waitForIdle();

    expect(rows.get('recovered-ball-10')?.status).toBe('completed');
    expect(rows.get('ball-11')?.status).toBe('completed');
    expect(rows.get('ball-12')?.status).toBe('failed');
    expect(rows.get('ball-12')?.commentary).toContain('[Auto-summary - AI unavailable]');
    expect(
      emitted.filter((e) => e.type === 'commentary_update').map((e) => e.seq).sort((a, b) => a - b),
    ).toEqual([10, 11, 12]);
  });

  it('builds accurate deterministic fallback text when Gemini throws', () => {
    const mockErr = new GeminiServiceError('Down', 'UNAVAILABLE', 503);
    expect(mockErr.code).toBe('UNAVAILABLE');

    const text = buildDeterministicFallbackCommentary({
      ballId: 'b-1',
      matchId: 'demo',
      seq: 7,
      cycleNumber: 1,
      inningsNumber: 2,
      battingTeam: 'Australia',
      bowlingTeam: 'India',
      targetRuns: 175,
      inningsCompleted: true,
      overNumber: 20,
      deliveryNumber: 6,
      overCompleted: true,
      batsmanName: 'Alex Carey',
      bowlerName: 'Jasprit Rao',
      dismissedPlayerName: null,
      batRuns: 1,
      extraRuns: 0,
      extraType: null,
      totalRuns: 1,
      isLegalDelivery: true,
      isWicket: false,
      dismissalType: null,
      isFreeHitBall: false,
      score: createScoreSnapshot(175, 6, 120),
      matchCompleted: true,
      resultSummary: 'Australia won by 4 wickets',
    });

    expect(text).toContain('[Auto-summary - AI unavailable]');
    expect(text).toContain('Australia 175/6 (20.0 ov)');
    expect(text).toContain('Australia won by 4 wickets');
  });
});
