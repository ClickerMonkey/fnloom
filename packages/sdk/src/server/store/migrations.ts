/**
 * A store's migrations: an ordered list of `migration(id, up)` in the system's server code, run forward only by
 * Kysely's `Migrator` when the store opens, before the system takes any call. What ran is recorded inside the store
 * (`_store_migrations`: each id, when, and the checksum of its code), so the record travels with the data.
 *
 * On every open the record is checked against the list first. A migration that ran but is no longer in the list, or
 * whose code changed since (its checksum differs), is refused: history is never rewritten, and the store stays shut
 * with that error until the code is put back. A SQLite store is snapshotted before pending migrations run; when one
 * fails, the snapshot is put back and the store reports `failed`.
 */
import { Migrator, type Migration as KyselyMigration } from 'kysely';
import { MigrationId, STORE_MIGRATIONS_TABLE, type AppliedMigration, type StoreEngine, type StoreMigrations } from '@fnloom/core';
import { z } from 'zod';
import { migrationChecksum } from './checksum.ts';
import { PortableKind, type PortableColumn, type PortablePlugin } from './portable.ts';
import { extended } from './extend.ts';
import { createVectorSet, dropVectorSet, ensureVectorsTable, hasTable, type AnyKysely, type StorePlace } from './vectors.ts';

/** Vector sets, as a migration makes and drops them. */
export interface MigrationVectors {
  /** Make a vector set whose vectors have `dimensions` numbers (sqlite-vec `vec0`, pgvector, SQL Server `VECTOR`). */
  create(name: string, options: { readonly dimensions: number }): Promise<void>;
  /** Drop a vector set and every vector in it. */
  drop(name: string): Promise<void>;
}

/**
 * What a migration gets: Kysely over the store (any table: a migration makes them, so it can't be typed by them) and
 * its vector sets. Write the schema with Kysely's builder (`db.schema.createTable(...)`), using `t` for the column
 * types that differ between engines, and `engine` for what `t` doesn't cover (an identity column, SQL Server's long
 * text).
 */
export type MigrationDb = AnyKysely & { readonly vectors: MigrationVectors; readonly engine: StoreEngine };

/** One migration: its id (fixed once shipped), what it does, and the checksum of that code. */
export interface Migration {
  readonly id: MigrationId;
  readonly up: (db: MigrationDb) => Promise<void>;
  readonly checksum: string;
}

/**
 * A migration: an id that never changes once shipped (ids sort as text, so `001-notes`, `002-tags`), and what it does.
 * Forward only. Its checksum is taken from its code, so changing a shipped migration is refused at the next start:
 * add a new one instead.
 */
export function migration(id: string, up: (db: MigrationDb) => Promise<void>): Migration {
  return { id: MigrationId.parse(id), up, checksum: migrationChecksum(up) };
}

/** A list of migrations, checked: ids unique and in order. */
export function checkedMigrations(migrations: readonly Migration[]): readonly Migration[] {
  for (let i = 1; i < migrations.length; i += 1) {
    const before = migrations[i - 1];
    const now = migrations[i];
    if (before === undefined || now === undefined) { continue; }
    if (now.id === before.id) { throw new Error(`Migration ${now.id} is listed twice.`); }
    if (now.id < before.id) { throw new Error(`Migration ${now.id} is listed after ${before.id}: ids sort as text, so list them in that order.`); }
  }
  return migrations;
}

/** A migration the store's record refuses: one that ran and is gone from the list, or whose code changed. */
export class MigrationRefused extends Error {
  override readonly name = 'MigrationRefused';
}

