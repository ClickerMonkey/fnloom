/**
 * The context-group tree in the database: each group's steps up to the top (`contextGroupTree`) and who its `view` and
 * `manage` rules let in (`contextGroupGrants`), so who views or manages which group is a query (`visibility.ts`) and no
 * request reads every group into the hub to work it out. Kept by the store on every write of `contextGroups`
 * (`driver-store.ts` runs `syncGroupTree` in the write's transaction), and made whole once for data stored before it
 * (`rebuildGroupTree`, a data step).
 *
 * Steps follow `groupLineage` and `contextLevels`: a group, then its parent, up to the top or to a parent that is missing
 * (a removed group ends the walk, as it ends the levels' walk). A well-known group without a row stands in with its
 * default rules (`defaultGroup`), as an ancestor and as itself. A group that is gone and not well known has no steps and
 * no grants: nobody views it by its rules.
 */
import { ActorId, defaultGroup, grantsOf, type ContextGroupGrant, type ContextGroupId, type ContextGroupLink, type ContextGroupRecord } from '@fnloom/core';
import { randomUUID } from 'node:crypto';
import type { HubStore } from './index.ts';
import { rows } from './rows.ts';

/**
 * The owner the hub's own well-known groups stand in with. Nobody's principals hold it (a person is never the hub), so
 * it only marks "only admins": the same as the hub's real actor would.
 */
const HUB_STANDIN = ActorId.parse('act_hub');

/**
 * The `_hub` key whose value changes whenever who sees which group may have changed (a group, a membership or an access
 * row written): a person's scope may keep what it read for them while it stays the same (`AccessService.scope`).
 */
export const ACCESS_GENERATION = 'access.generation';

/** Say that who sees what may have changed (a new random value; any reader's kept scope is then read again). */
export async function bumpAccessGeneration(store: Pick<HubStore, 'meta'>): Promise<void> {
  await store.meta?.set(ACCESS_GENERATION, randomUUID());
}

/** How deep a walk goes at most (as `groupLineage`). */
const MAX_DEPTH = 64;

/** The most distinct groups the items name that a rebuild checks for tombstones. */
const MAX_NAMED_GROUPS = 1_000_000;

/** How many groups one read of the tree asks about. */
const CHUNK = 200;

/** A group's row, or its well-known default, or undefined when it is neither. */
type GroupOf = (id: ContextGroupId) => Promise<ContextGroupRecord | undefined>;

/** The groups from `id` up, itself first, stopping at a missing one or a loop. */
async function lineage(id: ContextGroupId, groupOf: GroupOf): Promise<ContextGroupRecord[]> {
  const out: ContextGroupRecord[] = [];
  let at: ContextGroupId | undefined = id;
  while (at !== undefined && out.length < MAX_DEPTH && !out.some((g) => g.id === at)) {
    const group: ContextGroupRecord | undefined = await groupOf(at);
    if (group === undefined) break;
    out.push(group);
    at = group.parent;
  }
  return out;
}

/** The steps and grants of every group on a lineage, each group's steps being the lineage from it up. */
function stepsOf(chain: readonly ContextGroupRecord[]): { links: ContextGroupLink[]; grants: ContextGroupGrant[] } {
  const links: ContextGroupLink[] = [];
  const grants: ContextGroupGrant[] = [];
  chain.forEach((group, i) => {
    chain.slice(i).forEach((ancestor, depth) => {
      links.push({ group: group.id, ancestor: ancestor.id, depth, open: ancestor.view.visibility === 'public' });
    });
    for (const who of grantsOf(group.view, group.owner)) grants.push({ group: group.id, rule: 'view', who });
    for (const who of grantsOf(group.manage, group.owner)) grants.push({ group: group.id, rule: 'manage', who });
  });
  return { links, grants };
}

/** Replace the steps and grants of these groups with the ones worked out. */
async function replace(store: HubStore, groups: readonly ContextGroupId[], made: { links: ContextGroupLink[]; grants: ContextGroupGrant[] }): Promise<void> {
  for (let at = 0; at < groups.length; at += CHUNK) {
    const chunk = groups.slice(at, at + CHUNK);
    await store.table('contextGroupTree').removeWhere({ group: { in: chunk } });
    await store.table('contextGroupGrants').removeWhere({ group: { in: chunk } });
  }
  await store.table('contextGroupTree').putAll(made.links);
  await store.table('contextGroupGrants').putAll(made.grants);
}

/** Reads groups by key, each once, with well-known defaults standing in. */
function groupReader(store: HubStore): GroupOf {
  const seen = new Map<ContextGroupId, ContextGroupRecord | undefined>();
  return async (id) => {
    if (seen.has(id)) return seen.get(id);
    const group = (await store.table('contextGroups').get(id)) ?? defaultGroup(id, HUB_STANDIN);
    seen.set(id, group);
    return group;
  };
}

/**
 * Bring the tree up to date after these groups were written or removed: their steps, their ancestors' (a well-known
 * ancestor may have been made or changed), and every group under them (whose walk passes through them). Run in the
 * write's transaction. Reads only those groups, by key and by the tree's `ancestor` index.
 */
