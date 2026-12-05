/**
 * Indexes on values inside JSON columns (`TABLE_JSON_INDEXES`, `JsonIndex`): migrate makes each on exactly the SQL the
 * driver's `jsonValue` writes for its path, so the list filters on those fields (the context the hub made from a
 * resource, its `/commands`, the items that inject) find their rows through the index instead of parsing every row's
 * JSON. The statements checked here are the ones the lists build (`filterSql` over `jsonValue`), compiled as SQLite runs them.
 */
import Database from 'better-sqlite3';
import { type Filter } from '@fnloom/core';
import { type RawBuilder, type SqlBool, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openTestStore, tempDir, testDriver } from './fixtures.ts';
import { filterSql } from './lists.ts';
import { openKysely } from './sqlite-connection.ts';
import { SQLITE_SQL } from './sqlite-sql.ts';
import { TABLE_JSON_INDEXES, TABLE_INDEXES, TABLE_NAMES, indexName, tableIndexes } from './schema.ts';
import { fitName } from './migrate.ts';
import type { Db } from './db.ts';

const sqlite = testDriver().name === 'sqlite';
const dir = tempDir();
let db: Database.Database;
let kysely: Db;

/** Context rows as a hub holds them: mostly memories, a few made from resources, a few `/commands` and injecting items. */
const SEEDED = 20_000;

beforeAll(async () => {
  if (!sqlite) return;
  const file = dir.file('json.db');
  const made = await openTestStore({ file });
  await made.close();
  // rows written straight into the table (the plans need only their columns), then the store opened again so its
  // migrate gathers the planner's statistics, as a hub's start does
  const seed = new Database(file);
  const insert = seed.prepare('insert into "context" ("_key", "name", "system", "origin", "decl") values (?, ?, ?, ?, ?)');
  seed.transaction(() => {
    for (let i = 0; i < SEEDED; i++) {
      const name = `hub/item-${String(i).padStart(6, '0')}`;
      const origin = i % 100 === 0 ? { type: 'resource', uri: `notes/${i % 40}.md` } : i % 3 === 0 ? { type: 'memory' } : undefined;
      const decl = { ...(i % 500 === 0 ? { command: { name: `c${i}`, args: [] } } : {}), ...(i % 700 === 0 ? { inject: { when: 'always' } } : {}) };
      insert.run(name, name, i < SEEDED * 0.9 ? 'hub' : `crm${i % 7}`, origin === undefined ? null : JSON.stringify(origin), JSON.stringify(decl));
    }
  })();
  seed.close();
  const again = await openTestStore({ file });
  await again.close();
  db = new Database(file);
  kysely = openKysely(db);
});
afterAll(async () => {
  if (sqlite) {
    await kysely.destroy();
    if (db.open) db.close();
  }
  dir.dispose();
});

const Detail = z.object({ detail: z.string() });
const Name = z.object({ name: z.string() });

/** A list filter on a JSON field as the lists write it (`filterSql` over the driver's `jsonValue`). */
function jsonFilter(column: string, path: string, filter: Filter): RawBuilder<SqlBool> {
  return filterSql(SQLITE_SQL, { value: SQLITE_SQL.jsonValue(sql`${sql.ref(column)}`, path), json: true }, filter);
}

/** SQLite's plan for a `context` list read (in key order, a page of 500) with these conditions. */
function plan(...conditions: Array<RawBuilder<SqlBool>>): string {
  const compiled = sql`select * from "context" where ${sql.join(conditions, sql` and `)} order by "_key" asc limit 500`.compile(kysely);
  return db.prepare(`explain query plan ${compiled.sql}`).all(...compiled.parameters).map((row) => Detail.parse(row).detail).join(' | ');
}

/** The made reads find their rows by the origin's uri or by the hub's own items' origin type, whichever the statistics say is fewer. */
const MADE = /INDEX ix_context__system__origin\.(uri|type)_/;

const hubOwn = sql<SqlBool>`${sql.ref('system')} = ${'hub'}`;

