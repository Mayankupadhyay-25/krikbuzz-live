import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, type QueryResult, type QueryResultRow } from 'pg';
import { sanitizeDatabaseErrorMessage } from '../config/database.js';
import { requireDatabaseUrlUnpooled } from '../config/env.js';

export const MIGRATION_ADVISORY_LOCK_ID = 748291034;

export interface MigrationFile {
  filename: string;
  sql: string;
  checksum: string;
}

export interface MigrationRunSummary {
  totalFiles: number;
  applied: string[];
  skipped: string[];
}

export interface MigrationDbClient {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
}

interface SchemaMigrationRow {
  filename: string;
  checksum: string;
}

/**
 * Resolve the backend/migrations directory in both tsx source mode and compiled dist mode.
 */
export function resolveMigrationsDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../../migrations');
}

/**
 * Compute a deterministic SHA-256 checksum for a SQL migration file.
 */
export function computeMigrationChecksum(sql: string): string {
  const normalized = sql.replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * Load and sort numbered SQL migration files from the given directory.
 */
export async function loadMigrationFiles(
  migrationsDir: string = resolveMigrationsDir(),
): Promise<MigrationFile[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(migrationsDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to read migrations directory';
    throw new Error(`Failed to read migrations directory: ${message}`);
  }

  const sqlFilenames = entries
    .filter((name) => /^\d+.*\.sql$/i.test(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const migrations: MigrationFile[] = [];
  for (const filename of sqlFilenames) {
    const fullPath = path.join(migrationsDir, filename);
    const sql = await fs.readFile(fullPath, 'utf8');
    migrations.push({
      filename,
      sql,
      checksum: computeMigrationChecksum(sql),
    });
  }

  return migrations;
}

/**
 * Execute pending SQL migrations with advisory locking, checksum validation, and per-migration transactions.
 */
export async function runMigrations(
  client: MigrationDbClient,
  migrationsDir: string = resolveMigrationsDir(),
): Promise<MigrationRunSummary> {
  const migrations = await loadMigrationFiles(migrationsDir);
  const applied: string[] = [];
  const skipped: string[] = [];

  await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_ADVISORY_LOCK_ID]);

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        filename TEXT NOT NULL UNIQUE,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existingResult = await client.query<SchemaMigrationRow>(
      'SELECT filename, checksum FROM schema_migrations ORDER BY filename ASC',
    );
    const existingByFilename = new Map<string, string>();
    for (const row of existingResult.rows) {
      existingByFilename.set(row.filename, row.checksum);
    }

    for (const migration of migrations) {
      const recordedChecksum = existingByFilename.get(migration.filename);
      if (recordedChecksum !== undefined) {
        if (recordedChecksum !== migration.checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration "${migration.filename}". Refusing to continue.`,
          );
        }
        skipped.push(migration.filename);
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query(
          'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
          [migration.filename, migration.checksum],
        );
        await client.query('COMMIT');
        applied.push(migration.filename);
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original migration failure.
        }
        throw error;
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_ADVISORY_LOCK_ID]);
    } catch {
      // Best-effort unlock; session termination also releases session-level advisory locks.
    }
  }

  return {
    totalFiles: migrations.length,
    applied,
    skipped,
  };
}

async function main(): Promise<void> {
  const connectionString = requireDatabaseUrlUnpooled();
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 15_000,
  });

  try {
    await client.connect();
    const summary = await runMigrations(client);
    console.log(
      `Migrations complete: ${summary.applied.length} applied, ${summary.skipped.length} skipped (${summary.totalFiles} total files).`,
    );
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : 'Migration failed';
    console.error(`Migration error: ${sanitizeDatabaseErrorMessage(rawMessage)}`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  await main();
}
