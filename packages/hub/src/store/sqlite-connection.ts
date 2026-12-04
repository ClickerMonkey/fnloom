/**
 * The SQLite driver's connection: Kysely over one better-sqlite3 connection, and its scopes. Kysely's SQLite driver
 * gives the one connection to one holder at a time, so a transaction left open across `await`s never interleaves with
 * other statements; the ayepi ports, which drive the connection synchronously, go through the same gate
 * (`Scope.exclusive`).
 */
import { CompiledQuery, type ControlledTransaction, type DatabaseConnection, type Driver, Kysely, SqliteDialect, SqliteDriver } from 'kysely';
import type BetterSqlite3 from 'better-sqlite3';
import type { Db, Scope, StoredDb } from './db.ts';

/**
 * Kysely's SQLite driver, but transactions take the write lock when they begin (`begin immediate`). A deferred
 * `begin` reads under a snapshot and only asks for the lock at its first write; if another connection (another process,
 * a script writing the file) committed in between, SQLite can't upgrade the stale snapshot and fails the write at once
 * with SQLITE_BUSY ("database is locked") — `busy_timeout` never applies. Taking the lock up front means a busy
 * database is waited for (up to `busy_timeout`) before the transaction reads anything. Savepoints are unchanged.
 */
export class ImmediateSqliteDriver extends SqliteDriver {
  override async beginTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw('begin immediate'));
  }
}

/** Kysely's SQLite dialect with the immediate-transaction driver. */
class ImmediateSqliteDialect extends SqliteDialect {
  readonly #database: BetterSqlite3.Database;

  constructor(database: BetterSqlite3.Database) {
    super({ database });
    this.#database = database;
  }

  override createDriver(): Driver {
    return new ImmediateSqliteDriver({ database: this.#database });
  }
}

/** Open Kysely on a better-sqlite3 connection (transactions begin immediate). Closing Kysely closes the connection. */
export function openKysely(database: BetterSqlite3.Database): Db {
  return new Kysely<StoredDb>({ dialect: new ImmediateSqliteDialect(database) });
}

/** The store-wide scope: atomic work opens a transaction, exclusive work waits for the connection. */
export class RootScope implements Scope {
  readonly inTransaction = false;
  readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async atomic<T>(fn: (scope: Scope) => Promise<T>): Promise<T> {
    const trx = await this.db.startTransaction().execute();
    try {
      const out = await fn(new TransactionScope(trx));
      await trx.commit().execute();
      return out;
    } catch (error) {
      await trx.rollback().execute();
      throw error;
    }
  }

  async exclusive<T>(fn: () => T): Promise<T> {
    return this.db.connection().execute(() => Promise.resolve().then(fn));
  }
}

/** A scope inside an open transaction: nested atomic work uses a savepoint, exclusive work runs at once. */
export class TransactionScope implements Scope {
  readonly inTransaction = true;
  /** Savepoint names only need to be unique among the open ones; a process-wide counter makes them unique outright. */
  static #savepoints = 0;

  readonly db: ControlledTransaction<StoredDb, string[]>;

  constructor(db: ControlledTransaction<StoredDb, string[]>) {
    this.db = db;
  }

  async atomic<T>(fn: (scope: Scope) => Promise<T>): Promise<T> {
    const name = `sp${++TransactionScope.#savepoints}`;
    const point = await this.db.savepoint(name).execute();
    try {
      const out = await fn(new TransactionScope(point));
      await point.releaseSavepoint(name).execute();
      return out;
    } catch (error) {
      await point.rollbackToSavepoint(name).execute();
      throw error;
    }
  }

  exclusive<T>(fn: () => T): Promise<T> {
    return Promise.resolve().then(fn);
  }
}
