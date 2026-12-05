/**
 * An extension's own tables (`extension-tables.ts`): declared with a row schema, a key and indexes, made and upgraded by
 * `migrate`, read and written as a `Table` with the hub's filters, orders, cursors and totals, inside transactions too.
 */
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TABLE_NAMES } from './schema.ts';
import { openTestStore, tempDir, testDriver } from './fixtures.ts';
import { EXTENSION_TABLE_PREFIX, extensionTable } from './extension-tables.ts';
import { StoreError } from './errors.ts';
import type { DriverStore } from './driver-store.ts';
import { ReadCountingStore, memoryLog } from '../testing.ts';

const sqlite = testDriver().name === 'sqlite';

/** A word of an entry, the way an audit word index keeps it: keyed by word and entry, ordered by entry. */
const WordRow = z.object({ word: z.string(), entry: z.number().int(), at: z.number().int(), field: z.string().optional() });
const WORDS = extensionTable('example-audit', 'words', { row: WordRow, key: ['word', 'entry'], indexes: [['entry'], ['at']] });

/** The same table, a version later: a new field and a new index. */
const WordRowV2 = WordRow.extend({ weight: z.number().optional() });
const WORDS_V2 = extensionTable('example-audit', 'words', { row: WordRowV2, key: ['word', 'entry'], indexes: [['entry'], ['at'], ['weight', 'entry']] });

/** A table keyed by one field, with a JSON field and an index inside it. */
const Note = z.object({ id: z.string(), body: z.object({ kind: z.string(), text: z.string() }), at: z.number().int() });
const NOTES = extensionTable('example-audit', 'notes', { row: Note, key: ['id'], jsonIndexes: [{ column: 'body', path: '$.kind', then: ['at'] }] });

const dir = tempDir();
const stores: DriverStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

async function open(options: Parameters<typeof openTestStore>[0] = {}): Promise<DriverStore> {
  const store = await openTestStore({ tables: [WORDS, NOTES], ...options });
  stores.push(store);
  return store;
}

const word = (word: string, entry: number) => ({ word, entry, at: entry * 10 });

