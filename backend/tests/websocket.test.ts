import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { MatchRepository } from '../src/repositories/match.repository.js';
import {
  BallEventPublisher,
  createScoreSnapshot,
  serializeBallEvent,
  type SerializedBallEvent,
} from '../src/simulator/index.js';
import {
  createWebSocketServer,
  type LiveWebSocketServer,
} from '../src/websocket/wsServer.js';

function makeBall(matchId: string, seq: number, cycleNumber = 1): SerializedBallEvent {
  return serializeBallEvent({
    matchId,
    seq,
    cycleId: `cycle-${cycleNumber}`,
    cycleNumber,
    nextCycleId: null,
    nextCycleNumber: null,
    inningsId: `innings-${cycleNumber}-1`,
    inningsNumber: 1,
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    targetRuns: null,
    inningsCompleted: false,
    ballId: `${matchId}-ball-${seq}`,
    overId: `over-1`,
    overNumber: Math.floor((seq - 1) / 6) + 1,
    deliveryNumber: ((seq - 1) % 6) + 1,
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
    overCompleted: seq % 6 === 0,
    commentary: null,
    commentaryStatus: 'pending',
    score: createScoreSnapshot(seq, 0, seq),
    matchCompleted: false,
    matchResult: null,
    timestamp: new Date().toISOString(),
  });
}

function createMockMatchRepo(
  initialMatches: string[] = ['demo'],
  initialBalls: Record<string, SerializedBallEvent[]> = {},
) {
  const matches = new Set(initialMatches);
  const ballsByMatch = new Map<string, SerializedBallEvent[]>();
  for (const [k, v] of Object.entries(initialBalls)) {
    ballsByMatch.set(k, [...v]);
  }

  let snapshotDelayMs = 0;

  const repo: MatchRepository = {
    listMatches: async () => [],
    getMatchDetail: async () => null,
    matchExists: async (matchId) => matches.has(matchId),
    getBallsSince: async (matchId, sinceSeq) =>
      (ballsByMatch.get(matchId) ?? [])
        .filter((b) => b.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq),
    getReplaySnapshot: async (matchId, sinceSeq) => {
      const snapshotList = [...(ballsByMatch.get(matchId) ?? [])];
      const highWaterMark = snapshotList.reduce((max, b) => Math.max(max, b.seq), 0);
      if (snapshotDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, snapshotDelayMs));
      }
      return {
        highWaterMark,
        balls: snapshotList
          .filter((b) => b.seq > sinceSeq && b.seq <= highWaterMark)
          .sort((a, b) => a.seq - b.seq),
      };
    },
  };

  return {
    repo,
    addBall(ball: SerializedBallEvent) {
      const list = ballsByMatch.get(ball.matchId) ?? [];
      list.push(ball);
      ballsByMatch.set(ball.matchId, list);
    },
    setSnapshotDelay(ms: number) {
      snapshotDelayMs = ms;
    },
  };
}

function connectWs(url: string): Promise<{
  ws: WebSocket;
  messages: SerializedBallEvent[];
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: SerializedBallEvent[] = [];

    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as SerializedBallEvent);
    });

    const onError = (err: Error) => {
      ws.off('open', onOpen);
      reject(err);
    };
    const onOpen = () => {
      ws.off('error', onError);
      resolve({ ws, messages });
    };

    ws.once('error', onError);
    ws.once('open', onOpen);
  });
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('Timed out waiting for condition');
}

const cleanupQueue: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupQueue.length > 0) {
    const fn = cleanupQueue.pop()!;
    await fn();
  }
});

