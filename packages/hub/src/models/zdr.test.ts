import { ActorId, ModelCategoryId, noFnStats, ProviderId, QualifiedName, SecretId, SystemName, type ModelInfo, type ZdrUse } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { MemoryEventBus } from '../bus/memory.ts';
import { memoryLog, testStore } from '../testing.ts';
import { resolveChoice, StoreModelRoles } from './roles.ts';
import { blockedModel, HubZdr, pinnedModelOf } from './zdr.ts';
import { agent, fnDecl, g } from '@fnloom/sdk';

const ADMIN = ActorId.parse('act_admin');
const BLOCKED = 'Zero data retention is required, and no endpoint serves it.';
const JEV: ModelInfo = { id: 'typesafe/jev-1.14', provider: 'openrouter', name: 'Jev', capabilities: ['decision', 'zdr'], zdr: true };
const KEEPER: ModelInfo = { id: 'acme/judge', provider: 'openrouter', name: 'Judge', capabilities: ['decision'], zdr: false, zdrReason: 'no endpoint serves it', blocked: BLOCKED };
const CHAT: ModelInfo = { id: 'acme/chat', provider: 'openrouter', name: 'Chat', capabilities: ['chat'], pricing: { input: 0.1, output: 0.1 }, zdr: false, zdrReason: 'no endpoint serves it', blocked: BLOCKED };
const SAFE_CHAT: ModelInfo = { id: 'safe/chat', provider: 'openrouter', name: 'Safe', capabilities: ['chat', 'zdr'], pricing: { input: 1, output: 1 }, zdr: true };
const EMBED: ModelInfo = { id: 'cohere/embed-5-fast', provider: 'openrouter', name: 'Embed', capabilities: ['embedding'], zdr: false, zdrReason: 'no endpoint serves it', blocked: BLOCKED };
const SYSTEM_EMBED: ModelInfo = { id: 'nomic-embed', provider: 'ollama-sys/ollama', name: 'Nomic', capabilities: ['embedding'], zdr: false, zdrReason: 'not declared', blocked: BLOCKED };
const OFFERED = [JEV, KEEPER, CHAT, SAFE_CHAT, EMBED, SYSTEM_EMBED];
const NONE = new Map<string, readonly string[]>();

async function setup(required: boolean, offered: readonly ModelInfo[] = OFFERED) {
  const store = await testStore();
  const bus = new MemoryEventBus(() => undefined);
  const told: Array<readonly ZdrUse[]> = [];
  bus.subscribe('zdr.problems', ({ problems }) => { told.push(problems); });
  await store.table('providers').insert({ id: ProviderId.parse('prv_or'), config: { provider: 'openrouter', apiKey: SecretId.parse('sec_1') }, createdAt: 0 });
  const roles = new StoreModelRoles({ store, bus, clock: () => 5, log: memoryLog().log, defaults: { FNLOOM_DEFAULT_MODEL: '', FNLOOM_TRANSCRIBE_MODEL: '' }, models: () => Promise.resolve(offered) });
  let reloads = 0;
  const zdr = new HubZdr({ store, bus, clock: () => 9, log: memoryLog().log, roles, models: () => offered, reload: () => { reloads += 1; return Promise.resolve(); } });
  if (required) await store.table('hubOptions').put({ key: 'zdr', value: { required: true }, setBy: ADMIN, updatedAt: 1 });
  return { store, bus, roles, zdr, told, reloads: () => reloads };
}

