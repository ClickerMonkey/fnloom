/**
 * Data steps that copy what a row keeps inside JSON into the scalar columns and side table the database filters and adds
 * up by, for rows written before their writers kept them (`data-steps.ts`; each runs once, after the store migration):
 *
 * - a change's home group then (`contextChanges.group`): its version's group, else the item's group now;
 * - a vote's items (`contextFeedbackItems`), a row per vote and item;
 * - a sync's spend (`sourceSyncs.spent`, `askSpent`, `calls`), from its cost.
 *
 * Each reads a page at a time (by key, so rewriting a page doesn't move the next) and writes the page back in one
 * batch, and is idempotent: it only fills what is missing, or writes the same rows again.
 */
import { contextHomeGroup, sourceCostColumns } from '@fnloom/core';
import type { HubStore, Table, Where } from './index.ts';
import { PAGE, yieldToLoop } from './rows.ts';

/** Run `fill` on each page of the rows `where` matches, in key order; answers how many rows it wrote. */
async function eachPage<Row, Key>(table: Table<Row, Key>, where: Where<Row>, fill: (page: readonly Row[]) => Promise<number>): Promise<number> {
  let written = 0;
  let cursor: string | undefined;
  do {
    if (cursor !== undefined) await yieldToLoop();
    const page = await table.find({ where, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
    written += await fill(page.items);
    cursor = page.cursor;
  } while (cursor !== undefined);
  return written;
}

/** Changes without a `group`: their version's group, else their item's home group now (none for an item that is gone). */
export async function fillChangeGroups(store: HubStore): Promise<number> {
  const table = store.table('contextChanges');
  const items = store.table('context');
  // every change in key order, not `group is null` (its index on group and time would sort the whole backlog for each page)
  return eachPage(table, {}, async (all) => {
    const page = all.filter((change) => change.group === undefined);
    const names = [...new Set(page.filter((change) => change.snapshot?.group === undefined).map((change) => change.name))];
    // the page's items in one read (a page names at most PAGE of them)
    const found = names.length === 0 ? [] : (await items.find({ where: { name: { in: names } }, limit: names.length })).items;
    const home = new Map(found.map((record) => [record.name, contextHomeGroup(record)]));
    const filled = page.flatMap((change) => {
      const group = change.snapshot?.group ?? home.get(change.name);
      return group === undefined ? [] : [{ ...change, group }];
    });
    await table.putAll(filled);
    return filled.length;
  });
}

/** Every vote's items as `contextFeedbackItems` rows (writing a row that is there already changes nothing). */
export async function fillFeedbackItems(store: HubStore): Promise<number> {
  return eachPage(store.table('contextFeedback'), {}, async (page) => {
    const rows = page.flatMap((vote) => [...new Set(vote.items)].map((item) => ({ feedback: vote.id, item })));
    await store.table('contextFeedbackItems').putAll(rows);
    return rows.length;
  });
}

/** Syncs without `spent`: their spend columns from their cost. */
export async function fillSyncSpend(store: HubStore): Promise<number> {
  const table = store.table('sourceSyncs');
  return eachPage(table, { spent: { exists: false } }, async (page) => {
    await table.putAll(page.map((sync) => ({ ...sync, ...sourceCostColumns(sync.cost) })));
    return page.length;
  });
}
