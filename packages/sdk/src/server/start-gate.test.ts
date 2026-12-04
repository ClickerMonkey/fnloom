/**
 * The hub's calls wait for the system's `started` lifecycle (`start-gate.ts`): a run sent while it works sees what it
 * set up, a failed start refuses calls with why, a start that outlasts the hold refuses them as still starting, and a
 * `started` that calls the hub (which asks the system something on the way) doesn't wait on itself.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@ayepi/core';
import { qualify, type OutcomeWire } from '@fnloom/core';
import { kind } from '../declare.ts';
import { fn } from '../fn.ts';
import { g } from '../gin.ts';
import { system } from '../system.ts';
import { sdkEnv } from './env.ts';
import { serve, type RunningSystem } from './index.ts';
import { FakeHub } from './testing.ts';
import { Deferred } from './wire.ts';

const clock = system('clock', { description: 'Schedules for tests.' }).with({
  config: g.obj({}),
  kinds: { template: kind({ description: 'A templated schedule.', applicability: 'Templated schedules.', payload: g.obj({ template: g.text() }) }) },
  fns: { list: fn({ description: 'The schedules.', args: g.obj({}), returns: g.list(g.text()) }) },
});

type Clock = typeof clock;
type ClockImpl = Parameters<typeof serve<'clock', Clock['defs']>>[1];
type Started = NonNullable<NonNullable<ClockImpl['lifecycle']>['started']>;

let running: RunningSystem<'clock'> | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

/** The clock system: `list` answers what `started` loaded, as the schedule system answers from its timer. */
function impl(started: (load: (items: string[]) => void, ...rest: Parameters<Started>) => Promise<void>): ClockImpl {
  let items: string[] = [];
  return {
    fns: { list: { async run(_args, ctx) { return ctx.done(items); } } },
    kinds: {
      template: {
        async check(payload) { return payload.template.includes('{{') ? [] : ['A template needs a placeholder.']; },
        async describe() { return { args: { name: 'obj' }, returns: { name: 'text' }, deps: [], operations: { cancel: true, pause: false, undo: false, background: true }, examples: [{ args: {} }] }; },
        async run(payload, _args, ctx) { return ctx.done(payload.template); },
      },
    },
    lifecycle: { started: (ctx) => started((loaded) => { items = loaded; }, ctx) },
  };
}

async function start(hub: FakeHub, started: Parameters<typeof impl>[0], hold?: number): Promise<RunningSystem<'clock'>> {
  const env = { ...sdkEnv.parse(), ...(hold === undefined ? {} : { FNLOOM_STORE_HOLD: hold }) };
  running = await serve(clock, impl(started), { hub: 'ws://hub.test/link', state: 'unused', version: '1' }, hub.host({ env }));
  return running;
}

function list(hub: FakeHub): Promise<OutcomeWire> {
  return hub.peer().call('run', hub.request(qualify('clock', 'list'), {}));
}

async function refusal(call: Promise<unknown>): Promise<[number, string, string] | undefined> {
  const error = await call.then(() => undefined, (e: unknown) => e);
  return error instanceof ApiError ? [error.status, error.code, error.message] : undefined;
}

describe('calls wait for started', () => {
  it('holds a run sent while started works, then answers it with what started set up', async () => {
    const hub = new FakeHub({ config: {} });
    const release = new Deferred<void>();
    const entered = new Deferred<void>();
    await start(hub, async (load) => { entered.resolve(); await release.promise; load(['daily']); });
    await hub.whenConnected();
    await entered.promise;
    let settled = false;
    const outcome = list(hub).finally(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(settled).toBe(false);
    release.resolve();
    await expect(outcome).resolves.toMatchObject({ status: 'done', result: ['daily'] });
  });

  it('holds runs again while started runs again after a reconnect', async () => {
    const hub = new FakeHub({ config: {} });
    let starts = 0;
    const again = new Deferred<void>();
    const entered = new Deferred<void>();
    const system = await start(hub, async (load) => {
      starts += 1;
      if (starts === 1) { load(['first']); return; }
      load([]);
      entered.resolve();
      await again.promise;
      load(['daily']);
    });
    await system.ready();
    await expect(list(hub)).resolves.toMatchObject({ result: ['first'] });
    hub.drop(5);
    await hub.whenConnected();
    await entered.promise;
    const outcome = list(hub);
    await new Promise((resolve) => setTimeout(resolve, 20));
    again.resolve();
    // never the empty list the second start began with
    await expect(outcome).resolves.toMatchObject({ status: 'done', result: ['daily'] });
  });

  it('refuses calls with why when started fails, and not before', async () => {
    const hub = new FakeHub({ config: {} });
    const release = new Deferred<void>();
    const entered = new Deferred<void>();
    await start(hub, async () => { entered.resolve(); await release.promise; throw new Error('the timer would not start'); });
    await hub.whenConnected();
    await entered.promise;
    const waiting = refusal(list(hub));
    release.resolve();
    expect(await waiting).toEqual([503, 'SYSTEM_START_FAILED', 'clock could not start: the timer would not start']);
    // what comes after is refused the same way, not held
    expect(await refusal(list(hub))).toEqual([503, 'SYSTEM_START_FAILED', 'clock could not start: the timer would not start']);
    expect(await refusal(hub.peer().call('check', { kind: 'template', payload: { template: '{{a}}' } }))).toEqual([503, 'SYSTEM_START_FAILED', 'clock could not start: the timer would not start']);
  });

  it('starts again with the next config after a failed start, and answers then', async () => {
    const hub = new FakeHub({ config: {} });
    let starts = 0;
    const system = await start(hub, async (load) => {
      starts += 1;
      if (starts === 1) { throw new Error('not yet'); }
      load(['daily']);
    });
    await system.ready();
    expect(await refusal(list(hub))).toEqual([503, 'SYSTEM_START_FAILED', 'clock could not start: not yet']);
    await hub.configure({});
    await expect(list(hub)).resolves.toMatchObject({ status: 'done', result: ['daily'] });
  });

  it('refuses a held call as still starting once the hold runs out', async () => {
    const hub = new FakeHub({ config: {} });
    const release = new Deferred<void>();
    const entered = new Deferred<void>();
    await start(hub, async (load) => { entered.resolve(); await release.promise; load(['daily']); }, 50);
    await hub.whenConnected();
    await entered.promise;
    const began = Date.now();
    expect(await refusal(list(hub))).toEqual([503, 'SYSTEM_STARTING', 'clock is still starting']);
    expect(Date.now() - began).toBeLessThan(1_000);
    release.resolve();
    await vi.waitFor(async () => { await expect(list(hub)).resolves.toMatchObject({ result: ['daily'] }); });
  });

  it('lets the hub ask the system what it needs to answer started, while runs still wait', async () => {
    const hub = new FakeHub({ config: {} });
    const asked: string[][] = [];
    let held: Promise<OutcomeWire> | undefined;
    let settled = false;
    // the hub answers the system's call only after asking the system (as it checks a kind fn's payload, or args)
    hub.onTypes = async (names) => {
      held = list(hub).finally(() => { settled = true; });
      const answer = await hub.peer().call('check', { kind: 'template', payload: { template: 'plain' } });
      asked.push(answer.problems);
      return { types: [], missing: names };
    };
    const system = await start(hub, async (load, ctx) => {
      await ctx.types.definitions([qualify('other', 'Thing')]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      load(['daily']);
    }, 2_000);
    await system.ready();
    expect(asked).toEqual([['A template needs a placeholder.']]);
    await expect(held).resolves.toMatchObject({ status: 'done', result: ['daily'] });
  });
});