describe('role resolution under zero data retention', () => {
  it('reports a ruled-out model as the role\'s problem, and automatic selection skips it', () => {
    expect(resolveChoice('decide', { model: { model: 'acme/judge' } }, OFFERED, () => undefined, NONE)).toEqual({ problem: BLOCKED });
    expect(resolveChoice('decide', { model: { model: 'typesafe/jev-1.14' } }, OFFERED, () => undefined, NONE)).toEqual({ model: 'typesafe/jev-1.14', provider: 'openrouter' });
    // the cheaper chat model is ruled out
    expect(resolveChoice('chat', { model: { auto: {} } }, OFFERED, () => undefined, NONE)).toEqual({ model: 'safe/chat', provider: 'openrouter' });
    const none = resolveChoice('chat', { model: { auto: {} } }, [CHAT], () => undefined, NONE);
    expect('problem' in none ? none.problem : '').toMatch(/with zero data retention, which is required/);
  });

  it('a name is ruled out only when every model it can mean is', () => {
    expect(blockedModel('acme/judge', OFFERED)?.id).toBe('acme/judge');
    expect(blockedModel('typesafe/jev-1.14', OFFERED)).toBeUndefined();
    expect(blockedModel('ollama-sys/nomic-embed', OFFERED)?.id).toBe('nomic-embed');
    expect(blockedModel('nothing', OFFERED)).toBeUndefined();
  });
});

describe('the hub\'s zero data retention setting', () => {
  it('lists every model in use that can\'t keep it, with where it is set', async () => {
    const { store, roles, zdr } = await setup(true);
    await roles.set({ role: 'decide', model: { model: 'acme/judge' }, threshold: 0.5 }, ADMIN);
    await store.table('hubOptions').put({ key: 'autoClassifier', value: { model: { model: { model: 'acme/chat' } }, messages: 4 }, setBy: ADMIN, updatedAt: 1 });
    await store.table('hubOptions').put({ key: 'embedder', value: { document: 'openrouter/cohere/embed-5-fast', query: 'ollama-sys/nomic-embed' }, setBy: ADMIN, updatedAt: 1 });
    await store.table('modelCategories').insert({ id: ModelCategoryId.parse('mct_1'), name: 'Fast', description: '', models: ['acme/chat', 'safe/chat'] });

    const problems = await zdr.problems();
    expect(problems.map((p) => [p.where, p.model, p.fix])).toEqual([
      ['the Decisions role', 'acme/judge', { tab: 'roles', role: 'decide' }],
      ['the auto mode classifier', 'acme/chat', { tab: 'roles', classifier: '1' }],
      ['the search embedder for documents', 'cohere/embed-5-fast', { tab: 'roles', embedder: '1' }],
      ['the search embedder for queries', 'nomic-embed', { tab: 'roles', embedder: '1' }],
      ['the Fast category', 'acme/chat', { tab: 'categories' }],
    ]);
    expect(problems[0]?.reason).toBe('no endpoint serves it');
    expect((await zdr.view()).problems).toHaveLength(5);
  });

  it('lists a saved llm fn pinned to a model that can\x27t keep it, with a link to the fn', async () => {
    const { store, zdr } = await setup(true);
    const declared = fnDecl('triage', agent({ description: 'Sorts.', args: g.obj({}), returns: g.text(), instructions: 'x', model: { model: 'acme/chat' } }));
    await store.table('fns').put({ name: QualifiedName.parse('hub/triage'), system: SystemName.parse('hub'), decl: declared, version: 'v1', origin: 'runtime', available: true, paused: false, disabled: false, stats: noFnStats(), updatedAt: 0 });
    expect((await zdr.problems()).map((p) => [p.where, p.model, p.fix])).toContainEqual(['the llm fn hub/triage', 'acme/chat', { fn: 'hub/triage' }]);
    expect(pinnedModelOf({ payload: { model: { category: 'fast' } } })).toBeUndefined();
  });

  it('turning it on reloads the providers and tells the admins once; off clears it', async () => {
    const { roles, zdr, told, reloads } = await setup(false);
    await roles.set({ role: 'decide', model: { model: 'acme/judge' }, threshold: 0.5 }, ADMIN);
    expect((await zdr.view()).problems).toEqual([]);

    const on = await zdr.set({ required: true }, ADMIN);
    expect(on).toMatchObject({ value: { required: true }, setBy: ADMIN, updatedAt: 9 });
    expect(on.problems.map((p) => p.model)).toEqual(['acme/judge']);
    expect(reloads()).toBe(1);
    await zdr.check();
    expect(told).toHaveLength(1);

    await zdr.set({ required: false }, ADMIN);
    expect(told.at(-1)).toEqual([]);
  });
});