describe('index names', () => {
  it('every hub index keeps its name (none is long enough to be cut)', () => {
    for (const name of TABLE_NAMES) for (const columns of tableIndexes(name)) expect(fitName(indexName(name, columns))).toBe(indexName(name, columns));
    expect(Object.keys(TABLE_INDEXES).length).toBeGreaterThan(0);
  });

  it('a long name is cut and ends with a hash of the whole', () => {
    const long = `ix_${'x'.repeat(80)}`;
    expect(fitName(long)).toHaveLength(63);
    expect(fitName(long)).not.toBe(fitName(`${long}y`));
  });
});

describe.runIf(sqlite)('JSON indexes', () => {
  it('are made for every declared path, only over the rows that hold a value', () => {
    const made = db.prepare(`select name, sql from sqlite_master where type = 'index' and tbl_name = 'context' and sql like '%json_extract%'`).all()
      .map((row) => z.object({ name: z.string(), sql: z.string() }).parse(row));
    expect(made).toHaveLength(TABLE_JSON_INDEXES.context?.length ?? 0);
    for (const index of made) expect(index.sql).toMatch(/where \(json_extract\("(origin|decl)", '\$\.\w+'\)\) is not null$/);
  });

  it.each([
    // `madeItems`: the hub's own items, by origin
    ['context made from one resource', [hubOwn, jsonFilter('origin', '$.type', { field: 'originType', op: 'is', value: 'resource' }), jsonFilter('origin', '$.uri', { field: 'originUri', op: 'is', value: 'notes/1.md' })], MADE],
    ['context made from some resources', [hubOwn, jsonFilter('origin', '$.type', { field: 'originType', op: 'is', value: 'resource' }), jsonFilter('origin', '$.uri', { field: 'originUri', op: 'in', values: ['notes/1.md', 'notes/2.md'] })], MADE],
    ['every item the hub made', [hubOwn, jsonFilter('origin', '$.type', { field: 'originType', op: 'notEmpty' })], /INDEX ix_context__system__origin\.type_/],
    ['the /commands', [hubOwn, jsonFilter('origin', '$.type', { field: 'originType', op: 'notEmpty' }), jsonFilter('decl', '$.command', { field: 'command', op: 'notEmpty' })], /INDEX ix_context__system__decl\.command_/],
    // `injecting`: the items that inject, after the last page's name
    ['the items that inject', [jsonFilter('decl', '$.inject', { field: 'inject', op: 'notEmpty' }), sql<SqlBool>`${sql.ref('name')} > ${'hub/item-000100'}`], /INDEX ix_context__decl\.inject_/],
  ] as const)('%s: the list read uses its index', (_what, conditions, index) => {
    const found = plan(...conditions);
    expect(found).toMatch(index);
    expect(found).not.toContain('sqlite_autoindex');
  });

  it('without the index the same read walks every row', () => {
    const name = db.prepare(`select name from sqlite_master where type = 'index' and name like 'ix_context__decl.inject_%'`).all().map((row) => Name.parse(row).name)[0];
    expect(name).toBeDefined();
    db.exec('begin');
    try {
      db.exec(`drop index "${String(name)}"`);
      expect(plan(jsonFilter('decl', '$.inject', { field: 'inject', op: 'notEmpty' }))).toMatch(/SCAN context/);
    } finally {
      db.exec('rollback');
    }
  });

  it('the path is a constant in the SQL (a bound path never matches an index)', () => {
    const compiled = sql`select ${SQLITE_SQL.jsonValue(sql`${sql.ref('decl')}`, '$.inject')}`.compile(kysely);
    expect(compiled.sql).toBe(`select json_extract("decl", '$.inject')`);
    expect(compiled.parameters).toEqual([]);
    // anything but plain dotted names stays bound
    const odd = sql`select ${SQLITE_SQL.jsonValue(sql`${sql.ref('decl')}`, "$.a'b")}`.compile(kysely);
    expect(odd.parameters).toEqual(["$.a'b"]);
  });
});
