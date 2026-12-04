/**
 * Which hub owns what, on one shared key/value store (two hubs on the same data): a hub is alive while it says so, and
 * gone once it stops (or its process has exited); a run is recovered by its own hub, and a gone hub's by exactly one
 * other; a queued run is taken by one hub; a named lease is held by one hub at a time and passes on when released.
 */
import { memoryStore } from '@ayepi/work';
import { describe, expect, it } from 'vitest';
import { memoryLog } from '../testing.ts';
import { HubHost, NamedLeases } from './ownership.ts';

/** Two hubs on one store (the memory store's own clock, so TTLs are real). */
function twoHubs(lease = 30_000) {
  const kv = memoryStore();
  const store = {
    get: async (key: string) => (await kv.get(key)) ?? undefined,
    set: async (key: string, value: string, ttl?: number) => { await kv.set(key, value, ttl); },
    delete: async (key: string) => { await kv.delete?.(key); },
    setIfNotExists: async (key: string, value: string, ttl?: number) => kv.setIfNotExists(key, value, ttl),
  };
  const make = (boot: string) => new HubHost({ kv: store, version: '0.9.0', lease, clock: Date.now, log: memoryLog().log, boot });
  return { store, a: make('hub_a'), b: make('hub_b') };
}

describe('hub hosts', () => {
  it('are alive while they say so, and gone once they stop', async () => {
    const { a, b } = twoHubs();
    expect(await a.alive('hub_b')).toBe(false);
    await b.start(4601);
    expect(await a.alive('hub_b')).toBe(true);
    expect(await a.alive(a.boot)).toBe(true);
    await b.stop();
    expect(await a.alive('hub_b')).toBe(false);
  });

  it('count a hub on this machine whose process has exited as gone at once', async () => {
    const { store, a } = twoHubs();
    // a process id far past any real one on this machine
    await store.set('hub:alive:hub_dead', JSON.stringify({ boot: 'hub_dead', version: '0.8.2', pid: 2 ** 30, machine: (await import('node:os')).hostname(), seenAt: 1 }), 30_000);
    expect(await a.alive('hub_dead')).toBe(false);
    await store.set('hub:alive:hub_far', JSON.stringify({ boot: 'hub_far', version: '0.8.2', pid: 2 ** 30, machine: 'another-machine', seenAt: 1 }), 30_000);
    expect(await a.alive('hub_far')).toBe(true);
    await store.set('hub:alive:hub_junk', JSON.stringify({ nope: true }), 30_000);
    expect(await a.alive('hub_junk')).toBe(false);
  });

  it('recover their own runs; a running hub\'s are left to it; a gone hub\'s go to one hub only', async () => {
    const { a, b } = twoHubs();
    await a.start();
    await b.start();
    expect(await a.claim({ id: 'run_1', host: 'hub_a' })).toBe(true);
    expect(await b.claim({ id: 'run_1', host: 'hub_a' })).toBe(false);
    expect(await b.mine({ id: 'run_1', host: 'hub_a' })).toBe(false);
    // a run from before hosts: one hub takes it
    const before = await Promise.all([a.claim({ id: 'run_2' }), b.claim({ id: 'run_2' })]);
    expect(before.filter(Boolean)).toHaveLength(1);
    // hub a goes: b takes its run, once
    await a.stop();
    expect(await b.mine({ id: 'run_1', host: 'hub_a' })).toBe(true);
    expect(await b.claim({ id: 'run_1', host: 'hub_a' })).toBe(true);
    expect(await b.claim({ id: 'run_1', host: 'hub_a' })).toBe(false);
    expect(a.lease).toBe(30_000);
  });

  it('let one hub take a queued run, until it lets go', async () => {
    const { a, b } = twoHubs();
    expect(await a.take('run_3')).toBe(true);
    expect(await b.take('run_3')).toBe(false);
    await b.taken('run_3');
    expect(await b.take('run_3')).toBe(false);
    await a.taken('run_3');
    expect(await b.take('run_3')).toBe(true);
  });
});

describe('named leases', () => {
  it('are held by one hub at a time, renewed while kept, and pass on when released', async () => {
    const { store } = twoHubs();
    const a = new NamedLeases(store, 'hub_a', 900);
    const b = new NamedLeases(store, 'hub_b', 900);
    const held = await a.keep('sweep');
    expect(held?.held()).toBe(true);
    expect(await b.acquire('sweep')).toBe(false);
    expect(await b.keep('sweep')).toBeUndefined();
    // renewed past its TTL while kept
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(await b.acquire('sweep')).toBe(false);
    expect(await a.keep('sweep')).toMatchObject({ name: 'sweep' });
    await held?.release();
    expect(held?.held()).toBe(false);
    expect(await b.acquire('sweep')).toBe(true);
    // b's again and again; releasing one it doesn't hold leaves it
    expect(await b.acquire('sweep')).toBe(true);
    await a.release('sweep');
    expect(await a.acquire('sweep')).toBe(false);
    await b.keep('other');
    await b.releaseAll();
    expect(await a.acquire('other')).toBe(true);
  });
});

describe('runs from before hosts (an older hub never says it is alive)', () => {
  /** A hub on a shared store, standing by or not. */
  function hubOn(store: ReturnType<typeof twoHubs>['store'], boot: string, standby = false): HubHost {
    return new HubHost({ kv: store, version: '0.9.0', lease: 30_000, clock: Date.now, log: memoryLog().log, boot, standby, peersEvery: 10 });
  }

  it('are never adopted by a standby hub, only once it is activated and alone', async () => {
    const { store } = twoHubs();
    const fresh = hubOn(store, 'hub_new', true);
    await fresh.start();
    expect(fresh.standby).toBe(true);
    expect(await fresh.claim({ id: 'run_old' })).toBe(false);
    expect(await fresh.mine({ id: 'run_old' })).toBe(false);
    fresh.activate();
    expect(fresh.standby).toBe(false);
    expect(await fresh.mine({ id: 'run_old' })).toBe(true);
    expect(await fresh.claim({ id: 'run_old' })).toBe(true);
    await fresh.stop();
  });

  it('are not adopted while another hub runs on the data, and are once it has gone', async () => {
    const { store } = twoHubs();
    const one = hubOn(store, 'hub_one');
    const two = hubOn(store, 'hub_two');
    const peers: Array<readonly string[]> = [];
    one.onPeers((others) => { peers.push(others); });
    await one.start();
    await two.start();
    expect(await two.others()).toEqual(['hub_one']);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await one.others()).toEqual(['hub_two']);
    expect(peers.at(-1)).toEqual(['hub_two']);
    expect(await one.claim({ id: 'run_old' })).toBe(false);
    expect(await two.claim({ id: 'run_old' })).toBe(false);
    await two.stop();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await one.others()).toEqual([]);
    expect(peers.at(-1)).toEqual([]);
    expect(await one.claim({ id: 'run_old' })).toBe(true);
    await one.stop();
  });
});
