import { describe, expect, it, vi } from 'vitest';
import {
  runTransaction,
  sanitizeDatabaseErrorMessage,
  type PoolConnector,
  type TransactionClient,
} from '../src/config/database.js';

describe('database helpers', () => {
  it('commits transaction and releases client on success', async () => {
    const queries: string[] = [];
    const release = vi.fn();
    const client: TransactionClient = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
      }) as TransactionClient['query'],
      release,
    };
    const connector: PoolConnector = {
      connect: vi.fn(async () => client),
    };

    const result = await runTransaction(connector, async (tx) => {
      await tx.query('SELECT 1');
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(queries).toEqual(['BEGIN', 'SELECT 1', 'COMMIT']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('rolls back transaction and still releases client when callback throws', async () => {
    const queries: string[] = [];
    const release = vi.fn();
    const client: TransactionClient = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
      }) as TransactionClient['query'],
      release,
    };
    const connector: PoolConnector = {
      connect: vi.fn(async () => client),
    };

    await expect(
      runTransaction(connector, async () => {
        throw new Error('query exploded');
      }),
    ).rejects.toThrow('query exploded');

    expect(queries).toEqual(['BEGIN', 'ROLLBACK']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('preserves original error and releases client even if ROLLBACK fails', async () => {
    const release = vi.fn();
    const client: TransactionClient = {
      query: vi.fn(async (sql: string) => {
        if (sql === 'ROLLBACK') {
          throw new Error('rollback failed');
        }
        return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
      }) as TransactionClient['query'],
      release,
    };
    const connector: PoolConnector = {
      connect: vi.fn(async () => client),
    };

    await expect(
      runTransaction(connector, async () => {
        throw new Error('original failure');
      }),
    ).rejects.toThrow('original failure');

    expect(release).toHaveBeenCalledTimes(1);
  });

  it('scrubs PostgreSQL connection URIs from error messages', () => {
    const sanitized = sanitizeDatabaseErrorMessage(
      'Connection failed for postgresql://user:secretpass@ep-demo.aws.neon.tech/neondb?sslmode=require',
    );

    expect(sanitized).not.toContain('secretpass');
    expect(sanitized).not.toContain('ep-demo');
    expect(sanitized).toContain('[REDACTED_CONNECTION_URI]');
  });
});
