/**
 * Moving a store, end to end: a system served over the real link (the SDK's in-memory hub, whose store endpoints are
 * answered by the hub's own store host and moves service) has its store moved with the system → on the hub → with
 * the system, its rows and vectors intact. Then: calls held during a move, the runs prompt (both answers), a copy
 * that fails part-way, the refusals made up front, backups, and what removal does with a store.
 */
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  InstanceName, RunId, SystemName, mintId,
  type InstanceRecord, type InstanceRef, type StoreMove, type StoreStatusReport,
} from '@fnloom/core';
import { fn, g, store, system, type StoreDb } from '@fnloom/sdk';
import { localStorePaths, migration, serve, t, type RunningSystem } from '@fnloom/sdk/server';
import { FakeHub } from '@fnloom/sdk/server/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '../testing.ts';
import { StoreBackups } from './backups.ts';
import { SystemStoreHost } from './host.ts';
import { StoreMoves, type MoveRuns } from './moves.ts';
import { SystemStores } from './service.ts';

interface NotesDb extends StoreDb {
  notes: { id: string; title: string; at: Date; tags: string[] | null };
}

const notes = system('notes', { description: 'Notes kept in a store.' }).with({
  store: store({ description: 'Notes and their vectors.', vectors: true }),
  fns: {
    add: fn({ description: 'Add a note.', args: g.obj({ id: g.text(), title: g.text(), vector: g.list(g.num()) }), returns: g.obj({ id: g.text() }) }),
    near: fn({ description: 'The nearest notes.', args: g.obj({ vector: g.list(g.num()) }), returns: g.list(g.obj({ id: g.text(), title: g.text() })) }),
    count: fn({ description: 'How many notes there are.', args: g.obj({}), returns: g.num() }),
  },
});

const migrations = [
  migration('001-notes', async (db) => {
    await db.schema.createTable('notes')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('title', 'text', (c) => c.notNull())
      .addColumn('at', t.timestamp(), (c) => c.notNull())
      .addColumn('tags', t.json())
      .execute();
    await db.vectors.create('note_text', { dimensions: 3 });
  }),
];

const impl = notes.implement<NotesDb>({
  fns: {
    add: {
      async run({ id, title, vector }, ctx) {
        await ctx.store.insertInto('notes').values({ id, title, at: new Date(Date.UTC(2026, 10, 28)), tags: ['a', id] }).execute();
        await ctx.store.vectors('note_text').upsert(id, vector);
        return ctx.done({ id });
      },
    },
    near: {
      async run({ vector }, ctx) {
        const near = await ctx.store.vectors('note_text').nearest(vector, { k: 2 });
        if (near.length === 0) { return ctx.done([]); }
        const rows = await ctx.store.selectFrom('notes').selectAll().where('id', 'in', near.map((hit) => hit.key)).execute();
        // the portable columns come back as written, whichever placement the store is on
        expect(rows.every((row) => row.at instanceof Date && Array.isArray(row.tags))).toBe(true);
        return ctx.done(near.map((hit) => rows.find((row) => row.id === hit.key)).filter((row) => row !== undefined).map(({ id, title }) => ({ id, title })));
      },
    },
    count: {
      async run(_args, ctx) {
        const row = await ctx.store.selectFrom('notes').select((e) => e.fn.countAll().as('n')).executeTakeFirst();
        return ctx.done(Number(row?.n ?? 0));
      },
    },
  },
});

/** A store whose vector set is wider than SQL Server 2025's VECTOR takes (1998 numbers). */
const wideNotes = system('notes', { description: 'Wide vectors.' }).with({ store: store({ description: 'Wide vectors.', vectors: true }) });
const wideMigrations = [migration('001-wide', async (db) => { await db.vectors.create('wide', { dimensions: 2_000 }); })];

const ADMIN = mintId('actor');
const REF: InstanceRef = { system: SystemName.parse('notes'), instance: InstanceName.parse('main') };
const LINK = { ...REF, boot: 'b1' };

let dir: string;
let running: RunningSystem<'notes'> | undefined;
let host: SystemStoreHost;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'harness-store-move-'));
  host = new SystemStoreHost({ dir: join(dir, 'hub-stores'), log: memoryLog().log, clock: Date.now, lease: 5_000 });
});
afterEach(async () => {
  await running?.stop();
  running = undefined;
  await host.closeAll();
  await rm(dir, { recursive: true, force: true });
});

