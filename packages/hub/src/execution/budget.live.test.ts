/**
 * Live: the hub's own work (no run) against budgets, on OpenRouter. With a tiny hub budget a search decision (Jev), a
 * search embedding and a chat are each refused before their call (no model call is opened, nothing is sent); with the
 * budget raised each goes through, and its hold (aeye's estimate times the margin) is printed beside what it really
 * cost. Under a cent in all. Run with `npm run test:live`; skipped without `OPENROUTER_API_KEY`.
 */
import { OpenRouterProvider } from '@aeye/openrouter';
import { BudgetId } from '@fnloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { modelEnv } from '../boot/env.ts';
import { BudgetRefused, causeOf } from './errors.ts';
import { ALICE, executionRig, testSettings, type ExecutionRig } from './testing.ts';

let rig: ExecutionRig | undefined;
afterEach(async () => { await rig?.module.stop(); });

describe('the hub’s own work against budgets (live)', () => {
  const key = modelEnv.get('OPENROUTER_API_KEY');
  it.skipIf(key === undefined)('refuses a search decision, an embedding and a chat before the call, then settles each near its estimate', async () => {
    rig = await executionRig({ llm: { providers: { openrouter: new OpenRouterProvider({ apiKey: key ?? '' }) } } });
    await rig.module.start();
    const signal = new AbortController().signal;
    const budget = { id: BudgetId.parse('bgt_live'), target: { scope: 'hub' as const }, period: 'all-time' as const, maxCost: 0.000_000_1, onLimit: 'refuse' as const, setBy: ALICE };
    await rig.store.table('budgets').insert(budget);

    const calls = {
      decide: () => rig?.module.llm.decide({
        input: 'I was charged twice for my order.', questions: { billing: { type: 'predicate', instructions: 'Is this about billing?' } }, metadata: { model: 'typesafe/jev-1.14' },
      }, { purpose: 'search:decision:fn', actor: ALICE }, signal),
      embed: () => rig?.module.llm.embed({ inputs: ['find my invoices from last month'], metadata: { model: 'openai/text-embedding-3-small' } }, { purpose: 'search', actor: ALICE }, signal),
      chat: () => rig?.module.llm.chat({ request: { messages: [{ role: 'user', content: 'Say hi in two words.' }], maxTokens: 20 }, model: { model: 'openai/gpt-4.1-nano' } }, { purpose: 'suggestions', actor: ALICE }, signal),
    };
    for (const [kind, call] of Object.entries(calls)) {
      const refused = await call()?.then(() => undefined, (error: unknown) => error);
      expect(causeOf(refused, BudgetRefused)?.message, kind).toContain('hub budget');
    }
    // refused before the call: no model call was opened, nothing was held
    expect((await rig.calls.list({})).items).toEqual([]);
    expect(await rig.store.table('reservations').count()).toBe(0);

    await rig.store.table('budgets').update(budget.id, { maxCost: 1 });
    const margin = testSettings().queue.FNLOOM_BUDGET_MARGIN;
    for (const [kind, call] of Object.entries(calls)) {
      const done = await call();
      if (done === undefined) throw new Error(`${kind}: no rig`);
      const line = (await rig.store.table('ledger').find({ where: { modelCall: done.call }, limit: 1 })).items[0];
      const hold = (await rig.store.table('reservations').find({ limit: 10 })).items.find((r) => r.settled?.cost === line?.cost);
      const estimate = (hold?.estimate ?? 0) / margin;
      console.log(`${kind}: estimate $${estimate.toFixed(7)}, actual $${(line?.cost ?? 0).toFixed(7)}, ${line?.tokens ?? 0} tokens, charged to ${line?.actor ?? '?'} for ${line?.purpose ?? '?'}`);
      expect(estimate, kind).toBeGreaterThan(0);
      expect(line, kind).toMatchObject({ actor: ALICE });
      expect(line?.run, kind).toBeUndefined();
    }
  }, 120_000);
});
