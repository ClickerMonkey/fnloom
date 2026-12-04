/**
 * Portable column types and values. Engines disagree on three kinds of column, so a migration names them with `t`
 * and this plugin turns each into the engine's own type when the statement is compiled:
 *
 * | `t.` | SQLite | Postgres | SQL Server |
 * |---|---|---|---|
 * | `json()` | `text` | `jsonb` | `nvarchar(max)` |
 * | `timestamp()` | `integer` (ms since 1970) | `timestamptz` | `datetime2` |
 * | `bool()` | `integer` (0 or 1) | `boolean` | `bit` |
 *
 * Values follow: a `Date` is written as milliseconds on SQLite, a boolean as 1 or 0, a plain object as JSON text
 * everywhere, and an array as JSON text where a row is written (an insert's values, an update's `set`), which is where
 * a `t.json()` column takes one. An array anywhere else (a Postgres `where id = any(<array>)`) goes to the driver as
 * it is, so Postgres arrays still work. Reading back, the columns a migration made with `t` are turned back into a `Date`, a boolean
 * or the parsed JSON, so `ctx.store` gives the same values on every engine. The plugin learns those columns as the
 * migrations make them and keeps them in the store's `_store_columns` table. A column is converted only when the
 * query names its table (its `from`, or the table it writes): a column read under another name (an alias), or by raw
 * SQL that names no table Kysely can see, comes back as the engine gives it, since another table's column of the same
 * name may hold something else.
 */
import {
  OperationNodeTransformer, PrimitiveValueListNode, RawNode, ValueNode, sql,
  type AlterTableNode, type ColumnDefinitionNode, type CreateTableNode, type InsertQueryNode, type UpdateQueryNode, type KyselyPlugin, type OperationNode, type PluginTransformQueryArgs,
  type PluginTransformResultArgs, type QueryId, type QueryResult, type RawBuilder, type RootOperationNode, type UnknownRow,
} from 'kysely';
import type { StoreEngine } from '@fnloom/core';
import { z } from 'zod';

/** The column kinds `t` makes. */
export const PortableKind = z.enum(['json', 'timestamp', 'bool']);
export type PortableKind = z.infer<typeof PortableKind>;

/** The text a `t` type stands for until the plugin replaces it with the engine's type. */
const MARK = 'harness_store_type:';

/** Each portable kind's type on each engine. */
export const PORTABLE_TYPES: { readonly [E in StoreEngine]: { readonly [K in PortableKind]: string } } = {
  sqlite: { json: 'text', timestamp: 'integer', bool: 'integer' },
  postgres: { json: 'jsonb', timestamp: 'timestamptz', bool: 'boolean' },
  sqlserver: { json: 'nvarchar(max)', timestamp: 'datetime2', bool: 'bit' },
};

/** A portable column type, for `addColumn(name, t.json())`; the store's engine decides what it becomes. */
function portable(kind: PortableKind): RawBuilder<unknown> {
  return sql.raw(`${MARK}${kind}`);
}

/**
 * Portable column types for migrations: `addColumn('created_at', t.timestamp(), (c) => c.notNull())`. Every other type
 * (`text`, `integer`, `real`, `blob`) is the same on every engine and is written as Kysely takes it.
 */
export const t = {
  /** A JSON value (an array or object): `jsonb` on Postgres, text elsewhere; read back parsed. */
  json: (): RawBuilder<unknown> => portable('json'),
  /** A point in time: `timestamptz` on Postgres, `datetime2` on SQL Server, milliseconds on SQLite; read back as a `Date`. */
  timestamp: (): RawBuilder<unknown> => portable('timestamp'),
  /** A yes or no: `boolean` on Postgres, `bit` on SQL Server, 0 or 1 on SQLite; read back as a boolean. */
  bool: (): RawBuilder<unknown> => portable('bool'),
};

/** The portable kind a column type stands for, if it is one of `t`'s. */
function kindOf(node: OperationNode): PortableKind | undefined {
  if (!RawNode.is(node) || node.sqlFragments.length !== 1) { return undefined; }
  const text = node.sqlFragments[0] ?? '';
  if (!text.startsWith(MARK)) { return undefined; }
  const parsed = PortableKind.safeParse(text.slice(MARK.length));
  return parsed.success ? parsed.data : undefined;
}

/** A column the migrations made with a portable type. */
export interface PortableColumn {
  readonly table: string;
  readonly column: string;
  readonly kind: PortableKind;
}

