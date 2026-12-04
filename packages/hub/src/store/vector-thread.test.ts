/**
 * Vector searches on a database file run on a read-only connection in a thread of their own, find exactly what the
 * hub's own connection finds, keep the hub's event loop free meanwhile, and stay on the hub's connection inside a
 * transaction (where the thread can't see what isn't committed yet).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { IndexedKind } from '@fnloom/core';
import { memoryLog } from '../testing.ts';
import { openTestStore, tempDir } from './fixtures.ts';
import type { SqliteStore } from './sqlite.ts';

const EMBEDDER = 'embedder/thread';
const SIZE = 64;
const kinds: IndexedKind[] = ['context'];

/** A repeatable vector for a number. */
function vector(n: number): number[] {
  return Array.from({ length: SIZE }, (_, i) => Math.sin((n + 1) * (i + 1)));
}

const opened: Array<{ store: SqliteStore; dispose: () => void }> = [];
afterEach(async () => {
  for (const one of opened.splice(0)) { await one.store.close(); one.dispose(); }
});

/** A store on a file with `count` vectors. */
async function filled(count: number, thread: boolean): Promise<SqliteStore> {
  const temp = tempDir();
  const store = await openTestStore({ file: temp.file('hub.sqlite'), dimensions: { [EMBEDDER]: SIZE }, tuning: { FNLOOM_VECTOR_THREAD: thread }, log: memoryLog().log });
  opened.push({ store, dispose: temp.dispose });
  for (let from = 0; from < count; from += 500) {
    await store.vectors.upsert(EMBEDDER, Array.from({ length: Math.min(500, count - from) }, (_, i) => ({ kind: 'context' as const, key: `item/${String(from + i).padStart(6, '0')}`, vector: vector(from + i) })));
  }
  return store;
}

describe('vector search on a thread', () => {
  it('finds what the hub\'s own connection finds, with every filter', async () => {
    const threaded = await filled(1_200, true);
    const inline = await filled(1_200, false);
    const asks = [
      [vector(7), 10, { kinds }],
      [vector(300), 5, { prefix: 'item/0001' }],
      [vector(42), 3, { within: [{ kind: 'context' as const, key: 'item/000042' }, { kind: 'context' as const, key: 'item/000900' }] }],
      [vector(5), 4, { excludeKeys: ['item/000005'] }],
    ] as const;
    for (const [query, limit, where] of asks) {
      expect(await threaded.vectors.nearest(EMBEDDER, query, limit, where)).toEqual(await inline.vectors.nearest(EMBEDDER, query, limit, where));
    }
    expect((await threaded.vectors.nearest(EMBEDDER, vector(7), 1))[0]?.key).toBe('item/000007');
  });

  it('keeps the hub\'s event loop free while it searches many vectors', async () => {
    const store = await filled(20_000, true);
    await store.vectors.nearest(EMBEDDER, vector(1), 20);
    let ticks = 0;
    const ticker = setInterval(() => { ticks += 1; }, 1);
    const started = performance.now();
    const searches = await Promise.all(Array.from({ length: 8 }, (_, i) => store.vectors.nearest(EMBEDDER, vector(i * 11), 20)));
    const took = performance.now() - started;
    clearInterval(ticker);
    expect(searches.every((hits) => hits.length === 20)).toBe(true);
    // the timer kept firing while the thread searched: the loop was never held for the whole of it
    expect(ticks).toBeGreaterThan(Math.min(5, took / 20));
  });

  it('searches inside a transaction on the hub\'s connection, seeing what the transaction wrote', async () => {
    const store = await filled(100, true);
    const found = await store.tx(async (tx) => {
      await tx.vectors.upsert(EMBEDDER, [{ kind: 'context', key: 'item/new', vector: vector(10_000) }]);
      return tx.vectors.nearest(EMBEDDER, vector(10_000), 1);
    });
    expect(found[0]?.key).toBe('item/new');
  });
});