/** Runs the move waits for: `going` until a test lets them end or the move cancels them. */
function fakeRuns() {
  const going = new Set<RunId>();
  const cancelled: RunId[] = [];
  const runs: MoveRuns = {
    running: () => Promise.resolve([...going]),
    cancel: (run) => { cancelled.push(run); going.delete(run); return Promise.resolve(); },
  };
  return { going, cancelled, runs };
}

/** The hub's stores, moves and backups over a fake hub serving the notes system, its instances in memory. */
async function rig(options: { drain?: number; wide?: boolean } = {}) {
  const hub = new FakeHub({ config: {} });
  const records = new Map<string, InstanceRecord>();
  const label = (ref: InstanceRef): string => `${ref.system}@${ref.instance}`;
  records.set(label(REF), {
    system: REF.system, instance: REF.instance, description: '', status: 'connected', keyFingerprint: 'k', publicKey: 'p', version: '0.1.0', manifestHash: 'h',
    dirs: { state: join(dir, 'state'), data: join(dir, 'state', 'data'), cache: join(dir, 'cache') },
  });
  const instances = {
    get: (ref: InstanceRef) => Promise.resolve(records.get(label(ref))),
    of: () => Promise.resolve([...records.values()]),
    sync: (ref: InstanceRef, change: Partial<InstanceRecord> | ((record: InstanceRecord) => InstanceRecord)) => {
      const current = records.get(label(ref));
      if (current === undefined) { throw new Error('no such instance'); }
      const next = typeof change === 'function' ? change(current) : { ...current, ...change };
      records.set(label(ref), next);
      return Promise.resolve(next);
    },
  };
  const links = {
    onChange: () => () => undefined,
    connection: () => (hub.connected ? { peer: hub.peer() } : undefined),
  };
  const secrets = new Map<string, string>();
  const vault = () => ({
    store: ({ value }: { value: string }) => { const id = mintId('secret'); secrets.set(id, value); return Promise.resolve(id); },
    reveal: (id: string) => Promise.resolve(secrets.get(id)),
    remove: (id: string) => Promise.resolve(secrets.delete(id)),
  });
  const catalog = { manifest: () => Promise.resolve({ store: notes.defs.store }) };
  const log = memoryLog().log;
  const stores = new SystemStores({ host, catalog, instances, links, vault, log, clock: Date.now, hold: 5_000 });
  const fake = fakeRuns();
  const moves = new StoreMoves({ stores, host, catalog, instances, links, vault, log, clock: Date.now, runs: () => fake.runs, drain: options.drain ?? 0, poll: 5 });
  const backups = new StoreBackups({ host, catalog, instances, links, vault, log, clock: Date.now });
  hub.stores = {
    open: () => host.open(REF),
    run: (statement) => host.run(REF, statement),
    begin: () => host.begin(REF),
    commit: (lease) => host.commit(REF, lease),
    rollback: (lease) => host.rollback(REF, lease),
    snapshot: () => host.snapshot(REF),
    restore: (snapshot) => host.restore(REF, snapshot),
    export: (move) => moves.exportCopy(LINK, move),
    download: (move, offset, length) => moves.download(LINK, move, offset, length),
    upload: (move, offset, chunk) => moves.upload(LINK, move, offset, chunk),
    uploadDone: (move, bytes, hash) => moves.uploadDone(LINK, move, bytes, hash),
  };
  hub.onStoreStatus = (report: StoreStatusReport) => stores.report(LINK, report);
  hub.onStoreMoveProgress = (report) => { moves.progress(LINK, report.move, report.progress); };
  running = options.wide === true
    ? await serve(wideNotes, {}, { hub: 'ws://hub/link', state: join(dir, 'state'), store: { migrations: wideMigrations } }, hub.host())
    : await serve(notes, impl, { hub: 'ws://hub/link', state: join(dir, 'state'), store: { migrations } }, hub.host());
  await running.ready();
  return { hub, records, stores, moves, backups, fake, secrets };
}

/** Wait until the move has ended (done or failed). */
async function ended(moves: StoreMoves): Promise<StoreMove> {
  await expect.poll(() => moves.state(REF)?.phase, { timeout: 10_000 }).toMatch(/^(done|failed)$/);
  const move = moves.state(REF);
  if (move === undefined) { throw new Error('no move'); }
  return move;
}

