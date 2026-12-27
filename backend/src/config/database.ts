import {
  Pool,
  type PoolClient,
  type PoolConfig,
  type QueryResult,
  type QueryResultRow,
} from 'pg';
import { requireDatabaseUrl } from './env.js';

export const DATABASE_POOL_DEFAULTS = {
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 15_000,
} as const;

export interface QueryableClient {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
}

export interface TransactionClient extends QueryableClient {
  release(err?: Error | boolean): void;
}

export interface PoolConnector {
  connect(): Promise<TransactionClient>;
}

export interface DatabaseHealth {
  connected: boolean;
  databaseName: string;
  version: string;
}

let poolInstance: Pool | null = null;

/**
 * Scrub potential PostgreSQL connection URIs or credentials from error messages before logging/rethrowing.
 */
export function sanitizeDatabaseErrorMessage(message: string): string {
  return message.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_CONNECTION_URI]');
}

function createSafeDatabaseError(error: unknown, context: string): Error {
  const rawMessage = error instanceof Error ? error.message : 'Unknown database error';
  const safeMessage = sanitizeDatabaseErrorMessage(rawMessage);
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  const codeSuffix = code ? ` (code: ${code})` : '';
  return new Error(`${context}: ${safeMessage}${codeSuffix}`);
}

/**
 * Lazily initialize and return the shared PostgreSQL connection pool using DATABASE_URL.
 */
export function getPool(): Pool {
  if (!poolInstance) {
    const config: PoolConfig = {
      connectionString: requireDatabaseUrl(),
      max: DATABASE_POOL_DEFAULTS.max,
      idleTimeoutMillis: DATABASE_POOL_DEFAULTS.idleTimeoutMillis,
      connectionTimeoutMillis: DATABASE_POOL_DEFAULTS.connectionTimeoutMillis,
    };

    const pool = new Pool(config);
    pool.on('error', (error: Error) => {
      console.error(sanitizeDatabaseErrorMessage(`PostgreSQL pool error: ${error.message}`));
    });
    poolInstance = pool;
  }

  return poolInstance;
}

/**
 * Execute a parameterized SQL query against the shared pool.
 */
export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<QueryResult<T>> {
  try {
    return await getPool().query<T>(text, params);
  } catch (error) {
    throw createSafeDatabaseError(error, 'Database query failed');
  }
}

/**
 * Execute a callback inside a BEGIN / COMMIT / ROLLBACK transaction using the given connector.
 */
export async function runTransaction<T>(
  connector: PoolConnector,
  callback: (client: TransactionClient) => Promise<T>,
): Promise<T> {
  const client = await connector.connect();

  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve the original failure rather than masking it with a rollback error.
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Execute a callback inside a PostgreSQL transaction using the shared pool.
 */
export async function withTransaction<T>(
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return runTransaction(
    getPool(),
    callback as (client: TransactionClient) => Promise<T>,
  );
}

/**
 * Verify connectivity to PostgreSQL using SELECT 1 and read database metadata.
 */
export async function checkDatabaseConnection(): Promise<DatabaseHealth> {
  interface HealthRow {
    connected: number;
    database_name: string;
    server_version: string;
  }

  try {
    const result = await getPool().query<HealthRow>(
      'SELECT 1 AS connected, current_database() AS database_name, version() AS server_version;',
    );
    const row = result.rows[0];
    return {
      connected: row?.connected === 1,
      databaseName: row?.database_name ?? 'unknown',
      version: row?.server_version ?? 'unknown',
    };
  } catch (error) {
    throw createSafeDatabaseError(error, 'Database connectivity check failed');
  }
}

/**
 * Gracefully close the shared PostgreSQL connection pool if initialized.
 */
export async function closePool(): Promise<void> {
  if (!poolInstance) {
    return;
  }

  const poolToClose = poolInstance;
  poolInstance = null;
  await poolToClose.end();
}
