/**
 * List queries in SQL: a list's filters (`Filter`, the one filter model of `ListQuery`), its sort and its page, run
 * by the database over one hub table, with each list field read where it lives in the row: a scalar column, a value
 * inside a JSON column (the driver's `StoreSql.jsonValue` with a bound path, so a field never becomes SQL), or an array inside one (a
 * filter matches when any element does, through `json_each`). What an absent value reads as is said per field (an
 * absent origin is `system`, an absent switch is off), so the database compares what the list shows. Free text (`words`)
 * is matched there too: every word appears, any case, in one of the list's text columns. Nothing is loaded to be
 * filtered, matched, sorted or counted.
 */
import { type Filter, type FilterValue, type RowOf, type Sort, type TableName } from '@fnloom/core';
import { type RawBuilder, type SqlBool, sql } from 'kysely';
import { z } from 'zod';
import { RowCodec } from './codec.ts';
import { derivedOf } from './derived.ts';
import { CellSchema, type Scope, type StoredRow } from './db.ts';
import type { StoreSql } from './driver.ts';
import { StoreError } from './errors.ts';
import { KEY_COLUMN, TABLE_DEFS, tableLayout } from './schema.ts';

/** Where one list field is read in a table's row. */
export interface ListColumn {
  /** The column: a scalar one, or a JSON one read at `path`. */
  readonly column: string;
  /** A JSON path inside the column (`$.type`, `$.tags`); the column's own value when absent. */
  readonly path?: string;
  /** The value is an array: a filter matches when any element does. */
  readonly each?: true;
  /** What an absent value reads as. */
  readonly absent?: FilterValue;
}

/** One read of a table as a list: filters, sort and page in SQL. */
export interface ListFind<K extends TableName> {
  readonly table: K;
  /** Each list field the filters and sort may name, by field name. */
  readonly fields: Readonly<Record<string, ListColumn>>;
  readonly filters: readonly Filter[];
  readonly sort: readonly Sort[];
  /** Only the rows with these stored keys. */
  readonly keys?: readonly string[] | undefined;
  /** Free text: each of its words must appear, any case, in one of these columns (a list's text fields). */
  readonly words?: { readonly text: string; readonly columns: readonly ListColumn[] } | undefined;
  readonly offset: number;
  readonly limit: number;
  /**
   * `false`: don't count every row that matches (`total` is then absent). A read that pages through a list a chunk at a
   * time never shows the total, and counting the whole match again for every chunk is a second scan each time.
   */
  readonly count?: false;
}

/** A page of rows and how many match in all (absent when the read said `count: false`). */
export interface ListFound<Row> {
  readonly items: Row[];
  readonly total?: number;
}

/** List queries over the hub's tables. */
export interface ListQueries {
  find<K extends TableName>(query: ListFind<K>): Promise<ListFound<RowOf<K>>>;
}

/** A JSON path the queries accept: `$` then dotted plain names, so a path stays a path. */
export const LIST_PATH = /^\$(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/;

const TRUE = sql<SqlBool>`1 = 1`;

/**
 * A value a filter compares: a plain column (`json` false), or a value read from inside a JSON column (`jsonValue`,
 * or an element of a JSON array), which a database may compare as JSON (`StoreSql.cell`).
 */
export interface FilterAt {
  readonly value: RawBuilder<unknown>;
  readonly json: boolean;
}

/** One filter on a value as SQL: the one translation of the filter model, shared by every SQL list read. */
export function filterSql(dialect: StoreSql, where: FilterAt, filter: Filter): RawBuilder<SqlBool> {
  const at = where.value;
  const sqlCell = (value: FilterValue) => dialect.cell(value, where.json);
  const blank = where.json ? at : sql`cast(${at} as text)`;
  switch (filter.op) {
    case 'is': return sql<SqlBool>`${at} = ${sqlCell(filter.value)}`;
    case 'isNot': return sql<SqlBool>`(${at} is null or ${at} <> ${sqlCell(filter.value)})`;
    case 'gt': return sql<SqlBool>`${at} > ${sqlCell(filter.value)}`;
    case 'gte': return sql<SqlBool>`${at} >= ${sqlCell(filter.value)}`;
    case 'lt': return sql<SqlBool>`${at} < ${sqlCell(filter.value)}`;
    case 'lte': return sql<SqlBool>`${at} <= ${sqlCell(filter.value)}`;
    case 'contains': return dialect.containsText(at, String(filter.value), where.json);
    case 'in': return sql<SqlBool>`${at} in (${sql.join(filter.values.map(sqlCell))})`;
    case 'notIn': return sql<SqlBool>`(${at} is null or ${at} not in (${sql.join(filter.values.map(sqlCell))}))`;
    case 'between': return sql<SqlBool>`${at} between ${sqlCell(filter.from)} and ${sqlCell(filter.to)}`;
    // as text, so a number column compares with '' on every database (Postgres refuses '' as a number)
    case 'empty': return sql<SqlBool>`(${at} is null or ${blank} = ${sqlCell('')})`;
    case 'notEmpty': return sql<SqlBool>`(${at} is not null and ${blank} <> ${sqlCell('')})`;
  }
}

/** A field checked against the table's layout: its column exists, and a path is read only from a JSON column. */
function checked(table: TableName, name: string, field: ListColumn): ListColumn {
  const kind = tableLayout(table).get(field.column);
  if (kind === undefined) throw new StoreError('bad-query', `table ${table} has no column ${field.column} (field ${name})`);
  if (field.path !== undefined && (kind !== 'json' || !LIST_PATH.test(field.path))) throw new StoreError('bad-query', `table ${table}: ${name} can't be read at ${field.path}`);
  if (field.path === undefined && (kind === 'json' || field.each === true)) throw new StoreError('bad-query', `table ${table}: ${name} needs a path into ${field.column}`);
  return field;
}

/** A field's value as SQL: its column, or the value at its path, read as `absent` when it isn't there. */
function valueOf(dialect: StoreSql, field: ListColumn): FilterAt {
  const json = field.path !== undefined;
  const raw = field.path === undefined ? sql`${sql.ref(field.column)}` : dialect.jsonValue(sql`${sql.ref(field.column)}`, field.path);
  return { value: field.absent === undefined ? raw : sql`coalesce(${raw}, ${dialect.cell(field.absent, json)})`, json };
}

/** One filter on an array field: any element matches, and the negative ops (and `empty`) hold when none does. */
function eachSql(dialect: StoreSql, field: ListColumn, filter: Filter): RawBuilder<SqlBool> {
  // an element is a value inside the JSON column
  const sqlCell = (value: FilterValue) => dialect.cell(value, true);
  const any = (condition: (value: RawBuilder<unknown>) => RawBuilder<SqlBool>) => dialect.anyElement(sql`${sql.ref(field.column)}`, field.path ?? '$', condition);
  switch (filter.op) {
    case 'isNot': return sql<SqlBool>`not ${any((value) => sql<SqlBool>`${value} = ${sqlCell(filter.value)}`)}`;
    case 'notIn': return sql<SqlBool>`not ${any((value) => sql<SqlBool>`${value} in (${sql.join(filter.values.map(sqlCell))})`)}`;
    case 'empty': return sql<SqlBool>`not ${any(() => TRUE)}`;
    case 'notEmpty': return any(() => TRUE);
    case 'is': case 'gt': case 'gte': case 'lt': case 'lte': case 'contains': case 'in': case 'between': return any((value) => filterSql(dialect, { value, json: true }, filter));
  }
}

/** The words of free text, lower-cased, each once. */
export function wordsOf(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/\s+/).filter((word) => word !== ''))];
}

