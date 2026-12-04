/**
 * The hub's store on any `StoreDriver` (`driver.ts`): the tables (`table.ts`), list and record queries (`lists.ts`,
 * `records.ts`) and migrations (`migrate.ts`) are Kysely over the driver's connection, with the dialect's own SQL from
 * `StoreSql`; the text and vector indexes and the ayepi ports are the driver's. `storeOn` is the `StoreFactory` of a
 * driver; call `migrate()` once on start before using the store.
 */
import { type KeyOf, type RowOf, type TableName } from '@fnloom/core';
import { type Logger, logger as defaultLogger } from '@ayepi/log';
import { RowCodec } from './codec.ts';
import { derivedOf } from './derived.ts';
import type { Scope } from './db.ts';
import type { StoreConnection, StoreDriver, StoreSql } from './driver.ts';
import { type StoreTuning, storeEnv } from './env.ts';
import { StoreError } from './errors.ts';
import { HybridSearch } from './hybrid.ts';
import type { AyepiPorts, HubStore, StoreFactory, StoreOptions, HubTable, TextIndex, VectorIndex } from './index.ts';
import { type TableChange, ensureMeta, isChange, migrateTable } from './migrate.ts';
import { TABLE_DEFS, TABLE_NAMES, tableIndexes, tableLayout } from './schema.ts';
import { DriverTable } from './table.ts';
import { SqlRecordQueries, type RecordQueries } from './records.ts';
import { SqlListQueries, type ListQueries } from './lists.ts';

/** What every scope of one store shares. */
interface Shared {
  readonly connection: StoreConnection;
  readonly sql: StoreSql;
  readonly tuning: StoreTuning;
  readonly log: Logger;
}

/** The codec of a table, typed by its row schema. */
function codecOf<K extends TableName>(name: K): RowCodec<RowOf<K>, KeyOf<K>> {
  return new RowCodec(name, TABLE_DEFS[name], tableLayout(name), derivedOf(name));
}

/** The hub's store on a driver's connection, in a scope: the whole store, or one transaction (see `tx`). */
export class DriverStore implements HubStore {
  readonly vectors: VectorIndex;
  readonly text: TextIndex;
  readonly recordQueries: RecordQueries;
  readonly lists: ListQueries;
  readonly ports: AyepiPorts;
  /** Hybrid (vector + text) search over this store's indexes. */
  readonly search: HybridSearch;
  readonly #shared: Shared;
  readonly #scope: Scope;

  private constructor(shared: Shared, scope: Scope) {
    this.#shared = shared;
    this.#scope = scope;
    this.vectors = shared.connection.vectors(scope);
    this.text = shared.connection.text(scope);
    this.recordQueries = new SqlRecordQueries(scope, shared.sql);
    this.lists = new SqlListQueries(scope, shared.sql);
    this.ports = shared.connection.ports(scope);
    this.search = new HybridSearch(this, shared.tuning);
  }

  /** The store on an open connection. Tables are made by `migrate()`. */
  static on(connection: StoreConnection, sql: StoreSql, options: Pick<StoreOptions, 'log' | 'tuning'> = {}): DriverStore {
    const tuning: StoreTuning = { ...storeEnv.parse(), ...options.tuning };
    return new DriverStore({ connection, sql, tuning, log: options.log ?? defaultLogger }, connection.root);
  }

  /** Whether this is a transaction's store. */
  get inTransaction(): boolean {
    return this.#scope.inTransaction;
  }

  table<K extends TableName>(name: K): HubTable<K> {
    return new DriverTable(this.#scope, codecOf(name), this.#shared.sql);
  }

  async tx<T>(fn: (store: HubStore) => Promise<T>): Promise<T> {
    return this.#scope.atomic((scope) => fn(new DriverStore(this.#shared, scope)));
  }

  async migrate(): Promise<void> {
    const { log, sql, connection } = this.#shared;
    const { changes, indexes } = await this.#scope.atomic(async (scope) => {
      await ensureMeta(scope.db, sql);
      const changes: TableChange[] = [];
      for (const name of TABLE_NAMES) {
        changes.push(await migrateTable(scope.db, { name, layout: tableLayout(name), indexes: tableIndexes(name) }, sql));
      }
      return { changes: changes.filter(isChange), indexes: await connection.migrateIndexes(scope) };
    });
    for (const change of changes) {
      log.info('store.table.migrated', {
        table: change.table, created: change.created, rebuilt: change.rebuilt, added: change.added, retired: change.retired,
        indexesCreated: change.indexesCreated, indexesDropped: change.indexesDropped,
      });
    }
    log.info('store.migrated', { tables: TABLE_NAMES.length, changed: changes.length, embedders: indexes.embedders, rebuiltVectors: indexes.rebuiltVectors });
  }

  async close(): Promise<void> {
    if (this.#scope.inTransaction) throw new StoreError('in-transaction', "a transaction's store can't close the store");
    await this.#shared.connection.close();
  }
}

/** The `StoreFactory` of a driver: connect, then the store on the connection. */
export function storeOn(driver: StoreDriver): StoreFactory {
  return async (options) => DriverStore.on(await driver.connect(options), driver.sql, options);
}
