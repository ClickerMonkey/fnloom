/**
 * Default models per person (`model-defaults.ts`): extensions' defaults are asked in order when nothing chose a model
 * and the call is for a person; the first answer wins, a throwing default is skipped, and the chat role decides
 * without one.
 */
import { ActorId, ModelCategoryId } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { memoryLog, testStore } from '../testing.ts';
import { ModelDefaults } from './model-defaults.ts';
import { ModelResolver } from './models.ts';
import { testSettings } from './testing.ts';

const ALICE = ActorId.parse('act_alice');
const BOB = ActorId.parse('act_bob');
const roles = { resolve: (role: string) => Promise.resolve(role === 'chat' ? { model: 'qwen2.5:3b', provider: 'ollama' } : undefined) };

describe('default models per person', () => {
  it('answer for the person when nothing chose a model, before the chat role', async () => {
    const store = await testStore();
    await store.table('modelCategories').insert({ id: ModelCategoryId.parse('mct_1'), name: 'fast', description: 'Fast ones', models: ['m-fast'] });
    const defaults = new ModelDefaults();
    defaults.add({ name: 'groups', choose: ({ actor }) => (actor === ALICE ? { model: 'internal-llama', provider: 'models/vllm' } : undefined) });
    defaults.add({ name: 'fallback', choose: ({ actor }) => (actor === BOB ? { category: 'fast' } : undefined) });
    const models = new ModelResolver({ store, settings: testSettings(), roles, modelDefaults: defaults });
    // pinned to its provider, as the chat role's model is
    expect(await models.resolve(undefined, ALICE)).toEqual({ model: 'internal-llama', provider: 'models/vllm' });
    // the second default answers for Bob, and its category resolves as any choice does
    expect(await models.resolve(undefined, BOB)).toEqual({ model: 'm-fast' });
    // nobody's call, or a person no default answers for: the chat role
    expect(await models.resolve(undefined)).toEqual({ model: 'qwen2.5:3b', provider: 'ollama' });
    expect(await models.resolve(undefined, ActorId.parse('act_carol'))).toEqual({ model: 'qwen2.5:3b', provider: 'ollama' });
    // a choice made always wins
    expect(await models.resolve({ model: 'x' }, ALICE)).toEqual({ model: 'x' });
  });

  it('skip a default that throws, logging it, and refuse a name added twice', async () => {
    const logged = memoryLog();
    const defaults = new ModelDefaults(logged.log);
    defaults.add({ name: 'broken', choose: () => { throw new Error('no store'); } });
    defaults.add({ name: 'works', choose: () => ({ model: 'm' }) });
    expect(defaults.names()).toEqual(['broken', 'works']);
    expect(await defaults.choose({ actor: ALICE })).toEqual({ model: 'm' });
    expect(logged.records.some((one) => one.msg === 'model.default.failed')).toBe(true);
    expect(() => { defaults.add({ name: 'works', choose: () => undefined }); }).toThrow(/taken/);
  });
});
