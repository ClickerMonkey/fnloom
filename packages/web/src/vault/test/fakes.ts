/**
 * The vault callers, faked over a small in-memory vault: one secret entry waiting for its shared value, one plain
 * entry set, and one each person sets. A set value is kept only as its last four (as the hub answers), a reveal
 * answers the value last set, and every call is recorded so a test can see exactly what was sent.
 */
import { ActorId, QualifiedName, VaultUseId, vaultLast4, vaultPlaceholder, type Json, type VaultEntryView, type VaultUseView } from '@fnloom/core';
import { fakeCaller } from '../../test/fakes.ts';

/** The person the fakes sign in as (the app's fake admin). */
export const OWNER = ActorId.parse('act_ada');

/** An entry as the hub would show it, with what a test changes. */
export function sampleEntry(name: string, part: Partial<VaultEntryView> = {}): VaultEntryView {
  return {
    name, label: name.replace(/_/g, ' '), description: 'An API key from the provider\'s account page.', type: { name: 'text' }, secret: true, per: 'shared',
    hosts: ['openrouter.ai'], owner: OWNER, ownerName: 'Ada', see: { visibility: 'private', with: [] }, change: { visibility: 'private', with: [] },
    use: { visibility: 'private', with: [] }, origin: { fns: [QualifiedName.parse('code/credits_left')], systems: [], people: [] }, updatedAt: 1,
    shared: { set: false }, groups: 0, people: 0, resolves: 'none', pending: true, mayUse: true, mayChange: true, mayManage: true, mayReveal: true,
    rotationDue: false, placeholder: vaultPlaceholder(name), ...part,
  };
}

/** The fake vault's callers, with the values set through them (by `name@target`) for a test to check. */
export function fakeVaultApi() {
  const entries = new Map<string, VaultEntryView>([
    ['openrouter_key', sampleEntry('openrouter_key')],
    ['home_region', sampleEntry('home_region', { secret: false, label: 'Home region', description: 'The region our account lives in.', hosts: [], shared: { set: true, value: 'eu-west-1' }, resolves: 'hub', pending: false })],
    ['github_token', sampleEntry('github_token', { per: 'person', label: 'GitHub token', mayChange: false, mine: { set: false }, hosts: ['api.github.com'],
      // a host a fn asked for, waiting for an admin
      hostRequests: [{ host: 'uploads.github.com', status: 'pending', fn: QualifiedName.parse('code/gh_upload'), by: ActorId.parse('act_bob'), at: 5 }] })],
  ]);
  const values = new Map<string, Json>();
  const uses: VaultUseView[] = [{ id: VaultUseId.parse('vus_1'), entry: 'openrouter_key', action: 'declare', actor: OWNER, actorName: 'Ada', fn: QualifiedName.parse('code/credits_left'), at: 1 }];
  const entryOf = (name: string): VaultEntryView => {
    const entry = entries.get(name);
    if (entry === undefined) throw new Error(`There is no vault entry ${name}.`);
    return entry;
  };
  return {
    values,
    vaultList: fakeCaller<'vaultList'>((query) => {
      const all = [...entries.values()];
      const shown = query?.filter === 'pending' ? all.filter((entry) => entry.pending) : query?.filter === 'mine' ? all.filter((entry) => entry.owner === OWNER) : all;
      return Promise.resolve({ entries: shown, waiting: all.filter((entry) => entry.pending).length });
    }),
    vaultGet: fakeCaller<'vaultGet'>(({ name }) => Promise.resolve(entryOf(name))),
    vaultDeclare: fakeCaller<'vaultDeclare'>((input) => {
      const made = sampleEntry(input.name, { secret: input.secret ?? true, description: input.description ?? '', hosts: input.hosts ?? [], per: input.per ?? 'shared', origin: { fns: [], systems: [], people: [OWNER] } });
      entries.set(input.name, made);
      return Promise.resolve(made);
    }),
    vaultSet: fakeCaller<'vaultSet'>(({ name, target: given, value }) => {
      const target = given ?? 'shared';
      const entry = entryOf(name);
      const key = typeof target === 'string' ? target : `group:${target.group}`;
      values.set(`${name}@${key}`, value);
      const state = { set: true, version: 1, setAt: 2, setBy: OWNER, ...(entry.secret ? { last4: vaultLast4(value) ?? '' } : { value }) };
      const next = target === 'mine' ? { ...entry, mine: state, pending: false, resolves: 'person' as const } : { ...entry, shared: state, pending: false, resolves: 'hub' as const };
      entries.set(name, next);
      return Promise.resolve(next);
    }),
    vaultClear: fakeCaller<'vaultClear'>(({ name, target }) => {
      const entry = entryOf(name);
      const next = target === 'mine' ? { ...entry, mine: { set: false } } : { ...entry, shared: { set: false }, pending: true, resolves: 'none' as const };
      entries.set(name, next);
      return Promise.resolve(next);
    }),
    vaultHostDecide: fakeCaller<'vaultHostDecide'>((input) => {
      const entry = entries.get(input.name);
      if (entry === undefined) return Promise.reject(new Error(`There is no vault entry ${input.name}.`));
      const next = {
        ...entry,
        hosts: input.allow ? [...entry.hosts, input.host] : entry.hosts,
        hostRequests: input.allow ? (entry.hostRequests ?? []).filter((item) => item.host !== input.host) : (entry.hostRequests ?? []).map((item) => (item.host === input.host ? { ...item, status: 'refused' as const } : item)),
      };
      entries.set(input.name, next);
      return Promise.resolve(next);
    }),
    vaultShare: fakeCaller<'vaultShare'>((input) => {
      const entry = entryOf(input.name);
      const { name: _name, rotateEvery: _rotate, ...rest } = input;
      const next = { ...entry, ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) };
      entries.set(input.name, next);
      return Promise.resolve(next);
    }),
    vaultRemove: fakeCaller<'vaultRemove'>(({ name, force }) => {
      const entry = entryOf(name);
      if (entry.origin.fns.length > 0 && force !== true) return Promise.reject(new Error(`${name} is needed by ${entry.origin.fns.join(', ')}; remove it anyway with force.`));
      entries.delete(name);
      return Promise.resolve({ removed: true });
    }),
    vaultUses: fakeCaller<'vaultUses'>(({ name }) => Promise.resolve({ items: uses.filter((use) => use.entry === name) })),
    vaultReveal: fakeCaller<'vaultReveal'>(({ name, target: given }) => {
      const target = given ?? 'shared';
      const value = values.get(`${name}@${typeof target === 'string' ? target : `group:${target.group}`}`);
      return value === undefined ? Promise.reject(new Error(`${name} has no value to reveal.`)) : Promise.resolve({ value });
    }),
    vaultFnNeeds: fakeCaller<'vaultFnNeeds'>(() => Promise.resolve([{ name: 'openrouter_key', label: 'openrouter key', secret: true, optional: false, ready: false, reason: 'Needs `openrouter_key`; an admin has been asked to set it.' }])),
  };
}
