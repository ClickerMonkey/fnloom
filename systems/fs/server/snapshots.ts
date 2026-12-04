/**
 * Undo snapshots: earlier file contents kept by sha-256 as files in the system's data folder (`<data>/snapshots/`), so
 * undoing a write, edit or remove works even when the hub's content store isn't reachable from the system (see the
 * report's contract note: `Files` has no way to fetch a `ContentRef` back yet).
 *
 * Which file each copy was taken of, when, and its size are kept in an index: fs's store (`StoreSnapshotIndex`, the
 * `snapshots` table, wherever the admin put the store), or one in memory for a test (`MemorySnapshotIndex`). The copies
 * themselves stay files.
 *
 * They are pruned as they are saved, by the limits an admin sets in the fs config (`snapshots`, else
 * `SNAPSHOT_DEFAULTS`): the newest `perFile` copies of each file are kept, and the oldest copies go first once all of
 * them use more than `totalMb`. An undo whose copy was pruned answers `gone`.
 *
 * Before the store, the index was a JSON file beside the copies (`index.json`). The first time the store is there, that
 * file is brought into it and renamed `index.json.imported`; with neither, copies already in the folder are counted as
 * taken when they were written.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ContentRef } from '@fnloom/core';
import type { Log } from '@fnloom/sdk';
import { contentHash, migration, storeTables, type Migration, type StoreSource } from '@fnloom/sdk/server';
import { sql } from 'kysely';
import { z } from 'zod';
import { SNAPSHOT_DEFAULTS, type SnapshotLimitsValue } from '../shared/index.ts';
import type { Snapshots } from './index.ts';
import { metricMigrations } from './metrics/rrd.ts';
import { isErrno } from './problem.ts';

/** The index file an older fs kept in the snapshot folder. */
export const LEGACY_INDEX = 'index.json';

/** One kept copy: its hash, the file it was taken of (`''` when not known), its size and when it was taken. */
export const Kept = z.object({ hash: ContentRef.shape.hash, path: z.string(), size: z.number().int().min(0), at: z.number() });
export type Kept = z.infer<typeof Kept>;
const KeptList = z.array(Kept);

/** Bytes in a megabyte, for `totalMb`. */
const MB = 1024 * 1024;

/** The copies left once the limits are applied, oldest first; the newest copy is always kept. */
export function pruned(kept: readonly Kept[], limits: SnapshotLimitsValue): Kept[] {
  const counts = new Map<string, number>();
  const newestFirst = [...kept].reverse().filter((entry) => {
    const seen = counts.get(entry.path) ?? 0;
    counts.set(entry.path, seen + 1);
    return seen < limits.perFile;
  });
  const sizes = new Map<string, number>();
  const out: Kept[] = [];
  let total = 0;
  for (const entry of newestFirst) {
    const extra = sizes.has(entry.hash) ? 0 : entry.size;
    if (out.length > 0 && total + extra > limits.totalMb * MB) { continue; }
    sizes.set(entry.hash, entry.size);
    total += extra;
    out.push(entry);
  }
  return out.reverse();
}

/** Where the kept copies are listed, oldest first. */
export interface SnapshotIndex {
  /** Every kept copy, oldest first. */
  list(): Promise<Kept[]>;
  /** What is kept now, oldest first, after what was kept (`before`): only the difference is written. */
  replace(before: readonly Kept[], after: readonly Kept[]): Promise<void>;
}

/** The index in memory, for tests: gone with the process. */
export class MemorySnapshotIndex implements SnapshotIndex {
  #kept: Kept[] = [];

