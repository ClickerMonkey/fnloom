/**
 * What every `storeWorkBackend` must do, as checks a test runs on its own placement: `@ayepi/sqlite`'s queue and store
 * tests, asynchronous and run on one shared store (each check makes its own queue name and key prefix, so they never
 * see each other's rows), plus the work engine end to end on the backend.
 *
 * ```ts
 * for (const check of WORK_BACKEND_CHECKS) {
 *   it(check.name, () => check.run((options) => storeWorkBackend(ctx.store, options)));
 * }
 * ```
 *
 * They use `node:assert`, so they run under any test runner.
 */
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createWork, defineWork, type PulledWork } from '@ayepi/work';
import type { StoreWorkBackend, StoreWorkOptions } from './work.ts';

/** A clock a check moves by hand. */
export class CheckClock {
  t = Date.UTC(2026, 10, 28, 12, 0, 0);
  readonly now = (): number => this.t;
  advance(ms: number): void { this.t += ms; }
}

/** Makes a backend over the store under test: a check passes its clock, queue name and options. */
export type WorkBackendMaker = (options: StoreWorkOptions) => StoreWorkBackend | Promise<StoreWorkBackend>;

/** One check: its name, and the run that throws when the backend gets it wrong. */
export interface WorkBackendCheck {
  readonly name: string;
  run(make: WorkBackendMaker): Promise<void>;
}

/** A name of the check's own, for its queue and keys. */
const tag = (): string => `check_${randomBytes(4).toString('hex')}`;

/** A fresh queue of the check's own, on a clock it moves. */
async function fresh(make: WorkBackendMaker, extra: StoreWorkOptions = {}): Promise<{ backend: StoreWorkBackend; clock: CheckClock; key: (name: string) => string }> {
  const clock = new CheckClock();
  const name = tag();
  const backend = await make({ now: clock.now, queue: { name }, ...extra });
  return { backend, clock, key: (k) => `${name}:${k}` };
}

/** The first item of a pop, which the check expects to be there. */
function first(items: readonly PulledWork[]): PulledWork {
  const item = items[0];
  ok(item !== undefined, 'expected an item');
  return item;
}

const bodies = (items: readonly PulledWork[]): string[] => items.map((item) => item.body);

