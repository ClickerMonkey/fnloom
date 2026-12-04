/**
 * Chat compaction over the web (`execution/compaction.ts`): a chat's compactions and settings, Compact now, the
 * model-switch check and compaction, undoing one, a person's own settings, and the admin's defaults. Every chat
 * endpoint checks the person may see the chat first; a compaction refused for its state answers 409.
 */
import { plugin } from '@ayepi/plugin';
import { reject } from '@ayepi/core';
import { compactionSlice, type HubCompactionView, type MyCompactionView } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import { CompactionRefused, resolveCompaction, type HubCompactor } from '../../execution/compaction.ts';
import { visibleSession, type FullHandlers } from './access.ts';
import type { systemsPlugin } from './systems.ts';

/** A refusal as the web answers it. */
function refused(error: unknown): never {
  if (error instanceof CompactionRefused) {
    throw reject(error.reason === 'not-found' ? 404 : error.reason === 'invalid' ? 400 : 409, 'COMPACTION_REFUSED', error.message);
  }
  throw error;
}

/** The admin's defaults, with the hub's under them. */
async function hubView(compactor: HubCompactor): Promise<HubCompactionView> {
  const stored = await compactor.adminSettings();
  return { ...stored, defaults: resolveCompaction({}, compactor.defaults) };
}

/** The compaction plugin. Requires the systems plugin, which binds `adminOnly`. */
export function compactionPlugin(hub: HubServices, systems: ReturnType<typeof systemsPlugin>) {
  const compactor = (): HubCompactor => hub.execution.compaction;
  return plugin({ name: 'web.compaction', spec: compactionSlice, requires: [systems] })
    .handlers((): FullHandlers<typeof compactionSlice> => ({
      compactions: async ({ data, user }) => compactor().view(await visibleSession(hub, data.session, user)),
      compact: async ({ data, user }) => {
        const session = await visibleSession(hub, data.session, user);
        if (data.switchTo !== undefined && session.owner !== user.id) throw reject(403, 'NOT_OWNER', 'Only the owner can switch this chat\'s model.');
        return compactor().manual({ session, by: user.id, switchTo: data.switchTo }).catch(refused);
      },
      compactionCheck: async ({ data, user }) => compactor().check(await visibleSession(hub, data.session, user), data.model),
      undoCompaction: async ({ data, user }) => {
        const record = await hub.store.table('compactions').get(data.compaction);
        if (record === undefined) throw reject(404, 'COMPACTION_NOT_FOUND', 'no such compaction');
        await visibleSession(hub, record.session, user);
        return compactor().undo(data.compaction, user.id).catch(refused);
      },
      myCompaction: async ({ user }): Promise<MyCompactionView> => ({ value: await compactor().personSettings(user.id), resolved: await compactor().forPerson(user.id) }),
      setMyCompaction: async ({ data, user }): Promise<MyCompactionView> => {
        await compactor().setPersonSettings(user.id, data.value);
        return { value: await compactor().personSettings(user.id), resolved: await compactor().forPerson(user.id) };
      },
      hubCompaction: () => hubView(compactor()),
      setHubCompaction: async ({ data, user }) => {
        await compactor().setAdminSettings(data.value, user.id);
        return hubView(compactor());
      },
    }));
}
