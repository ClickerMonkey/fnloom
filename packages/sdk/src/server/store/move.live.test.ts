/**
 * Moving a store to and from a real external database, each when a server is given (the database system's live
 * settings: `DATABASE_TEST_POSTGRES_URL`, and `DATABASE_TEST_SQLSERVER` as `host:port:user:password`; Docker runs
 * both); skipped otherwise. Per server: a store with the system moves into a fresh schema (the same migrations run on
 * it, every table copied in pages, vectors re-inserted where the server holds them, row counts checked) and back,
 * its rows, portable values and vectors intact. A server that can't hold vectors (no pgvector, SQL Server before
 * 2025) refuses the move up front instead.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from '@ayepi/env';
import { StoreMoveId, type ExternalEngine, type StoreOpen } from '@fnloom/core';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { store, type StoreDb, type SystemStore } from '../../store.ts';
import type { HubAccess, HubLink } from '../link.ts';
import { ScopedLog, systemLogger } from '../log.ts';
import { StoreKeeper } from './keeper.ts';
import { migration } from './migrations.ts';
import { StoreMover } from './move.ts';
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
    await db.vectors.create('item_text', { dimensions: 3 });
  }),
];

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

/** A hub that only listens (store statuses and move progress). */
function listeningHub(): HubAccess {
  const link = { call: () => Promise.resolve(undefined) };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the keeper and mover call only storeStatus and storeMoveProgress here
  const hub = link as unknown as HubLink;
  return { ready: () => Promise.resolve(hub), now: () => hub, limits: () => ({ maxFrame: 1_000_000, maxChunk: 64_000, heartbeat: 1_000 }) };
}

function itemsOf(kept: SystemStore<StoreDb> | undefined): SystemStore<ItemsDb> {
  if (kept === undefined) { throw new Error('the store is not open'); }
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the test's migrations make exactly these tables
  return kept as unknown as SystemStore<ItemsDb>;
}

const folders: string[] = [];
afterAll(async () => {
  for (const folder of folders) { await rm(folder, { recursive: true, force: true }); }
});

describe.skipIf(targets.length === 0)('moving a store to and from an external database', () => {
  for (const target of targets) {
    it(`${target.engine}: there and back, rows and vectors intact (or refused up front without vectors)`, async () => {
      const dataDir = await mkdtemp(join(tmpdir(), 'harness-store-move-live-'));
      folders.push(dataDir);
      const hub = listeningHub();
      const log = new ScopedLog(systemLogger({ level: 'error', json: false, sink: () => undefined, console: 'none' }), {});
      const decl = store({ description: 'Items.', vectors: true });
      const keeper = new StoreKeeper({ system: 'items', decl, migrations: MIGRATIONS, dataDir, hub, log, now: Date.now, signal: new AbortController().signal, hold: 30_000 });
      const mover = new StoreMover({ decl, keeper, dataDir, hub, log, now: Date.now, signal: new AbortController().signal });
      await keeper.open(undefined);
      expect(keeper.state).toBe('ready');
      const db = itemsOf(keeper.store);
      const at = new Date(Date.UTC(2026, 10, 28, 9));
      const rows = Array.from({ length: 1_100 }, (_, i) => ({ id: `i${i}`, title: `item ${i}`, meta: i % 2 === 0 ? { size: i } : null, done: i % 3 === 0, at }));
      for (let i = 0; i < rows.length; i += 100) { await db.insertInto('items').values(rows.slice(i, i + 100)).execute(); }
      await db.vectors('item_text').upsert('i1', [1, 0, 0]);
      await db.vectors('item_text').upsert('i2', [0, 1, 0]);

      const to: StoreOpen = { placement: 'external', engine: target.engine, connection: target.connection, schema: `harness_move_${randomBytes(4).toString('hex')}` };
      const problems = await mover.probe(to);
      if (problems.length > 0) {
        // the server can't hold vectors: refused before anything changed
        expect(problems.join(' ')).toMatch(/pgvector|SQL Server 2025/);
        expect(keeper.state).toBe('ready');
        await keeper.close();
        return;
      }
      const move = StoreMoveId.parse(`move_${randomBytes(6).toString('hex')}`);
      expect(await mover.copy(move, { placement: 'system' }, to)).toMatchObject({ tables: 2, rows: 1_102 });
      await mover.end(move, 'switched', { placement: 'system' }, to);
      await expect.poll(() => keeper.state, { timeout: 30_000 }).toBe('ready');
      const there = itemsOf(keeper.store);
      expect(keeper.store.engine).toBe(target.engine);
      expect(Number((await there.selectFrom('items').select((e) => e.fn.countAll().as('n')).executeTakeFirst())?.n)).toBe(1_100);
      expect(await there.selectFrom('items').selectAll().where('id', '=', 'i2').executeTakeFirst()).toEqual({ id: 'i2', title: 'item 2', meta: { size: 2 }, done: false, at });
      expect((await there.vectors('item_text').nearest([0.9, 0.1, 0], { k: 1 })).map((hit) => hit.key)).toEqual(['i1']);

      const back = StoreMoveId.parse(`move_${randomBytes(6).toString('hex')}`);
      await mover.copy(back, to, { placement: 'system' });
      await mover.end(back, 'switched', to, { placement: 'system' });
      await expect.poll(() => keeper.state, { timeout: 30_000 }).toBe('ready');
      const home = itemsOf(keeper.store);
      expect(keeper.store.engine).toBe('sqlite');
      expect(Number((await home.selectFrom('items').select((e) => e.fn.countAll().as('n')).executeTakeFirst())?.n)).toBe(1_100);
      expect((await home.vectors('item_text').nearest([0, 1, 0], { k: 1 })).map((hit) => hit.key)).toEqual(['i2']);
      await keeper.close();
    }, 120_000);
  }
});
