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
import { createAuxTable } from './auxTables.ts';
import type { HubMetaPort } from './hub-meta.ts';

/** The `_hub` rows on a driver's connection: reads never make the table (a missing one reads as empty); the first write does. */
class DriverHubMeta implements HubMetaPort {
  readonly #scope: Scope;
  readonly #sql: StoreSql;
  #ready: Promise<void> | undefined;

  constructor(scope: Scope, sql: StoreSql) {
    this.#scope = scope;
    this.#sql = sql;
  }

  /** Whether the table exists, without making it: a start that is refused (data too new) changes nothing. */
  async #exists(): Promise<boolean> {
    if (this.#ready !== undefined) return true;
    return (await this.#sql.columns(this.#scope.db, '_hub')).size > 0;
  }

  #ensure(): Promise<void> {
    this.#ready ??= createAuxTable(this.#scope.db, '_hub', this.#sql).catch((error: unknown) => { this.#ready = undefined; throw error; });
    return this.#ready;
  }

  async get(key: string): Promise<string | undefined> {
    if (!await this.#exists()) return undefined;
    const row = await this.#scope.db.selectFrom('_hub').select('value').where('key', '=', key).executeTakeFirst();
    return row?.value;
  }

  async set(key: string, value: string): Promise<void> {
    await this.#ensure();
    await this.#sql.upsert(this.#scope.db, { table: '_hub', key: 'key', rows: [{ key, value }], conflict: { update: ['value'] } });
  }

  async list(prefix: string): Promise<ReadonlyArray<{ key: string; value: string }>> {
    if (!await this.#exists()) return [];
    // a range on the key, not `like` (a prefix may hold `_` or `%`)
    const rows = await this.#scope.db.selectFrom('_hub').select(['key', 'value']).where('key', '>=', prefix).where('key', '<', `${prefix}￿`).orderBy('key').execute();
    return rows.filter((row) => row.key.startsWith(prefix));
  }
}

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
  readonly meta: HubMetaPort;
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
    this.meta = new DriverHubMeta(scope, shared.sql);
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

  /** Copy the whole database to a file while it runs, when the driver can (SQLite's `VACUUM INTO`); false when it can't. */
  async backup(file: string): Promise<boolean> {
    const { connection } = this.#shared;
    if (connection.backup === undefined) return false;
    await connection.backup(file);
    return true;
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
