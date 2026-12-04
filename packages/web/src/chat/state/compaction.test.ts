import { ApiError } from '@ayepi/core/client';
import { SessionId } from '@fnloom/core';
import { describe, expect, it, vi } from 'vitest';
import { fakeCaller } from '../../test/fakes.ts';
import { compaction, compactionsView, fakeChatApi, fakeSessionEvents, session, T0 } from '../test/fakes.ts';
import { CompactionSettingsStore } from './compaction-settings.ts';
import { ThreadStore } from './thread.ts';

const S1 = SessionId.parse('ses_1');
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) { await Promise.resolve(); } };

function thread(api = fakeChatApi()) {
  const channel = fakeSessionEvents();
  const changed = vi.fn();
  const store = new ThreadStore(S1, {
    api, events: channel.subscribe, clock: () => T0, client: () => ({ timeZone: 'UTC', locale: 'en', now: T0 }), me: () => session().owner, changed,
  }, { page: 2, runsOnOpen: 10, typingFor: 1_000, presenceEvery: 3_000 });
  return { store, api, push: (event: Parameters<typeof channel.push>[1]) => { channel.push(S1, event); } };
}

describe('a thread’s compactions', () => {
  it('are read when the chat opens and follow compaction events: a new one shows running, then the sizes are read again once it settles', async () => {
    const { store, api, push } = thread();
    await store.open();
    await flush();
    expect(api.compactions.calls).toHaveLength(1);
    expect(store.compaction.value?.tokens).toBe(62_000);
    push({ type: 'compaction', compaction: compaction({ id: 'cmp_new', status: 'running', tokensAfter: undefined }) });
    expect(store.compactions.value.map((c) => [c.id, c.status])).toEqual([['cmp_new', 'running']]);
    expect(api.compactions.calls).toHaveLength(1);
    api.compactions = fakeCaller<'compactions'>(() => Promise.resolve(compactionsView({ tokens: 6_000, compactions: [compaction({ id: 'cmp_new' })] })));
    push({ type: 'compaction', compaction: compaction({ id: 'cmp_new' }) });
    await flush();
    expect(store.compactions.value.map((c) => c.status)).toEqual(['done']);
    expect(store.compaction.value?.tokens).toBe(6_000);
    expect(store.compactionInForce.value?.id).toBe('cmp_new');
  });

  it('compacts now, and says why when the hub refuses', async () => {
    const { store, api } = thread();
    await store.open();
    expect(await store.compactNow()).toMatchObject({ ok: true, compaction: { trigger: 'manual' } });
    expect(api.compact.calls[0]?.[0]).toEqual({ session: S1 });
    api.compact = fakeCaller<'compact'>(() => Promise.reject(new ApiError(409, 'COMPACTION_REFUSED', 'The chat is answering. Compact it once the answer finishes.')));
    const why: unknown = expect.stringContaining('The chat is answering');
    expect(await store.compactNow()).toEqual({ ok: false, problem: why });
    expect(store.compacting.value).toBe(false);
  });

  it('reports a compaction that failed as not done, with the hub’s reason', async () => {
    const { store, api } = thread();
    api.compact = fakeCaller<'compact'>(() => Promise.resolve(compaction({ status: 'failed', error: 'A budget refused it' })));
    expect(await store.compactNow()).toEqual({ ok: false, problem: 'A budget refused it' });
  });

  it('checks a model switch, and compacts then reads the switched chat again', async () => {
    const { store, api } = thread();
    await store.open();
    api.compactionCheck = fakeCaller<'compactionCheck'>(() => Promise.resolve({ needed: true, tokens: 90_000, window: 32_000, threshold: 25_600, target: 3_200 }));
    expect(await store.checkSwitch({ model: 'small' })).toMatchObject({ needed: true });
    api.session = fakeCaller<'session'>(({ session: id }) => Promise.resolve(session({ id, model: { model: 'small' } })));
    expect(await store.compactAndSwitch({ model: 'small' })).toMatchObject({ ok: true, compaction: { trigger: 'model-switch' } });
    expect(api.compact.calls.at(-1)?.[0]).toEqual({ session: S1, switchTo: { model: 'small' } });
    expect(store.session.value?.model).toEqual({ model: 'small' });
  });

  it('undoes one, and saves and clears the chat’s own settings', async () => {
    const { store, api } = thread();
    await store.open();
    expect(await store.undoCompaction(compaction().id)).toMatchObject({ ok: true, compaction: { undone: true } });
    expect(await store.setCompactionSettings({ threshold: 70 })).toBe(true);
    expect(api.updateSession.calls.at(-1)?.[0]).toEqual({ session: S1, compactionSettings: { threshold: 70 } });
    await store.setCompactionSettings(null);
    expect(api.updateSession.calls.at(-1)?.[0]).toEqual({ session: S1, compactionSettings: null });
  });
});

describe('a person’s and the hub’s compaction settings', () => {
  it('read and save each level', async () => {
    const api = fakeChatApi();
    const settings = new CompactionSettingsStore(api);
    await settings.loadMine();
    await settings.loadHub();
    expect(settings.mine.value?.resolved.threshold).toBe(80);
    expect(settings.hub.value?.defaults.threshold).toBe(80);
    expect((await settings.setMine({ threshold: 60 })).ok).toBe(true);
    expect(settings.mine.value?.value).toEqual({ threshold: 60 });
    await settings.setMine(null);
    expect(api.setMyCompaction.calls.at(-1)?.[0]).toEqual({ value: {} });
    await settings.setHub({ oldChatMinutes: 30 });
    expect(settings.hub.value?.value).toEqual({ oldChatMinutes: 30 });
  });
});
