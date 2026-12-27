import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import type { SerializedBallEvent } from '../simulator/events.js';

export interface LoadTestConfig {
  baseUrl: string;
  wsBaseUrl: string;
  matchId: string;
  clientCount: number;
  deliveries: number;
  reconnectClients: number;
  reconnectMissedDeliveries: number;
  timeoutMs: number;
  latencyThresholdMs: number;
  jsonOutput: boolean;
}

export interface LatencyStats {
  count: number;
  minMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface SequenceAuditResult {
  missingCount: number;
  duplicateCount: number;
  outOfOrderCount: number;
  receivedCount: number;
  expectedCount: number;
  sequences: number[];
}

export interface LoadTestReport {
  timestamp: string;
  config: LoadTestConfig;
  baselineSeq: number;
  liveWindow: {
    startSeq: number;
    endSeq: number;
    expectedMessages: number;
    receivedMessages: number;
    identicalAcrossClients: boolean;
    missingCount: number;
    duplicateCount: number;
    outOfOrderCount: number;
    latency: LatencyStats;
    allWithinThreshold: boolean;
  };
  reconnectTest: {
    disconnectedClients: number;
    stayingClients: number;
    missedDeliveriesTarget: number;
    recoveredMissingCount: number;
    recoveredDuplicateCount: number;
    recoveredOutOfOrderCount: number;
    resumedLiveCount: number;
    stayingClientsUninterrupted: boolean;
    stayingMissingCount: number;
    stayingDuplicateCount: number;
    stayingOutOfOrderCount: number;
  };
  passed: boolean;
}

interface TrackedMessage {
  event: SerializedBallEvent;
  receivedAtMs: number;
  latencyMs: number;
}

interface ManagedClient {
  index: number;
  ws: WebSocket;
  messages: TrackedMessage[];
  lastSeq: number;
  closed: boolean;
}

export function deriveWsBaseUrl(httpBaseUrl: string): string {
  const url = new URL(httpBaseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString().replace(/\/$/, '');
}

function readArgValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return value;
}

export function parseLoadTestConfig(argv: readonly string[] = process.argv.slice(2)): LoadTestConfig {
  const baseUrl = (
    readArgValue(argv, '--url') ??
    process.env.LOAD_TEST_URL ??
    'http://localhost:4000'
  ).replace(/\/$/, '');

  const wsBaseUrl = (
    readArgValue(argv, '--ws-url') ??
    process.env.LOAD_TEST_WS_URL ??
    deriveWsBaseUrl(baseUrl)
  ).replace(/\/$/, '');

  const matchId =
    readArgValue(argv, '--matchId') ??
    process.env.LOAD_TEST_MATCH_ID ??
    'demo';

  const clientCount = parsePositiveInt(
    readArgValue(argv, '--clients') ?? process.env.LOAD_TEST_CLIENTS,
    50,
    'clients',
  );

  const deliveries = parsePositiveInt(
    readArgValue(argv, '--deliveries') ?? process.env.LOAD_TEST_DELIVERIES,
    10,
    'deliveries',
  );

  const requestedReconnect = parsePositiveInt(
    readArgValue(argv, '--reconnect-clients') ?? process.env.LOAD_TEST_RECONNECT_CLIENTS,
    Math.min(10, Math.max(1, clientCount - 1)),
    'reconnect-clients',
  );

  const reconnectClients = Math.min(requestedReconnect, Math.max(1, clientCount - 1));

  const reconnectMissedDeliveries = parsePositiveInt(
    readArgValue(argv, '--reconnect-missed') ?? process.env.LOAD_TEST_RECONNECT_MISSED,
    3,
    'reconnect-missed',
  );

  const timeoutMs = parsePositiveInt(
    readArgValue(argv, '--timeout-ms') ?? process.env.LOAD_TEST_TIMEOUT_MS,
    120_000,
    'timeout-ms',
  );

  const latencyThresholdMs = parsePositiveInt(
    readArgValue(argv, '--latency-threshold-ms') ??
      process.env.LOAD_TEST_LATENCY_THRESHOLD_MS,
    1_000,
    'latency-threshold-ms',
  );

  return {
    baseUrl,
    wsBaseUrl,
    matchId,
    clientCount,
    deliveries,
    reconnectClients,
    reconnectMissedDeliveries,
    timeoutMs,
    latencyThresholdMs,
    jsonOutput: argv.includes('--json'),
  };
}

function percentile(sortedValues: readonly number[], pct: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.ceil((pct / 100) * sortedValues.length) - 1;
  const clamped = Math.min(Math.max(index, 0), sortedValues.length - 1);
  return sortedValues[clamped]!;
}

export function computeLatencyStats(latenciesMs: readonly number[]): LatencyStats {
  if (latenciesMs.length === 0) {
    return {
      count: 0,
      minMs: 0,
      avgMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
    };
  }

  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);

