/**
 * Vector searches off the hub's event loop (SQLite): a thread of its own holding a read-only connection on the hub's
 * database file (sqlite-vec loaded), where `SqliteVectorIndex` runs its KNN queries. WAL lets it read beside the hub's
 * writer, so a search over 100,000 vectors (about 136 ms of work) no longer holds every chat and page meanwhile. It sees
 * what has been committed, so a search inside an open transaction stays on the hub's own connection.
 *
 * A query that runs past `timeout` ends the thread (a new one starts on the next query) and is refused. A thread that
 * can't start (no file, a native module that won't load in a thread) turns itself off, and searches run on the hub's
 * connection as before.
 */
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import type { Logger } from '@ayepi/log';

/** A query, compiled: its SQL and its parameters (`CompiledQuery`). */
export interface CompiledRead {
  readonly sql: string;
  readonly parameters: readonly unknown[];
}

/** The thread's code: plain CommonJS, so it runs the same from source, from the bundle and in tests. */
const THREAD = `
const { parentPort, workerData } = require('node:worker_threads');
const Database = require(workerData.sqlite);
const vec = require(workerData.vec);
const db = new Database(workerData.file, { readonly: true, fileMustExist: true });
vec.load(db);
db.pragma('busy_timeout = ' + workerData.busy);
const statements = new Map();
parentPort.on('message', ({ id, sql, params }) => {
  try {
    let statement = statements.get(sql);
    if (statement === undefined) {
      statement = db.prepare(sql);
      statements.set(sql, statement);
      if (statements.size > 200) statements.delete(statements.keys().next().value);
    }
    parentPort.postMessage({ id, rows: statement.all(...params) });
  } catch (error) {
    parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
parentPort.postMessage({ ready: true });
`;

const resolve = createRequire(import.meta.url).resolve;

/** What the reader needs. */
export interface VectorReaderOptions {
  /** The database file. */
  readonly file: string;
  readonly log: Pick<Logger, 'warn'>;
  /** How long one query may run before the thread is ended. */
  readonly timeout?: number;
  /** How long the thread's connection waits for a lock. */
  readonly busy?: number;
}

/** Runs read queries on a thread of their own. */
export class VectorReader {
  readonly #o: VectorReaderOptions;
  #thread: Worker | undefined;
  #broken = false;
  #next = 0;
  readonly #pending = new Map<number, { readonly resolve: (rows: unknown[]) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }>();

  constructor(options: VectorReaderOptions) {
    this.#o = options;
  }

  /** Whether reads go to the thread (false once it couldn't start). */
  working(): boolean {
    return !this.#broken;
  }

  /** Run a read on the thread; its rows. */
  all(query: CompiledRead): Promise<unknown[]> {
    const thread = this.#started();
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        this.#o.log.warn('store.vectors.thread.timeout', { ms: this.#o.timeout ?? 10_000 });
        // the thread is stuck in the query: end it; the next search starts another
        void this.#end(new Error('the vector search ran too long'));
        reject(new Error('the vector search ran too long'));
      }, this.#o.timeout ?? 10_000);
      this.#pending.set(id, { resolve, reject, timer });
      thread.postMessage({ id, sql: query.sql, params: query.parameters });
    });
  }

  async close(): Promise<void> {
    await this.#end(new Error('the store closed'));
  }

  #started(): Worker {
    if (this.#thread !== undefined) return this.#thread;
    const thread = new Worker(THREAD, {
      eval: true,
      workerData: { file: this.#o.file, sqlite: resolve('better-sqlite3'), vec: resolve('sqlite-vec'), busy: this.#o.busy ?? 5_000 },
    });
    thread.unref();
    thread.on('message', (message: { id?: number; rows?: unknown[]; error?: string; ready?: boolean }) => {
      if (message.id === undefined) return;
      const pending = this.#pending.get(message.id);
      if (pending === undefined) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error !== undefined) pending.reject(new Error(message.error));
      else pending.resolve(message.rows ?? []);
    });
    thread.on('error', (error) => {
      this.#o.log.warn('store.vectors.thread.failed', { error: error.message });
      this.#broken = true;
      void this.#end(error);
    });
    this.#thread = thread;
    return thread;
  }

  async #end(error: Error): Promise<void> {
    const thread = this.#thread;
    this.#thread = undefined;
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.#pending.delete(id);
    }
    await thread?.terminate();
  }
}
