/**
 * Stores in an external database for real, each when a server is given (the database system's live settings:
 * `DATABASE_TEST_POSTGRES_URL`, and `DATABASE_TEST_SQLSERVER` as `host:port:user:password`; Docker runs both); skipped
 * otherwise. Per server: migrations into a fresh schema (applied, then a no-op), the portable column types read back
 * as written, transactions, and vectors where the server holds them (pgvector, SQL Server 2025), else the refusal.
 */
import { randomBytes } from 'node:crypto';
import { env } from '@ayepi/env';
import type { ExternalEngine } from '@fnloom/core';
import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { StoreDb, SystemStore } from '../../store.ts';
import { openExternalStore, type StoreConnection } from './engines.ts';
import { systemStore } from './keeper.ts';
import { migration, runMigrations } from './migrations.ts';
import { t } from './portable.ts';

const live = env({
  DATABASE_TEST_POSTGRES_URL: z.string().min(1).optional(),
  DATABASE_TEST_SQLSERVER: z.string().regex(/^[^:]+:\d+:[^:]+:.+$/).optional(),
}).parse();

interface ItemsDb extends StoreDb {
  items: { id: string; title: string; meta: { size: number } | null; done: boolean; at: Date };
}

const MIGRATIONS = [
  migration('001-items', async (db) => {
    await db.schema.createTable('items')
      .addColumn('id', 'varchar(64)', (c) => c.primaryKey())
      .addColumn('title', 'varchar(200)', (c) => c.notNull())
      .addColumn('meta', t.json())
      .addColumn('done', t.bool(), (c) => c.notNull())
      .addColumn('at', t.timestamp(), (c) => c.notNull())
      .execute();
  }),
];

const VECTORS = migration('002-vectors', async (db) => { await db.vectors.create('item_text', { dimensions: 3 }); });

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

/** The store typed by the test's tables. */
function itemsOf(connection: StoreConnection): SystemStore<ItemsDb> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the test's migrations make exactly these tables
  return systemStore(connection.db, connection.place) as unknown as SystemStore<ItemsDb>;
}

const opened: StoreConnection[] = [];
afterAll(async () => {
  for (const connection of opened) { await connection.close().catch(() => undefined); }
});

describe.skipIf(targets.length === 0)('stores in external databases', () => {
  for (const target of targets) {
    describe(target.engine, () => {
      const schema = `harness_store_${randomBytes(4).toString('hex')}`;

      it('migrates into its schema, then starts again without migrating', async () => {
        const first = await openExternalStore(target.engine, target.connection, schema, false);
        opened.push(first);
        expect((await runMigrations(first, MIGRATIONS)).applied.map((m) => m.id)).toEqual(['001-items']);
        let ran = false;
        await runMigrations(first, MIGRATIONS, { beforePending: () => { ran = true; return Promise.resolve(); } });
        expect(ran).toBe(false);
      });

      it('reads JSON, booleans and times back as written, and rolls a failed transaction back', async () => {
        const connection = await openExternalStore(target.engine, target.connection, schema, false);
        opened.push(connection);
        await runMigrations(connection, MIGRATIONS);
        const db = itemsOf(connection);
        const at = new Date(Date.UTC(2026, 10, 28, 9, 30));
        await db.insertInto('items').values({ id: 'a', title: 'A', meta: { size: 3 }, done: true, at }).execute();
        await expect(db.transaction().execute(async (tx) => {
          await tx.insertInto('items').values({ id: 'b', title: 'B', meta: null, done: false, at }).execute();
          throw new Error('stop');
        })).rejects.toThrow('stop');
        const rows = await db.selectFrom('items').selectAll().execute();
        expect(rows).toEqual([{ id: 'a', title: 'A', meta: { size: 3 }, done: true, at }]);
      });

      it('keeps vectors where the server can, and says why where it can\'t', async () => {
        let store: StoreConnection;
        try {
          store = await openExternalStore(target.engine, target.connection, schema, true);
        } catch (error) {
          expect(error instanceof Error ? error.message : '').toMatch(target.engine === 'postgres' ? /pgvector/ : /SQL Server 2025/);
          return;
        }
        opened.push(store);
        await runMigrations(store, [...MIGRATIONS, VECTORS]);
        const vectors = itemsOf(store).vectors('item_text');
        await vectors.upsert('east', [1, 0, 0]);
        await vectors.upsert('north', [0, 1, 0]);
        await vectors.upsert('east', [0.9, 0.1, 0]);
        expect((await vectors.nearest([1, 0, 0], { k: 2 })).map((hit) => hit.key)).toEqual(['east', 'north']);
        expect((await vectors.nearest([1, 0, 0], { keys: ['north'] })).map((hit) => hit.key)).toEqual(['north']);
        await vectors.remove('east');
        expect((await vectors.nearest([1, 0, 0])).map((hit) => hit.key)).toEqual(['north']);
      });

      it('drops its schema afterwards', async () => {
        const connection = await openExternalStore(target.engine, target.connection, schema, false);
        opened.push(connection);
        if (target.engine === 'postgres') {
          await sql`drop schema ${sql.id(schema)} cascade`.execute(connection.db);
        } else {
          for (const table of ['_vec_item_text', 'items', '_store_columns', '_store_vectors', '_store_migrations', '_store_migrations_lock', '_store_checksums']) {
            await sql`drop table if exists ${sql.table(`${schema}.${table}`)}`.execute(connection.db);
          }
          await sql`drop schema ${sql.id(schema)}`.execute(connection.db);
        }
      });
    });
  }
});
