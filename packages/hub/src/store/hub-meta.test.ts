/**
 * `_hub` bookkeeping on a real SQLite store: the data's generation only grows and refuses a hub too old to read it,
 * every version's starts are counted, and a data step runs once (unless it runs at every start), recorded with the
 * version that ran it, so a start doesn't rescan for work done long ago.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '../testing.ts';
import { dataStep, fnNamesStepId, runDataSteps } from './data-steps.ts';
import { openTestStore } from './fixtures.ts';
import { DataTooNewError, HubMeta, HUB_SCHEMA } from './hub-meta.ts';
import type { SqliteStore } from './sqlite.ts';

let store: SqliteStore;
let now = 1_000;
const clock = (): number => now;

beforeEach(async () => {
  store = await openTestStore();
  now = 1_000;
});
afterEach(async () => {
  await store.close();
});

/** The bookkeeping of a hub at a version. */
const metaAt = (version: string): HubMeta => new HubMeta(store.meta, { version, clock, log: memoryLog().log });

describe('the data generation', () => {
  it('is set on the first start, only raised later, and refuses a hub whose code is older than its minReader', async () => {
    const meta = metaAt('0.9.0');
    expect(await meta.schema()).toBeUndefined();
    await meta.assertReadable();
    await meta.recordStart({ epoch: 3, minReader: 2 });
    expect(await meta.schema()).toEqual({ epoch: 3, minReader: 2, at: 1_000, by: '0.9.0' });

    // an older hub starting on it later leaves it as it is, and reads it while its epoch is at least minReader
    const older = metaAt('0.8.2');
    await older.assertReadable({ epoch: 2 });
    now = 2_000;
    await older.recordStart({ epoch: 2, minReader: 1 });
    expect((await older.schema())?.epoch).toBe(3);

    // too old: it refuses, naming the version that changed the data
    await expect(older.assertReadable({ epoch: 1 })).rejects.toThrow(DataTooNewError);
    await expect(older.assertReadable({ epoch: 1 })).rejects.toThrow(/updated by a newer fnloom \(0\.9\.0/);
    expect(HUB_SCHEMA.epoch).toBeGreaterThanOrEqual(HUB_SCHEMA.minReader);
  });

  it('counts each version\'s starts and keeps the last one', async () => {
    await metaAt('0.8.2').recordStart();
    now = 2_000;
    await metaAt('0.8.2').recordStart();
    now = 3_000;
    await metaAt('0.9.0').recordStart();
    const facts = await metaAt('0.9.0').facts();
    expect(facts.lastVersion).toBe('0.9.0');
    expect(facts.versions).toEqual([
      { version: '0.8.2', firstAt: 1_000, lastAt: 2_000, starts: 2 },
      { version: '0.9.0', firstAt: 3_000, lastAt: 3_000, starts: 1 },
    ]);
  });
});

describe('data steps', () => {
  it('run once, recorded with the version that ran them; a step at every start runs each time', async () => {
    const ran: string[] = [];
    const steps = [
      dataStep({ id: 'demo.once', kind: 'data', since: '0.9.0' }, () => { ran.push('once'); return Promise.resolve(2); }),
      dataStep({ id: 'demo.every', kind: 'expand', since: '0.9.0', everyStart: true }, () => { ran.push('every'); return Promise.resolve(0); }),
    ];
    const log = memoryLog().log;
    expect(await runDataSteps(store, log, steps, { version: '0.9.0', clock })).toEqual({ 'demo.once': 2, 'demo.every': 0 });
    expect(await runDataSteps(store, log, steps, { version: '0.9.1', clock })).toEqual({ 'demo.every': 0 });
    expect(ran).toEqual(['once', 'every', 'every']);
    expect(await metaAt('0.9.1').ran('demo.once')).toMatchObject({ id: 'demo.once', kind: 'data', version: '0.9.0', changed: 2 });
    expect((await metaAt('0.9.1').facts()).steps.map((step) => step.id)).toEqual(['demo.every', 'demo.once']);
  });

  it('leave a step that fails unrecorded, so the next start runs it again', async () => {
    let fail = true;
    const steps = [dataStep({ id: 'demo.flaky', kind: 'data', since: '0.9.0' }, () => (fail ? Promise.reject(new Error('disk full')) : Promise.resolve(1)))];
    await expect(runDataSteps(store, memoryLog().log, steps, { version: '0.9.0', clock })).rejects.toThrow(/disk full/);
    expect(await metaAt('0.9.0').ran('demo.flaky')).toBeUndefined();
    fail = false;
    expect(await runDataSteps(store, memoryLog().log, steps, { version: '0.9.0', clock })).toEqual({ 'demo.flaky': 1 });
  });

  it('refuse two steps with one id', async () => {
    const step = dataStep({ id: 'demo.twice', kind: 'data', since: '0.9.0' }, () => Promise.resolve(0));
    await expect(runDataSteps(store, memoryLog().log, [step, step], { version: '0.9.0', clock })).rejects.toThrow(/two data steps are named demo.twice/);
  });

  it('run every time on a store that keeps no bookkeeping', async () => {
    let runs = 0;
    const bare = { meta: undefined };
    const steps = [dataStep({ id: 'demo.bare', kind: 'data', since: '0.9.0' }, () => { runs += 1; return Promise.resolve(0); })];
    await runDataSteps(bare, memoryLog().log, steps, { version: '0.9.0', clock });
    await runDataSteps(bare, memoryLog().log, steps, { version: '0.9.0', clock });
    expect(runs).toBe(2);
  });

  it('give the fn-names migration a new id when its renames or steps change', () => {
    const base = fnNamesStepId(new Map([['hub/a', 'hub/b']]), [{ name: 'one' }]);
    expect(base).toMatch(/^store\.fn-names\.[0-9a-f]{12}$/);
    expect(fnNamesStepId(new Map([['hub/a', 'hub/b']]), [{ name: 'one' }])).toBe(base);
    expect(fnNamesStepId(new Map([['hub/a', 'hub/c']]), [{ name: 'one' }])).not.toBe(base);
    expect(fnNamesStepId(new Map([['hub/a', 'hub/b']]), [{ name: 'one' }, { name: 'two' }])).not.toBe(base);
  });
});
