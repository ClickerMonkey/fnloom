/**
 * Bringing an older version's timer file into the store. Before the store, the timer kept its own SQLite file in the
 * instance's data folder (`<data>/schedule.db`, or `SCHEDULE_DB`): the `schedules` and `firings` tables and the
 * `@ayepi/work` queue's `work_*` tables. On the first start with the store, when that file is there, its rows are
 * copied into the store in one transaction, and the file is renamed `schedule.db.imported` (kept, not deleted):
 *
 * - **schedules:** every row, with its queued instant (`plannedAt`) forgotten, so the timer queues each schedule's next
 *   firing again as it reconciles. A firing queued twice this way is harmless: the second finds its instant handled.
 * - **firings:** every row the timer still knew (running, waiting, recently settled), so settles and notices find them.
 * - **the queue:** every item still pending (due firings, waits for approval), each at its own time; one a worker held
 *   when the old version stopped comes back as its next attempt. Dead letters stay behind.
 * - **the work store:** its keys that have not expired (the engine's results and counters for the items above).
 *
 * The copy is recorded in the store (`schedule_imports`), so a start that stopped between the copy and the rename only
 * renames. A row that doesn't read as the timer's is skipped and logged; a copy that fails rolls back, leaves the file
 * where it is, and is tried again on the next start.
 */
import { existsSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { basename } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { z } from 'zod';
import type { Log } from '@fnloom/sdk';
import { workTables } from '@fnloom/sdk/server';
import { FiringRow, ScheduleRow, type ScheduleStore } from './store.ts';

/** What `importScheduleDb` did. */
export type ImportOutcome =
  | { readonly imported: false; readonly reason: 'none' | 'already' | 'failed' }
  | { readonly imported: true; readonly schedules: number; readonly firings: number; readonly queued: number; readonly keys: number; readonly skipped: number };

/** What the import needs besides the store and the file. */
export interface ImportOptions {
  /** Now, for which work keys have expired. */
  readonly now: number;
  readonly log: Pick<Log, 'info' | 'warn' | 'error'>;
}

const NameRow = z.object({ name: z.string() });
const ValueText = z.object({ value: z.string() });
const QueueRow = z.object({
  name: z.string(), body: z.string(), visible_at: z.number(), lease_token: z.string().nullable(), attempt: z.number(), dedupe_key: z.string().nullable(),
});
const KvRow = z.object({ key: z.string(), value: z.string(), expires_at: z.number().nullable() });

/** Rows go into the store this many at a time (SQL Server takes at most 2100 parameters a statement). */
const CHUNK = 100;

/** `items` in runs of `size`. */
function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) { out.push(items.slice(i, i + size)); }
  return out;
}

/** A pending queue item as it goes into the store: free to be leased, at its own time. */
interface QueuedRow {
  readonly name: string;
  readonly body: string;
  readonly visible_at: number;
  readonly lease_token: null;
  readonly lease_until: null;
  readonly attempt: number;
  readonly dedupe_key: string | null;
}

/** What the old file holds, read and checked. */
interface OldRows {
  readonly schedules: ScheduleRow[];
  readonly firings: FiringRow[];
  readonly queued: QueuedRow[];
  readonly keys: Array<z.infer<typeof KvRow>>;
  readonly skipped: number;
}

