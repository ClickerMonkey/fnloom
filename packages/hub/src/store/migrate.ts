/**
 * Migrations, derived from the row schemas. Nothing is written by hand: each table's columns and kinds come from
 * its schema (`layoutOf`), its indexes from `TABLE_INDEXES`, and a meta table remembers what was made last time.
 *
 * - A new table is created; a new field becomes a new column (nullable, since the schema is what requires fields).
 * - A field that left the schema keeps its column (and its data) and is remembered, so if it comes back with another
 *   kind the change is caught.
 * - A field whose kind changed (a string that became an object): rebuilt if the table is empty, refused otherwise.
 * - Indexes that are no longer declared are dropped; new ones are created. An index on a value inside a JSON column
 *   (`JsonIndex`) is made when the driver can (`StoreSql.jsonIndexValue`), named with a hash of its definition, so a
 *   driver that writes it differently gets it remade.
 *
 * The hub's tables and the tables extensions declare (`extension-tables.ts`) are migrated alike.
 */
import { createHash } from 'node:crypto';
import { type RawBuilder, sql } from 'kysely';
import { z } from 'zod';
import { type AuxTableName, TableMeta, createAuxTable } from './auxTables.ts';
import type { Db } from './db.ts';
import type { StoreSql } from './driver.ts';
import { StoreError } from './errors.ts';
import { type ColumnKind, ColumnKind as ColumnKindSchema, JSON_PATH, type JsonIndex, KEY_COLUMN, type Layout, indexName, isScalarKind } from './schema.ts';

/** The meta table: one row per table this store made. */
export const META_TABLE = '_tables' satisfies AuxTableName;

/** A meta row with its JSON text read back. */
const MetaRow = TableMeta.transform((row) => ({
  ...row,
  columns: z.record(z.string(), ColumnKindSchema).parse(JSON.parse(row.columns)),
  indexes: z.array(z.string()).parse(JSON.parse(row.indexes)),
}));

/** What one table should look like. */
export interface TablePlan {
  readonly name: string;
  readonly layout: Layout;
  readonly indexes: ReadonlyArray<readonly string[]>;
  /** Indexes on values inside JSON columns, made when the driver can (`StoreSql.jsonIndexValue`). */
  readonly jsonIndexes?: readonly JsonIndex[] | undefined;
  /**
   * Store the rows in key order where the database can (`StoreSql.clusterByKey`: SQLite's `without rowid`), so the key
   * isn't kept twice (a rowid table and the key's own index). Only when the table is made; an existing one stays.
   */
  readonly byKey?: boolean | undefined;
}

/** The dialect parts a migration uses. */
export type MigrateSql = Pick<StoreSql, 'columnTypes' | 'columns' | 'upsert' | 'jsonIndexValue' | 'indexColumn' | 'clusterByKey'>;

/** The longest name Postgres keeps whole (it cuts longer ones); SQLite has no limit. */
const MAX_NAME = 63;

/** A name the database keeps whole: a longer one is cut and ends with a hash of the whole. */
export function fitName(name: string): string {
  return name.length <= MAX_NAME ? name : `${name.slice(0, MAX_NAME - 9)}_${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
}

/** One index a plan wants: its statement, by its name. */
type IndexStatement = RawBuilder<unknown> | (() => Promise<void>);

/** The indexes a plan wants, by name: plain column lists, and JSON indexes when the driver makes them. */
function wantedIndexes(db: Db, plan: TablePlan, dialect: MigrateSql): Map<string, IndexStatement> {
  const wanted = new Map<string, IndexStatement>();
  const part = (value: RawBuilder<unknown>): RawBuilder<unknown> => dialect.indexColumn?.(value) ?? value;
  for (const columns of plan.indexes) {
    const name = fitName(indexName(plan.name, columns));
    const hook = dialect.indexColumn;
    wanted.set(name, hook === undefined
      ? () => db.schema.createIndex(name).ifNotExists().on(plan.name).columns([...columns]).execute().then(() => undefined)
      : sql`create index if not exists ${sql.id(name)} on ${sql.table(plan.name)} (${sql.join(columns.map((column) => part(sql.ref(column))))})`);
  }
  const jsonValue = dialect.jsonIndexValue;
  if (jsonValue === undefined) return wanted;
  for (const index of plan.jsonIndexes ?? []) {
    const before = index.before ?? [];
    const then = index.then ?? [];
    if (plan.layout.get(index.column) !== 'json' || !JSON_PATH.test(index.path)) {
      throw new StoreError('migration', `table ${plan.name}: a JSON index reads a JSON column at a plain path, not ${index.column} at ${index.path}`);
    }
    for (const column of [...before, ...then]) {
      const kind = plan.layout.get(column);
      if (kind === undefined || !isScalarKind(kind)) throw new StoreError('migration', `table ${plan.name}: a JSON index's other columns are scalar columns, not ${column}`);
    }
    const value = sql`(${jsonValue(index.column, index.path)})`;
    const columns = [...before.map((column) => part(sql.ref(column))), part(value), ...then.map((column) => part(sql.ref(column)))];
    const body = sql`on ${sql.table(plan.name)} (${sql.join(columns)}) where ${value} is not null`.compile(db);
    if (body.parameters.length > 0) throw new StoreError('migration', `table ${plan.name}: the driver's JSON index on ${index.column} at ${index.path} binds values (an index holds only constants)`);
    const hash = createHash('sha256').update(body.sql).digest('hex').slice(0, 8);
    const name = fitName(`${indexName(plan.name, [...before, `${index.column}.${index.path.slice(2)}`, ...then])}_${hash}`);
    wanted.set(name, sql`create index if not exists ${sql.id(name)} ${sql.raw(body.sql)}`);
  }
  return wanted;
}

