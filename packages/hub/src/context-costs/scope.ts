/**
 * Which context budgets a call counts against (`LimitScope` `contextGroup` and `source`): a group budget covers work
 * attributed to the group or any group under it, worked out from the group tree as it is now (so a moved group's
 * budget follows it); a source budget covers work attributed to that source. A call spanning several items counts
 * against every group and source its shares name.
 */
import {
  defaultGroup, groupLineage, WELL_KNOWN_GROUPS, type ActorId, type AttributionShare, type ContextAttribution, type ContextGroupId, type ContextGroupRecord, type LimitScope,
} from '@fnloom/core';
import type { HubStore } from '../store/index.ts';
import { rows } from '../store/rows.ts';

/** The groups (each with every group above it) and sources a call's attribution names. */
export interface ContextReach {
  readonly groups: ReadonlySet<string>;
  readonly sources: ReadonlySet<string>;
}

/** A group's row or its well-known default, for walking up the tree. */
export type GroupOf = (id: ContextGroupId) => Pick<ContextGroupRecord, 'parent'> | undefined;

/** Stands in for the hub's actor where only the tree's shape matters (a well-known group's parent). */
const SHAPE_ONLY: ActorId = 'act_hub';

/**
 * Read the groups above some groups (each start group and every group over it), one level at a time by key: only the
 * rows on those lines are read, never the whole tree. Any other group answers with its well-known default.
 */
export async function groupReader(store: HubStore, start: Iterable<string>, hub: ActorId = SHAPE_ONLY): Promise<GroupOf> {
  const rows = new Map<string, Pick<ContextGroupRecord, 'parent'> | undefined>();
  const table = store.table('contextGroups');
  let level = [...new Set(start)].filter((id) => id !== '');
  for (let depth = 0; level.length > 0 && depth < 64; depth++) {
    const found = await Promise.all(level.map(async (id) => [id, await table.get(id) ?? defaultGroup(id, hub)] as const));
    const next = new Set<string>();
    for (const [id, row] of found) {
      rows.set(id, row);
      if (row?.parent !== undefined && !rows.has(row.parent)) next.add(row.parent);
    }
    level = [...next];
  }
  return (id) => (rows.has(id) ? rows.get(id) : defaultGroup(id, hub));
}

/**
 * A group and every group under it, by the tree as it is now, read one level at a time through the `parent` index.
 * `open` is true when the subtree holds a well-known parent (`people`, `systems`) whose children need no row
 * (`people/<person>`, `systems/<system>`): those can't be listed from the tree, so a caller checks each group it meets.
 */
export async function subtreeGroups(store: HubStore, group: string): Promise<{ readonly ids: ReadonlySet<string>; readonly open: boolean }> {
  const ids = new Set<string>([group]);
  let level = [group];
  for (let depth = 0; level.length > 0 && depth < 64; depth++) {
    const next: string[] = [];
    for await (const child of rows(store.table('contextGroups'), { where: { parent: { in: level } } })) {
      if (ids.has(child.id)) continue;
      ids.add(child.id);
      next.push(child.id);
    }
    level = next;
  }
  const open = ids.has(WELL_KNOWN_GROUPS.people) || ids.has(WELL_KNOWN_GROUPS.systems);
  return { ids, open };
}

/** A group with every group above it (itself first). */
export function withAncestors(group: string, groupOf: GroupOf): string[] {
  return groupLineage(group, groupOf);
}

/** What a call's attribution and shares reach, with the groups above each. */
export function contextReach(attribution: ContextAttribution | undefined, shares: readonly AttributionShare[] | undefined, groupOf: GroupOf): ContextReach {
  const groups = new Set<string>();
  const sources = new Set<string>();
  const add = (group: string | undefined, source: string | undefined): void => {
    if (group !== undefined && group !== '') for (const id of withAncestors(group, groupOf)) groups.add(id);
    if (source !== undefined && source !== '') sources.add(source);
  };
  if (attribution !== undefined) add(attribution.group, attribution.source);
  for (const share of shares ?? []) add(share.group ?? attribution?.group, share.source ?? attribution?.source);
  return { groups, sources };
}

/** Whether a context budget covers a call that reaches these groups and sources; false for every other scope. */
export function coversContext(target: LimitScope, reach: ContextReach | undefined): boolean {
  if (reach === undefined) return false;
  switch (target.scope) {
    case 'contextGroup': return reach.groups.has(target.group);
    case 'source': return reach.sources.has(target.source);
    case 'hub': case 'work': case 'group': case 'user': case 'session': case 'turn': case 'system': case 'fn': case 'model': return false;
  }
}

/** Whether a share row's group is the group or under it. */
export function underGroup(group: string, target: string, groupOf: GroupOf, memo: Map<string, boolean>): boolean {
  if (group === '') return false;
  const known = memo.get(group);
  if (known !== undefined) return known;
  const under = withAncestors(group, groupOf).includes(target);
  memo.set(group, under);
  return under;
}
