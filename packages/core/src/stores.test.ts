import { describe, expect, it } from 'vitest';
import { StoreDecl, StoreView, cellValue, isStoreBookkeeping, storeCell, storePlacementProblems, userTables } from './stores.ts';

describe('stores', () => {
  it('lists the tables worth showing: not SQLite\'s own, a vector table\'s shadow tables, or the store\'s bookkeeping', () => {
    expect(userTables([
      { name: 'notes', type: 'table', sql: 'CREATE TABLE notes (id text)' },
      { name: '_vec_note_text', type: 'table', sql: 'CREATE VIRTUAL TABLE _vec_note_text USING vec0(embedding float[3])' },
      { name: '_vec_note_text_chunks', type: 'table', sql: 'CREATE TABLE "_vec_note_text_chunks" (chunk_id integer)' },
      { name: '_vec_note_text_rowids', type: 'table', sql: 'CREATE TABLE "_vec_note_text_rowids" (rowid integer)' },
      { name: '_store_migrations', type: 'table', sql: 'CREATE TABLE _store_migrations (name text)' },
      { name: '_store_columns', type: 'table', sql: 'CREATE TABLE _store_columns (t text)' },
      { name: 'sqlite_sequence', type: 'table', sql: 'CREATE TABLE sqlite_sequence(name,seq)' },
      { name: 'notes_by_title', type: 'index', sql: 'CREATE INDEX notes_by_title ON notes (title)' },
      { name: 'authors', type: 'table', sql: 'CREATE TABLE authors (id text)' },
    ])).toEqual(['_vec_note_text', 'authors', 'notes']);
    expect(isStoreBookkeeping('_store_vectors')).toBe(true);
    expect(isStoreBookkeeping('store')).toBe(false);
  });

  it('refuses a placement on an engine the store does not accept', () => {
    const decl = StoreDecl.parse({ description: 'x', vectors: true, engines: ['postgres'] });
    expect(storePlacementProblems(decl, { placement: 'hub' })).toEqual(["This store runs only on postgres, so it can't be kept in the hub (SQLite)."]);
    expect(storePlacementProblems(decl, { placement: 'external', engine: 'postgres' })).toEqual([]);
    expect(storePlacementProblems(StoreDecl.parse({ description: 'x', vectors: true }), { placement: 'external', engine: 'sqlserver' })).toEqual([]);
  });

  it('sends a store cell as the wire carries it and reads it back: bytes as base64, a flag as 1 or 0, JSON as its text', () => {
    expect(storeCell(null)).toBeNull();
    expect(storeCell(undefined)).toBeNull();
    expect(storeCell('a')).toBe('a');
    expect(storeCell(4.5)).toBe(4.5);
    expect(storeCell(12n)).toBe(12);
    expect(storeCell(true)).toBe(1);
    expect(storeCell(false)).toBe(0);
    expect(storeCell({ tags: ['a'] })).toBe('{"tags":["a"]}');
    const bytes = new Uint8Array([0, 1, 254, 255]);
    const cell = storeCell(bytes);
    expect(cell).toEqual({ $bytes: 'AAH+/w==' });
    expect(cellValue(cell)).toEqual(bytes);
    expect(cellValue('a')).toBe('a');
    expect(cellValue(null)).toBeNull();
  });

  it('never carries an external connection in the admin view', () => {
    const view = StoreView.parse({
      system: 'notes', instance: 'main', decl: { description: 'x' }, holding: false,
      placement: { placement: 'external', engine: 'postgres', schema: 'notes', connection: 'postgres://u:secret@db/x' },
    });
    expect(JSON.stringify(view)).not.toContain('secret');
  });
});