/** Wait until the store is ready again on its (new or old) side. */
async function readyAgain(stores: SystemStores): Promise<void> {
  await expect.poll(() => stores.liveState(REF), { timeout: 10_000 }).toBe('ready');
}

/** The notes the system finds near east, and how many there are, through the system's own store. */
async function contents(hub: FakeHub): Promise<{ near: unknown; count: unknown }> {
  const near = await hub.run('notes/near', { vector: [0.9, 0.2, 0] });
  const count = await hub.run('notes/count', {});
  return { near, count };
}

const NEAR = { status: 'done', result: [{ id: 'east', title: 'East' }, { id: 'north', title: 'North' }] };

describe('moving a store', () => {
  it('moves with the system → on the hub → with the system, rows and vectors intact, keeping each old copy', async () => {
    const { hub, records, stores, moves } = await rig();
    await readyAgain(stores);
    await hub.run('notes/add', { id: 'east', title: 'East', vector: [1, 0, 0] });
    await hub.run('notes/add', { id: 'north', title: 'North', vector: [0, 1, 0] });
    const paths = localStorePaths(join(dir, 'state', 'data'));
    expect((await stat(paths.file)).size).toBeGreaterThan(0);

    const started = await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    expect(started).toMatchObject({ from: { placement: 'system' }, to: { placement: 'hub' }, runs: 'ask' });
    const toHub = await ended(moves);
    expect(toHub.phase, toHub.error).toBe('done');
    await readyAgain(stores);
    expect(records.get('notes@main')?.store?.placement).toEqual({ placement: 'hub' });
    // the rows are in the hub's file now, and the system's file is its backup
    expect((await host.run(REF, { sql: 'select id from notes order by id', params: [] })).rows).toEqual([{ id: 'east' }, { id: 'north' }]);
    await expect(stat(paths.file)).rejects.toThrow();
    expect(toHub.backups).toEqual([expect.objectContaining({ where: { placement: 'system' }, reason: 'move', orphaned: false })]);
    expect(await readdir(paths.backups)).toEqual([toHub.backups[0]?.id]);
    expect(await contents(hub)).toEqual({ near: NEAR, count: { status: 'done', result: 2 } });
    // the migration record went with the data: nothing ran again
    expect(hub.storeStatuses.at(-1)?.migrations.applied.map((m) => m.id)).toEqual(['001-notes']);
    expect(hub.storeMoves.length).toBeGreaterThan(0);
    // the copy that crossed the link is gone, and its folder with it (run 4 found it left empty after each move)
    await expect(stat(dirname(host.movingOf(REF, 'upload')))).rejects.toThrow();

    await hub.run('notes/add', { id: 'south', title: 'South', vector: [0, -1, 0] });
    await moves.start(REF, { placement: 'system' }, 'ask', ADMIN);
    const back = await ended(moves);
    expect(back.phase, back.error).toBe('done');
    await readyAgain(stores);
    expect(records.get('notes@main')?.store?.placement).toEqual({ placement: 'system' });
    expect(await contents(hub)).toEqual({ near: NEAR, count: { status: 'done', result: 3 } });
    // the hub's file is kept as a backup in its backups folder; both backups are on the row
    expect(back.backups).toEqual([expect.objectContaining({ where: { placement: 'hub' } })]);
    expect(await readdir(host.backupsOf(REF))).toContain(back.backups[0]?.id);
    await expect(stat(host.fileOf(REF))).rejects.toThrow();
    expect((await stores.view(REF)).backups.map((b) => b.where.placement)).toEqual(['hub', 'system']);
    await expect(stat(dirname(host.movingOf(REF, 'export')))).rejects.toThrow();
  });

  it('holds calls while it moves, and lets them through once the store is ready on its new side', async () => {
    const { stores, moves, fake } = await rig({ drain: 60_000 });
    await readyAgain(stores);
    fake.going.add(RunId.parse('run_still1'));
    await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    expect(await stores.holding(REF)).toBe(true);
    let through = false;
    const held = stores.hold(REF, 'run').then(() => { through = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(through).toBe(false);
    expect(moves.state(REF)).toMatchObject({ phase: 'draining', running: ['run_still1'] });
    // the run finishes by itself: the move goes on, and the held call goes once the store is ready on the hub
    fake.going.clear();
    expect((await ended(moves)).phase).toBe('done');
    await held;
    expect(through).toBe(true);
    expect((await stores.view(REF)).holding).toBe(false);
  });

  it('asks about runs still going after the wait: "cancel them" cancels them', async () => {
    const { stores, moves, fake } = await rig({ drain: 20 });
    await readyAgain(stores);
    fake.going.add(RunId.parse('run_slow1'));
    await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    await expect.poll(() => moves.state(REF)?.phase).toBe('waiting');
    expect(moves.state(REF)?.asking).toBeTypeOf('number');
    moves.answer(REF, 'cancel');
    expect((await ended(moves)).phase).toBe('done');
    expect(fake.cancelled).toEqual(['run_slow1']);
  });

  it('asks about runs still going after the wait: "keep waiting" waits for them without asking again', async () => {
    const { stores, moves, fake } = await rig({ drain: 20 });
    await readyAgain(stores);
    fake.going.add(RunId.parse('run_slow2'));
    await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    await expect.poll(() => moves.state(REF)?.phase).toBe('waiting');
    moves.answer(REF, 'wait');
    await expect.poll(() => moves.state(REF)?.phase).toBe('draining');
    expect(moves.state(REF)).toMatchObject({ runs: 'wait', running: ['run_slow2'] });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(moves.state(REF)?.phase).toBe('draining');
    fake.going.clear();
    expect((await ended(moves)).phase).toBe('done');
    expect(fake.cancelled).toEqual([]);
  });

  it('cancels runs still going without asking when started with runs: cancel', async () => {
    const { stores, moves, fake } = await rig({ drain: 20 });
    await readyAgain(stores);
    fake.going.add(RunId.parse('run_slow3'));
    await moves.start(REF, { placement: 'hub' }, 'cancel', ADMIN);
    expect((await ended(moves)).phase).toBe('done');
    expect(fake.cancelled).toEqual(['run_slow3']);
  });

  it('leaves the old placement live when the copy fails part-way', async () => {
    const { hub, records, stores, moves } = await rig();
    await readyAgain(stores);
    await hub.run('notes/add', { id: 'east', title: 'East', vector: [1, 0, 0] });
    await hub.run('notes/add', { id: 'north', title: 'North', vector: [0, 1, 0] });
    // the copy is damaged on its way to the hub: its hash no longer matches
    hub.stores = { ...hub.stores, upload: (move, offset) => moves.upload(LINK, move, offset, Buffer.from('damaged').toString('base64')) };
    await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    const failed = await ended(moves);
    expect(failed.phase).toBe('failed');
    expect(failed.error).toMatch(/didn't arrive whole/);
    await readyAgain(stores);
    expect(records.get('notes@main')?.store?.placement ?? { placement: 'system' }).toEqual({ placement: 'system' });
    expect(await contents(hub)).toEqual({ near: NEAR, count: { status: 'done', result: 2 } });
    // nothing was left behind: no backup, no half copy on the hub
    expect(records.get('notes@main')?.store?.backups ?? []).toEqual([]);
    await expect(stat(host.fileOf(REF))).rejects.toThrow();
    await expect(readdir(localStorePaths(join(dir, 'state', 'data')).moving)).rejects.toThrow();
  });

  it('refuses up front a move to where the store is already, and one while another goes on', async () => {
    const { stores, moves, fake } = await rig({ drain: 60_000 });
    await readyAgain(stores);
    await expect(moves.start(REF, { placement: 'system' }, 'ask', ADMIN)).rejects.toThrow(/there already/);
    fake.going.add(RunId.parse('run_hold1'));
    await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    await expect(moves.start(REF, { placement: 'hub' }, 'ask', ADMIN)).rejects.toThrow(/already moving/);
    fake.going.clear();
    await ended(moves);
  });

  it('refuses up front a move to an engine that can\'t hold the store\'s vectors', async () => {
    const { stores, moves, secrets } = await rig({ wide: true });
    await readyAgain(stores);
    // SQL Server 2025's VECTOR holds 1998 numbers: a bigger vector set refuses the move before anything changes
    await expect(moves.start(REF, { placement: 'external', engine: 'sqlserver', connection: 'sqlserver://u:p@db/x', schema: 'notes' }, 'ask', ADMIN))
      .rejects.toThrow(/wide holds vectors of 2000 numbers, and sqlserver takes 1998 at most/);
    expect(moves.state(REF)).toBeUndefined();
    expect(secrets.size).toBe(0);
    expect(stores.liveState(REF)).toBe('ready');
  });
});

describe('a store\'s backups and removal', () => {
  it('lists backups and deletes them where they are', async () => {
    const { stores, moves, backups } = await rig();
    await readyAgain(stores);
    await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    await ended(moves);
    await readyAgain(stores);
    await moves.start(REF, { placement: 'system' }, 'ask', ADMIN);
    await ended(moves);
    await readyAgain(stores);
    const listed = await backups.list(REF.system);
    expect(listed.map((b) => b.where.placement)).toEqual(['hub', 'system']);
    expect(await backups.list(REF.system, REF.instance)).toEqual(listed);
    const [onHub, withSystem] = listed;
    if (onHub === undefined || withSystem === undefined) { throw new Error('two backups'); }
    await expect(backups.remove(REF, onHub.id, ADMIN)).resolves.toEqual({ deleted: true });
    expect(await readdir(host.backupsOf(REF))).toEqual([]);
    // the system's backup is deleted by the system, on its own machine
    await backups.remove(REF, withSystem.id, ADMIN);
    expect(await readdir(localStorePaths(join(dir, 'state', 'data')).backups)).toEqual([]);
    expect(await backups.list(REF.system)).toEqual([]);
    await expect(backups.remove(REF, withSystem.id, ADMIN)).rejects.toThrow(/no backup/);
  });

  it('keeps the store on removal by default, listed as orphaned, and picks it up again when the instance is back', async () => {
    const { hub, records, stores, moves, backups } = await rig();
    await readyAgain(stores);
    await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    await ended(moves);
    await readyAgain(stores);
    await hub.run('notes/add', { id: 'east', title: 'East', vector: [1, 0, 0] });
    await backups.release(REF, true, ADMIN);
    const kept = (await backups.list(REF.system)).filter((b) => b.orphaned);
    expect(kept).toEqual([expect.objectContaining({ where: { placement: 'hub' }, reason: 'removed', orphaned: true })]);
    expect((await stat(host.fileOf(REF))).size).toBeGreaterThan(0);
    // installed again with the same placement: the store opens on its kept file, and leaves the backups
    await stores.report(LINK, { state: 'ready', engine: 'sqlite', migrations: { applied: [], pending: [] } });
    expect((records.get('notes@main')?.store?.backups ?? []).filter((b) => b.orphaned)).toEqual([]);
    expect(await hub.run('notes/count', {})).toEqual({ status: 'done', result: 1 });
  });

  it('deletes the store on removal when asked: the hub\'s file, or the system\'s store folder', async () => {
    const { records, stores, moves, backups } = await rig();
    await readyAgain(stores);
    const paths = localStorePaths(join(dir, 'state', 'data'));
    await moves.start(REF, { placement: 'hub' }, 'ask', ADMIN);
    await ended(moves);
    await readyAgain(stores);
    await backups.release(REF, false, ADMIN);
    // the hub's file and its copies are gone, and so is the system's whole store folder (with its backup)
    await expect(stat(host.fileOf(REF))).rejects.toThrow();
    await expect(stat(paths.dir)).rejects.toThrow();
    expect(records.get('notes@main')?.store?.backups).toBeUndefined();
  });

  it('only forgets an external backup: the hub never drops an external database', async () => {
    const { records, backups } = await rig();
    const record = records.get('notes@main');
    if (record === undefined) { throw new Error('the instance'); }
    records.set('notes@main', {
      ...record,
      store: { placement: { placement: 'system' }, backups: [{ id: 'postgres-notes-1', system: 'notes', instance: 'main', where: { placement: 'external', engine: 'postgres', schema: 'notes' }, at: 1, reason: 'move', orphaned: false }] },
    });
    const deleted = await backups.remove(REF, 'postgres-notes-1', ADMIN);
    expect(deleted.note).toMatch(/never drops an external database: the tables are still in schema notes/);
    expect(await backups.list(REF.system)).toEqual([]);
  });
});
