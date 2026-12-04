/**
 * The system's side of a move, table by table: a store with the system copied into an "external" database (here a
 * SQLite file standing in for one, through the keeper's `connect`) runs the same migrations on the empty target,
 * copies every table in pages and every vector set, carries the migration record over and checks the row counts;
 * then back again. The live tests (`move.live.test.ts`) do the same on real Postgres and SQL Server.
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StoreMoveId, StoreStatusReport, type StoreOpen } from '@fnloom/core';
import { store, type StoreDb, type SystemStore } from '@fnloom/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HubAccess, HubLink } from '../link.ts';
import { ScopedLog, systemLogger } from '../log.ts';
import { localStorePaths, openLocalStore, openMemoryStore, openSqliteStore, type StoreConnection } from './engines.ts';
import { StoreKeeper } from './keeper.ts';
import { migration } from './migrations.ts';
import { StoreMover } from './move.ts';
import { t } from './portable.ts';

interface NotesDb extends StoreDb {
  notes: { id: number; title: string; done: boolean; at: Date; tags: string[] | null };
  tags: { name: string };
}

const MIGRATIONS = [
  migration('001-notes', async (db) => {
    await db.schema.createTable('notes')
      .addColumn('id', 'integer', (c) => c.primaryKey())
      .addColumn('title', 'text', (c) => c.notNull())
      .addColumn('done', t.bool(), (c) => c.notNull())
      .addColumn('at', t.timestamp(), (c) => c.notNull())
      .addColumn('tags', t.json())
      .execute();
    await db.schema.createTable('tags').addColumn('name', 'text').execute();
    await db.vectors.create('note_text', { dimensions: 3 });
  }),
];

const MOVE = StoreMoveId.parse('move_0123456789abcdef');
const EXTERNAL: StoreOpen = { placement: 'external', engine: 'postgres', connection: 'postgres://stand-in', schema: 'notes' };

let dir: string;

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'harness-store-copy-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** A hub that only listens: store statuses and move progress. */
function listeningHub(reports: StoreStatusReport[], progress: unknown[]): HubAccess {
  const link = {
    call: (name: string, body: unknown) => {
      if (name === 'storeStatus') { reports.push(StoreStatusReport.parse(body)); }
      if (name === 'storeMoveProgress') { progress.push(body); }
      return Promise.resolve(undefined);
    },
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the keeper and mover call only storeStatus and storeMoveProgress here
  const hub = link as unknown as HubLink;
  return { ready: () => Promise.resolve(hub), now: () => hub, limits: () => ({ maxFrame: 1_000_000, maxChunk: 64_000, heartbeat: 1_000 }) };
}

/** A keeper and mover whose "external" database is a SQLite file in the test folder. */
function parts() {
  const reports: StoreStatusReport[] = [];
  const progress: unknown[] = [];
  const hub = listeningHub(reports, progress);
  const log = new ScopedLog(systemLogger({ level: 'error', json: false, sink: () => undefined, console: 'none' }), {});
  const decl = store({ description: 'Notes.', vectors: true });
  const dataDir = join(dir, 'data');
  const external = join(dir, 'external.db');
  const connect = (open: StoreOpen): Promise<StoreConnection> => (open.placement === 'external' ? openSqliteStore(external) : openLocalStore(dataDir, Date.now));
  const keeper = new StoreKeeper({ system: 'notes', decl, migrations: MIGRATIONS, dataDir, hub, log, now: Date.now, signal: new AbortController().signal, hold: 5_000, connect });
  const mover = new StoreMover({ decl, keeper, dataDir, hub, log, now: Date.now, signal: new AbortController().signal });
  return { keeper, mover, reports, progress, dataDir, external };
}

function notesOf(kept: SystemStore<StoreDb> | undefined): SystemStore<NotesDb> {
  if (kept === undefined) { throw new Error('the store is not open'); }
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the test's migrations make exactly these tables
  return kept as unknown as SystemStore<NotesDb>;
}

async function ready(keeper: StoreKeeper): Promise<SystemStore<NotesDb>> {
  await expect.poll(() => keeper.state).toBe('ready');
  return notesOf(keeper.store);
}

describe('copying a store table by table', () => {
  it('copies every table in pages, the vectors and the migration record, there and back', async () => {
    const { keeper, mover, progress, dataDir } = parts();
    await keeper.open(undefined);
    const db = await ready(keeper);
    const at = new Date(Date.UTC(2026, 10, 28, 9));
    // more rows than a page, so the copy pages
    const rows = Array.from({ length: 1_234 }, (_, i) => ({ id: i + 1, title: `note ${i + 1}`, done: i % 2 === 0, at, tags: i % 3 === 0 ? null : ['a', String(i)] }));
    for (let i = 0; i < rows.length; i += 200) { await db.insertInto('notes').values(rows.slice(i, i + 200)).execute(); }
    await db.insertInto('tags').values([{ name: 'home' }, { name: 'home' }, { name: 'work' }]).execute();
    await db.vectors('note_text').upsert('1', [1, 0, 0]);
    await db.vectors('note_text').upsert('2', [0, 1, 0]);
    const record = await db.selectFrom('_store_migrations').selectAll().execute();

    expect(await mover.probe(EXTERNAL)).toEqual([]);
    const copied = await mover.copy(MOVE, { placement: 'system' }, EXTERNAL);
    expect(copied).toMatchObject({ tables: 3, rows: 1_234 + 3 + 2 });
    expect(keeper.state).toBe('moving');
    const kept = await mover.end(MOVE, 'switched', { placement: 'system' }, EXTERNAL);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.id).toMatch(/\.db$/);
    const there = await ready(keeper);
    expect(keeper.store.engine).toBe('sqlite');
    expect(await there.selectFrom('notes').select((e) => e.fn.countAll().as('n')).executeTakeFirst()).toEqual({ n: 1_234 });
    expect(await there.selectFrom('notes').selectAll().where('id', '=', 2).executeTakeFirst()).toEqual({ id: 2, title: 'note 2', done: false, at, tags: ['a', '1'] });
    expect(await there.selectFrom('notes').select('tags').where('id', '=', 1).executeTakeFirst()).toEqual({ tags: null });
    expect(await there.selectFrom('tags').select('name').orderBy('name').execute()).toEqual([{ name: 'home' }, { name: 'home' }, { name: 'work' }]);
    expect((await there.vectors('note_text').nearest([0.9, 0.1, 0], { k: 1 })).map((hit) => hit.key)).toEqual(['1']);
    // the record is the source's, so the migrations count as having run when they first did
    expect(await there.selectFrom('_store_migrations').selectAll().execute()).toEqual(record);
    expect(progress.length).toBeGreaterThan(0);
    expect(await readdir(localStorePaths(dataDir).backups)).toHaveLength(1);

    // and back: built locally from the external tables, then put in place of the store file
    await mover.copy(MOVE, EXTERNAL, { placement: 'system' });
    await mover.end(MOVE, 'switched', EXTERNAL, { placement: 'system' });
    const back = await ready(keeper);
    expect(await back.selectFrom('notes').select((e) => e.fn.countAll().as('n')).executeTakeFirst()).toEqual({ n: 1_234 });
    expect((await back.vectors('note_text').nearest([0, 1, 0], { k: 1 })).map((hit) => hit.key)).toEqual(['2']);
    await keeper.close();
  });

  it('keeps ctx.store one object across a move: a statement made while it moves waits, then runs on the new side', async () => {
    const { keeper, mover } = parts();
    await keeper.open(undefined);
    const db = await ready(keeper);
    const held = notesOf(keeper.store);
    await db.insertInto('tags').values({ name: 'before' }).execute();
    await mover.copy(MOVE, { placement: 'system' }, EXTERNAL);
    expect(keeper.state).toBe('moving');
    // built and sent while the store is closed: it waits for the store, as a held call does
    const waiting = held.selectFrom('tags').select('name').orderBy('name').execute();
    const vectors = held.vectors('note_text').upsert('9', [0, 0, 1]);
    await mover.end(MOVE, 'switched', { placement: 'system' }, EXTERNAL);
    expect(await waiting).toEqual([{ name: 'before' }]);
    await vectors;
    expect(keeper.store).toBe(held);
    // and it is the new side's: the external stand-in holds the vector written after the move
    expect((await held.vectors('note_text').nearest([0, 0, 1], { k: 1 })).map((hit) => hit.key)).toEqual(['9']);
    await held.transaction().execute(async (tx) => { await tx.insertInto('tags').values({ name: 'after' }).execute(); });
    expect(await held.selectFrom('tags').select('name').orderBy('name').execute()).toEqual([{ name: 'after' }, { name: 'before' }]);
    await keeper.close();
  });

  it('refuses a target that already holds a store, and opens the store where it was', async () => {
    const { keeper, mover, external } = parts();
    await keeper.open(undefined);
    await ready(keeper);
    // the "external" database already has a store in it
    const other = await openSqliteStore(external);
    await other.db.schema.createTable('_store_migrations').addColumn('name', 'text').addColumn('timestamp', 'text').addColumn('checksum', 'text').execute();
    await other.db.insertInto('_store_migrations').values({ name: '001-other', timestamp: 'x', checksum: null }).execute();
    await other.close();
    expect(await mover.probe(EXTERNAL)).toEqual([expect.stringMatching(/already holds a store/)]);
    await expect(mover.copy(MOVE, { placement: 'system' }, EXTERNAL)).rejects.toThrow(/already holds a store/);
    await ready(keeper);
    await keeper.close();
  });
});

