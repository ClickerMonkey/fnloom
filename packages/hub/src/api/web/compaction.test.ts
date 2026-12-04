/** Chat compaction through the web API: the real plugins and sign-in, with the compactor faked to see what reaches it. */
import { CompactionId, QualifiedName, SessionId, type ActorId, type Compaction, type CompactionSettings, type Session } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { CompactionRefused, resolveCompaction } from '../../execution/compaction.ts';
import { executionEnv } from '../../execution/env.ts';
import { rig, webRig, type Fakes } from '../testing/rig.ts';

const sessionId = SessionId.parse('ses_1');
const defaults = executionEnv.parse();

function session(owner: ActorId): Session {
  return {
    id: sessionId, title: 'Plans', owner, agent: QualifiedName.parse('hub/chat'), participants: [], systems: 'all', tools: [], context: [], status: 'idle',
    transcript: [], createdAt: 1, updatedAt: 1, archived: false,
  };
}

function record(by: ActorId, patch: Partial<Compaction> = {}): Compaction {
  return {
    id: CompactionId.parse('cmp_1'), session: sessionId, status: 'done', trigger: 'manual', by, upTo: 2, summary: 'S', target: 2_000, maxOutput: 2_500, model: 'm', why: 'chat-model',
    whyText: '', tokensBefore: 90_000, tokensAfter: 4_000, window: 100_000, cost: 0.01, cutShort: false, undone: false, createdAt: 1, ...patch,
  };
}

async function signedIn(fakes: (me: () => ActorId) => Fakes) {
  const signed: { me?: ActorId } = {};
  const r = await rig(fakes(() => signed.me ?? (() => { throw new Error('not signed in'); })()));
  const web = await webRig(r);
  const tokens = await web.admin();
  signed.me = tokens.user.id;
  return { r, web, as: web.as(tokens), me: tokens.user.id };
}

describe('the compaction endpoints', () => {
  it('compacts a chat the person sees (and before a model switch), and refuses one they may not or that is busy', async () => {
    const asked: unknown[] = [];
    let busy = false;
    const { web, as, me } = await signedIn((me) => ({
      chat: { sessions: { get: (id) => Promise.resolve(id === sessionId ? session(me()) : undefined) } },
      execution: {
        compaction: {
          manual: (input) => {
            asked.push({ session: input.session.id, by: input.by, switchTo: input.switchTo });
            return busy ? Promise.reject(new CompactionRefused('conflict', 'The chat is answering.')) : Promise.resolve(record(input.by));
          },
          check: (_session, model) => Promise.resolve({ needed: true, tokens: 90_000, window: 32_000, threshold: 25_600, model: 'big', target: 3_200, estimatedCost: 0.02, ...('model' in model ? {} : {}) }),
        },
      },
    }));
    expect(await web.client.call('compact', { session: sessionId }, as)).toMatchObject({ id: 'cmp_1', status: 'done' });
    expect(await web.client.call('compact', { session: sessionId, switchTo: { model: 'small' } }, as)).toMatchObject({ id: 'cmp_1' });
    expect(asked).toEqual([{ session: sessionId, by: me, switchTo: undefined }, { session: sessionId, by: me, switchTo: { model: 'small' } }]);
    expect(await web.client.call('compactionCheck', { session: sessionId, model: { model: 'small' } }, as)).toMatchObject({ needed: true, window: 32_000, estimatedCost: 0.02 });
    await expect(web.client.call('compact', { session: SessionId.parse('ses_other') }, as)).rejects.toMatchObject({ status: 404 });
    busy = true;
    await expect(web.client.call('compact', { session: sessionId }, as)).rejects.toMatchObject({ status: 409 });
  });

  it('undoes a compaction of a chat the person sees, answering a refusal with 409', async () => {
    const { web, as, r, me } = await signedIn((me) => ({
      chat: { sessions: { get: (id) => Promise.resolve(id === sessionId ? session(me()) : undefined) } },
      execution: {
        compaction: {
          undo: (id, by) => (id === 'cmp_1' ? Promise.resolve(record(by, { undone: true, undoneBy: by })) : Promise.reject(new CompactionRefused('conflict', 'Only the latest compaction in force can be undone.'))),
        },
      },
    }));
    await r.hub.store.table('compactions').insert(record(me));
    await r.hub.store.table('compactions').insert(record(me, { id: CompactionId.parse('cmp_2') }));
    await r.hub.store.table('compactions').insert(record(me, { id: CompactionId.parse('cmp_3'), session: SessionId.parse('ses_other') }));
    expect(await web.client.call('undoCompaction', { compaction: CompactionId.parse('cmp_1') }, as)).toMatchObject({ undone: true, undoneBy: me });
    await expect(web.client.call('undoCompaction', { compaction: CompactionId.parse('cmp_2') }, as)).rejects.toMatchObject({ status: 409 });
    await expect(web.client.call('undoCompaction', { compaction: CompactionId.parse('cmp_3') }, as)).rejects.toMatchObject({ status: 404 });
    await expect(web.client.call('undoCompaction', { compaction: CompactionId.parse('cmp_none') }, as)).rejects.toMatchObject({ status: 404 });
  });

  it('reads and sets a person\'s own settings and the admin\'s defaults', async () => {
    const mine = new Map<ActorId, CompactionSettings>();
    let admin: CompactionSettings = {};
    const { web, as } = await signedIn(() => ({
      execution: {
        compaction: {
          defaults,
          personSettings: (actor) => Promise.resolve(mine.get(actor) ?? {}),
          setPersonSettings: (actor, value) => { mine.set(actor, value); return Promise.resolve(); },
          forPerson: (actor) => Promise.resolve(resolveCompaction({ person: mine.get(actor), admin }, defaults)),
          adminSettings: () => Promise.resolve({ value: admin }),
          setAdminSettings: (value) => { admin = value; return Promise.resolve(); },
        },
      },
    }));
    expect(await web.client.call('myCompaction', {}, as)).toMatchObject({ value: {}, resolved: { threshold: 80, from: { threshold: 'default' } } });
    expect(await web.client.call('setMyCompaction', { value: { threshold: 70 } }, as)).toMatchObject({ value: { threshold: 70 }, resolved: { threshold: 70, from: { threshold: 'person' } } });
    expect(await web.client.call('setHubCompaction', { value: { size: { tokens: 4_000 } } }, as)).toMatchObject({ value: { size: { tokens: 4_000 } }, defaults: { threshold: 80 } });
    expect(await web.client.call('hubCompaction', {}, as)).toMatchObject({ value: { size: { tokens: 4_000 } } });
    await expect(web.client.call('setMyCompaction', { value: { threshold: 5 } }, as)).rejects.toMatchObject({ status: 400 });
  });
});
