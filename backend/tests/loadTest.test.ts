import { describe, expect, it } from 'vitest';
import {
  auditClientSequences,
  computeLatencyStats,
  deriveWsBaseUrl,
  parseLoadTestConfig,
} from '../src/scripts/loadTest.js';

describe('load test utilities', () => {
  it('derives ws and wss URLs and parses CLI options cleanly', () => {
    expect(deriveWsBaseUrl('http://localhost:4000')).toBe('ws://localhost:4000');
    expect(deriveWsBaseUrl('https://api.krikbuzz.example/')).toBe('wss://api.krikbuzz.example');

    const cfg = parseLoadTestConfig([
      '--url',
      'https://api.krikbuzz.example/',
      '--matchId',
      'demo',
      '--clients',
      '50',
      '--deliveries',
      '10',
      '--timeout-ms',
      '90000',
      '--json',
    ]);

    expect(cfg).toMatchObject({
      baseUrl: 'https://api.krikbuzz.example',
      wsBaseUrl: 'wss://api.krikbuzz.example',
      matchId: 'demo',
      clientCount: 50,
      deliveries: 10,
      reconnectClients: 10,
      timeoutMs: 90000,
      jsonOutput: true,
    });
  });

  it('computes accurate latency percentiles and min/avg/max', () => {
    const stats = computeLatencyStats([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);

    expect(stats).toEqual({
      count: 10,
      minMs: 10,
      avgMs: 55,
      p50Ms: 50,
      p95Ms: 100,
      p99Ms: 100,
      maxMs: 100,
    });
  });

  it('detects missing, duplicate, and out-of-order sequences accurately', () => {
    const clean = auditClientSequences([1, 2, 3, 4], 1, 4);
    expect(clean).toEqual({
      missingCount: 0,
      duplicateCount: 0,
      outOfOrderCount: 0,
      receivedCount: 4,
      expectedCount: 4,
      sequences: [1, 2, 3, 4],
    });

    const broken = auditClientSequences([1, 3, 3, 2], 1, 4);
    expect(broken.missingCount).toBe(1); // missing 4
    expect(broken.duplicateCount).toBe(1); // duplicate 3
    expect(broken.outOfOrderCount).toBe(1); // 2 after 3
  });
});