describe('a store with the system in memory, for a test', () => {
  it('is measured like a file, and a move refuses it before anything closes', async () => {
    const reports: StoreStatusReport[] = [];
    const hub = listeningHub(reports, []);
    const log = new ScopedLog(systemLogger({ level: 'error', json: false, sink: () => undefined, console: 'none' }), {});
    const decl = store({ description: 'Notes.', vectors: true });
    const dataDir = join(dir, 'data');
    const keeper = new StoreKeeper({
      system: 'notes', decl, migrations: MIGRATIONS, dataDir, hub, log, now: Date.now, signal: new AbortController().signal, hold: 5_000,
      connectLocal: () => openMemoryStore(),
    });
    const mover = new StoreMover({ decl, keeper, dataDir, hub, log, now: Date.now, signal: new AbortController().signal });
    await keeper.open({ placement: 'system' });
    await expect.poll(() => reports.at(-1)?.measure?.tables).toEqual([{ name: '_vec_note_text', rows: 0 }, { name: 'notes', rows: 0 }, { name: 'tags', rows: 0 }]);
    expect(reports.at(-1)?.measure?.bytes).toBeGreaterThan(0);
    expect(await mover.probe({ placement: 'hub' })).toEqual([expect.stringMatching(/held in memory/)]);
    expect(keeper.state).toBe('ready');
    await keeper.close();
  });

  it('opens only the placement "with the system" through connectLocal; the others on their own engines', async () => {
    const opened: string[] = [];
    const hub = listeningHub([], []);
    const log = new ScopedLog(systemLogger({ level: 'error', json: false, sink: () => undefined, console: 'none' }), {});
    const keeper = new StoreKeeper({
      system: 'notes', decl: store({ description: 'Notes.' }), migrations: [], dataDir: join(dir, 'data'), hub, log, now: Date.now,
      signal: new AbortController().signal, hold: 5_000, connectLocal: () => { opened.push('local'); return openMemoryStore(); },
    });
    (await keeper.connect({ placement: 'system' })).close().catch(() => undefined);
    // an external database the test never started: it is tried for real (and fails), not opened in memory
    await expect(keeper.connect({ placement: 'external', engine: 'postgres', connection: 'postgres://nobody@127.0.0.1:1/none', schema: 'notes' })).rejects.toThrow();
    expect(opened).toEqual(['local']);
  });
});
