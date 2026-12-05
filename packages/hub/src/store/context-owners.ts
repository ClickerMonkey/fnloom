/**
 * The store migration's `context-owners` step: context items got an owner
 * and a home group, and per-item visibility became groups.
 *
 * 1. **Owners and groups**: every item without an owner gets one (a memory's author; a system's item, whoever
 *    installed the system; anything else the hub, meaning admins), and every item without a group gets the one an item
 *    like it starts in (`contextHomeGroup`: `people/<author>`, `shared`, `systems/<system>`, `documents`, `plans`). The
 *    groups those name get their rows.
 * 2. **Per-item visibility** (`access` rows of kind `context`) is folded into groups:
 *    an item seen by fewer people than its group moves into a sub-group of it with that row's rule as its view (items
 *    with the same rule under the same group share one), and the row goes. A row that lets in as many or more goes too.
 * 3. **Flags between two people's personal items** (duplicate, contradiction) are cleared: the new rules never compare
 *    them.
 * 4. **Status history** becomes the item's history (`contextChanges`), for items that have none yet.
 *
 * Idempotent: an item with an owner and a group, no context access rows, and items with a history are left alone.
 */
import type { Logger } from '@ayepi/log';
import {
  contextHomeGroup, defaultGroup, mintId, personOfGroup, secureRandom, type AccessRecord, type ActorId, type ContextGroupId, type ContextGroupRecord, type ContextRecord, type Filter, type RowOf, type ShareRule,
} from '@fnloom/core';
import type { HubStore, ListColumn } from './index.ts';
import type { FnNameMigrationStep } from './migrate-fn-names.ts';
import { allRows, firstRow, rows } from './rows.ts';

/** The access rule fields the step filters on: the kind of thing a rule is about. */
const ACCESS_COLUMNS: Readonly<Record<string, ListColumn>> = { kind: { column: 'target', path: '$.kind' } };
/** How many rows one read takes. */
const READ_PAGE = 500;

/** Every row of a table these filters match, found by the database a page at a time. */
async function* listed<K extends 'access'>(store: HubStore, table: K, fields: Readonly<Record<string, ListColumn>>, filters: readonly Filter[]): AsyncGenerator<RowOf<K>> {
  for (let offset = 0; ; offset += READ_PAGE) {
    const { items } = await store.lists.find({ table, fields, filters, sort: [], offset, limit: READ_PAGE, count: false });
    yield* items;
    if (items.length < READ_PAGE) return;
  }
}

/** The hub's own actor, or undefined on a store that has none yet (nothing to migrate). */
async function hubActorOf(store: HubStore): Promise<ActorId | undefined> {
  return (await firstRow(store.table('actors'), { where: { kind: 'system' } }, (actor) => actor.kind === 'system' && actor.system === 'hub'))?.id;
}

/** The person whose own group an item lives in (theirs alone), else undefined. */
function personalOf(record: ContextRecord): ActorId | undefined {
  return personOfGroup(contextHomeGroup(record));
}

/** Whether a rule lets fewer people in than a group's view (anything less than everyone, under a group everyone views). */
function narrower(rule: ShareRule, view: ShareRule): boolean {
  return view.visibility === 'public' && rule.visibility !== 'public';
}