  list(): Promise<Kept[]> {
    return Promise.resolve([...this.#kept]);
  }

  replace(_before: readonly Kept[], after: readonly Kept[]): Promise<void> {
    this.#kept = [...after];
    return Promise.resolve();
  }
}

/** The index's table in fs's store, as Kysely sees it. */
export interface SnapshotTables {
  snapshots: {
    /** sha-256 of the copy's hash and the file's path: one row per copy of a file. */
    key: string;
    hash: string;
    path: string;
    size: number;
    /** When it was taken (ms). */
    at: number;
    /** Its place in the order kept (oldest first). */
    seq: number;
  };
}

/** fs's store migrations: the snapshot index, then the machine metrics' round robin. Never change one once shipped; add the next. */
export const fsMigrations: readonly Migration[] = [
  migration('001-snapshots', async (db) => {
    await db.schema.createTable('snapshots')
      .addColumn('key', 'varchar(64)', (c) => c.primaryKey())
      .addColumn('hash', 'varchar(64)', (c) => c.notNull())
      .addColumn('path', db.engine === 'sqlserver' ? sql`nvarchar(max)` : sql`text`, (c) => c.notNull())
      .addColumn('size', 'bigint', (c) => c.notNull())
      .addColumn('at', 'bigint', (c) => c.notNull())
      .addColumn('seq', 'bigint', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('snapshots_seq').on('snapshots').column('seq').execute();
  }),
  ...metricMigrations('002-metrics'),
];

/** A row of the table, as engines give it back (Postgres sends `bigint` as text). */
const Row = z.object({ hash: z.string(), path: z.string(), size: z.coerce.number(), at: z.coerce.number(), seq: z.coerce.number() });
const MaxRow = z.object({ seq: z.coerce.number().nullable() });

/** A copy's row key: one per copy of one file. */
function keyOf(entry: Pick<Kept, 'hash' | 'path'>): string {
  return contentHash(new TextEncoder().encode(`${entry.hash}\0${entry.path}`));
}

/** Rows go in this many at a time (SQL Server takes at most 2100 parameters a statement). */
const CHUNK = 200;

/** `items` in runs of `size`. */
function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) { out.push(items.slice(i, i + size)); }
  return out;
}

/** What the store index needs besides its store. */
export interface StoreSnapshotIndexOptions {
  /** The snapshot folder, where an older fs's `index.json` and copies may be. */
  readonly folder: string;
  /** How long a save or undo waits for the store to be handed over (`attach`) before it is refused. */
  readonly wait?: number;
}

/**
 * The index in fs's store. The store is handed over once it is open (`attach`, from the `started` and `configured`
 * lifecycle); a save that comes first waits for it. On the first hand-over an older fs's `index.json` comes in.
 */
export class StoreSnapshotIndex implements SnapshotIndex {
  readonly #folder: string;
  readonly #wait: number;
  #store: StoreSource | undefined;
  #attaching: Promise<void> | undefined;
  readonly #waiters = new Set<(store: StoreSource) => void>();

  constructor(options: StoreSnapshotIndexOptions) {
    this.#folder = options.folder;
    this.#wait = options.wait ?? 120_000;
  }