  return {
    count: sorted.length,
    minMs: sorted[0]!,
    avgMs: Math.round((sum / sorted.length) * 100) / 100,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1]!,
  };
}

/**
 * Audit received sequence numbers over an expected contiguous range [startSeq, endSeq].
 */
export function auditClientSequences(
  receivedSeqs: readonly number[],
  startSeq: number,
  endSeq: number,
): SequenceAuditResult {
  const expectedCount = Math.max(0, endSeq - startSeq + 1);
  const inWindow = receivedSeqs.filter((seq) => seq >= startSeq && seq <= endSeq);
  const seen = new Set<number>();
  let duplicateCount = 0;
  let outOfOrderCount = 0;
  let prev = -Infinity;

  for (const seq of inWindow) {
    if (seen.has(seq)) {
      duplicateCount += 1;
    }
    seen.add(seq);
    if (seq < prev) {
      outOfOrderCount += 1;
    }
    prev = seq;
  }

  let missingCount = 0;
  for (let seq = startSeq; seq <= endSeq; seq++) {
    if (!seen.has(seq)) {
      missingCount += 1;
    }
  }

  return {
    missingCount,
    duplicateCount,
    outOfOrderCount,
    receivedCount: inWindow.length,
    expectedCount,
    sequences: inWindow,
  };
}

async function fetchLatestSequence(baseUrl: string, matchId: string): Promise<number> {
  const response = await fetch(`${baseUrl}/api/matches/${encodeURIComponent(matchId)}`);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch match ${matchId} from ${baseUrl}: HTTP ${response.status}`,
    );
  }
  const payload = (await response.json()) as {
    match?: { lastSequenceNumber?: number };
  };
  const seq = payload.match?.lastSequenceNumber;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0) {
    throw new Error('Match detail response missing valid lastSequenceNumber');
  }
  return seq;
}

function openClient(
  index: number,
  wsUrl: string,
  deadlineMs: number,
): Promise<ManagedClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const client: ManagedClient = {
      index,
      ws,
      messages: [],
      lastSeq: 0,
      closed: false,
    };

    const remaining = Math.max(100, deadlineMs - Date.now());
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Client ${index} connection timed out`));
    }, remaining);

    ws.on('message', (raw) => {
      const receivedAtMs = Date.now();
      const event = JSON.parse(raw.toString()) as SerializedBallEvent;
      if (event.type !== 'ball') {
        return;
      }
      const publishedAtMs = Date.parse(event.timestamp);
      const latencyMs = Number.isFinite(publishedAtMs)
        ? Math.max(0, receivedAtMs - publishedAtMs)
        : 0;
      client.messages.push({ event, receivedAtMs, latencyMs });
      if (event.seq > client.lastSeq) {
        client.lastSeq = event.seq;
      }
    });

    ws.once('error', (error) => {
      clearTimeout(timer);
      if (ws.readyState !== WebSocket.OPEN) {
        reject(error);
      }
    });

    ws.once('close', () => {
      client.closed = true;
    });

    ws.once('open', () => {
      clearTimeout(timer);
      resolve(client);
    });
  });
}