/** Run the step. Returns how many rows it wrote. */
export async function migrateContextOwners(store: HubStore, log: Logger, options: { readonly now?: number; readonly random?: () => string } = {}): Promise<number> {
  const hub = await hubActorOf(store);
  if (hub === undefined) return 0;
  const now = options.now ?? Date.now();
  const random = options.random ?? secureRandom;
  // whoever installed each system (an instance the hub runs records it); a paired system has none: admins own its items
  const installers = new Map<string, ActorId>();
  for (const instance of await allRows(store.table('instances'))) if (instance.installed !== undefined && !installers.has(instance.system)) installers.set(instance.system, instance.installed.installedBy);
  const groups = new Map((await allRows(store.table('contextGroups'))).map((row) => [row.id, row]));
  let written = 0;
  const ensure = async (id: ContextGroupId): Promise<ContextGroupRecord | undefined> => {
    const known = groups.get(id);
    if (known !== undefined) return known;
    const made = defaultGroup(id, hub, now);
    if (made === undefined) return undefined;
    if (made.parent !== undefined) await ensure(made.parent);
    await store.table('contextGroups').put(made);
    groups.set(id, made);
    written += 1;
    return made;
  };

  // 1. owners and groups
  // only the items still missing an owner or a group are read (the step runs at every start)
  const changed: ContextRecord[] = [];
  const unplaced = async function* (): AsyncGenerator<ContextRecord> {
    const seen = new Set<string>();
    for (const where of [{ owner: { exists: false } }, { group: { exists: false } }] as const) {
      for await (const record of rows(store.table('context'), { where })) if (!seen.has(record.name)) { seen.add(record.name); yield record; }
    }
  };
  for await (const record of unplaced()) {
    const owner = record.owner ?? (record.origin?.type === 'memory' ? record.origin.author : record.origin === undefined && record.system !== 'hub' ? installers.get(record.system) ?? hub : record.createdBy ?? hub);
    const group = contextHomeGroup(record);
    await ensure(group);
    if (record.owner === owner && record.group === group) continue;
    changed.push({ ...record, owner, group });
  }
  for (const record of changed) await store.table('context').put(record);
  written += changed.length;

  // 2. per-item visibility becomes sub-groups
  const subGroups = new Map<string, ContextGroupId>();
  // read whole before any goes (each is removed below), and only the rules about context items
  const access: Array<AccessRecord & { target: { kind: 'context' } }> = [];
  for await (const row of listed(store, 'access', ACCESS_COLUMNS, [{ field: 'kind', op: 'is', value: 'context' }])) if (row.target.kind === 'context') access.push({ ...row, target: row.target });
  let folded = 0;
  for (const row of access) {
    const record = await store.table('context').get(row.target.context);
    if (record !== undefined) {
      const home = record.group ?? contextHomeGroup(record);
      const parent = (await ensure(home)) ?? groups.get(home);
      const rule: ShareRule = { visibility: row.sharing.visibility, with: row.sharing.with };
      if (parent !== undefined && narrower(rule, parent.view)) {
        const key = `${home}\u0000${rule.visibility}\u0000${[...rule.with].sort().join(',')}\u0000${row.sharing.owner}`;
        let id = subGroups.get(key);
        if (id === undefined) {
          id = `grp_${random().slice(0, 16)}`;
          const made: ContextGroupRecord = {
            id, name: rule.visibility === 'private' ? 'Only its owner' : 'Shared with some', parent: home,
            about: 'Made when per-item visibility became groups: items here were seen by fewer people than their group.',
            owner: row.sharing.owner, view: rule, add: rule, manage: { visibility: 'private', with: [] }, createdBy: hub, createdAt: now, updatedAt: now,
          };
          await store.table('contextGroups').put(made);
          groups.set(id, made);
          subGroups.set(key, id);
          written += 1;
        }
        const latest = (await store.table('context').get(record.name)) ?? record;
        await store.table('context').put({ ...latest, group: id });
        written += 1;
        folded += 1;
      }
    }
    await store.table('access').remove(row.key);
    written += 1;
  }

  // 3. flags between two people's personal items
  for await (const record of rows(store.table('context'), { where: { inReview: true } })) {
    const mine = personalOf(record);
    if (mine === undefined) continue;
    let next = record;
    for (const field of ['duplicate', 'contradiction'] as const) {
      const flag = next[field];
      if (flag === undefined) continue;
      const other = await store.table('context').get(flag.of);
      const theirs = other === undefined ? undefined : personalOf(other);
      if (theirs !== undefined && theirs !== mine) {
        const { [field]: _gone, ...rest } = next;
        next = rest;
      }
    }
    if (next !== record) { await store.table('context').put(next); written += 1; }
  }

  // 4. status history becomes the history
  for await (const record of rows(store.table('context'))) {
    const history = record.statusHistory ?? [];
    if (history.length === 0) continue;
    if ((await store.table('contextChanges').count({ name: record.name })) > 0) continue;
    let number = 0;
    for (const change of history) {
      number += 1;
      await store.table('contextChanges').put({
        id: mintId('contextChange'), name: record.name, action: 'status', by: change.by, number, at: change.at, group: contextHomeGroup(record),
        ...(change.reason === undefined ? {} : { reason: change.reason }),
      });
      written += 1;
    }
  }
  if (written > 0) log.info('store.context-owners.migrated', { owners: changed.length, folded, rows: written });
  return written;
}

/** The step in the one store migration's list (`FN_NAME_MIGRATION_STEPS`). */
export const CONTEXT_OWNERS_STEP: FnNameMigrationStep = { name: 'context-owners', run: ({ store, log }) => migrateContextOwners(store, log) };