/** A JSON cell parsed by a zod shape, or `undefined` (counted as skipped) when it isn't one. */
function parsedCell<S extends z.ZodType>(shape: S, text: string): z.infer<S> | undefined {
  try {
    const parsed = shape.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Read the old file's rows (it is opened, checkpointed and closed again here). */
function readOld(file: string, now: number): OldRows {
  const db = new BetterSqlite3(file);
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => NameRow.parse(row).name));
    let skipped = 0;
    const schedules: ScheduleRow[] = [];
    if (tables.has('schedules')) {
      for (const row of db.prepare('SELECT value FROM schedules ORDER BY fn').all()) {
        const value = parsedCell(ScheduleRow, ValueText.parse(row).value);
        if (value === undefined) { skipped += 1; continue; }
        // queued again by the timer as it reconciles
        const { plannedAt: _queued, ...rest } = value;
        schedules.push(rest);
      }
    }
    const firings: FiringRow[] = [];
    if (tables.has('firings')) {
      for (const row of db.prepare('SELECT value FROM firings ORDER BY created').all()) {
        const value = parsedCell(FiringRow, ValueText.parse(row).value);
        if (value === undefined) { skipped += 1; continue; }
        firings.push(value);
      }
    }
    const queued: QueuedRow[] = [];
    if (tables.has('work_queue')) {
      for (const row of db.prepare('SELECT name, body, visible_at, lease_token, attempt, dedupe_key FROM work_queue ORDER BY id').all()) {
        const item = QueueRow.safeParse(row);
        if (!item.success) { skipped += 1; continue; }
        const { lease_token: leased, ...rest } = item.data;
        // a worker held it when the old version stopped: that delivery is spent, as a lapsed lease's is
        queued.push({ ...rest, attempt: rest.attempt + (leased === null ? 0 : 1), lease_token: null, lease_until: null });
      }
    }
    const keys: Array<z.infer<typeof KvRow>> = [];
    if (tables.has('work_kv')) {
      for (const row of db.prepare('SELECT key, value, expires_at FROM work_kv WHERE expires_at IS NULL OR expires_at > ?').all(now)) {
        const key = KvRow.safeParse(row);
        if (!key.success) { skipped += 1; continue; }
        keys.push(key.data);
      }
    }
    db.pragma('wal_checkpoint(TRUNCATE)');
    return { schedules, firings, queued, keys, skipped };
  } finally {
    db.close();
  }
}

/** Rename the old file (and any write-ahead files left beside it) to `<name>.imported`. */
async function setAside(file: string): Promise<void> {
  await rename(file, `${file}.imported`);
  for (const extra of ['-wal', '-shm']) {
    if (existsSync(`${file}${extra}`)) { await rename(`${file}${extra}`, `${file}.imported${extra}`); }
  }
}

/**
 * Bring `file` (an older version's `schedule.db`) into the store once, then rename it `schedule.db.imported`. Nothing
 * when there is no such file. A failure is logged and leaves the file for the next start; the timer runs either way.
 */
export async function importScheduleDb(store: ScheduleStore, file: string, options: ImportOptions): Promise<ImportOutcome> {
  if (!existsSync(file)) { return { imported: false, reason: 'none' }; }
  const source = basename(file);
  const { log } = options;
  try {
    const done = await store.selectFrom('schedule_imports').select('source').where('source', '=', source).executeTakeFirst();
    if (done !== undefined) {
      // copied by a start that stopped before the rename
      await setAside(file);
      return { imported: false, reason: 'already' };
    }
    const old = readOld(file, options.now);
    await store.transaction().execute(async (tx) => {
      const wtx = workTables(tx);
      for (const part of chunks(old.schedules, CHUNK)) {
        await tx.deleteFrom('schedules').where('fn', 'in', part.map((row) => row.fn)).execute();
        await tx.insertInto('schedules').values(part.map((value) => ({ fn: value.fn, value }))).execute();
      }
      for (const part of chunks(old.firings, CHUNK)) {
        await tx.deleteFrom('firings').where('id', 'in', part.map((row) => row.id)).execute();
        await tx.insertInto('firings').values(part.map((value) => ({
          id: value.id, fn: value.fn, owner: value.owner, at: value.at, status: value.status, run: value.run ?? null, created: value.created, value,
        }))).execute();
      }
      for (const part of chunks(old.queued, CHUNK)) {
        await wtx.insertInto('work_queue').values(part).execute();
      }
      for (const part of chunks(old.keys, CHUNK)) {
        await wtx.deleteFrom('work_kv').where('key', 'in', part.map((row) => row.key)).execute();
        await wtx.insertInto('work_kv').values(part).execute();
      }
      await tx.insertInto('schedule_imports').values({ source, at: options.now }).execute();
    });
    await setAside(file);
    const outcome: ImportOutcome = { imported: true, schedules: old.schedules.length, firings: old.firings.length, queued: old.queued.length, keys: old.keys.length, skipped: old.skipped };
    log.info('schedule.imported', { file, ...outcome });
    if (old.skipped > 0) { log.warn('schedule.import.skipped', { file, skipped: old.skipped }); }
    return outcome;
  } catch (error) {
    log.error('schedule.import.failed', { file, error: error instanceof Error ? error.message : String(error) });
    return { imported: false, reason: 'failed' };
  }
}
