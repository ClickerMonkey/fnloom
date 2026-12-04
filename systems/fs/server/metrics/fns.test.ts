/**
 * The metrics fns through fs's implementation (`createFsImpl` with machine metrics over a fake OS and a real SQLite
 * store): recording follows the config (`started`, `configured`), the samples reach the store once per `syncEvery`,
 * `fs/metrics_list` names every metric with its unit and span, `fs/metrics_read` expands `*` and picks its step from
 * the timeframe, `fs/machine_now` gives the latest sample and the ones since, and `fs/processes` is for admins and
 * refused while recording is off. Also the contract: every metrics fn is a free read in the machine group.
 */
import { createDefaultResourceRegistry } from '@aeye/resources/default';
import type { TypesOf } from '@fnloom/sdk';
import { storeTables } from '@fnloom/sdk/server';
import { testStore } from '@fnloom/sdk/server/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fs } from '../../shared/index.ts';
import { AeyeDocuments } from '../documents.ts';
import { fsEnv } from '../env.ts';
import { createFsImpl, type FsServer } from '../impl.ts';
import type { FsConfig } from '../index.ts';
import { DiskSnapshots, fsMigrations } from '../snapshots.ts';
import { FakeChanges, FakeGit, FakeOpener, FakeRestarter, FakeShell, NO_IGNORES, configFor, doneResult, failure, fnCtx, memoryState, systemCtx, tempFolder } from '../testing.ts';
import { MachineMetrics } from './index.ts';
import type { MetricTables } from './rrd.ts';
import { FakeOs, FakeTimers } from './testing.ts';

type Fns = typeof fs.defs.fns;
const none = () => ({ handlers: {}, progress: { type: 'none' as const }, fns: {}, form: undefined, state: memoryState() });
const MINUTE = 60_000;

