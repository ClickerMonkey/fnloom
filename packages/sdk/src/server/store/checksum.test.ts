import { describe, expect, it } from 'vitest';
import { checksumTokens, migrationChecksum } from './checksum.ts';

describe('migration checksums', () => {
  it('ignore whitespace, comments, semicolons, trailing commas and quote style', () => {
    const a = `async (db) => {
      // make the notes table
      await db.schema.createTable('notes').addColumn('id', 'text', (c) => c.primaryKey()).execute();
    }`;
    const b = 'async (db) => { /* notes */ await db.schema.createTable("notes")\n.addColumn("id", "text", (c) => c.primaryKey(),).execute() }';
    expect(migrationChecksum(a)).toBe(migrationChecksum(b));
  });

  it('ignore what a bundler renames: free names', () => {
    const source = 'async (db) => { await sql`create index x on notes (title)`.execute(db); await t.json(); }';
    const bundled = 'async (db2) => { await sql$1`create index x on notes (title)`.execute(db2); await t$2.json(); }';
    expect(migrationChecksum(source)).toBe(migrationChecksum(bundled));
  });

  it('count numbers by value', () => {
    expect(migrationChecksum('(db) => db.vectors.create("a", { dimensions: 1_024 })')).toBe(migrationChecksum('(db) => db.vectors.create("a", { dimensions: 1024 })'));
  });

  it('change with what the migration does: a table, a column, a type, a method or a size', () => {
    const base = migrationChecksum('(db) => db.schema.createTable("notes").addColumn("id", "text").execute()');
    for (const changed of [
      '(db) => db.schema.createTable("note").addColumn("id", "text").execute()',
      '(db) => db.schema.createTable("notes").addColumn("key", "text").execute()',
      '(db) => db.schema.createTable("notes").addColumn("id", "integer").execute()',
      '(db) => db.schema.alterTable("notes").addColumn("id", "text").execute()',
    ]) { expect(migrationChecksum(changed)).not.toBe(base); }
    expect(migrationChecksum('(db) => db.vectors.create("a", { dimensions: 1024 })')).not.toBe(migrationChecksum('(db) => db.vectors.create("a", { dimensions: 768 })'));
  });

  it('reads template text and the code inside it', () => {
    expect(checksumTokens('sql`a ${x.y} b`')).toEqual(['name', 's:"a "', '${', 'name', '.', 'p:y', '}', 's:" b"']);
  });

  it('reads a regular expression as one token, so a quote inside it starts no string', () => {
    expect(checksumTokens("(db) => /'/.test(x) && db.go('a')")).toEqual(['(', 'name', ')', '=', '>', "r:/'/", '.', 'p:test', '(', 'name', ')', '&', '&', 'name', '.', 'p:go', '(', 's:"a"', ')']);
    expect(checksumTokens('a / b / c')).toEqual(['name', '/', 'name', '/', 'name']);
    expect(migrationChecksum("(db) => db.go(/x/g, 'a')")).not.toBe(migrationChecksum("(db) => db.go(/y/g, 'a')"));
  });

  it('takes a function as well as its text', () => {
    const up = async (): Promise<void> => { await Promise.resolve(); };
    expect(migrationChecksum(up)).toMatch(/^[0-9a-f]{64}$/);
  });
});