async function startTestWsServer(
  repo: MatchRepository,
  publisher: BallEventPublisher,
  heartbeatIntervalMs = 30_000,
) {
  const httpServer = http.createServer();
  const wsServer: LiveWebSocketServer = createWebSocketServer({
    httpServer,
    matchRepository: repo,
    eventPublisher: publisher,
    heartbeatIntervalMs,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  const baseWsUrl = `ws://127.0.0.1:${address.port}`;

  cleanupQueue.push(async () => {
    await wsServer.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  return { baseWsUrl, wsServer };
}

describe('Native WebSocket server and ordered replay', () => {
  it('rejects invalid subscription parameters, wrong paths, and nonexistent matches', async () => {
    const mock = createMockMatchRepo(['demo']);
    const publisher = new BallEventPublisher();
    const { baseWsUrl } = await startTestWsServer(mock.repo, publisher);

    const invalidUrls = [
      `${baseWsUrl}/other?matchId=demo`,
      `${baseWsUrl}/ws`,
      `${baseWsUrl}/ws?matchId=`,
      `${baseWsUrl}/ws?matchId=demo&since=-1`,
      `${baseWsUrl}/ws?matchId=demo&since=abc`,
      `${baseWsUrl}/ws?matchId=demo&since=1.5`,
      `${baseWsUrl}/ws?matchId=nonexistent&since=0`,
    ];

    for (const url of invalidUrls) {
      await expect(connectWs(url)).rejects.toThrow();
    }
  });

  it('broadcasts live balls to multiple clients and isolates subscriptions by matchId', async () => {
    const mock = createMockMatchRepo(['demo', 'other']);
    const publisher = new BallEventPublisher();
    const { baseWsUrl, wsServer } = await startTestWsServer(mock.repo, publisher);

    const c1 = await connectWs(`${baseWsUrl}/ws?matchId=demo`);
    const c2 = await connectWs(`${baseWsUrl}/ws?matchId=demo&since=0`);
    const otherClient = await connectWs(`${baseWsUrl}/ws?matchId=other&since=0`);

    await waitForCondition(() => wsServer.getClientCount() === 3);

    const b1 = makeBall('demo', 1);
    const otherBall = makeBall('other', 1);
    const b2 = makeBall('demo', 2);

    mock.addBall(b1);
    publisher.publish(b1);
    mock.addBall(otherBall);
    publisher.publish(otherBall);
    mock.addBall(b2);
    publisher.publish(b2);

    await waitForCondition(
      () =>
        c1.messages.length === 2 &&
        c2.messages.length === 2 &&
        otherClient.messages.length === 1,
    );

    expect(c1.messages.map((m) => m.seq)).toEqual([1, 2]);
    expect(c2.messages).toEqual(c1.messages);
    expect(otherClient.messages.map((m) => m.matchId)).toEqual(['other']);

    c1.ws.close();
    c2.ws.close();
    otherClient.ws.close();
    await waitForCondition(() => wsServer.getClientCount() === 0);
  });

  it('replays historical balls across cycles, supports reconnect since, and buffers live events during replay without gaps or duplicates', async () => {
    const initial = [
      makeBall('demo', 1, 1),
      makeBall('demo', 2, 1),
      makeBall('demo', 3, 2),
    ];
    const mock = createMockMatchRepo(['demo'], { demo: initial });
    const publisher = new BallEventPublisher();
    const { baseWsUrl } = await startTestWsServer(mock.repo, publisher);

    // Pause replay snapshot read so live events 4 and 5 arrive DURING initial replay
    mock.setSnapshotDelay(80);
    const clientAllPromise = connectWs(`${baseWsUrl}/ws?matchId=demo&since=0`);

    // Wait briefly so snapshot is taken at highWaterMark=3 and client is in buffering mode
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Publish duplicate seq 3 (already in snapshot) plus live seq 4 and seq 5 while replay is still awaiting
    publisher.publish(makeBall('demo', 3, 2));
    const b4 = makeBall('demo', 4, 2);
    const b5 = makeBall('demo', 5, 2);
    mock.addBall(b4);
    publisher.publish(b4);
    mock.addBall(b5);
    publisher.publish(b5);

    const clientAll = await clientAllPromise;
    await waitForCondition(() => clientAll.messages.length === 5);

    expect(clientAll.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(clientAll.messages.map((m) => m.cycle.number)).toEqual([1, 1, 2, 2, 2]);

    // Reconnect from since=2 -> receives only 3, 4, 5
    mock.setSnapshotDelay(0);
    const reconnected = await connectWs(`${baseWsUrl}/ws?matchId=demo&since=2`);
    await waitForCondition(() => reconnected.messages.length === 3);
    expect(reconnected.messages.map((m) => m.seq)).toEqual([3, 4, 5]);

    clientAll.ws.close();
    reconnected.ws.close();
  });

  it('deduplicates repeated events and recovers sequence gaps from repository before delivering out-of-order events', async () => {
    const initial = [makeBall('demo', 1), makeBall('demo', 2)];
    const mock = createMockMatchRepo(['demo'], { demo: initial });
    const publisher = new BallEventPublisher();
    const { baseWsUrl } = await startTestWsServer(mock.repo, publisher);

    const client = await connectWs(`${baseWsUrl}/ws?matchId=demo&since=0`);
    await waitForCondition(() => client.messages.length === 2);

    // Duplicate seq 2 should be ignored
    publisher.publish(makeBall('demo', 2));

    // Simulate seq 3 and seq 4 committed to DB, while seq 4 arrives out-of-order before seq 3
    const b3 = makeBall('demo', 3);
    const b4 = makeBall('demo', 4);
    mock.addBall(b3);
    mock.addBall(b4);
    publisher.publish(b4);

    await waitForCondition(() => client.messages.length === 4);
    expect(client.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);

    // Late arrival of seq 3 after recovery is deduplicated cleanly
    publisher.publish(b3);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(client.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);

    client.ws.close();
  });
});