/** Whether a value is a plain object or array (written as JSON text), not bytes or a date. */
function isJsonish(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !(value instanceof Date) && !(value instanceof Uint8Array);
}

/**
 * One value as the engine takes it. An array becomes JSON text only where a row is written (`writing`): elsewhere it
 * is a list the driver binds itself (a Postgres array).
 */
export function engineValue(engine: StoreEngine, value: unknown, writing = true): unknown {
  if (value instanceof Date) { return engine === 'sqlite' ? value.getTime() : value; }
  if (typeof value === 'boolean') { return engine === 'sqlite' ? (value ? 1 : 0) : value; }
  if (Array.isArray(value) && !writing) { return value; }
  if (isJsonish(value)) { return JSON.stringify(value); }
  return value;
}

/** One value read from a portable column, as the system wrote it. */
export function portableValue(kind: PortableKind, value: unknown): unknown {
  if (value === null || value === undefined) { return value; }
  switch (kind) {
    case 'timestamp':
      return typeof value === 'number' || typeof value === 'string' ? new Date(value) : value;
    case 'bool':
      return typeof value === 'number' || typeof value === 'bigint' ? Number(value) !== 0 : value;
    case 'json':
      if (typeof value !== 'string') { return value; }
      try {
        const parsed: unknown = JSON.parse(value);
        return parsed;
      } catch {
        return value;
      }
  }
}

/** The plain name of a table node (its identifier, without a schema). */
function tableName(node: OperationNode | undefined): string | undefined {
  if (node === undefined || node.kind !== 'TableNode') { return undefined; }
  const parsed = TableShape.safeParse(node);
  return parsed.success ? parsed.data.table.identifier.name : undefined;
}

/** What the plugin reads of a `TableNode`. */
const TableShape = z.object({ table: z.object({ identifier: z.object({ name: z.string() }) }) });
/** What it reads of a query's tables: its `from` list, `into` or `table`. */
const QueryTables = z.object({
  from: z.object({ froms: z.array(z.unknown()) }).optional(),
  into: z.unknown().optional(),
  table: z.unknown().optional(),
});

/** Replaces `t` types and converts values for one engine, and remembers what the migrations made. */
class PortableTransformer extends OperationNodeTransformer {
  readonly #engine: StoreEngine;
  readonly #made: (column: PortableColumn) => void;
  #table: string | undefined;
  /** How deep in an insert or update it is: where a row is written, an array is a JSON value. */
  #writing = 0;

  constructor(engine: StoreEngine, made: (column: PortableColumn) => void) {
    super();
    this.#engine = engine;
    this.#made = made;
  }

  protected override transformCreateTable(node: CreateTableNode, queryId?: QueryId): CreateTableNode {
    this.#table = tableName(node.table);
    try {
      return super.transformCreateTable(node, queryId);
    } finally {
      this.#table = undefined;
    }
  }

  protected override transformAlterTable(node: AlterTableNode, queryId?: QueryId): AlterTableNode {
    this.#table = tableName(node.table);
    try {
      return super.transformAlterTable(node, queryId);
    } finally {
      this.#table = undefined;
    }
  }

