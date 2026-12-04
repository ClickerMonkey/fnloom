/**
 * The work backend over a store with the system, on real SQLite (better-sqlite3 with sqlite-vec) in a temporary
 * folder: every shared check (`WORK_BACKEND_CHECKS`, `@ayepi/sqlite`'s queue and store semantics and the work engine
 * end to end), expired keys swept, and pending work still there after the store is closed and opened again.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLocalStore, type StoreConnection } from './engines.ts';
import { systemStore } from './keeper.ts';
import { runMigrations } from './migrations.ts';
import { CheckClock, WORK_BACKEND_CHECKS } from './work-checks.ts';
import { storeWorkBackend, workMigrations } from './work.ts';

let dir: string;
let connection: StoreConnection;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'harness-work-'));
  connection = await openLocalStore(dir, Date.now);
  await runMigrations(connection, workMigrations());
});
afterAll(async () => {
  await connection.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

describe('storeWorkBackend with the system (SQLite)', () => {
  for (const check of WORK_BACKEND_CHECKS) {
    it(check.name, () => check.run((options) => storeWorkBackend(systemStore(connection.db, connection.place), options)));
  }

  it('sweeps expired keys every N writes', async () => {
    const clock = new CheckClock();
    const backend = storeWorkBackend(systemStore(connection.db, connection.place), { now: clock.now, sweepEvery: 2 });
    await backend.store.set('sweep:old', 'x', 10);
    clock.advance(20);
    await backend.store.set('sweep:kept', 'v');
    const left = await connection.db.selectFrom('work_kv').select('key').where('key', 'like', 'sweep:%').execute();
    expect(left).toEqual([{ key: 'sweep:kept' }]);
  });

  it('keeps pending work and leases across a close and an open of the store', async () => {
    const clock = new CheckClock();
    const before = storeWorkBackend(systemStore(connection.db, connection.place), { now: clock.now, queue: { name: 'restart' } });
    await before.queue.push('waiting', { delay: 1_000 });
    await before.queue.push('running');
    expect((await before.queue.pop(5, 500)).map((p) => p.body)).toEqual(['running']);
    await connection.close();
    connection = await openLocalStore(dir, Date.now);
    await runMigrations(connection, workMigrations());
    const after = storeWorkBackend(systemStore(connection.db, connection.place), { now: clock.now, queue: { name: 'restart' } });
    clock.advance(1_000);
    // the lease of the worker that went away lapsed: its item is redelivered as attempt 2
    expect((await after.queue.pop(5, 500)).map((p) => [p.body, p.attempt])).toEqual([['waiting', 1], ['running', 2]]);
  });

  it('names its migrations under the id it is given', () => {
    expect(workMigrations('002-work').map((m) => m.id)).toEqual(['002-work-001-tables']);
    expect(workMigrations().map((m) => m.checksum)).toEqual(workMigrations('x').map((m) => m.checksum));
  });
});
