import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeMigrationChecksum,
  loadMigrationFiles,
  MIGRATION_ADVISORY_LOCK_ID,
  runMigrations,
  type MigrationDbClient,
} from '../src/scripts/migrate.js';

const tempDirs: string[] = [];

async function createTempMigrationsDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'krikbuzz-migrations-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

function createMockMigrationClient(
  initialApplied: Array<{ filename: string; checksum: string }> = [],
  failSqlPattern?: string,
) {
  const executedSql: string[] = [];
  const applied = [...initialApplied];

  const client: MigrationDbClient = {
    async query(text: string, params: unknown[] = []) {
      executedSql.push(text.trim());

      if (text.includes('SELECT filename, checksum FROM schema_migrations')) {
        return {
          rows: applied,
          rowCount: applied.length,
          command: 'SELECT',
          oid: 0,
          fields: [],
        } as never;
      }

      if (text.startsWith('INSERT INTO schema_migrations')) {
        applied.push({
          filename: String(params[0]),
          checksum: String(params[1]),
        });
        return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] } as never;
      }

      if (failSqlPattern && text.includes(failSqlPattern)) {
        throw new Error('simulated SQL failure');
      }

      return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] } as never;
    },
  };

  return { client, executedSql, applied };
}

describe('migration runner', () => {
  it('loads only numbered SQL files in deterministic filename order', async () => {
    const dir = await createTempMigrationsDir();
    await fs.writeFile(path.join(dir, '002_second.sql'), 'SELECT 2;', 'utf8');
    await fs.writeFile(path.join(dir, '001_first.sql'), 'SELECT 1;', 'utf8');
    await fs.writeFile(path.join(dir, 'notes.txt'), 'ignore me', 'utf8');

    const files = await loadMigrationFiles(dir);

    expect(files.map((f) => f.filename)).toEqual(['001_first.sql', '002_second.sql']);
    expect(files[0]?.checksum).toBe(computeMigrationChecksum('SELECT 1;'));
  });

  it('normalizes line endings for checksum stability while detecting content edits', () => {
    const lf = computeMigrationChecksum('CREATE TABLE t (id INT);\n');
    const crlf = computeMigrationChecksum('CREATE TABLE t (id INT);\r\n');
    const modified = computeMigrationChecksum('CREATE TABLE t (id BIGINT);\n');

    expect(lf).toBe(crlf);
    expect(modified).not.toBe(lf);
  });

  it('applies pending migrations transactionally with advisory lock and skips already-applied ones', async () => {
    const dir = await createTempMigrationsDir();
    const sql1 = 'CREATE TABLE sample_one (id INT);';
    const sql2 = 'CREATE TABLE sample_two (id INT);';
    await fs.writeFile(path.join(dir, '001_one.sql'), sql1, 'utf8');
    await fs.writeFile(path.join(dir, '002_two.sql'), sql2, 'utf8');

    const { client, executedSql, applied } = createMockMigrationClient([
      { filename: '001_one.sql', checksum: computeMigrationChecksum(sql1) },
    ]);

    const summary = await runMigrations(client, dir);

    expect(summary).toEqual({
      totalFiles: 2,
      applied: ['002_two.sql'],
      skipped: ['001_one.sql'],
    });
    expect(applied).toHaveLength(2);
    expect(executedSql[0]).toContain('pg_advisory_lock');
    expect(executedSql).toContain('BEGIN');
    expect(executedSql).toContain(sql2);
    expect(executedSql).toContain('COMMIT');
    expect(executedSql.at(-1)).toContain('pg_advisory_unlock');
    expect(MIGRATION_ADVISORY_LOCK_ID).toBeGreaterThan(0);
  });

  it('rejects modified previously applied migration files without executing them', async () => {
    const dir = await createTempMigrationsDir();
    await fs.writeFile(path.join(dir, '001_one.sql'), 'CREATE TABLE altered (id INT);', 'utf8');

    const { client, executedSql } = createMockMigrationClient([
      {
        filename: '001_one.sql',
        checksum: computeMigrationChecksum('CREATE TABLE original (id INT);'),
      },
    ]);

    await expect(runMigrations(client, dir)).rejects.toThrow(/Checksum mismatch/);
    expect(executedSql).not.toContain('BEGIN');
    expect(executedSql.at(-1)).toContain('pg_advisory_unlock');
  });

  it('rolls back failed migration and unlocks advisory lock', async () => {
    const dir = await createTempMigrationsDir();
    await fs.writeFile(path.join(dir, '001_bad.sql'), 'BROKEN SQL;', 'utf8');

    const { client, executedSql, applied } = createMockMigrationClient([], 'BROKEN SQL');

    await expect(runMigrations(client, dir)).rejects.toThrow('simulated SQL failure');
    expect(applied).toHaveLength(0);
    expect(executedSql).toContain('BEGIN');
    expect(executedSql).toContain('ROLLBACK');
    expect(executedSql).not.toContain('COMMIT');
    expect(executedSql.at(-1)).toContain('pg_advisory_unlock');
  });

  it('loads workspace migrations in deterministic order', async () => {
    const files = await loadMigrationFiles();

    expect(files.map((f) => f.filename)).toEqual([
      '001_initial_schema.sql',
      '002_seed_demo.sql',
      '003_simulator_state_fields.sql',
      '004_prediction_cancellation.sql',
    ]);
  });
});
