/**
 * Finding people for a sign-in: by email (kept trimmed and lower case), the password sign-in's limits, and the
 * break-glass admin (the hub's owner, `access/people.ts`). How an identity provider links its accounts to people, and
 * whom it may make, is the provider's own (`Authenticator.signInWith`); every lookup here is a keyed or indexed read.
 */
import { DEFAULT_SIGN_IN_LIMITS, SIGN_IN_LIMITS_OPTION, type SignInLimits, type UserActor } from '@fnloom/core';
import { hubOwner } from '../access/people.ts';
import { USER_COLUMNS } from '../query/columns.ts';
import type { HubStore } from '../store/index.ts';

/** An email as the hub keeps and compares it: trimmed, lower case. */
export const normalEmail = (email: string): string => email.trim().toLowerCase();

/** The person with this email (in any case), read in SQL; undefined when none has it. */
export async function findUserByEmail(store: HubStore, email: string): Promise<UserActor | undefined> {
  const found = await store.lists.find({
    table: 'actors', fields: USER_COLUMNS, sort: [], offset: 0, limit: 1, count: false,
    filters: [{ field: 'kind', op: 'is', value: 'user' }, { field: 'email', op: 'is', value: normalEmail(email) }],
  });
  const row = found.items[0];
  return row?.kind === 'user' ? row : undefined;
}

/** How many password sign-ins the hub takes: the admin's limits, else the defaults. */
export async function signInLimits(store: HubStore): Promise<SignInLimits> {
  const row = await store.table('hubOptions').get(SIGN_IN_LIMITS_OPTION);
  return row?.key === SIGN_IN_LIMITS_OPTION ? row.value : DEFAULT_SIGN_IN_LIMITS;
}

/**
 * The break-glass admin: the hub's owner, the first account made with a password (the setup page or
 * `FNLOOM_ADMIN_*`). While an identity provider takes over sign-in it is the only one that signs in with a password.
 */
export function breakGlassAdmin(store: HubStore): Promise<UserActor | undefined> {
  return hubOwner(store);
}