/** Free text as SQL: each word appears in one of the columns (an array column: in one of its elements). */
function wordsSql(dialect: StoreSql, table: TableName, text: string, columns: readonly ListColumn[]): Array<RawBuilder<SqlBool>> {
  const checkedColumns = columns.map((column, i) => checked(table, `words[${i}]`, column));
  return wordsOf(text).map((word) => {
    const contains = { field: '', op: 'contains', value: word } as const;
    const anywhere = checkedColumns.map((column) => (column.each === true ? eachSql(dialect, column, contains) : filterSql(dialect, valueOf(dialect, column), contains)));
    return anywhere.length === 0 ? sql<SqlBool>`1 = 0` : sql<SqlBool>`(${sql.join(anywhere, sql` or `)})`;
  });
}

const Count = z.object({ n: z.union([z.number(), z.bigint()]) });

/** The list queries over Kysely, in a store driver's dialect (`StoreSql`). */
export class SqlListQueries implements ListQueries {
  readonly #scope: Scope;
  readonly #sql: StoreSql;

  constructor(scope: Scope, dialect: StoreSql) {
    this.#scope = scope;
    this.#sql = dialect;
  }

  async find<K extends TableName>(query: ListFind<K>): Promise<ListFound<RowOf<K>>> {
    if (!Number.isInteger(query.limit) || query.limit < 1) throw new StoreError('bad-query', `table ${query.table}: the limit must be a whole number of at least 1, not ${query.limit}`);
    if (query.keys?.length === 0) return { items: [], total: 0 };
    const dialect = this.#sql;
    const field = (name: string): ListColumn => {
      const found = query.fields[name];
      if (found === undefined) throw new StoreError('bad-query', `table ${query.table} has no list field ${name}`);
      return checked(query.table, name, found);
    };
    const where = [
      ...(query.keys === undefined ? [] : [sql<SqlBool>`${sql.ref(KEY_COLUMN)} in (${sql.join([...query.keys])})`]),
      ...query.filters.map((filter) => {
        const at = field(filter.field);
        return at.each === true ? eachSql(dialect, at, filter) : filterSql(dialect, valueOf(dialect, at), filter);
      }),
      ...(query.words === undefined ? [] : wordsSql(dialect, query.table, query.words.text, query.words.columns)),
    ];
    const condition = where.length === 0 ? TRUE : sql<SqlBool>`${sql.join(where, sql` and `)}`;
    // each sort key, then the key, so every row has one place
    const order = [
      ...query.sort.map((s) => {
        const at = valueOf(dialect, field(s.field));
        return dialect.order(at.value, s.dir);
      }),
      sql`${sql.ref(KEY_COLUMN)} asc`,
    ];
    const table = sql.table(query.table);
    const { db } = this.#scope;
    const rows = await sql<StoredRow>`select * from ${table} where ${condition} order by ${sql.join(order)} limit ${query.limit} offset ${query.offset}`.execute(db);
    const codec = new RowCodec(query.table, TABLE_DEFS[query.table], tableLayout(query.table), derivedOf(query.table));
    const items = rows.rows.map((row) => codec.decode(z.record(z.string(), CellSchema).parse(row)));
    if (query.count === false) return { items };
    const total = await sql`select count(*) as n from ${table} where ${condition}`.execute(db);
    return { items, total: Number(Count.parse(total.rows[0] ?? { n: 0 }).n) };
  }
}