/** A migration that failed as it ran. */
export class MigrationFailed extends Error {
  override readonly name = 'MigrationFailed';
  readonly migration: string;
  constructor(migration: string, cause: unknown) {
    super(`Migration ${migration} failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.migration = migration;
  }
}

/** The bookkeeping table of columns made with portable types. */
export const COLUMNS_TABLE = '_store_columns';

/**
 * The checksum each migration ran with, written by the migration's own step as it ends: Kysely's Migrator writes the
 * record row after that, and the SDK copies the checksum onto it last, so a crash between the two still leaves the
 * checksum to check against.
 */
export const CHECKSUMS_TABLE = '_store_checksums';

const MigrationRow = z.object({ name: z.string(), timestamp: z.string(), checksum: z.string().nullable().optional() });
const ColumnRow = z.object({ tbl: z.string(), col: z.string(), kind: PortableKind });

/** Where migrations run: the store's Kysely (with its portable plugin) and where its tables are. */
export interface MigrationTarget {
  readonly db: AnyKysely;
  readonly place: StorePlace;
  readonly plugin: PortablePlugin;
}

/** What a run of the migrations needs besides the target. */
export interface MigrationHooks {
  /**
   * Called once, before the first pending migration runs, with where the migrations stand then (the store state
   * becomes `migrating`, a snapshot is taken).
   */
  beforePending?(before: StoreMigrations): Promise<void>;
}

/** The SDK's own tables, made before anything else: the migration record (with its checksum column) and the rest. */
export async function ensureStoreTables(target: MigrationTarget): Promise<void> {
  const { db, place } = target;
  // Kysely's Migrator makes `_store_migrations` with `name` and `timestamp` only if it isn't there; made here first, it
  // has the checksum column too, which the Migrator leaves alone
  if (!await hasTable(db, place, STORE_MIGRATIONS_TABLE)) {
    await db.schema.createTable(STORE_MIGRATIONS_TABLE)
      .addColumn('name', 'varchar(255)', (c) => c.notNull().primaryKey())
      .addColumn('timestamp', 'varchar(255)', (c) => c.notNull())
      .addColumn('checksum', 'varchar(128)')
      .execute();
  }
  if (!await hasTable(db, place, COLUMNS_TABLE)) {
    await db.schema.createTable(COLUMNS_TABLE)
      .addColumn('tbl', 'varchar(128)', (c) => c.notNull())
      .addColumn('col', 'varchar(128)', (c) => c.notNull())
      .addColumn('kind', 'varchar(16)', (c) => c.notNull())
      .addPrimaryKeyConstraint(`${COLUMNS_TABLE}_pk`, ['tbl', 'col'])
      .execute();
  }
  if (!await hasTable(db, place, CHECKSUMS_TABLE)) {
    await db.schema.createTable(CHECKSUMS_TABLE)
      .addColumn('name', 'varchar(255)', (c) => c.notNull().primaryKey())
      .addColumn('checksum', 'varchar(128)', (c) => c.notNull())
      .execute();
  }
  await ensureVectorsTable(db, place);
  const columns = await db.selectFrom(COLUMNS_TABLE).select(['tbl', 'col', 'kind']).execute();
  target.plugin.learn(columns.map((row) => ColumnRow.parse(row)).map((row) => ({ table: row.tbl, column: row.col, kind: row.kind })));
}

/** The record of applied migrations, oldest first. */
async function appliedRows(db: AnyKysely): Promise<Array<z.infer<typeof MigrationRow>>> {
  const rows = await db.selectFrom(STORE_MIGRATIONS_TABLE).select(['name', 'timestamp', 'checksum']).execute();
  return rows.map((row) => MigrationRow.parse(row)).sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.name.localeCompare(b.name));
}

/** Copy each migration's checksum onto its record row where it has none yet (the Migrator writes the row without it). */
async function backfillChecksums(db: AnyKysely, migrations: readonly Migration[]): Promise<void> {
  for (const m of migrations) {
    await db.updateTable(STORE_MIGRATIONS_TABLE).set({ checksum: m.checksum }).where('name', '=', m.id).where('checksum', 'is', null).execute();
  }
}

/** Where the store's migrations stand: applied (from its record) and pending (from the list). */
export async function migrationStatus(db: AnyKysely, migrations: readonly Migration[]): Promise<StoreMigrations> {
  const rows = await appliedRows(db);
  const done = new Set(rows.map((row) => row.name));
  const applied: AppliedMigration[] = rows.map((row) => ({
    id: MigrationId.parse(row.name), checksum: row.checksum ?? migrations.find((m) => m.id === row.name)?.checksum ?? 'unknown', at: Date.parse(row.timestamp),
  }));
  return { applied, pending: migrations.filter((m) => !done.has(m.id)).map((m) => m.id) };
}

/** Refuse a record the list no longer matches: an applied migration gone, or changed since it ran. */
async function checkRecord(db: AnyKysely, migrations: readonly Migration[]): Promise<void> {
  const sums = new Map((await db.selectFrom(CHECKSUMS_TABLE).select(['name', 'checksum']).execute())
    .map((row) => z.object({ name: z.string(), checksum: z.string() }).parse(row)).map((row) => [row.name, row.checksum]));
  for (const found of await appliedRows(db)) {
    // a record row without its checksum (a crash before it was copied on) is checked against the one its step wrote
    const row = { ...found, checksum: found.checksum ?? sums.get(found.name) ?? null };
    const listed = migrations.find((m) => m.id === row.name);
    if (listed === undefined) {
      throw new MigrationRefused(`Migration ${row.name} ran on this store but is no longer in the system's migrations. Put it back: applied migrations are never removed.`);
    }
    if (row.checksum !== null && row.checksum !== listed.checksum) {
      throw new MigrationRefused(`Migration ${row.name} changed since it ran on this store (its checksum differs). Put its code back as it was and add a new migration for the change.`);
    }
  }
}