describe('the metrics fns', () => {
  let tmp: Awaited<ReturnType<typeof tempFolder>>;
  let store: Awaited<ReturnType<typeof testStore>>;
  let clock: { now: number };
  let os: FakeOs;
  let timers: FakeTimers;
  let metrics: MachineMetrics;
  let server: FsServer;
  let config: FsConfig;

  beforeEach(async () => {
    tmp = await tempFolder();
    store = await testStore(fsMigrations);
    clock = { now: Date.parse('2026-11-28T12:00:00Z') };
    os = new FakeOs('linux');
    os.files.set('/proc/net/dev', 'h\nh\n  eth0: 1000 0 0 0 0 0 0 0 500 0 0 0 0 0 0 0');
    os.spaces.set('/', { total: 5e11, free: 2e11 });
    timers = new FakeTimers(clock);
    metrics = new MachineMetrics({ os, now: () => clock.now, timers });
    server = createFsImpl({
      settings: fsEnv.parse(), shell: new FakeShell(), opener: new FakeOpener(), restarter: new FakeRestarter(), git: new FakeGit(new Map()),
      snapshots: new DiskSnapshots(`${tmp.path}/snapshots`), documents: new AeyeDocuments(createDefaultResourceRegistry()),
      watch: () => () => undefined, changes: new FakeChanges(), ignores: NO_IGNORES, now: () => clock.now, baseEnv: {}, metrics,
    });
    config = { ...configFor(tmp.path), metrics: { record: true, syncEvery: 2 * MINUTE } };
  });
  afterEach(async () => {
    await metrics.stop();
    await store.close();
    await tmp.cleanup();
  });

  /** Start fs with a config, handing it the test's store as `serve` would. */
  async function start(with_: FsConfig): Promise<void> {
    await server.impl.lifecycle?.started?.({ ...systemCtx({ config: with_ }), store: store.store });
  }

  /** Sample `n` times, 5 seconds apart, with the CPU busy at `busy` %. */
  async function sample(n: number, busy: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      os.cores = os.cores.map((c) => ({ ...c, user: c.user + busy, idle: c.idle + (100 - busy) }));
      await metrics.collector.sample();
      clock.now += 5_000;
    }
  }


  it('declares every metrics fn as a free read in the machine group, and fs/processes for admins only', () => {
    for (const name of ['metrics_list', 'metrics_read', 'machine_now', 'processes'] as const) {
      const def = fs.defs.fns[name];
      expect(def.effects).toEqual({ mode: 'read', free: true });
      expect(def.group).toBe('machine');
      expect(def.tags).toContain('read');
      expect(def.examples.length).toBeGreaterThan(0);
    }
    expect(fs.defs.fns.processes.tags).toContain('admin');
    expect(fs.defs.fns.metrics_read.tags).not.toContain('admin');
  });

  it('records only while the config says so, and lists what it records with units and spans', async () => {
    await start(configFor(tmp.path));
    expect(metrics.recording).toBe(false);
    const off = doneResult(await server.impl.fns.metrics_list.run({}, fnCtx<TypesOf<Fns['metrics_list']>>(none(), { config }).ctx));
    expect(off).toMatchObject({ recording: false, machine: { hostname: 'studio', cores: 2 }, metrics: [] });
    expect(failure(await server.impl.fns.processes.run({}, fnCtx<TypesOf<Fns['processes']>>(none(), { config }).ctx)).code).toBe('not-recording');
    expect(doneResult(await server.impl.fns.machine_now.run({}, fnCtx<TypesOf<Fns['machine_now']>>(none(), { config }).ctx))).toMatchObject({ recording: false, sample: null, recent: [] });

    await server.impl.lifecycle?.configured?.({ ...systemCtx({ config }), store: store.store, previous: undefined });
    expect(metrics.recording).toBe(true);
    await sample(3, 50);
    const listed = doneResult(await server.impl.fns.metrics_list.run({}, fnCtx<TypesOf<Fns['metrics_list']>>(none(), { config }).ctx));
    expect(listed.recording).toBe(true);
    expect(listed.syncEvery).toBe(2 * MINUTE);
    const names = listed.metrics.map((m) => m.name);
    expect(names).toEqual(expect.arrayContaining(['cpu', 'cpu.0', 'cpu.1', 'memory', 'drive./.free']));
    expect(listed.metrics.find((m) => m.name === 'memory')).toMatchObject({ unit: 'bytes', label: 'Memory in use' });
  });

  it('writes to the store once per syncEvery, and reads merge the store with what is not written yet', async () => {
    await start(config);
    await sample(4, 40);
    const rows = async () => (await storeTables<MetricTables>(store.store).selectFrom('metric_5s').selectAll().execute()).length;
    expect(await rows()).toBe(0);
    // the first read is current all the same
    const early = doneResult(await server.impl.fns.metrics_read.run({ metrics: ['cpu'], last: '1h' }, fnCtx<TypesOf<Fns['metrics_read']>>(none(), { config }).ctx));
    expect(early.step).toBe(5);
    expect(early.series.get('cpu')?.avg.filter((v) => v !== null).length).toBe(4);
    clock.now += 2 * MINUTE;
    timers.due();
    await metrics.syncNow();
    expect(await rows()).toBeGreaterThan(0);
    await sample(2, 80);
    const read = doneResult(await server.impl.fns.metrics_read.run({ metrics: ['cpu.*', 'nope'], last: '1h' }, fnCtx<TypesOf<Fns['metrics_read']>>(none(), { config }).ctx));
    expect([...read.series.keys()].sort()).toEqual(['cpu.0', 'cpu.1']);
    expect(read.missing).toEqual(['nope']);
    // the six samples here, and any the collector's own timer took
    expect(read.series.get('cpu.0')?.avg.filter((v) => v !== null).length).toBeGreaterThanOrEqual(6);
    expect(read.series.get('cpu.0')?.unit).toBe('percent');
  });

  it('picks the step from the timeframe, and caps the points', async () => {
    await start(config);
    await sample(2, 10);
    const day = doneResult(await server.impl.fns.metrics_read.run({ metrics: ['cpu'], last: '1d', points: 24 }, fnCtx<TypesOf<Fns['metrics_read']>>(none(), { config }).ctx));
    // a day is read from the minute tier, slots merged to fit 24 points
    expect(day.step % 60).toBe(0);
    expect(day.step).toBeGreaterThanOrEqual(3600);
    expect(day.series.get('cpu')?.avg.length).toBeLessThanOrEqual(25);
    const from = new Date(clock.now - 30 * MINUTE);
    const window = doneResult(await server.impl.fns.metrics_read.run({ metrics: ['memory'], from, to: new Date(clock.now) }, fnCtx<TypesOf<Fns['metrics_read']>>(none(), { config }).ctx));
    expect(window.step).toBe(5);
    expect(window.from.getTime()).toBe(from.getTime());
  });

  it('gives the latest sample, the samples since a time, and samples every second while watched', async () => {
    await start(config);
    await sample(3, 25);
    const latest = doneResult(await server.impl.fns.machine_now.run({}, fnCtx<TypesOf<Fns['machine_now']>>(none(), { config }).ctx));
    expect(latest.sample?.cpu.total).toBeCloseTo(25);
    expect(latest.recent).toEqual([]);
    const since = doneResult(await server.impl.fns.machine_now.run({ since: new Date(clock.now - 12_000), watch: true }, fnCtx<TypesOf<Fns['machine_now']>>(none(), { config }).ctx));
    expect(since.recent.length).toBe(2);
    expect(timers.pending()).toContain(1_000 - (clock.now % 1_000));
  });

  it('lists the busiest processes once they were counted', async () => {
    os.folders.set('/proc', ['7']);
    os.files.set('/proc/7/stat', '7 (worker) S 1 1 1 0 -1 0 0 0 0 0 100 0 0 0 20 0 1 0 1 1 300');
    await start(config);
    await sample(1, 10);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const top = doneResult(await server.impl.fns.processes.run({}, fnCtx<TypesOf<Fns['processes']>>(none(), { config }).ctx));
    expect(top.count).toBe(1);
    expect(top.byMemory[0]).toMatchObject({ pid: 7, name: 'worker', memory: 300 * 4096 });
  });
});
