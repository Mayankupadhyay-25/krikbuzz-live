import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
  postgresMatchRepository,
  type MatchRepository,
} from '../repositories/match.repository.js';
import {
  ballEventPublisher,
  type BallEventPublisher,
  type MatchLiveEvent,
  type SerializedBallEvent,
} from '../simulator/events.js';

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const DEFAULT_MAX_BUFFER_SIZE = 1_000;
const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024;
const MAX_RECOVERY_PASSES = 5;

type ClientMode = 'buffering' | 'live' | 'recovering' | 'closed';

interface ClientSubscription {
  ws: WebSocket;
  matchId: string;
  mode: ClientMode;
  lastDeliveredSeq: number;
  buffer: SerializedBallEvent[];
  isAlive: boolean;
}

export interface WebSocketServerOptions {
  httpServer: HttpServer;
  matchRepository?: MatchRepository;
  eventPublisher?: BallEventPublisher;
  heartbeatIntervalMs?: number;
  maxBufferSize?: number;
  maxBufferedBytes?: number;
}

export interface LiveWebSocketServer {
  getClientCount(matchId?: string): number;
  close(): Promise<void>;
}

interface ParsedSubscriptionParams {
  matchId: string;
  since: number;
}

function rejectUpgrade(socket: Duplex, statusCode: 400 | 404, message: string): void {
  const statusText = statusCode === 400 ? 'Bad Request' : 'Not Found';
  if (!socket.destroyed) {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`,
    );
    socket.destroy();
  }
}

function parseUpgradeParams(requestUrl: string | undefined): ParsedSubscriptionParams | null {
  let url: URL;
  try {
    url = new URL(requestUrl ?? '', 'http://localhost');
  } catch {
    return null;
  }

  if (url.pathname !== '/ws') {
    return null;
  }

  const matchIds = url.searchParams.getAll('matchId');
  if (matchIds.length !== 1) {
    return null;
  }
  const matchId = matchIds[0]!.trim();
  if (matchId.length === 0 || matchId.length > 64) {
    return null;
  }

  let since = 0;
  if (url.searchParams.has('since')) {
    const sinceValues = url.searchParams.getAll('since');
    if (sinceValues.length !== 1) {
      return null;
    }
    const rawSince = sinceValues[0]!;
    if (!/^\d+$/.test(rawSince)) {
      return null;
    }
    const parsed = Number(rawSince);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return null;
    }
    since = parsed;
  }

  return { matchId, since };
}

/**
 * Attach a native WebSocket server on `/ws?matchId=<id>&since=<seq>` to an existing HTTP server.
 */
export function createWebSocketServer(
  options: WebSocketServerOptions,
): LiveWebSocketServer {
  const {
    httpServer,
    matchRepository = postgresMatchRepository,
    eventPublisher = ballEventPublisher,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
    maxBufferSize = DEFAULT_MAX_BUFFER_SIZE,
    maxBufferedBytes = DEFAULT_MAX_BUFFERED_BYTES,
  } = options;

  const wss = new WebSocketServer({ noServer: true });
  const clientsByMatch = new Map<string, Set<ClientSubscription>>();
  let serverClosed = false;

  const isClientActive = (client: ClientSubscription): boolean =>
    client.mode !== 'closed' && client.ws.readyState === WebSocket.OPEN;

  const removeClient = (client: ClientSubscription): void => {
    if (client.mode === 'closed') {
      return;
    }
    client.mode = 'closed';
    client.buffer = [];
    const set = clientsByMatch.get(client.matchId);
    if (set) {
      set.delete(client);
      if (set.size === 0) {
        clientsByMatch.delete(client.matchId);
      }
    }
  };

  const closeClient = (
    client: ClientSubscription,
    code: number,
    reason: string,
  ): void => {
    removeClient(client);
    try {
      if (
        client.ws.readyState === WebSocket.OPEN ||
        client.ws.readyState === WebSocket.CONNECTING
      ) {
        client.ws.close(code, reason);
      }
    } catch {
      client.ws.terminate();
    }
  };

  const sendBall = (
    client: ClientSubscription,
    event: SerializedBallEvent,
    serializedPayload?: string,
  ): boolean => {
    if (client.mode === 'closed' || client.ws.readyState !== WebSocket.OPEN) {
      return false;
    }

    if (client.ws.bufferedAmount > maxBufferedBytes) {
      closeClient(client, 1008, 'Backpressure limit exceeded');
      return false;
    }

    const payload = serializedPayload ?? JSON.stringify(event);
    try {
      client.ws.send(payload, (error) => {
        if (error) {
          removeClient(client);
          client.ws.terminate();
        }
      });
      client.lastDeliveredSeq = event.seq;
      return true;
    } catch {
      removeClient(client);
      client.ws.terminate();
      return false;
    }
  };

  const drainBufferOrRecover = async (
    client: ClientSubscription,
  ): Promise<void> => {
    for (let pass = 0; pass < MAX_RECOVERY_PASSES; pass++) {
      if (!isClientActive(client)) {
        return;
      }

      // Drain buffered events synchronously in ascending sequence order.
      client.buffer.sort((a, b) => a.seq - b.seq);
      const pending = client.buffer;
      client.buffer = [];

      let gapDetected = false;
      for (let i = 0; i < pending.length; i++) {
        const item = pending[i]!;
        if (item.seq <= client.lastDeliveredSeq) {
          continue;
        }
        if (item.seq > client.lastDeliveredSeq + 1) {
          client.buffer.unshift(...pending.slice(i));
          gapDetected = true;
          break;
        }
        if (!sendBall(client, item)) {
          return;
        }
      }

      if (!gapDetected) {
        // Transition directly from drained buffer to live mode without yielding to the event loop.
        client.mode = 'live';
        return;
      }

      client.mode = 'recovering';
      const recovered = await matchRepository.getReplaySnapshot(
        client.matchId,
        client.lastDeliveredSeq,
      );
      if (!isClientActive(client)) {
        return;
      }
      for (const ball of recovered.balls) {
        if (ball.seq > client.lastDeliveredSeq) {
          if (!sendBall(client, ball)) {
            return;
          }
        }
      }
    }

    closeClient(client, 1011, 'Unable to recover sequence gap');
  };

  const runInitialReplay = async (
    client: ClientSubscription,
    since: number,
  ): Promise<void> => {
    try {
      const snapshot = await matchRepository.getReplaySnapshot(
        client.matchId,
        since,
      );
      if (!isClientActive(client)) {
        return;
      }

      for (const ball of snapshot.balls) {
        if (ball.seq > client.lastDeliveredSeq) {
          if (!sendBall(client, ball)) {
            return;
          }
        }
      }

      await drainBufferOrRecover(client);
    } catch {
      closeClient(client, 1011, 'Failed to replay match history');
    }
  };

  const recoverFromLiveGap = async (client: ClientSubscription): Promise<void> => {
    try {
      const recovered = await matchRepository.getReplaySnapshot(
        client.matchId,
        client.lastDeliveredSeq,
      );
      if (!isClientActive(client)) {
        return;
      }
      for (const ball of recovered.balls) {
        if (ball.seq > client.lastDeliveredSeq) {
          if (!sendBall(client, ball)) {
            return;
          }
        }
      }
      await drainBufferOrRecover(client);
    } catch {
      closeClient(client, 1011, 'Failed to recover sequence gap');
    }
  };

  const handleBallPublished = (event: SerializedBallEvent): void => {
    if (serverClosed) {
      return;
    }
    const subscribers = clientsByMatch.get(event.matchId);
    if (!subscribers || subscribers.size === 0) {
      return;
    }

    const serializedPayload = JSON.stringify(event);

    for (const client of Array.from(subscribers)) {
      if (client.mode === 'closed' || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }

      if (client.mode === 'buffering' || client.mode === 'recovering') {
        if (client.buffer.length >= maxBufferSize) {
          closeClient(client, 1013, 'Replay buffer capacity exceeded');
          continue;
        }
        client.buffer.push(event);
        continue;
      }

      // Live mode
      if (event.seq <= client.lastDeliveredSeq) {
        continue;
      }

      if (event.seq > client.lastDeliveredSeq + 1) {
        if (client.buffer.length >= maxBufferSize) {
          closeClient(client, 1013, 'Replay buffer capacity exceeded');
          continue;
        }
        client.buffer.push(event);
        client.mode = 'recovering';
        void recoverFromLiveGap(client);
        continue;
      }

      sendBall(client, event, serializedPayload);
    }
  };

  const broadcastNonBallEvent = (event: Exclude<MatchLiveEvent, SerializedBallEvent>): void => {
    if (serverClosed) {
      return;
    }
    const subscribers = clientsByMatch.get(event.matchId);
    if (!subscribers || subscribers.size === 0) {
      return;
    }

    const payload = JSON.stringify(event);
    for (const client of Array.from(subscribers)) {
      if (!isClientActive(client)) {
        removeClient(client);
        continue;
      }
      // Non-ball events are live-only and never alter lastDeliveredSeq or replay buffers.
      if (client.mode !== 'live') {
        continue;
      }
      if (client.ws.bufferedAmount > maxBufferedBytes) {
        closeClient(client, 1008, 'Backpressure limit exceeded');
        continue;
      }
      try {
        client.ws.send(payload, (error) => {
          if (error) {
            removeClient(client);
            client.ws.terminate();
          }
        });
      } catch {
        removeClient(client);
        client.ws.terminate();
      }
    }
  };

  const handleMatchEvent = (event: MatchLiveEvent): void => {
    if (event.type === 'ball') {
      handleBallPublished(event);
      return;
    }
    broadcastNonBallEvent(event);
  };

  const unsubscribePublisher = eventPublisher.subscribeMatchEvents(handleMatchEvent);

  const registerClient = (
    ws: WebSocket,
    matchId: string,
    since: number,
  ): void => {
    const client: ClientSubscription = {
      ws,
      matchId,
      mode: 'buffering',
      lastDeliveredSeq: since,
      buffer: [],
      isAlive: true,
    };

    let set = clientsByMatch.get(matchId);
    if (!set) {
      set = new Set();
      clientsByMatch.set(matchId, set);
    }
    set.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });
    ws.on('close', () => {
      removeClient(client);
    });
    ws.on('error', () => {
      removeClient(client);
      ws.terminate();
    });

    void runInitialReplay(client, since);
  };

  const onUpgrade = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void => {
    if (serverClosed) {
      rejectUpgrade(socket, 404, 'Server shutting down');
      return;
    }

    let urlPath = '';
    try {
      urlPath = new URL(request.url ?? '', 'http://localhost').pathname;
    } catch {
      rejectUpgrade(socket, 400, 'Invalid request URL');
      return;
    }

    if (urlPath !== '/ws') {
      rejectUpgrade(socket, 404, 'WebSocket endpoint not found');
      return;
    }

    const params = parseUpgradeParams(request.url);
    if (!params) {
      rejectUpgrade(socket, 400, 'Invalid matchId or since query parameter');
      return;
    }

    void matchRepository
      .matchExists(params.matchId)
      .then((exists) => {
        if (serverClosed || socket.destroyed) {
          return;
        }
        if (!exists) {
          rejectUpgrade(socket, 404, `Match "${params.matchId}" not found`);
          return;
        }

        wss.handleUpgrade(request, socket, head, (ws) => {
          registerClient(ws, params.matchId, params.since);
        });
      })
      .catch(() => {
        rejectUpgrade(socket, 404, 'Unable to verify match subscription');
      });
  };

  httpServer.on('upgrade', onUpgrade);

  const heartbeatTimer = setInterval(() => {
    for (const subscribers of clientsByMatch.values()) {
      for (const client of Array.from(subscribers)) {
        if (!client.isAlive) {
          removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          removeClient(client);
          client.ws.terminate();
        }
      }
    }
  }, heartbeatIntervalMs);

  return {
    getClientCount(matchId?: string): number {
      if (matchId !== undefined) {
        return clientsByMatch.get(matchId)?.size ?? 0;
      }
      let total = 0;
      for (const set of clientsByMatch.values()) {
        total += set.size;
      }
      return total;
    },

    async close(): Promise<void> {
      if (serverClosed) {
        return;
      }
      serverClosed = true;
      clearInterval(heartbeatTimer);
      unsubscribePublisher();
      httpServer.off('upgrade', onUpgrade);

      for (const subscribers of clientsByMatch.values()) {
        for (const client of Array.from(subscribers)) {
          closeClient(client, 1001, 'Server shutting down');
        }
      }
      clientsByMatch.clear();

      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