/** The migration's db: the store's Kysely, plus its vector sets. */
function migrationDb(db: AnyKysely, place: StorePlace): MigrationDb {
  const vectors: MigrationVectors = {
    create: (name, options) => createVectorSet(db, place, name, options.dimensions),
    drop: (name) => dropVectorSet(db, place, name),
  };
  return extended(db, { vectors, engine: place.engine });
}

/** Keep the columns a migration made with portable types. */
async function keepColumns(db: AnyKysely, columns: readonly PortableColumn[]): Promise<void> {
  for (const { table, column, kind } of columns) {
    await db.deleteFrom(COLUMNS_TABLE).where('tbl', '=', table).where('col', '=', column).execute();
    await db.insertInto(COLUMNS_TABLE).values({ tbl: table, col: column, kind }).execute();
  }
}

/**
 * Run the pending migrations, forward only, with Kysely's `Migrator`: check the record first (refusing a gone or
 * changed migration), call `beforePending` once when there are pending ones, run them in order, and keep each one's
 * checksum. Throws `MigrationRefused` or `MigrationFailed`; returns where the migrations stand.
 */
export async function runMigrations(target: MigrationTarget, list: readonly Migration[], hooks: MigrationHooks = {}): Promise<StoreMigrations> {
  const migrations = checkedMigrations(list);
  const { db, place, plugin } = target;
  await ensureStoreTables(target);
  await checkRecord(db, migrations);
  await backfillChecksums(db, migrations);
  const before = await migrationStatus(db, migrations);
  if (before.pending.length === 0) { return before; }
  await hooks.beforePending?.(before);
  plugin.drainMade();
  const provider: Record<string, KyselyMigration> = {};
  for (const m of migrations) {
    provider[m.id] = {
      // the Migrator hands each migration the connection (or transaction) it holds while migrating: the migration must
      // run on that one, since SQLite has a single connection the Migrator keeps for itself until it is done
      up: async (held: AnyKysely) => {
        await m.up(migrationDb(held, place));
        await keepColumns(held, plugin.drainMade());
        await held.deleteFrom(CHECKSUMS_TABLE).where('name', '=', m.id).execute();
        await held.insertInto(CHECKSUMS_TABLE).values({ name: m.id, checksum: m.checksum }).execute();
      },
    };
  }
  const migrator = new Migrator({
    db,
    provider: { getMigrations: () => Promise.resolve(provider) },
    migrationTableName: STORE_MIGRATIONS_TABLE,
    migrationLockTableName: `${STORE_MIGRATIONS_TABLE}_lock`,
    ...(place.schema === undefined ? {} : { migrationTableSchema: place.schema }),
  });
  const { error, results } = await migrator.migrateToLatest();
  if (error !== undefined) {
    const failed = results?.find((r) => r.status === 'Error')?.migrationName ?? before.pending[0] ?? 'unknown';
    throw new MigrationFailed(failed, error);
  }
  // the Migrator records the id and time; the checksum is added for each migration that has none yet
  await backfillChecksums(db, migrations);
  return migrationStatus(db, migrations);
}
