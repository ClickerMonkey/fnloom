/**
 * `ctx.store` as one object for the system's whole life, whatever connection is under it. A move (or a welcome that
 * places the store elsewhere) closes the store's connection and opens another, maybe on another engine; code that kept
 * `ctx.store` from `started` (a timer, a queue's backend) would otherwise go on using a closed connection.
 *
 * So `ctx.store` is Kysely over a forwarding driver. Each statement waits for the store to be ready (as a held call
 * does: through `preparing`, `migrating` and `moving`, refused with "getting its storage ready" when the hold runs
 * out), then runs on the connection open now: its query is compiled again by that connection's Kysely, with its
 * plugins (portable types, an external store's schema) and for its engine, so a statement built before a move to
 * Postgres runs as Postgres SQL after it. `vectors(name)` and `transaction()` wait the same way and then use the open
 * connection's own; a transaction's `tx` is that connection's, valid while the transaction runs.
 */
import {
  Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler,
  type CompiledQuery, type DatabaseConnection, type Driver, type QueryExecutor, type QueryResult, type UnknownRow,
} from 'kysely';
import type { StoreEngine } from '@fnloom/core';
import type { StoreDb, StoreTransaction, StoreVectors, SystemStore } from '../../store.ts';
import { extended } from './extend.ts';
import type { AnyKysely } from './vectors.ts';

/** What the stable store forwards to: the store open now, once it is ready. */
export interface StoreCurrent {
  /** Wait until the store is ready (refused when it failed or the hold runs out). */
  whenReady(): Promise<void>;
  /** The open store's Kysely and `ctx.store`, while it is ready; `undefined` while it is being swapped. */
  current(): { readonly db: AnyKysely; readonly store: SystemStore<StoreDb> } | undefined;
  /** The engine the store is on (or is opening on). */
  engine(): StoreEngine;
}

/** The open store, once it is ready: waits again when it was swapped between being ready and being read. */
async function ready(source: StoreCurrent): Promise<{ readonly db: AnyKysely; readonly store: SystemStore<StoreDb> }> {
  for (;;) {
    await source.whenReady();
    const current = source.current();
    if (current !== undefined) { return current; }
  }
}

/** A connection of the open store, held for one statement (or a `connection()` block) of the stable store. */
class ForwardedConnection implements DatabaseConnection {
  readonly #real: DatabaseConnection;
  readonly #executor: QueryExecutor;
  readonly release: () => void;

  constructor(real: DatabaseConnection, executor: QueryExecutor, release: () => void) {
    this.#real = real;
    this.#executor = executor;
    this.release = release;
  }

  /** The statement as the open store's Kysely compiles it: its plugins on the query as written, for its engine. */
  #compiled(compiled: CompiledQuery): CompiledQuery {
    return this.#executor.compileQuery(this.#executor.transformQuery(compiled.query, compiled.queryId), compiled.queryId);
  }

  /** The result as the open store's plugins give it back (portable columns read back as written). */
  async #result<R>(result: QueryResult<UnknownRow>, compiled: CompiledQuery): Promise<QueryResult<R>> {
    let out = result;
    for (const plugin of this.#executor.plugins) { out = await plugin.transformResult({ result: out, queryId: compiled.queryId }); }
    return {
      ...out,
      rows: out.rows.map((row): R => {
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the rows Kysely asked for, as the plugins left them (they only change column values)
        return row as R;
      }),
    };
  }

  async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    const query = this.#compiled(compiled);
    return this.#result<R>(await this.#real.executeQuery<UnknownRow>(query), query);
  }

  async *streamQuery<R>(compiled: CompiledQuery, chunkSize?: number): AsyncIterableIterator<QueryResult<R>> {
    const query = this.#compiled(compiled);
    for await (const chunk of this.#real.streamQuery<UnknownRow>(query, chunkSize)) { yield await this.#result<R>(chunk, query); }
  }
}

/** The driver under the stable store: each connection it gives is one of the store open now, once it is ready. */
class ForwardingDriver implements Driver {
  readonly #source: StoreCurrent;

  constructor(source: StoreCurrent) {
    this.#source = source;
  }

  init(): Promise<void> { return Promise.resolve(); }

  async acquireConnection(): Promise<DatabaseConnection> {
    const { db } = await ready(this.#source);
    const executor = db.getExecutor();
    return new Promise<DatabaseConnection>((resolve, reject) => {
      let given = false;
      // the open store's connection is held until this one is released, as its own driver would hold it
      executor.provideConnection((real) => new Promise<void>((release) => {
        given = true;
        resolve(new ForwardedConnection(real, executor, release));
      })).catch((error: unknown) => { if (!given) { reject(error instanceof Error ? error : new Error(String(error))); } });
    });
  }

  beginTransaction(): Promise<void> { return Promise.reject(new Error('Begin a transaction with ctx.store.transaction().execute(...).')); }
  commitTransaction(): Promise<void> { return Promise.reject(new Error('Begin a transaction with ctx.store.transaction().execute(...).')); }
  rollbackTransaction(): Promise<void> { return Promise.reject(new Error('Begin a transaction with ctx.store.transaction().execute(...).')); }

  releaseConnection(connection: DatabaseConnection): Promise<void> {
    if (connection instanceof ForwardedConnection) { connection.release(); }
    return Promise.resolve();
  }

  /** The open store is the keeper's to close; the stable store holds nothing of its own. */
  destroy(): Promise<void> { return Promise.resolve(); }
}

/**
 * `ctx.store` that stays valid across moves: Kysely whose every statement waits for the store to be ready and runs on
 * the connection open then, with `engine`, `vectors` and `transaction` forwarded the same way.
 */
export function stableStore(source: StoreCurrent): SystemStore<StoreDb> {
  // its own compiler only builds what the forwarding driver is handed; the open store's compiler makes the real SQL
  const db = new Kysely<Record<string, Record<string, unknown>>>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => new ForwardingDriver(source),
      createQueryCompiler: () => new SqliteQueryCompiler(),
      createIntrospector: (kysely) => new SqliteIntrospector(kysely),
    },
  });
  const vectors = (name: string): StoreVectors => ({
    upsert: async (key, vector) => { await (await ready(source)).store.vectors(name).upsert(key, vector); },
    remove: async (keys) => { await (await ready(source)).store.vectors(name).remove(keys); },
    nearest: async (vector, options) => (await ready(source)).store.vectors(name).nearest(vector, options),
  });
  const store = extended(db, {
    get engine(): StoreEngine { return source.engine(); },
    vectors,
    transaction: () => ({
      execute: async <T>(fn: (tx: StoreTransaction<StoreDb>) => Promise<T>): Promise<T> => (await ready(source)).store.transaction().execute(fn),
    }),
  });
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- as `systemStore`: Kysely over the store's tables, typed by the tables the system says its migrations make
  return store as unknown as SystemStore<StoreDb>;
}
