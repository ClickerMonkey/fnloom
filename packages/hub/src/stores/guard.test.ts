import { describe, expect, it } from 'vitest';
import { statementProblem, statementWords } from './guard.ts';

describe('the store statement guard', () => {
  it('lets the statements Kysely writes through', () => {
    for (const ok of [
      'create table if not exists "notes" ("id" text primary key, "title" text not null)',
      'create virtual table "_vec_note_text" using vec0(key text primary key, embedding float[3] distance_metric=cosine)',
      'insert into "notes" ("id", "title") values (?, ?)',
      'select "id", "title" from "notes" where "id" in (?, ?) order by "title"',
      'update "notes" set "title" = ? where "id" = ?',
      'delete from "notes" where "id" = ?',
      'alter table "notes" add column "tags" text',
      'drop table if exists "notes"',
      'with recent as (select * from notes) select * from recent',
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%'",
      "select * from pragma_table_info('notes')",
      'pragma table_info(notes)',
      'pragma foreign_keys = on',
      'PRAGMA user_version',
      'explain query plan select * from notes',
    ]) { expect(statementProblem(ok), ok).toBeUndefined(); }
  });

  it('refuses what could reach past the store file or take its transaction', () => {
    const refused: Array<[string, RegExp]> = [
      ["attach database '/etc/passwd' as p", /ATTACH/],
      ['  /* hidden */ ATTACH \'x.db\' AS x', /ATTACH/],
      ['detach database p', /DETACH/],
      ["vacuum into '/tmp/copy.db'", /VACUUM/],
      ['vacuum', /VACUUM/],
      ["select load_extension('evil')", /load_extension/],
      ['select LOAD_EXTENSION ( \'evil\' )', /load_extension/],
      ['begin', /storeBegin/],
      ['begin immediate', /storeBegin/],
      ['commit', /storeCommit/],
      ['end transaction', /storeCommit/],
      ['rollback', /storeRollback/],
      ['savepoint s1', /savepoints/],
      ['release s1', /savepoints/],
      ['pragma journal_mode = delete', /journal_mode can't be set/],
      ['pragma writable_schema = on', /writable_schema/],
      ['pragma main.synchronous = off', /synchronous/],
      ['pragma database_list', /database_list isn't one/],
      ["explain attach 'x' as y", /ATTACH/],
      ['   ', /empty/],
    ];
    for (const [text, why] of refused) { expect(statementProblem(text), text).toMatch(why); }
  });

  it('reads over empty statements and comments before the start word, and refuses more than one statement', () => {
    const refused: Array<[string, RegExp]> = [
      ["; attach 'x.db' as x", /ATTACH/],
      [";attach 'x.db' as x", /ATTACH/],
      [";;vacuum into '/tmp/copy.db'", /VACUUM/],
      [';begin', /storeBegin/],
      [';commit', /storeCommit/],
      [';rollback', /storeRollback/],
      [';pragma writable_schema=on', /writable_schema/],
      ["/*c*/attach 'x.db' as x", /ATTACH/],
      ["--x\nattach 'x.db' as x", /ATTACH/],
      ["select 1; attach 'x.db' as x", /one statement/],
      ['select 1; select 2', /one statement/],
      [';', /empty/],
    ];
    for (const [text, why] of refused) { expect(statementProblem(text), text).toMatch(why); }
    expect(statementProblem('select 1;')).toBeUndefined();
    expect(statementProblem("select ';attach' from notes;")).toBeUndefined();
  });

  it('reads over strings, quoted names and comments', () => {
    expect(statementProblem("select 'attach database x', \"vacuum\", [begin] from notes -- load_extension")).toBeUndefined();
    expect(statementWords("select 'it''s', x from t")).toEqual(['select', '<string>', ',', 'x', 'from', 't']);
  });
});
