/**
 * The Vault on the web (`vaultSlice`): the admin page and each person's page list entries, declare one, set a value
 * through the set form (the only place a secret's value comes in: it is sealed at once and never sent back), clear,
 * change rules and hosts, remove, read the audit, and reveal (audited; an admin for any value, a person for their own,
 * never while an admin acts as someone else). A fn's page asks how its needs stand for the signed-in person.
 */
import { plugin } from '@ayepi/plugin';
import { reject } from '@ayepi/core';
import { vaultSlice, type AuthSessionId, type UserView } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import type { VaultAsker } from '../../vault/index.ts';
import type { FullHandlers } from './access.ts';
import type { authPlugin } from './auth.ts';

/** The signed-in person as the vault asks, with whether their sign-in is an admin acting as someone else. */
async function askerOf(hub: HubServices, user: Pick<UserView, 'id'>, session?: AuthSessionId): Promise<VaultAsker> {
  const signedIn = session === undefined ? undefined : await hub.store.table('authSessions').get(session);
  return hub.vault.asker(user.id, { actingAs: signedIn?.actingAs !== undefined });
}

/** The slice's handlers as functions of the body and the signed-in person (the plugin maps each to its endpoint). */
export function vaultHandlers(hub: HubServices) {
  return {
    vaultList: async (data: Parameters<HubServices['vault']['list']>[0], user: UserView) => hub.vault.list(data, await askerOf(hub, user)),
    vaultGet: async (data: { name: string }, user: UserView) => hub.vault.get(data.name, await askerOf(hub, user)),
    vaultDeclare: async (data: Parameters<HubServices['vault']['declare']>[0], user: UserView) => hub.vault.declare(data, await askerOf(hub, user)),
    vaultSet: async (data: Parameters<HubServices['vault']['set']>[0], user: UserView) => hub.vault.set(data, await askerOf(hub, user)),
    vaultClear: async (data: Parameters<HubServices['vault']['clear']>[0], user: UserView) => hub.vault.clear(data, await askerOf(hub, user)),
    vaultShare: async (data: Parameters<HubServices['vault']['share']>[0], user: UserView) => hub.vault.share(data, await askerOf(hub, user)),
    vaultHostDecide: async (data: Parameters<HubServices['vault']['decideHost']>[0], user: UserView) => hub.vault.decideHost(data, await askerOf(hub, user)),
    vaultRemove: async (data: { name: string; force?: boolean | undefined }, user: UserView) => ({ removed: await hub.vault.remove(data.name, data.force === true, await askerOf(hub, user)) }),
    vaultUses: async (data: Parameters<HubServices['vault']['uses']>[0], user: UserView) => hub.vault.uses(data, await askerOf(hub, user)),
    vaultReveal: async (data: { name: string; target: Parameters<HubServices['vault']['reveal']>[1] }, user: UserView, session?: AuthSessionId) => (
      { value: await hub.vault.reveal(data.name, data.target, await askerOf(hub, user, session)) }
    ),
    vaultFnNeeds: async (data: { fn: Parameters<HubServices['catalog']['fn']>[0] }, user: UserView) => {
      const fn = await hub.catalog.fn(data.fn);
      const access = await hub.access.scope(user.id);
      if (fn === undefined || !access.seesFn(fn)) throw reject(404, 'FN_NOT_FOUND', `There is no fn ${data.fn}.`);
      return hub.vault.needsOf(fn, await askerOf(hub, user));
    },
  };
}

/** The vault plugin. */
export function vaultPlugin(hub: HubServices, auth: ReturnType<typeof authPlugin>) {
  const handlers = vaultHandlers(hub);
  return plugin({ name: 'web.vault', spec: vaultSlice, requires: [auth] })
    .handlers((): FullHandlers<typeof vaultSlice> => ({
      vaultList: ({ data, user }) => handlers.vaultList(data, user),
      vaultGet: ({ data, user }) => handlers.vaultGet(data, user),
      vaultDeclare: ({ data, user }) => handlers.vaultDeclare(data, user),
      vaultSet: ({ data, user }) => handlers.vaultSet(data, user),
      vaultClear: ({ data, user }) => handlers.vaultClear(data, user),
      vaultShare: ({ data, user }) => handlers.vaultShare(data, user),
      vaultHostDecide: ({ data, user }) => handlers.vaultHostDecide(data, user),
      vaultRemove: ({ data, user }) => handlers.vaultRemove(data, user),
      vaultUses: ({ data, user }) => handlers.vaultUses(data, user),
      vaultReveal: ({ data, user, jwt }) => handlers.vaultReveal(data, user, jwt.session),
      vaultFnNeeds: ({ data, user }) => handlers.vaultFnNeeds(data, user),
    }));
}
