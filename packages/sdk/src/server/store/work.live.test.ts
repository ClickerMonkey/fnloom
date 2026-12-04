/**
 * The work backend in an external database for real, each when a server is given (the database system's live
 * settings: `DATABASE_TEST_POSTGRES_URL`, and `DATABASE_TEST_SQLSERVER` as `host:port:user:password`; Docker runs
 * both); skipped otherwise. Per server: its migrations into a fresh schema, every shared check
 * (`WORK_BACKEND_CHECKS`), then the schema dropped.
 */
import { randomBytes } from 'node:crypto';
import { env } from '@ayepi/env';
import type { ExternalEngine } from '@fnloom/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { z } from 'zod';
import { openExternalStore, type StoreConnection } from './engines.ts';
import { systemStore } from './keeper.ts';
import { runMigrations } from './migrations.ts';
import { WORK_BACKEND_CHECKS } from './work-checks.ts';
import { storeWorkBackend, workMigrations } from './work.ts';

const live = env({
  DATABASE_TEST_POSTGRES_URL: z.string().min(1).optional(),
  DATABASE_TEST_SQLSERVER: z.string().regex(/^[^:]+:\d+:[^:]+:.+$/).optional(),
}).parse();

interface Target {
  readonly engine: ExternalEngine;
  readonly connection: string;
}

const targets: Target[] = [];
if (live.DATABASE_TEST_POSTGRES_URL !== undefined) { targets.push({ engine: 'postgres', connection: live.DATABASE_TEST_POSTGRES_URL }); }
if (live.DATABASE_TEST_SQLSERVER !== undefined) {
  const [host = '', port = '1433', user = '', ...rest] = live.DATABASE_TEST_SQLSERVER.split(':');
  targets.push({ engine: 'sqlserver', connection: `sqlserver://${encodeURIComponent(user)}:${encodeURIComponent(rest.join(':'))}@${host}:${port}/master?encrypt=false&trustServerCertificate=true` });
}

describe.skipIf(targets.length === 0)('storeWorkBackend in external databases', () => {
  for (const target of targets) {
    describe(target.engine, () => {
      const schema = `harness_work_${randomBytes(4).toString('hex')}`;
      let connection: StoreConnection | undefined;
      const open = (): StoreConnection => {
        if (connection === undefined) { throw new Error('the store is not open'); }
        return connection;
      };

      beforeAll(async () => {
        connection = await openExternalStore(target.engine, target.connection, schema, false);
        await runMigrations(connection, workMigrations());
        // a first connection to SQL Server and its migrations can take longer than a hook's 10 s
      }, 60_000);
      afterAll(async () => {
        const db = open().db;
        if (target.engine === 'postgres') {
          await sql`drop schema ${sql.id(schema)} cascade`.execute(db);
        } else {
          for (const table of ['work_queue', 'work_queue_dead', 'work_kv', '_store_columns', '_store_vectors', '_store_migrations', '_store_migrations_lock', '_store_checksums']) {
            await sql`drop table if exists ${sql.table(`${schema}.${table}`)}`.execute(db);
          }
          await sql`drop schema ${sql.id(schema)}`.execute(db);
        }
        await open().close();
      }, 60_000);

      for (const check of WORK_BACKEND_CHECKS) {
        it(check.name, () => check.run((options) => storeWorkBackend(systemStore(open().db, open().place), options)));
      }
    });
  }
});
