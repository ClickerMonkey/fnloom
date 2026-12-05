/**
 * What a context group or source budget has used (`LimitScope` `contextGroup`, `source`): within a window, the share
 * rows since its start (a group's own and every group under it, by the tree as it is now); all time, the daily rollup
 * (which outlives pruned shares). A line counts as one call however many of its shares the budget covers: within a
 * window always; all time when the budget caps calls (`exactCalls`), since the rollup counts a line once in every row
 * it touches.
 *
 * A budget is checked before every model call it covers, so everything here is added up by the database: the group's
 * subtree is read from the tree (its rows only), and the shares and rollup rows are never read into the hub.
 */
import { WELL_KNOWN_GROUPS, type ContextSpendDay, type LimitScope, type ModelCallShare } from '@fnloom/core';
import { selectOf, type ColumnFilter, type HubStore, type Where } from '../store/index.ts';
import type { SpendUse } from '../execution/spend.ts';
import { subtreeGroups } from './scope.ts';

type ContextTarget = Extract<LimitScope, { scope: 'contextGroup' | 'source' }>;

/** The well-known groups whose children need no row (`people/<person>`, `systems/<system>`). */
const OPEN_PARENTS = [WELL_KNOWN_GROUPS.people, WELL_KNOWN_GROUPS.systems];

/**
 * The spend a context budget counts since `since` (all time when absent). `exactCalls`: count each line once in the
 * all-time total too (from the share rows, not the rollup), for a budget that caps calls.
 */
export async function contextUsed(store: HubStore, target: ContextTarget, since: number | undefined, options: { readonly exactCalls?: boolean } = {}): Promise<SpendUse> {
  // the same match on the rollup and on the shares (one filter on `group` per part of the subtree, any of them)
  const groups = target.scope === 'source' ? [] : await groupFilters(store, target.group);
  const match: Where<ModelCallShare> = target.scope === 'source' ? { source: target.source } : { $or: groups.map((group) => ({ group })) };
  if (since === undefined) {
    const daily: Where<ContextSpendDay> = target.scope === 'source' ? { source: target.source } : { $or: groups.map((group) => ({ group })) };
    const [total] = await store.table('contextSpendDaily').totals({ where: daily, sum: ['cost', 'tokens', 'calls'] });
    const calls = options.exactCalls === true ? await linesOf(store, match) : total?.sums['calls'] ?? 0;
    return { cost: total?.sums['cost'] ?? 0, tokens: total?.sums['tokens'] ?? 0, calls };
  }
  const shares: Where<ModelCallShare> = { ...match, at: { gt: since } };
  const [total] = await store.table('modelCallShares').totals({ where: shares, sum: ['cost', 'tokens'] });
  return { cost: total?.sums['cost'] ?? 0, tokens: total?.sums['tokens'] ?? 0, calls: await linesOf(store, shares, since) };
}

/** The model-call lines whose shares match, each once however many of its shares do: matched in the same statement. */
async function linesOf(store: HubStore, shares: Where<ModelCallShare>, since?: number): Promise<number> {
  return store.table('ledger').count({ ...(since === undefined ? {} : { at: { gt: since } }), modelCall: { exists: true }, id: selectOf('modelCallShares', 'ledger', shares) });
}

/**
 * The rows a group budget counts, as filters on their `group` (any one matching): the group's subtree from the tree's rows. When it holds
 * a well-known parent whose children need no row (`people/<person>`, `systems/<system>`), those children are matched by
 * their id's prefix (they keep their place: `WELL_KNOWN`), and every group the tree has under the budget's group
 * (a group made under a person's own one) by the tree, all in the same statement: no row of spend is read to find them.
 */
async function groupFilters(store: HubStore, group: string): Promise<Array<ColumnFilter<string>>> {
  const { ids, open } = await subtreeGroups(store, group);
  const own: ColumnFilter<string> = { in: [...ids] };
  if (!open) return [own];
  const filters: Array<ColumnFilter<string>> = [own, selectOf('contextGroupTree', 'group', { ancestor: group })];
  // text is compared by code point on every driver, so a prefix is the range from it to the next character after its `/`
  for (const parent of OPEN_PARENTS) if (ids.has(parent)) filters.push({ gte: `${parent}/`, lt: `${parent}0` });
  return filters;
}
