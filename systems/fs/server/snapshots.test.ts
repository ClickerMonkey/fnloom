/**
 * Undo snapshots: copies kept as files by hash, their index in memory or in fs's store (a real SQLite store from the
 * SDK's `testStore`, migrated with `fsMigrations`). Pruning by `perFile` and `totalMb` works from either index; a new
 * fs on the same store goes on from it; an older fs's `index.json` comes into the store once and is renamed, and with
 * none, copies already in the folder count as taken when they were written.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { contentHash } from '@fnloom/sdk/server';
import { testStore } from '@fnloom/sdk/server/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiskSnapshots, LEGACY_INDEX, StoreSnapshotIndex, fsMigrations, pruned, type Kept } from './snapshots.ts';
import { tempFolder } from './testing.ts';

const text = (value: string) => new TextEncoder().encode(value);
const MB = 1024 * 1024;

describe('undo snapshots', () => {
  let tmp: Awaited<ReturnType<typeof tempFolder>>;
  let store: Awaited<ReturnType<typeof testStore>>;
  beforeEach(async () => {
    tmp = await tempFolder();
    store = await testStore(fsMigrations);
  });
  afterEach(async () => {
    await store.close();
    await tmp.cleanup();
  });

  /** A store index on the test's store, handed it at once. */
  async function storeIndex(folder: string): Promise<StoreSnapshotIndex> {
    const index = new StoreSnapshotIndex({ folder });
    await index.attach(store.store);
    return index;
  }

  it('keeps the newest copies of each file and deletes the rest, and a new fs on the store goes on from its index', async () => {
    let now = 0;
    const folder = `${tmp.path}/s`;
    const snapshots = new DiskSnapshots(folder, () => ({ perFile: 2, totalMb: 100 }), () => (now += 1), await storeIndex(folder));
    const refs = [];
    for (const n of [1, 2, 3]) { refs.push(await snapshots.save(text(`a${n}`), 'text/plain', '/r/a.txt')); }
    const other = await snapshots.save(text('b1'), 'text/plain', '/r/b.txt');
    expect(await snapshots.load(refs[0] ?? other)).toBeUndefined();
    expect(new TextDecoder().decode(await snapshots.load(refs[2] ?? other))).toBe('a3');
    expect(await snapshots.load(other)).toBeDefined();
    expect((await readdir(folder)).sort()).toEqual([refs[1]?.hash, refs[2]?.hash, other.hash].sort());
    // the index is in the store, not beside the copies
    expect(existsSync(`${folder}/${LEGACY_INDEX}`)).toBe(false);
    const again = new DiskSnapshots(folder, () => ({ perFile: 2, totalMb: 100 }), () => (now += 1), await storeIndex(folder));
    await again.save(text('a4'), 'text/plain', '/r/a.txt');
    expect(await again.load(refs[1] ?? other)).toBeUndefined();
    expect((await (await storeIndex(folder)).list()).map((entry) => [entry.path, entry.at])).toEqual([['/r/a.txt', 3], ['/r/b.txt', 4], ['/r/a.txt', 5]]);
  });

  it('keeps one row for the same bytes taken again of one file, moved to the newest', async () => {
    let now = 0;
    const folder = `${tmp.path}/s`;
    const index = await storeIndex(folder);
    const snapshots = new DiskSnapshots(folder, () => ({ perFile: 5, totalMb: 100 }), () => (now += 1), index);
    await snapshots.save(text('same'), 'text/plain', '/r/a.txt');
    await snapshots.save(text('else'), 'text/plain', '/r/b.txt');
    await snapshots.save(text('same'), 'text/plain', '/r/a.txt');
    expect((await index.list()).map((entry) => [entry.path, entry.at])).toEqual([['/r/b.txt', 2], ['/r/a.txt', 3]]);
  });

  it('drops the oldest copies once all of them use more than the total, counting copies from before the index', async () => {
    const folder = `${tmp.path}/s`;
    await mkdir(folder, { recursive: true });
    const old = new Uint8Array(700 * 1024).fill(1);
    await writeFile(`${folder}/${contentHash(old)}`, old);
    const snapshots = new DiskSnapshots(folder, () => ({ perFile: 20, totalMb: 1 }), Date.now, await storeIndex(folder));
    const ref = await snapshots.save(new Uint8Array(700 * 1024).fill(2), 'application/octet-stream', '/r/big.bin');
    expect(await readdir(folder)).toEqual(expect.arrayContaining([ref.hash]));
    expect(await readdir(folder)).not.toContain(contentHash(old));
  });

  it('prunes by the same rules with an index in memory', async () => {
    let now = 0;
    const snapshots = new DiskSnapshots(`${tmp.path}/m`, () => ({ perFile: 1, totalMb: 100 }), () => (now += 1));
    const first = await snapshots.save(text('one'), 'text/plain', '/r/a.txt');
    const second = await snapshots.save(text('two'), 'text/plain', '/r/a.txt');
    expect(await snapshots.load(first)).toBeUndefined();
    expect(await snapshots.load(second)).toBeDefined();
  });

  it('brings an older fs\'s index.json into the store once, renames it, and prunes on from it', async () => {
    const folder = `${tmp.path}/s`;
    await mkdir(folder, { recursive: true });
    const copies = ['v1', 'v2', 'w1'].map((value) => ({ value, hash: contentHash(text(value)) }));
    for (const copy of copies) { await writeFile(`${folder}/${copy.hash}`, copy.value); }
    const legacy: Kept[] = [
      { hash: copies[0]?.hash ?? '', path: '/r/v.txt', size: 2, at: 10 },
      { hash: copies[2]?.hash ?? '', path: '/r/w.txt', size: 2, at: 11.5 },
      { hash: copies[1]?.hash ?? '', path: '/r/v.txt', size: 2, at: 12 },
    ];
    await writeFile(`${folder}/${LEGACY_INDEX}`, JSON.stringify(legacy));
    const index = await storeIndex(folder);
    expect(existsSync(`${folder}/${LEGACY_INDEX}`)).toBe(false);
    expect(existsSync(`${folder}/${LEGACY_INDEX}.imported`)).toBe(true);
    expect((await index.list()).map((entry) => [entry.path, entry.hash, entry.at])).toEqual([
      ['/r/v.txt', copies[0]?.hash, 10], ['/r/w.txt', copies[2]?.hash, 12], ['/r/v.txt', copies[1]?.hash, 12],
    ]);
    // the next save prunes from the imported entries: v.txt keeps its newest two
    let now = 100;
    const snapshots = new DiskSnapshots(folder, () => ({ perFile: 2, totalMb: 100 }), () => (now += 1), index);
    await snapshots.save(text('v3'), 'text/plain', '/r/v.txt');
    expect(existsSync(`${folder}/${copies[0]?.hash ?? ''}`)).toBe(false);
    expect(existsSync(`${folder}/${copies[1]?.hash ?? ''}`)).toBe(true);
    // a later start finds no index.json and leaves the store's rows as they are
    expect((await (await storeIndex(folder)).list())).toHaveLength(3);
  });

  it('holds a save that comes before the store is handed over, and refuses one past its wait', async () => {
    const folder = `${tmp.path}/s`;
    const index = new StoreSnapshotIndex({ folder });
    const snapshots = new DiskSnapshots(folder, undefined, Date.now, index);
    const saving = snapshots.save(text('early'), 'text/plain', '/r/e.txt');
    await index.attach(store.store);
    expect(await snapshots.load(await saving)).toBeDefined();
    const never = new DiskSnapshots(folder, undefined, Date.now, new StoreSnapshotIndex({ folder, wait: 10 }));
    await expect(never.save(text('late'), 'text/plain', '/r/l.txt')).rejects.toThrow(/not ready yet/);
  });

  it('always keeps the newest copy, even one over the total', () => {
    const big = { hash: 'a'.repeat(64), path: '/r/x', size: 3 * MB, at: 1 };
    expect(pruned([big], { perFile: 1, totalMb: 1 })).toEqual([big]);
  });

  it('lists copies already in the folder as taken when they were written, oldest first', async () => {
    const folder = `${tmp.path}/s`;
    await mkdir(folder, { recursive: true });
    const a = text('older');
    const b = text('newer');
    await writeFile(`${folder}/${contentHash(a)}`, a);
    await writeFile(`${folder}/${contentHash(b)}`, b);
    await utimes(`${folder}/${contentHash(a)}`, new Date(1_000_000), new Date(1_000_000));
    await utimes(`${folder}/${contentHash(b)}`, new Date(2_000_000), new Date(2_000_000));
    expect((await (await storeIndex(folder)).list()).map((entry) => [entry.hash, entry.path, entry.at])).toEqual([[contentHash(a), '', 1_000_000], [contentHash(b), '', 2_000_000]]);
  });
});