describe('extension tables', () => {
  it('are named for their extension, apart from every hub table', () => {
    expect(WORDS.name).toBe('x_example-audit_words');
    expect(TABLE_NAMES.filter((name) => name.startsWith(EXTENSION_TABLE_PREFIX))).toEqual([]);
  });

  it('refuse bad names and keys', () => {
    expect(() => extensionTable('Example', 'words', { row: WordRow, key: ['word'] })).toThrow(StoreError);
    expect(() => extensionTable('example', 'my_words', { row: WordRow, key: ['word'] })).toThrow(StoreError);
    expect(() => extensionTable('example', 'w'.repeat(60), { row: WordRow, key: ['word'] })).toThrow(/too long/);
    // a key field must be text or a number column, an index's columns scalar: refused by the types, and at run time
    // @ts-expect-error -- body is an object field
    expect(() => extensionTable('example', 'notes', { row: Note, key: ['body'] })).toThrow(/key field body/);
    // @ts-expect-error -- body is an object field
    expect(() => extensionTable('example', 'notes', { row: Note, key: ['id'], indexes: [['body']] })).toThrow(/index column body/);
  });

  it('write, read, filter, page, count, total and remove like a hub table', async () => {
    const store = await open();
    const words = store.extensionTable(WORDS);
    await words.putAll(Array.from({ length: 30 }, (_, i) => word(i % 2 === 0 ? 'apple' : 'banana', i)));
    await words.insert({ ...word('cherry', 99), field: 'detail' });
    await expect(words.insert(word('cherry', 99))).rejects.toMatchObject({ code: 'exists' });

    expect(await words.get({ word: 'cherry', entry: 99 })).toEqual({ ...word('cherry', 99), field: 'detail' });
    expect(await words.get({ word: 'cherry', entry: 98 })).toBeUndefined();
    expect(await words.count({ word: 'apple' })).toBe(15);
    expect(await words.totals({ where: { word: { in: ['apple', 'banana'] } }, sum: ['entry'], by: 'word' })).toEqual(expect.arrayContaining([
      { group: 'apple', count: 15, sums: { entry: 210 } }, { group: 'banana', count: 15, sums: { entry: 225 } },
    ]));

    // newest first, by cursor, a page at a time
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await words.find({ where: { word: 'banana', entry: { gte: 5 } }, order: [['entry', 'desc']], limit: 4, cursor });
      seen.push(...page.items.map((row) => row.entry));
      cursor = page.cursor;
    } while (cursor !== undefined);
    expect(seen).toEqual([29, 27, 25, 23, 21, 19, 17, 15, 13, 11, 9, 7, 5]);

    expect(await words.update({ word: 'cherry', entry: 99 }, { field: 'name' })).toMatchObject({ field: 'name' });
    await expect(words.update({ word: 'cherry', entry: 99 }, { entry: 100 })).rejects.toMatchObject({ code: 'key-change' });
    // @ts-expect-error -- an entry is a number
    await expect(words.put({ word: 'cherry', entry: 'x', at: 1 })).rejects.toMatchObject({ code: 'invalid-row' });
    expect(await words.remove({ word: 'cherry', entry: 99 })).toBe(true);
    expect(await words.removeWhere({ word: 'apple', entry: { lt: 10 } })).toBe(5);
    expect(await words.count()).toBe(25);
  });

  it('a one-field key is read by its value', async () => {
    const store = await open();
    const notes = store.extensionTable(NOTES);
    await notes.put({ id: 'n1', body: { kind: 'memo', text: 'hello' }, at: 1 });
    expect(await notes.get('n1')).toEqual({ id: 'n1', body: { kind: 'memo', text: 'hello' }, at: 1 });
  });

  it('are refused when not declared', async () => {
    const store = await open({ tables: [WORDS] });
    expect(() => store.extensionTable(NOTES)).toThrow(/isn't declared/);
  });

  it('refuse two declarations of one name', async () => {
    await expect(openTestStore({ tables: [WORDS, WORDS_V2] })).rejects.toThrow(/declared twice/);
  });

  it('roll back with the transaction they are written in, with the hub tables', async () => {
    const store = await open();
    await expect(store.tx(async (tx) => {
      await tx.extensionTable(WORDS).put(word('apple', 1));
      await tx.table('extensionRows').put({ extension: 'example-audit', collection: 'state', id: 'mark', at: 1, data: {} });
      expect(await tx.extensionTable(WORDS).count()).toBe(1);
      throw new Error('stop');
    })).rejects.toThrow('stop');
    expect(await store.extensionTable(WORDS).count()).toBe(0);
    expect(await store.table('extensionRows').count()).toBe(0);
    await store.tx(async (tx) => { await tx.extensionTable(WORDS).put(word('apple', 1)); });
    expect(await store.extensionTable(WORDS).count()).toBe(1);
  });

  it('count reads under their name in a ReadCountingStore', async () => {
    const store = new ReadCountingStore(await open());
    await store.extensionTable(WORDS).putAll([word('apple', 1), word('apple', 2), word('pear', 3)]);
    await store.extensionTable(WORDS).find({ where: { word: 'apple' }, limit: 10 });
    expect(store.read(WORDS.name)).toBe(2);
  });

  it('gain columns and indexes when migrated again, keeping their rows', async () => {
    const file = dir.file('upgrade.db');
    const log = memoryLog();
    const first = await open({ file, tables: [WORDS] });
    await first.extensionTable(WORDS).putAll([word('apple', 1), word('pear', 2)]);
    await first.close();
    stores.splice(0);

    const second = await open({ file, tables: [WORDS_V2], log: log.log });
    const words = second.extensionTable(WORDS_V2);
    expect(await words.get({ word: 'apple', entry: 1 })).toEqual(word('apple', 1));
    await words.put({ ...word('plum', 3), weight: 2 });
    expect((await words.find({ where: { weight: { gte: 1 } }, order: [['weight', 'asc']], limit: 5 })).items.map((row) => row.word)).toEqual(['plum']);
    expect(log.records.find((record) => record.msg === 'store.table.migrated' && record['table'] === WORDS.name)).toMatchObject({
      added: ['weight'], indexesCreated: [`ix_${WORDS.name}__weight__entry`],
    });
    // migrated once, nothing changes the next time
    await second.migrate();
    expect(log.records.filter((record) => record.msg === 'store.table.migrated' && record['table'] === WORDS.name)).toHaveLength(1);
  });

  it.runIf(sqlite)('are made with their indexes, JSON ones too, which the filters use', async () => {
    const file = dir.file('plans.db');
    const store = await open({ file });
    await store.extensionTable(NOTES).put({ id: 'n1', body: { kind: 'memo', text: 'hello' }, at: 1 });
    const db = new Database(file, { readonly: true });
    try {
      const indexes = db.prepare('select name from sqlite_master where type = \'index\' and tbl_name = ?').all(WORDS.name).map((row) => z.object({ name: z.string() }).parse(row).name);
      expect(indexes).toEqual(expect.arrayContaining([`ix_${WORDS.name}__entry`, `ix_${WORDS.name}__at`]));
      const plan = (statement: string): string => db.prepare(`explain query plan ${statement}`).all().map((row) => z.object({ detail: z.string() }).parse(row).detail).join(' | ');
      expect(plan(`select * from "${NOTES.name}" where json_extract("body", '$.kind') = 'memo' order by "at" desc limit 10`)).toMatch(new RegExp(`USING INDEX ix_${NOTES.name}__body\\.kind__at_[0-9a-f]{8}`));
      expect(plan(`select * from "${WORDS.name}" where "entry" > 5 order by "entry" limit 10`)).toContain(`ix_${WORDS.name}__entry`);
      // kept in key order with no rowid: the key is stored once, not again in an index of its own
      const made = z.object({ sql: z.string() }).parse(db.prepare('select sql from sqlite_master where name = ?').get(WORDS.name)).sql;
      expect(made.toLowerCase()).toContain('without rowid');
      expect(db.prepare("select name from sqlite_master where type = 'index' and tbl_name = ? and name like 'sqlite_autoindex%'").all(WORDS.name)).toEqual([]);
      expect(plan(`select * from "${WORDS.name}" where "_key" = 'x'`)).toContain('PRIMARY KEY');
    } finally {
      db.close();
    }
  });
});
