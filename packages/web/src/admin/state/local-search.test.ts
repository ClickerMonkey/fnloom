/**
 * The first part of setting up local search: where the Ollama system is (not added, starting, waiting for the admin's
 * approval, live), adding it with an Ollama it manages and starts only on request, and approving it as reviewed.
 */
import { InstanceName, SystemName } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { fakeCaller } from '../../test/fakes.ts';
import { localSearchSteps, OLLAMA_SETUP_CONFIG, ollamaStage } from '../logic/embedders.ts';
import { systemView } from '../test/fakes.ts';
import { review } from '../test/review.ts';
import { LocalSearchStore } from './local-search.ts';

describe('the Ollama system for local search', () => {
  it('reads its stage from its status and its review', () => {
    expect(ollamaStage(undefined, undefined)).toBe('absent');
    expect(ollamaStage('removed', 'live')).toBe('absent');
    expect(ollamaStage('pairing', undefined)).toBe('starting');
    expect(ollamaStage('disconnected', 'installed')).toBe('review');
    expect(ollamaStage('connected', 'installed')).toBe('review');
    expect(ollamaStage('connected', 'live')).toBe('ready');
    expect(ollamaStage('disconnected', 'live')).toBe('starting');
    expect(localSearchSteps('absent').map((s) => s.done)).toEqual([false, false, false]);
    expect(localSearchSteps('review').map((s) => s.done)).toEqual([true, false, false]);
    expect(localSearchSteps('ready').map((s) => s.done)).toEqual([true, true, false]);
  });

  it('adds it as the main instance with a managed Ollama started only on request, then approves it by the reviewed hash', async () => {
    let status: 'removed' | 'connected' = 'removed';
    let stage: 'installed' | 'live' = 'installed';
    const api = {
      system: fakeCaller<'system'>(({ system }) => (status === 'removed' ? Promise.reject(new Error('404')) : Promise.resolve(systemView({ name: system, status })))),
      systemReview: fakeCaller<'systemReview'>(() => Promise.resolve(review({ stage }))),
      addInstance: fakeCaller<'addInstance'>(({ system, instance }) => { status = 'connected'; return Promise.resolve({ system: SystemName.parse(system), instance: InstanceName.parse(instance) }); }),
      goLive: fakeCaller<'goLive'>(({ hash }) => { stage = 'live'; return Promise.resolve({ stage: 'live' as const, hash }); }),
    };
    const store = new LocalSearchStore(api);
    await store.load();
    expect(store.state.value.value?.stage).toBe('absent');
    expect((await store.approve()).ok).toBe(false);
    expect(api.goLive.calls).toHaveLength(0);

    expect((await store.add()).ok).toBe(true);
    expect(api.addInstance.calls[0]?.[0]).toMatchObject({ system: 'ollama', instance: 'main', config: OLLAMA_SETUP_CONFIG });
    expect(store.state.value.value?.stage).toBe('review');

    expect((await store.approve()).ok).toBe(true);
    expect(api.goLive.calls[0]?.[0]).toEqual({ system: 'ollama', hash: review().manifest.hash, off: [] });
    expect(store.state.value.value?.stage).toBe('ready');
  });
});
