/**
 * The SQLite pub/sub the hub's ports use: messages reach this process's subscribers at once and, while the database is
 * shared with other hub processes (`shared(true)`: another hub said it runs on the same data), are also written to a
 * table those processes poll every `FNLOOM_PUBSUB_POLL`. While the hub is alone it writes nothing and polls nothing.
 *
 * It replaces `@ayepi/sqlite`'s `sqlitePubSub` for the hub because that one polls from a timer whose read is unguarded
 * (a busy database there would be an uncaught exception) and writes every message once polling is on; the table has the
 * same shape, so either can read the other's rows.
 */
import type BetterSqlite3 from 'better-sqlite3';
import type { Logger } from '@ayepi/log';
import { z } from 'zod';
import type { HubPubSub } from './index.ts';

/** What a channel is made with. */
export interface ChannelOptions {
  /** The messages table. */
  readonly table: string;
  /** How often other processes' messages are read while shared (ms). */
  readonly poll: number;
  /** How long messages are kept for slow readers (ms, default 60 000). */
  readonly retention?: number;
  readonly now?: () => number;
  readonly log?: Pick<Logger, 'warn'>;
}

/** A pub/sub that can be told whether other processes share the database. */
export interface SharedPubSub extends HubPubSub {
  publish(message: string): void;
  /** Start (true) or stop (false) writing messages for other processes and reading theirs. */
  shared(on: boolean): void;
  readonly isShared: boolean;
  close(): void;
}

const Row = z.object({ id: z.number(), origin: z.string(), body: z.string() });
const Max = z.object({ id: z.number().nullable() });
/** How often old messages are pruned at most (ms). */
const PRUNE_EVERY = 5_000;

/** A channel on one table of the database. */
export function sqliteChannel(db: BetterSqlite3.Database, options: ChannelOptions): SharedPubSub {
  const now = options.now ?? Date.now;
  const retention = options.retention ?? 60_000;
  const origin = crypto.randomUUID();
  const t = options.table;
  db.exec(`CREATE TABLE IF NOT EXISTS ${t} (id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ${t}_at ON ${t}(at);`);
  const insert = db.prepare(`INSERT INTO ${t} (origin, body, at) VALUES (?, ?, ?)`);
  const since = db.prepare(`SELECT id, origin, body FROM ${t} WHERE id > ? ORDER BY id`);
  const last = db.prepare(`SELECT max(id) AS id FROM ${t}`);
  const purge = db.prepare(`DELETE FROM ${t} WHERE at < ?`);
  const listeners = new Set<(message: string) => void>();
  let cursor = 0;
  let timer: NodeJS.Timeout | undefined;
  let prunedAt = 0;
  let warned = false;

  const deliver = (message: string): void => { for (const listener of [...listeners]) listener(message); };
  /** Read what other processes wrote; a busy database is tried again on the next poll, never thrown from the timer. */
  const read = (): void => {
    try {
      for (const raw of since.all(cursor)) {
        const row = Row.parse(raw);
        cursor = row.id;
        if (row.origin !== origin) deliver(row.body);
      }
      warned = false;
    } catch (error) {
      if (!warned) options.log?.warn('pubsub.read.failed', { table: t }, error);
      warned = true;
    }
  };
  const stop = (): void => { clearInterval(timer); timer = undefined; };

  return {
    get isShared() { return timer !== undefined; },
    publish(message) {
      if (timer !== undefined) {
        insert.run(origin, message, now());
        if (now() - prunedAt >= PRUNE_EVERY) { prunedAt = now(); purge.run(now() - retention); }
      }
      deliver(message);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    shared(on) {
      if (on && timer === undefined) {
        try { cursor = Max.parse(last.get()).id ?? 0; } catch { cursor = 0; }
        timer = setInterval(read, options.poll);
        timer.unref();
      } else if (!on) {
        stop();
      }
    },
    close() {
      listeners.clear();
      stop();
    },
  };
}
