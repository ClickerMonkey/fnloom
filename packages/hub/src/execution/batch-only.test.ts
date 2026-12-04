/**
 * Models that run only in provider batches (aeye's `ModelInfo.batchOnly`, e.g. OpenRouter's `:batch` variants) never
 * appear in the hub's model lists, are never chosen for a role or a chat, and a live call naming one is refused.
 */
import type { ModelInfo as AeyeModelInfo } from '@aeye/ai';
import { models as knownModels } from '@aeye/models';
import { ProviderId, type ModelInfo } from '@fnloom/core';
import { limiter } from '@ayepi/rate';
import { describe, expect, it } from 'vitest';
import { StoreModelCallLog } from '../metrics/calls.ts';
import { linkModels } from '../models/create.ts';
import { resolveChoice } from '../models/roles.ts';
import { memoryLog, RecordingBus, testStore } from '../testing.ts';
import { AeyeLlm, createHubAi, HubAiHooks } from './ai.ts';
import { InteractionRecorder } from './interactions.ts';
import { HubLedger } from './ledger.ts';
import { LedgerSpend } from './spend.ts';
import { says, ScriptedProvider, TEST_MODEL, testSettings } from './testing.ts';

/** The cheaper batch-only variant of the test model, as OpenRouter lists one. */
const BATCH: AeyeModelInfo = {
  ...TEST_MODEL, id: 'test-model:batch', name: 'Test model (batch)', pricing: { text: { input: 0.5, output: 1 } }, batchOnly: true, batchOf: 'test-model',
};

/** The hub AI over a provider whose catalog lists the test model and its cheaper batch-only variant. */
async function hubAi(models: AeyeModelInfo[] = [BATCH, TEST_MODEL]) {
  const store = await testStore();
  const { log } = memoryLog();
  let n = 0;
  const base = { store, bus: new RecordingBus(), clock: () => 1_000, random: () => `${++n}`, settings: testSettings(), log };
  const hooks = new HubAiHooks({
    ...base, ledger: new HubLedger(base, new LedgerSpend(store)), recorder: new InteractionRecorder(base), calls: new StoreModelCallLog({ store, clock: base.clock, log, random: base.random }),
    costs: { addCost: () => Promise.resolve(), addTokens: () => Promise.resolve() }, modelLimit: limiter({ limit: 10, window: 60_000 }),
  });
  const openrouter = new ScriptedProvider();
  const ai = createHubAi({ providers: { openrouter }, hooks, log, models });
  return { ai, engine: new AeyeLlm(ai), store, openrouter };
}

const ask = { messages: [{ role: 'user' as const, content: 'hi' }] };

describe('batch-only models', () => {
  it('never appear in the hub model list or the models systems pick from', async () => {
    const { engine } = await hubAi();
    expect(engine.models().map((m) => m.id)).toEqual(['test-model']);
    expect(linkModels(engine.models(), []).map((m) => m.id)).toEqual(['test-model']);
    // a list that carries one anyway (an older hub, a system's own list) still drops it
    expect(linkModels([...engine.models(), { id: 'test-model:batch', provider: 'openrouter', name: 'b', capabilities: ['chat'], batchOnly: true }], []).map((m) => m.id)).toEqual(['test-model']);
  });

  it("never appear from the real catalog's OpenRouter :batch variants", async () => {
    const { engine } = await hubAi(knownModels);
    expect(knownModels.some((m) => m.provider === 'openrouter' && m.batchOnly === true)).toBe(true);
    const listed = engine.models();
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.filter((m) => m.id.endsWith(':batch'))).toEqual([]);
  });

  it('are never chosen for a chat, though cheaper', async () => {
    const { ai, store, openrouter } = await hubAi();
    openrouter.script(says('live'));
    const answer = await ai.chat.get(ask, { purpose: 'test', metadata: { required: ['chat'], weights: { cost: 1 } } });
    expect(answer.content).toBe('live');
    expect((await store.table('modelCalls').find({ limit: 5 })).items).toMatchObject([{ provider: 'openrouter', model: 'test-model' }]);
  });

  it('refuse a live call naming one, saying which model to name instead', async () => {
    const { ai, openrouter } = await hubAi();
    openrouter.script(says('never'));
    await expect(ai.chat.get(ask, { purpose: 'test', metadata: { model: 'test-model:batch' } }))
      .rejects.toThrow('test-model:batch on openrouter runs only in batches (ai.batch); name test-model for a live call');
    expect(openrouter.requests).toHaveLength(0);
  });

  it('are never picked for a role, automatically or by name', () => {
    const live: ModelInfo = { id: 'test-model', provider: 'openrouter', name: 'Test', capabilities: ['chat'], pricing: { input: 1, output: 2 } };
    const batch: ModelInfo = { ...live, id: 'test-model:batch', name: 'Test (batch)', pricing: { input: 0.5, output: 1 }, batchOnly: true, batchOf: 'test-model' };
    const kinds = (_id: ProviderId) => undefined;
    const none = new Map<string, readonly string[]>();
    expect(resolveChoice('chat', { model: { auto: {} } }, [batch, live], kinds, none)).toEqual({ model: 'test-model', provider: 'openrouter' });
    expect(resolveChoice('chat', { model: { auto: {} } }, [batch], kinds, none)).toEqual({ problem: 'No configured provider offers a model that can do chat.' });
    expect(resolveChoice('chat', { model: { model: 'test-model:batch' } }, [batch, live], kinds, none))
      .toEqual({ problem: "test-model:batch runs only in provider batches, so it can't answer chat; choose test-model instead." });
    expect(resolveChoice('chat', { model: { category: 'cheap' } }, [batch, live], kinds, new Map([['cheap', ['test-model:batch']]])))
      .toEqual({ problem: "test-model:batch runs only in provider batches, so it can't answer chat; choose test-model instead." });
  });
});