/** What a migration did to one table. */
export interface TableChange {
  readonly table: string;
  readonly created: boolean;
  readonly rebuilt: boolean;
  readonly added: readonly string[];
  readonly retired: readonly string[];
  readonly indexesCreated: readonly string[];
  readonly indexesDropped: readonly string[];
}

/** Create the meta tables: `_tables`, and `_hub` (the data's generation, versions and data steps, `hub-meta.ts`). */
export async function ensureMeta(db: Db, dialect: Pick<StoreSql, 'columnTypes' | 'generatedKey'>): Promise<void> {
  await createAuxTable(db, META_TABLE, dialect);
  await createAuxTable(db, '_hub', dialect);
}

/** Bring one table up to its plan. Run inside a transaction. Returns what changed (nothing, when it was current). */
export async function migrateTable(db: Db, plan: TablePlan, dialect: MigrateSql): Promise<TableChange> {
  const types = dialect.columnTypes;
  const metaCells = await db.selectFrom(META_TABLE).selectAll().where('name', '=', plan.name).executeTakeFirst();
  const meta = metaCells === undefined ? undefined : MetaRow.parse(metaCells);
  const physical = await dialect.columns(db, plan.name);
  const remembered = new Map<string, ColumnKind>(Object.entries(meta?.columns ?? {}));

  const changed = [...plan.layout].filter(([column, kind]) => {
    const was = remembered.get(column);
    return was !== undefined && was !== kind && physical.has(column);
  });
  let rebuilt = false;
  if (changed.length > 0) {
    const rows = await db.selectFrom(plan.name).select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow();
    if (Number(rows['n']) > 0) {
      const list = changed.map(([column, kind]) => `${column}: ${remembered.get(column) ?? '?'} → ${kind}`).join(', ');
      throw new StoreError('migration', `table ${plan.name} holds rows and these columns changed kind: ${list}`);
    }
    await db.schema.dropTable(plan.name).execute();
    physical.clear();
    remembered.clear();
    rebuilt = true;
  }

  const created = physical.size === 0;
  const added: string[] = [];
  if (created) {
    let create = db.schema.createTable(plan.name).addColumn(KEY_COLUMN, types.text, (c) => c.primaryKey().notNull());
    for (const [column, kind] of plan.layout) create = create.addColumn(column, types[kind]);
    if (plan.byKey === true && dialect.clusterByKey !== undefined) create = create.modifyEnd(dialect.clusterByKey);
    await create.execute();
  } else {
    for (const [column, kind] of plan.layout) {
      if (physical.has(column)) continue;
      await db.schema.alterTable(plan.name).addColumn(column, types[kind]).execute();
      added.push(column);
    }
  }

  const wanted = wantedIndexes(db, plan, dialect);
  const had = new Set(rebuilt ? [] : (meta?.indexes ?? []));
  const indexesDropped = [...had].filter((name) => !wanted.has(name));
  for (const name of indexesDropped) await db.schema.dropIndex(name).ifExists().execute();
  const indexesCreated: string[] = [];
  for (const [name, statement] of wanted) {
    if (had.has(name)) continue;
    if (typeof statement === 'function') await statement();
    else await statement.execute(db);
    indexesCreated.push(name);
  }

  const retired = [...remembered.keys()].filter((column) => !plan.layout.has(column));
  const columns = Object.fromEntries([...remembered, ...plan.layout]);
  const row: TableMeta = { name: plan.name, columns: JSON.stringify(columns), indexes: JSON.stringify([...wanted.keys()]) };
  await dialect.upsert(db, { table: META_TABLE, key: 'name', rows: [row], conflict: { update: ['columns', 'indexes'] } });
  return { table: plan.name, created, rebuilt, added, retired, indexesCreated, indexesDropped };
}

/** Whether a change did anything. */
export const isChange = (change: TableChange): boolean =>
  change.created || change.rebuilt || change.added.length > 0 || change.indexesCreated.length > 0 || change.indexesDropped.length > 0;