async function waitUntil(
  predicate: () => boolean,
  deadlineMs: number,
  description: string,
): Promise<void> {
  while (Date.now() < deadlineMs) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for: ${description}`);
}

function closeClients(clients: readonly ManagedClient[]): Promise<void> {
  return Promise.all(
    clients.map(
      (client) =>
        new Promise<void>((resolve) => {
          if (client.ws.readyState === WebSocket.CLOSED) {
            resolve();
            return;
          }
          const fallbackTimer = setTimeout(() => {
            client.ws.terminate();
            resolve();
          }, 1000);
          client.ws.once('close', () => {
            clearTimeout(fallbackTimer);
            resolve();
          });
          client.ws.close();
        }),
    ),
  ).then(() => undefined);
}

/**
 * Execute the 50-client concurrent WebSocket broadcast + 10-client reconnect stress test.
 */
export async function runLoadTest(config: LoadTestConfig): Promise<LoadTestReport> {
  const deadlineMs = Date.now() + config.timeoutMs;
  const allActiveClients: ManagedClient[] = [];

  try {
    const baselineSeq = await fetchLatestSequence(config.baseUrl, config.matchId);
    const initialWsUrl = `${config.wsBaseUrl}/ws?matchId=${encodeURIComponent(config.matchId)}&since=${baselineSeq}`;

    const initialClients = await Promise.all(
      Array.from({ length: config.clientCount }, (_, index) =>
        openClient(index, initialWsUrl, deadlineMs),
      ),
    );
    allActiveClients.push(...initialClients);

    // Wait until any balls emitted while connecting are flushed, then pick a clean live window start.
    const highWaterAtOpen = Math.max(
      baselineSeq,
      ...initialClients.map((c) => c.lastSeq),
    );
    if (highWaterAtOpen > baselineSeq) {
      await waitUntil(
        () => initialClients.every((c) => c.lastSeq >= highWaterAtOpen),
        deadlineMs,
        'all clients to catch up to open high-water mark',
      );
    }

    const startSeq = Math.max(
      baselineSeq,
      ...initialClients.map((c) => c.lastSeq),
    ) + 1;
    const endSeq = startSeq + config.deliveries - 1;

    await waitUntil(
      () => initialClients.every((c) => c.lastSeq >= endSeq),
      deadlineMs,
      `all ${config.clientCount} clients to receive live balls ${startSeq}..${endSeq}`,
    );

    const liveAudits = initialClients.map((client) =>
      auditClientSequences(
        client.messages.map((m) => m.event.seq),
        startSeq,
        endSeq,
      ),
    );

    const firstSeqList = JSON.stringify(liveAudits[0]?.sequences ?? []);
    const identicalAcrossClients = liveAudits.every(
      (audit) => JSON.stringify(audit.sequences) === firstSeqList,
    );

    const liveLatencies = initialClients.flatMap((client) =>
      client.messages
        .filter((m) => m.event.seq >= startSeq && m.event.seq <= endSeq)
        .map((m) => m.latencyMs),
    );
    const latency = computeLatencyStats(liveLatencies);

    const receivedMessages = liveAudits.reduce((sum, a) => sum + a.receivedCount, 0);
    const expectedMessages = config.clientCount * config.deliveries;
    const missingCount = liveAudits.reduce((sum, a) => sum + a.missingCount, 0);
    const duplicateCount = liveAudits.reduce((sum, a) => sum + a.duplicateCount, 0);
    const outOfOrderCount = liveAudits.reduce((sum, a) => sum + a.outOfOrderCount, 0);
    const allWithinThreshold = latency.maxMs <= config.latencyThresholdMs;

    // Phase 2: Reconnection stress test
    const disconnectingGroup = initialClients.slice(0, config.reconnectClients);
    const stayingGroup = initialClients.slice(config.reconnectClients);

    const disconnectRecords = disconnectingGroup.map((c) => ({
      index: c.index,
      lastSeqAtDisconnect: c.lastSeq,
    }));
    await closeClients(disconnectingGroup);

    const maxDisconnectSeq = Math.max(
      ...disconnectRecords.map((r) => r.lastSeqAtDisconnect),
    );
    const catchupTargetSeq = maxDisconnectSeq + config.reconnectMissedDeliveries;

    await waitUntil(
      () => stayingGroup.every((c) => c.lastSeq >= catchupTargetSeq),
      deadlineMs,
      `remaining ${stayingGroup.length} clients to receive ${config.reconnectMissedDeliveries} deliveries while 10 clients disconnected`,
    );

    const reconnectedClients = await Promise.all(
      disconnectRecords.map((rec) => {
        const url = `${config.wsBaseUrl}/ws?matchId=${encodeURIComponent(config.matchId)}&since=${rec.lastSeqAtDisconnect}`;
        return openClient(rec.index, url, deadlineMs);
      }),
    );
    allActiveClients.push(...reconnectedClients);

    const postReconnectLiveSeq = catchupTargetSeq + 1;
    await waitUntil(
      () =>
        reconnectedClients.every((c) => c.lastSeq >= postReconnectLiveSeq) &&
        stayingGroup.every((c) => c.lastSeq >= postReconnectLiveSeq),
      deadlineMs,
      `all reconnected and staying clients to receive post-reconnect live seq ${postReconnectLiveSeq}`,
    );

    const reconnectAudits = reconnectedClients.map((client, idx) => {
      const fromSeq = disconnectRecords[idx]!.lastSeqAtDisconnect + 1;
      return auditClientSequences(
        client.messages.map((m) => m.event.seq),
        fromSeq,
        postReconnectLiveSeq,
      );
    });

    const stayingAudits = stayingGroup.map((client) =>
      auditClientSequences(
        client.messages.map((m) => m.event.seq),
        startSeq,
        postReconnectLiveSeq,
      ),
    );

    const recoveredMissingCount = reconnectAudits.reduce(
      (sum, a) => sum + a.missingCount,
      0,
    );
    const recoveredDuplicateCount = reconnectAudits.reduce(
      (sum, a) => sum + a.duplicateCount,
      0,
    );
    const recoveredOutOfOrderCount = reconnectAudits.reduce(
      (sum, a) => sum + a.outOfOrderCount,
      0,
    );
    const resumedLiveCount = reconnectAudits.filter(
      (a) => a.sequences.includes(postReconnectLiveSeq),
    ).length;

    const stayingMissingCount = stayingAudits.reduce(
      (sum, a) => sum + a.missingCount,
      0,
    );
    const stayingDuplicateCount = stayingAudits.reduce(
      (sum, a) => sum + a.duplicateCount,
      0,
    );
    const stayingOutOfOrderCount = stayingAudits.reduce(
      (sum, a) => sum + a.outOfOrderCount,
      0,
    );
    const stayingClientsUninterrupted =
      stayingMissingCount === 0 &&
      stayingDuplicateCount === 0 &&
      stayingOutOfOrderCount === 0;

    const passed =
      receivedMessages === expectedMessages &&
      identicalAcrossClients &&
      missingCount === 0 &&
      duplicateCount === 0 &&
      outOfOrderCount === 0 &&
      allWithinThreshold &&
      recoveredMissingCount === 0 &&
      recoveredDuplicateCount === 0 &&
      recoveredOutOfOrderCount === 0 &&
      resumedLiveCount === config.reconnectClients &&
      stayingClientsUninterrupted;

    return {
      timestamp: new Date().toISOString(),
      config,
      baselineSeq,
      liveWindow: {
        startSeq,
        endSeq,
        expectedMessages,
        receivedMessages,
        identicalAcrossClients,
        missingCount,
        duplicateCount,
        outOfOrderCount,
        latency,
        allWithinThreshold,
      },
      reconnectTest: {
        disconnectedClients: config.reconnectClients,
        stayingClients: stayingGroup.length,
        missedDeliveriesTarget: config.reconnectMissedDeliveries,
        recoveredMissingCount,
        recoveredDuplicateCount,
        recoveredOutOfOrderCount,
        resumedLiveCount,
        stayingClientsUninterrupted,
        stayingMissingCount,
        stayingDuplicateCount,
        stayingOutOfOrderCount,
      },
      passed,
    };
  } finally {
    await closeClients(allActiveClients);
  }
}

async function main(): Promise<void> {
  const config = parseLoadTestConfig();
  const report = await runLoadTest(config);

  if (config.jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`WebSocket Load Test (${report.timestamp})`);
    console.log(`Target: ${config.baseUrl} | Match: ${config.matchId} | Clients: ${config.clientCount}`);
    console.log(
      `Live Window [${report.liveWindow.startSeq}..${report.liveWindow.endSeq}]: ` +
        `${report.liveWindow.receivedMessages}/${report.liveWindow.expectedMessages} received, ` +
        `identical=${report.liveWindow.identicalAcrossClients}, ` +
        `missing=${report.liveWindow.missingCount}, dup=${report.liveWindow.duplicateCount}, outOfOrder=${report.liveWindow.outOfOrderCount}`,
    );
    console.log(
      `Latency (ms): min=${report.liveWindow.latency.minMs}, avg=${report.liveWindow.latency.avgMs}, ` +
        `p50=${report.liveWindow.latency.p50Ms}, p95=${report.liveWindow.latency.p95Ms}, ` +
        `p99=${report.liveWindow.latency.p99Ms}, max=${report.liveWindow.latency.maxMs} ` +
        `(threshold<=${config.latencyThresholdMs}ms: ${report.liveWindow.allWithinThreshold})`,
    );
    console.log(
      `Reconnect (${report.reconnectTest.disconnectedClients} reconnected, ${report.reconnectTest.stayingClients} staying): ` +
        `recoveredMissing=${report.reconnectTest.recoveredMissingCount}, ` +
        `recoveredDup=${report.reconnectTest.recoveredDuplicateCount}, ` +
        `recoveredOutOfOrder=${report.reconnectTest.recoveredOutOfOrderCount}, ` +
        `resumedLive=${report.reconnectTest.resumedLiveCount}/${report.reconnectTest.disconnectedClients}, ` +
        `stayingUninterrupted=${report.reconnectTest.stayingClientsUninterrupted}`,
    );
    console.log(`RESULT: ${report.passed ? 'PASS' : 'FAIL'}`);
  }

  if (!report.passed) {
    process.exitCode = 1;
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  await main();
}