export const WORK_BACKEND_CHECKS: readonly WorkBackendCheck[] = [
  {
    name: 'queue: pops oldest first, up to max, each as attempt 1; leased items stay until acked',
    async run(make) {
      const { backend: { queue } } = await fresh(make);
      for (const body of ['a', 'b', 'c']) { await queue.push(body); }
      deepStrictEqual((await queue.pop(2, 1000)).map((p) => [p.body, p.attempt]), [['a', 1], ['b', 1]]);
      deepStrictEqual(bodies(await queue.pop(5, 1000)), ['c']);
      strictEqual(await queue.size(), 3);
    },
  },
  {
    name: 'queue: a delayed item stays invisible until its time',
    async run(make) {
      const { backend: { queue }, clock } = await fresh(make);
      await queue.push('later', { delay: 500 });
      deepStrictEqual(await queue.pop(1, 1000), []);
      clock.advance(500);
      deepStrictEqual(bodies(await queue.pop(1, 1000)), ['later']);
    },
  },
  {
    name: 'queue: pushes with one dedupe key collapse while the first is queued, and the key is free once it is gone',
    async run(make) {
      const { backend: { queue } } = await fresh(make);
      await queue.push('one', { dedupeKey: 'k' });
      await queue.push('two', { dedupeKey: 'k' });
      await queue.push('three');
      strictEqual(await queue.size(), 2);
      await queue.ack(first(await queue.pop(1, 1000)));
      await queue.push('four', { dedupeKey: 'k' });
      strictEqual(await queue.size(), 2);
    },
  },
  {
    name: 'queue: a leased item is invisible until its lease lapses, then comes back as attempt 2; the lapsed lease cannot ack it',
    async run(make) {
      const { backend: { queue }, clock } = await fresh(make);
      await queue.push('job');
      const lapsed = first(await queue.pop(1, 100));
      deepStrictEqual(await queue.pop(1, 100), []);
      clock.advance(100);
      const again = first(await queue.pop(1, 100));
      strictEqual(again.body, 'job');
      strictEqual(again.attempt, 2);
      await queue.ack(lapsed);
      strictEqual(await queue.size(), 1);
      await queue.ack(again);
      strictEqual(await queue.size(), 0);
    },
  },
  {
    name: 'queue: a heartbeat extends a lease',
    async run(make) {
      const { backend: { queue }, clock } = await fresh(make);
      await queue.push('job');
      const leased = first(await queue.pop(1, 100));
      clock.advance(90);
      await queue.heartbeat(leased, 100);
      clock.advance(90);
      deepStrictEqual(await queue.pop(1, 100), []);
    },
  },
  {
    name: 'queue: fail returns the item after its delay as the next attempt, and at once without one',
    async run(make) {
      const { backend: { queue }, clock } = await fresh(make);
      await queue.push('job');
      await queue.fail(first(await queue.pop(1, 1000)), 200);
      deepStrictEqual(await queue.pop(1, 1000), []);
      clock.advance(200);
      const again = first(await queue.pop(1, 1000));
      strictEqual(again.attempt, 2);
      deepStrictEqual(await queue.pop(1, 1000), []);
      await queue.fail(again);
      strictEqual(first(await queue.pop(1, 1000)).attempt, 3);
    },
  },
  {
    name: 'queue: handles it did not issue are ignored',
    async run(make) {
      const { backend: { queue } } = await fresh(make);
      await queue.push('job');
      const foreign: PulledWork = { body: 'job', handle: 'not ours', attempt: 1 };
      await queue.heartbeat(foreign, 100);
      await queue.ack(foreign);
      await queue.fail(foreign);
      strictEqual(await queue.size(), 1);
    },
  },
  {
    name: 'queue: dead letters are kept and listed oldest first',
    async run(make) {
      const { backend: { queue }, clock } = await fresh(make);
      await queue.deadLetter('a', 'boom');
      clock.advance(1);
      await queue.deadLetter('b', 'bang');
      deepStrictEqual(await queue.dead(), [{ body: 'a', error: 'boom', at: clock.now() - 1 }, { body: 'b', error: 'bang', at: clock.now() }]);
      strictEqual((await queue.dead(1)).length, 1);
    },
  },
  {
    name: 'queue: named queues in the one table stay apart',
    async run(make) {
      const a = await fresh(make);
      const b = await fresh(make);
      await a.backend.queue.push('for a');
      deepStrictEqual(await b.backend.queue.pop(1, 1000), []);
      strictEqual(await b.backend.queue.size(), 0);
      strictEqual((await a.backend.queue.pop(1, 1000)).length, 1);
    },
  },
  {
    name: 'queue: workers popping at once never lease one item twice, and every item is leased once',
    async run(make) {
      const name = tag();
      const workers = await Promise.all([0, 1, 2].map(async () => make({ queue: { name } })));
      for (let i = 0; i < 30; i += 1) { await workers[i % 3]?.queue.push(`job-${i}`); }
      const seen: string[] = [];
      // under contention a pop may come back short (another worker took its rows), never doubled
      for (let round = 0; round < 40 && seen.length < 30; round += 1) {
        const popped = await Promise.all(workers.map((worker) => worker.queue.pop(2, 60_000)));
        for (const items of popped) { seen.push(...bodies(items)); }
      }
      strictEqual(seen.length, 30);
      strictEqual(new Set(seen).size, 30);
    },
  },
  {
    name: 'store: gets, sets, overwrites and deletes',
    async run(make) {
      const { backend: { store }, key } = await fresh(make);
      strictEqual(await store.get(key('a')), undefined);
      await store.set(key('a'), '1');
      await store.set(key('a'), '2');
      strictEqual(await store.get(key('a')), '2');
      await store.delete(key('a'));
      strictEqual(await store.get(key('a')), undefined);
    },
  },
  {
    name: 'store: keys expire by their ttl and an expired one is never read',
    async run(make) {
      const { backend: { store }, clock, key } = await fresh(make);
      await store.set(key('a'), 'x', 100);
      clock.advance(99);
      strictEqual(await store.get(key('a')), 'x');
      clock.advance(1);
      strictEqual(await store.get(key('a')), undefined);
    },
  },
  {
    name: 'store: setIfNotExists has one winner while the key lives, and an expired key can be taken over',
    async run(make) {
      const { backend: { store }, clock, key } = await fresh(make);
      strictEqual(await store.setIfNotExists(key('lock'), 'a', 50), true);
      strictEqual(await store.setIfNotExists(key('lock'), 'b', 50), false);
      strictEqual(await store.get(key('lock')), 'a');
      clock.advance(50);
      strictEqual(await store.setIfNotExists(key('lock'), 'c'), true);
      strictEqual(await store.get(key('lock')), 'c');
      strictEqual(await store.setIfNotExists(key('lock'), 'd'), false);
    },
  },
  {
    name: 'store: increment adds to the live value, restarts an expired one, and refreshes the ttl',
    async run(make) {
      const { backend: { store }, clock, key } = await fresh(make);
      strictEqual(await store.increment(key('n'), 1), 1);
      strictEqual(await store.increment(key('n'), 4), 5);
      strictEqual(await store.increment(key('n'), -2), 3);
      strictEqual(await store.increment(key('t'), 2, 100), 2);
      clock.advance(60);
      strictEqual(await store.increment(key('t'), 1, 100), 3);
      clock.advance(60);
      strictEqual(await store.get(key('t')), '3');
      clock.advance(100);
      strictEqual(await store.increment(key('t'), 7, 100), 7);
    },
  },
  {
    name: 'store: claims at once have exactly one winner, and increments at once lose none',
    async run(make) {
      const { backend: { store }, key } = await fresh(make);
      const wins = await Promise.all([0, 1, 2, 3].map((i) => store.setIfNotExists(key('job'), `mine-${i}`, 10_000)));
      strictEqual(wins.filter(Boolean).length, 1);
      const counts = await Promise.all([0, 1, 2, 3].map(() => store.increment(key('count'), 1)));
      deepStrictEqual([...counts].sort(), [1, 2, 3, 4]);
      strictEqual(await store.get(key('count')), '4');
    },
  },
  {
    name: 'pubsub: every subscriber in the process hears a publish until it unsubscribes',
    async run(make) {
      const { backend: { pubsub } } = await fresh(make);
      const heard: string[] = [];
      const off = pubsub.subscribe((message) => { heard.push(message); });
      await pubsub.publish('one');
      off();
      await pubsub.publish('two');
      deepStrictEqual(heard, ['one']);
    },
  },
  {
    name: 'the work engine runs on it: results, a fan-out group, a retry and a cancel',
    async run(make) {
      const backend = await make({ queue: { name: tag() } });
      let flaky = 0;
      const leaf = defineWork('leaf', (input: { n: number }, ctx) => ctx.result(input.n * 2));
      const shaky = defineWork('shaky', (_input: { n: number }, ctx) => {
        flaky += 1;
        if (flaky < 2) { throw new Error('first time fails'); }
        return ctx.result(flaky);
      });
      const fan = defineWork('fan', (input: { ns: number[] }, ctx) => ctx.queue(input.ns.map((n) => leaf({ n }))).next([shaky({ n: 0 })]));
      const later = defineWork('later', (_input: { n: number }, ctx) => ctx.result(1));
      const work = createWork({ work: [leaf, shaky, fan, later] as const, ...backend, pollInterval: 5, visibility: 5000, heartbeat: 2000, retry: { attempts: 3, base: 1, jitter: 0 } });
      try {
        strictEqual(await work.enqueue(leaf({ n: 21 })).result(), 42);
        await work.enqueue(fan({ ns: [1, 2, 3] })).group();
        strictEqual(flaky, 2);
        strictEqual(await backend.queue.size(), 0);
        const held = work.enqueue(later({ n: 1 }), { delay: 60_000 });
        strictEqual(await held.cancel('stop'), true);
        let refused = false;
        try { await held.result(); } catch { refused = true; }
        ok(refused, 'a cancelled item has no result');
      } finally {
        await work.stop();
        backend.pubsub.close();
      }
    },
  },
];