  protected override transformColumnDefinition(node: ColumnDefinitionNode, queryId?: QueryId): ColumnDefinitionNode {
    const kind = kindOf(node.dataType);
    if (kind !== undefined && this.#table !== undefined) { this.#made({ table: this.#table, column: node.column.column.name, kind }); }
    return super.transformColumnDefinition(node, queryId);
  }

  protected override transformRaw(node: RawNode, queryId?: QueryId): RawNode {
    const kind = kindOf(node);
    return kind === undefined ? super.transformRaw(node, queryId) : RawNode.createWithSql(PORTABLE_TYPES[this.#engine][kind]);
  }

  protected override transformInsertQuery(node: InsertQueryNode, queryId?: QueryId): InsertQueryNode {
    this.#writing += 1;
    try {
      return super.transformInsertQuery(node, queryId);
    } finally {
      this.#writing -= 1;
    }
  }

  protected override transformUpdateQuery(node: UpdateQueryNode, queryId?: QueryId): UpdateQueryNode {
    this.#writing += 1;
    try {
      return super.transformUpdateQuery(node, queryId);
    } finally {
      this.#writing -= 1;
    }
  }

  protected override transformValue(node: ValueNode, queryId?: QueryId): ValueNode {
    const value = engineValue(this.#engine, node.value, this.#writing > 0);
    return super.transformValue(value === node.value ? node : (node.immediate === true ? ValueNode.createImmediate(value) : ValueNode.create(value)), queryId);
  }

  protected override transformPrimitiveValueList(node: PrimitiveValueListNode, queryId?: QueryId): PrimitiveValueListNode {
    return super.transformPrimitiveValueList(PrimitiveValueListNode.create(node.values.map((value) => engineValue(this.#engine, value, this.#writing > 0))), queryId);
  }
}

/**
 * The store's Kysely plugin: `t` types become the engine's, values are written as the engine takes them, and columns
 * made with `t` are read back as the system wrote them. Columns are looked up by the tables a query names, and a
 * column converts only when those tables agree on its kind; a query that names none (raw SQL) converts nothing.
 */
export class PortablePlugin implements KyselyPlugin {
  readonly #transformer: PortableTransformer;
  /** Kinds by table, then column. */
  readonly #columns = new Map<string, Map<string, PortableKind>>();
  /** The tables each query in flight names, until its result is read. */
  readonly #tables = new WeakMap<object, string[]>();
  /** Columns made since `drainMade` was last called (the migration runner keeps them in `_store_columns`). */
  #made: PortableColumn[] = [];

  constructor(engine: StoreEngine) {
    this.#transformer = new PortableTransformer(engine, (column) => {
      this.#made.push(column);
      this.learn([column]);
    });
  }

  /** Remember columns made with portable types (those kept in `_store_columns`, and each one a migration makes). */
  learn(columns: readonly PortableColumn[]): void {
    for (const { table, column, kind } of columns) {
      const known = this.#columns.get(table) ?? new Map<string, PortableKind>();
      known.set(column, kind);
      this.#columns.set(table, known);
    }
  }

  /** The columns made since the last call, to keep. */
  drainMade(): PortableColumn[] {
    const made = this.#made;
    this.#made = [];
    return made;
  }

  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    this.#tables.set(args.queryId, this.#tablesOf(args.node));
    return this.#transformer.transformNode(args.node, args.queryId);
  }

  transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    const tables = this.#tables.get(args.queryId) ?? [];
    this.#tables.delete(args.queryId);
    const { rows } = args.result;
    if (rows.length === 0 || this.#columns.size === 0) { return Promise.resolve(args.result); }
    const kinds = new Map<string, PortableKind>();
    for (const column of Object.keys(rows[0] ?? {})) {
      const kind = this.#kindFor(tables, column);
      if (kind !== undefined) { kinds.set(column, kind); }
    }
    if (kinds.size === 0) { return Promise.resolve(args.result); }
    const converted = rows.map((row) => {
      const out: UnknownRow = { ...row };
      for (const [column, kind] of kinds) { out[column] = portableValue(kind, row[column]); }
      return out;
    });
    return Promise.resolve({ ...args.result, rows: converted });
  }

  /** A column's kind among the tables a query names, if they agree; none when it names no table (raw SQL). */
  #kindFor(tables: readonly string[], column: string): PortableKind | undefined {
    const among = tables.map((table) => this.#columns.get(table)).filter((known) => known !== undefined);
    const found = new Set(among.map((known) => known.get(column)).filter((kind) => kind !== undefined));
    return found.size === 1 ? [...found][0] : undefined;
  }

  /** The tables a query names: its `from` list, or the table it inserts into, updates or deletes from. */
  #tablesOf(node: RootOperationNode): string[] {
    const parsed = QueryTables.safeParse(node);
    if (!parsed.success) { return []; }
    const { from, into, table } = parsed.data;
    const named: unknown[] = [...(from?.froms ?? []), into, table];
    return named.map((entry) => (isNode(entry) ? tableName(entry) ?? tableName(aliased(entry)) : undefined)).filter((name) => name !== undefined);
  }
}

/** Whether a value is an operation node. */
function isNode(value: unknown): value is OperationNode {
  return typeof value === 'object' && value !== null && 'kind' in value && typeof value.kind === 'string';
}

/** The node an alias node names (`notes as n`), if it is one. */
function aliased(node: OperationNode): OperationNode | undefined {
  if (node.kind !== 'AliasNode' || !('node' in node)) { return undefined; }
  const inner = node.node;
  return isNode(inner) ? inner : undefined;
}