  /**
   * Use `store` from now on (again for the same one does nothing): an older fs's `index.json` is brought in first (then
   * renamed `index.json.imported`), and with none and an empty table, copies already in the folder are listed as taken
   * when they were written.
   */
  attach(store: StoreSource, log?: Pick<Log, 'info' | 'warn'>): Promise<void> {
    if (this.#store === store) { return Promise.resolve(); }
    const attaching = (this.#attaching ?? Promise.resolve()).then(async () => {
      if (this.#store === store) { return; }
      await this.#bringIn(store, log);
      this.#store = store;
      for (const waiter of [...this.#waiters]) { waiter(store); }
    });
    this.#attaching = attaching.catch(() => undefined);
    return attaching;
  }

  async list(): Promise<Kept[]> {
    const store = await this.#ready();
    const rows = await storeTables<SnapshotTables>(store).selectFrom('snapshots').select(['hash', 'path', 'size', 'at', 'seq']).orderBy('seq').execute();
    return rows.map((row) => Row.parse(row)).map(({ hash, path, size, at }) => Kept.parse({ hash, path, size, at }));
  }

  async replace(before: readonly Kept[], after: readonly Kept[]): Promise<void> {
    await this.#write(await this.#ready(), before, after);
  }

  /** Write the difference between two listings: rows gone are deleted, new or retaken ones go in at the end. */
  async #write(store: StoreSource, before: readonly Kept[], after: readonly Kept[]): Promise<void> {
    const was = new Map(before.map((entry) => [keyOf(entry), entry]));
    const now = new Map(after.map((entry) => [keyOf(entry), entry]));
    const gone = [...was.keys()].filter((key) => !now.has(key));
    const added = after.filter((entry) => was.get(keyOf(entry))?.at !== entry.at);
    if (gone.length === 0 && added.length === 0) { return; }
    await store.transaction().execute(async (tx) => {
      const db = storeTables<SnapshotTables>(tx);
      const max = MaxRow.parse(await db.selectFrom('snapshots').select((eb) => eb.fn.max('seq').as('seq')).executeTakeFirst() ?? { seq: null }).seq ?? 0;
      const changed = [...gone, ...added.map(keyOf)];
      for (const part of chunks(changed, CHUNK)) { await db.deleteFrom('snapshots').where('key', 'in', part).execute(); }
      const rows = added.map((entry, i) => ({ key: keyOf(entry), hash: entry.hash, path: entry.path, size: entry.size, at: Math.round(entry.at), seq: max + i + 1 }));
      for (const part of chunks(rows, CHUNK)) { await db.insertInto('snapshots').values(part).execute(); }
    });
  }

  /** The store, once it is handed over; refused after the wait. */
  #ready(): Promise<StoreSource> {
    if (this.#store !== undefined) { return Promise.resolve(this.#store); }
    return new Promise<StoreSource>((resolve, reject) => {
      const done = (store: StoreSource): void => { clearTimeout(timer); this.#waiters.delete(done); resolve(store); };
      const timer = setTimeout(() => {
        this.#waiters.delete(done);
        reject(new Error('fs\'s undo snapshots are not ready yet: its store has not opened.'));
      }, this.#wait);
      this.#waiters.add(done);
    });
  }

  /** An older fs's index (or, with none and an empty table, the copies in the folder) into the store. */
  async #bringIn(store: StoreSource, log: Pick<Log, 'info' | 'warn'> | undefined): Promise<void> {
    const legacy = join(this.#folder, LEGACY_INDEX);
    const db = storeTables<SnapshotTables>(store);
    const kept = (await db.selectFrom('snapshots').select('key').execute()).map((row) => row.key);
    let entries: Kept[] | undefined;
    if (existsSync(legacy)) {
      try {
        entries = KeptList.parse(JSON.parse(await readFile(legacy, 'utf8')));
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error instanceof z.ZodError)) { throw error; }
        log?.warn('fs.snapshots.index-unreadable', { file: legacy });
      }
    }
    if (entries === undefined && kept.length === 0) { entries = await this.#copiesInFolder(); }
    if (entries !== undefined && entries.length > 0) {
      const have = new Set(kept);
      const fresh = entries.filter((entry) => !have.has(keyOf(entry)));
      // of two entries for one copy of one file, the later (newer) is the one kept
      await this.#write(store, [], [...new Map(fresh.map((entry) => [keyOf(entry), entry])).values()].sort((a, b) => a.at - b.at));
    }
    if (existsSync(legacy)) {
      await rename(legacy, `${legacy}.imported`);
      log?.info('fs.snapshots.imported', { file: legacy, entries: entries?.length ?? 0 });
    }
  }

  /** The copies in the folder, as taken when they were written, oldest first. */
  async #copiesInFolder(): Promise<Kept[]> {
    const names = (await readdir(this.#folder).catch(() => [])).filter((name) => ContentRef.shape.hash.safeParse(name).success);
    const found = await Promise.all(names.map(async (hash) => { const info = await stat(join(this.#folder, hash)); return { hash, path: '', size: info.size, at: Math.round(info.mtimeMs) }; }));
    return found.sort((a, b) => a.at - b.at);
  }
}

/** Snapshots in a folder, one file per hash, listed in an index. Saving the same bytes twice keeps one copy. */
export class DiskSnapshots implements Snapshots {
  private readonly folder: string;
  private readonly limits: () => SnapshotLimitsValue;
  private readonly now: () => number;
  private readonly index: SnapshotIndex;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(folder: string, limits: () => SnapshotLimitsValue = () => SNAPSHOT_DEFAULTS, now: () => number = Date.now, index: SnapshotIndex = new MemorySnapshotIndex()) {
    this.folder = folder;
    this.limits = limits;
    this.now = now;
    this.index = index;
  }

  /** Keep a copy of a file's bytes, then prune; saves run one at a time, as each rewrites the index. */
  save(bytes: Uint8Array, mime: string, path = ''): Promise<ContentRef> {
    const work = this.queue.then(() => this.saveNow(bytes, mime, path));
    this.queue = work.catch(() => undefined);
    return work;
  }

  async load(ref: ContentRef): Promise<Uint8Array | undefined> {
    try {
      // parsed again so a hash can only ever name a file in the snapshot folder
      const bytes = await readFile(join(this.folder, ContentRef.parse(ref).hash));
      return contentHash(bytes) === ref.hash ? bytes : undefined;
    } catch (error) {
      if (isErrno(error, 'ENOENT')) { return undefined; }
      throw error;
    }
  }

  private async saveNow(bytes: Uint8Array, mime: string, path: string): Promise<ContentRef> {
    const ref = ContentRef.parse({ hash: contentHash(bytes), size: bytes.byteLength, mime });
    await mkdir(this.folder, { recursive: true });
    const before = await this.index.list();
    try {
      await writeFile(join(this.folder, ref.hash), bytes, { flag: 'wx' });
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) { throw error; }
    }
    const after = pruned([...before.filter((entry) => !(entry.hash === ref.hash && entry.path === path)), { hash: ref.hash, path, size: ref.size, at: this.now() }], this.limits());
    await this.index.replace(before, after);
    // a copy goes once no kept entry names it (the index first, so a copy is never listed without its file)
    const left = new Set(after.map((entry) => entry.hash));
    for (const hash of new Set(before.map((entry) => entry.hash))) {
      if (!left.has(hash)) { await rm(join(this.folder, hash), { force: true }); }
    }
    return ref;
  }
}