export async function syncGroupTree(store: HubStore, ids: readonly ContextGroupId[]): Promise<void> {
  if (ids.length === 0) return;
  const affected = new Set(ids);
  for (let at = 0; at < ids.length; at += CHUNK) {
    for await (const link of rows(store.table('contextGroupTree'), { where: { ancestor: { in: ids.slice(at, at + CHUNK) } } })) affected.add(link.group);
  }
  const groupOf = groupReader(store);
  const links = new Map<string, ContextGroupLink>();
  const grants = new Map<string, ContextGroupGrant>();
  const touched = new Set<ContextGroupId>(affected);
  for (const id of affected) {
    const chain = await lineage(id, groupOf);
    for (const group of chain) touched.add(group.id);
    const made = stepsOf(chain);
    for (const link of made.links) links.set(`${link.group}\u0000${link.ancestor}`, link);
    for (const grant of made.grants) grants.set(`${grant.group}\u0000${grant.rule}\u0000${grant.who}`, grant);
  }
  // a group that is gone (and not well known) keeps one step and no grants: a tombstone, so it stays known and keeps
  // everyone out (`contextLevels` reads a missing group as viewed by nobody), in SQL and in each scope alike
  for (const id of ids) {
    if (!links.has(`${id}\u0000${id}`) && (await groupOf(id)) === undefined) links.set(`${id}\u0000${id}`, tombstone(id));
  }
  const made = { links: [...links.values()], grants: [...grants.values()] };
  // a write that changes nothing the tree holds (a group's name or about) leaves it, and everyone's kept scope, alone
  if (await holds(store, [...touched], made)) return;
  await replace(store, [...touched], made);
  await bumpAccessGeneration(store);
}

/** Whether the tree already holds exactly these steps and grants for these groups. */
async function holds(store: HubStore, groups: readonly ContextGroupId[], made: { links: readonly ContextGroupLink[]; grants: readonly ContextGroupGrant[] }): Promise<boolean> {
  const linkKey = (l: ContextGroupLink) => `${l.group}\u0000${l.ancestor}\u0000${String(l.depth)}\u0000${String(l.open)}`;
  const grantKey = (g: ContextGroupGrant) => `${g.group}\u0000${g.rule}\u0000${g.who}`;
  const links = new Set(made.links.map(linkKey));
  const grants = new Set(made.grants.map(grantKey));
  let seenLinks = 0;
  let seenGrants = 0;
  for (let at = 0; at < groups.length; at += CHUNK) {
    const chunk = groups.slice(at, at + CHUNK);
    for await (const link of rows(store.table('contextGroupTree'), { where: { group: { in: chunk } } })) {
      if (!links.has(linkKey(link))) return false;
      seenLinks++;
    }
    for await (const grant of rows(store.table('contextGroupGrants'), { where: { group: { in: chunk } } })) {
      if (!grants.has(grantKey(grant))) return false;
      seenGrants++;
    }
  }
  return seenLinks === links.size && seenGrants === grants.size;
}

/** The one step a removed group keeps: itself, closed to everyone. */
function tombstone(id: ContextGroupId): ContextGroupLink {
  return { group: id, ancestor: id, depth: 0, open: false };
}

/**
 * Make the whole tree again from the groups as stored: for data stored before the tree, or after a rule of the tree
 * changed (raise the data step's rev). Idempotent. Returns how many steps it wrote.
 */
export async function rebuildGroupTree(store: HubStore): Promise<number> {
  return store.tx(async (tx) => {
    // the tombstones of removed groups stay (only a closed step of their own can be one; a group with a row isn't)
    const kept: ContextGroupLink[] = [];
    for await (const link of rows(tx.table('contextGroupTree'), { where: { depth: 0, open: false } })) {
      if (defaultGroup(link.group, HUB_STANDIN) === undefined && (await tx.table('contextGroups').get(link.group)) === undefined) kept.push(tombstone(link.group));
    }
    await tx.table('contextGroupTree').removeWhere({});
    await tx.table('contextGroupGrants').removeWhere({});
    let written = 0;
    let groupOf = groupReader(tx);
    let links = new Map<string, ContextGroupLink>();
    let grants = new Map<string, ContextGroupGrant>();
    let groups = 0;
    // a page of groups at a time (an ancestor shared by two pages is written by both, the same row)
    const flush = async (): Promise<void> => {
      await tx.table('contextGroupTree').putAll([...links.values()]);
      await tx.table('contextGroupGrants').putAll([...grants.values()]);
      written += links.size;
      groupOf = groupReader(tx);
      links = new Map();
      grants = new Map();
      groups = 0;
    };
    for await (const group of rows(tx.table('contextGroups'))) {
      const made = stepsOf(await lineage(group.id, groupOf));
      for (const link of made.links) links.set(`${link.group}\u0000${link.ancestor}`, link);
      for (const grant of made.grants) grants.set(`${grant.group}\u0000${grant.rule}\u0000${grant.who}`, grant);
      if (++groups === CHUNK) await flush();
    }
    await flush();
    // items whose group is gone keep it as a tombstone (`syncGroupTree`), from the groups the items name (each once,
    // grouped by the database: there are as many as there are groups)
    const named = await tx.lists.values({ table: 'context', fields: { group: { column: 'group' } }, field: 'group', filters: [], limit: MAX_NAMED_GROUPS });
    const gone: ContextGroupLink[] = [];
    for (const { value } of named) {
      if (typeof value !== 'string' || defaultGroup(value, HUB_STANDIN) !== undefined) continue;
      if (!kept.some((link) => link.group === value) && (await tx.table('contextGroupTree').get({ group: value, ancestor: value })) === undefined) gone.push(tombstone(value));
    }
    await tx.table('contextGroupTree').putAll([...kept, ...gone]);
    written += kept.length;
    written += gone.length;
    await bumpAccessGeneration(tx);
    return written;
  });
}
