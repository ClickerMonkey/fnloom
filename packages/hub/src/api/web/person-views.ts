/**
 * People as their account page shows them (`account`), and as an extension's People list does: how each signs in
 * (a password, the identity providers they used) and the groups they are in, each filled in with keyed and indexed reads.
 */
import { UserView, type Actor, type PersonView, type UserActor } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import { allRows } from '../../store/rows.ts';
import { breakGlassAdmin } from '../identities.ts';

/** People with how each signs in and the groups they are in (other actors are left out). */
export async function personViews(hub: Pick<HubServices, 'store' | 'api'>, actors: readonly Actor[]): Promise<PersonView[]> {
  const { store } = hub;
  const breakGlass = await breakGlassAdmin(store);
  const users = actors.filter((actor): actor is UserActor => actor.kind === 'user');
  return Promise.all(users.map(async (user) => {
    const [credential, identities, memberships, password] = await Promise.all([
      store.table('credentials').get({ user: user.id, kind: 'password' }),
      allRows(store.table('externalIdentities'), { where: { user: user.id } }),
      allRows(store.table('memberships'), { where: { user: user.id } }),
      hub.api.auth.passwordAllowed(user),
    ]);
    const groups = await Promise.all(memberships.map(async (m) => ({ membership: m, group: await store.table('actors').get(m.group) })));
    return {
      ...UserView.parse(user), disabled: user.disabled, createdAt: user.createdAt, breakGlass: breakGlass?.id === user.id,
      password: credential !== undefined && password,
      identities: identities.map((i) => ({
        provider: i.provider, label: hub.api.signIns.label(i.provider),
        ...(i.email === undefined ? {} : { email: i.email }), lastSignInAt: i.lastSignInAt,
      })),
      groups: groups.flatMap(({ membership, group }) => (group?.kind === 'group' ? [{ id: group.id, name: group.name, synced: membership.provider !== undefined }] : [])),
    };
  }));
}
