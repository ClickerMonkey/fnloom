/** The model-call hook chain: built-ins in their places, added hooks that change, refuse or record a call. */
import type { Request, Response } from '@aeye/core';
import { limiter } from '@ayepi/rate';
import { describe, expect, it } from 'vitest';
import { RecordingBus, testStore, memoryLog } from '../testing.ts';
import { HubAiHooks } from './ai.ts';
import { StoreModelCallLog } from '../metrics/calls.ts';
import { InteractionRecorder } from './interactions.ts';
import { HubLedger } from './ledger.ts';
import { LedgerSpend } from './spend.ts';
import { ModelCallHooks, ModelCallRefused, type ModelCallHook } from './model-hooks.ts';
import { testSettings } from './testing.ts';

async function rig(added: readonly ModelCallHook[]) {
  const store = await testStore();
  const { log } = memoryLog();
  let n = 0;
  const bus = new RecordingBus();
  const base = { store, bus, clock: () => 1_000, random: () => `${++n}`, settings: testSettings(), log };
  const chain = new ModelCallHooks();
  for (const hook of added) chain.add(hook);
  const hooks = new HubAiHooks({
    ...base, ledger: new HubLedger(base, new LedgerSpend(store)), recorder: new InteractionRecorder(base),
    calls: new StoreModelCallLog({ store, clock: base.clock, log, random: base.random }),
    costs: { addCost: () => Promise.resolve(), addTokens: () => Promise.resolve() }, modelLimit: limiter({ limit: 10, window: 60_000 }),
    hooks: chain, bus,
  });
  return { store, hooks, chain, bus };
}

const ask = (text: string): Request => ({ messages: [{ role: 'user', content: text }] });
const reply: Response = { content: 'ok', finishReason: 'stop', model: 'm1' };

describe('model-call hooks', () => {
  it('run in order around the built-ins: before the budget hold by default, after the records when asked', () => {
    const chain = new ModelCallHooks();
    chain.add({ name: 'late', order: 400 });
    chain.add({ name: 'early' });
    chain.add({ name: 'first', order: 101 });
    expect(chain.names()).toEqual(['vault.mask', 'first', 'early', 'budget', 'records', 'late']);
    expect(() => { chain.add({ name: 'between', order: 250 }); }).toThrow(/between 100 and 200 or above 300/);
    // nothing runs before (or with) the Vault's mask, so no hook sees a secret's value
    for (const order of [-1, 0, 50, 100]) expect(() => { chain.add({ name: `before-mask-${order}`, order }); }).toThrow(/between 100 and 200/);
    expect(() => { chain.add({ name: 'budget' }); }).toThrow(/taken/);
  });

  it('let a hook change the request, then record the call, tell the after hooks and the bus', async () => {
    const seen: string[] = [];
    const request = ask('call me at 555-1234');
    const { hooks, store, bus } = await rig([{
      name: 'redact',
      before: (call) => {
        // the hook changes the request it is given (this test's, so its type is known here)
        if (call.request !== request) return undefined;
        request.messages = request.messages.map((message) => ({ ...message, content: typeof message.content === 'string' ? message.content.replace('555-1234', '[phone]') : message.content }));
        return undefined;
      },
      after: (call, end) => { seen.push(`${call.model.id}:${end.status}:${end.call ?? ''}`); },
    }]);
    // aeye gives `before` and `after` the same context object
    const ctx = {};
    await hooks.before(ctx, request, { id: 'm1', provider: 'p' }, 0.01);
    expect(request.messages[0]?.content).toBe('call me at [phone]');
    await hooks.after(ctx, reply, true, false, { text: { input: 3, output: 1 } }, 0.002);
    const call = (await store.table('modelCalls').find({ limit: 5 })).items[0];
    expect(seen).toEqual([`m1:done:${call?.id ?? ''}`]);
    expect(bus.of('model.call')).toMatchObject([{ model: 'm1', provider: 'p', status: 'done', cost: 0.002, tokens: 4, purpose: 'hub' }]);
  });

  it('refuse a call before anything is held, or record it failed when refused after the records opened', async () => {
    const early = await rig([{ name: 'policy', before: () => ({ refuse: 'not this model' }) }]);
    await expect(early.hooks.before({}, ask('hi'), { id: 'm1', provider: 'p' }, 0.01)).rejects.toBeInstanceOf(ModelCallRefused);
    expect(await early.store.table('reservations').count()).toBe(0);
    expect(await early.store.table('modelCalls').count()).toBe(0);
    // still an auditable event: refused, with the reason and no record
    expect(early.bus.of('model.call')).toEqual([{ modality: 'chat', provider: 'p', model: 'm1', status: 'refused', cost: 0, tokens: 0, refused: 'not this model', purpose: 'hub' }]);
    const late = await rig([{ name: 'audit-gate', order: 400, before: () => ({ refuse: 'not now' }) }]);
    await expect(late.hooks.before({}, ask('hi'), { id: 'm1', provider: 'p' }, 0.01)).rejects.toThrow('not now');
    expect((await late.store.table('modelCalls').find({ limit: 5 })).items).toMatchObject([{ status: 'failed', error: 'The model call was refused: not now' }]);
    expect(late.bus.of('model.call')).toMatchObject([{ status: 'failed', refused: 'not now' }]);
  });
});
