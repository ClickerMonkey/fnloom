/**
 * What a context group or source budget has used (`LimitScope` `contextGroup`, `source`): within a window, the share
 * rows since its start (a group's own and every group under it, by the tree as it is now); all time, the daily rollup
 * (which outlives pruned shares). A line counts as one call however many of its shares the budget covers.
 *
 * A budget is checked before every model call it covers, so everything here is added up by the database: the group's
 * subtree is read from the tree (its rows only), and the shares and rollup rows are never read into the hub.
 */
import type { LimitScope, ModelCallShare } from '@fnloom/core';
import { selectOf, type HubStore, type Where } from '../store/index.ts';
import type { SpendUse } from '../execution/spend.ts';
import { groupReader, subtreeGroups, underGroup } from './scope.ts';

type ContextTarget = Extract<LimitScope, { scope: 'contextGroup' | 'source' }>;

/** The spend a context budget counts since `since` (all time when absent). */
export async function contextUsed(store: HubStore, target: ContextTarget, since: number | undefined): Promise<SpendUse> {
  const groups = target.scope === 'contextGroup' ? await coveredGroups(store, target.group, since) : undefined;
  if (groups !== undefined && groups.length === 0) return { cost: 0, tokens: 0, calls: 0 };
  const match = target.scope === 'source' ? { source: target.source } : { group: { in: groups ?? [] } };
  if (since === undefined) {
    const [total] = await store.table('contextSpendDaily').totals({ where: match, sum: ['cost', 'tokens', 'calls'] });
    return { cost: total?.sums['cost'] ?? 0, tokens: total?.sums['tokens'] ?? 0, calls: total?.sums['calls'] ?? 0 };
  }
  const shares: Where<ModelCallShare> = { ...match, at: { gt: since } };
  const [total] = await store.table('modelCallShares').totals({ where: shares, sum: ['cost', 'tokens'] });
  // each model-call line once, however many of its shares count: the lines are matched against the shares in the same statement
  const calls = await store.table('ledger').count({ at: { gt: since }, modelCall: { exists: true }, id: selectOf('modelCallShares', 'ledger', shares) });
  return { cost: total?.sums['cost'] ?? 0, tokens: total?.sums['tokens'] ?? 0, calls };
}

/**
 * The group ids a group budget counts: the group's subtree from the tree's rows; when it holds a well-known parent whose
 * children need no row, every group the spend names is checked against the tree instead (one row per group, added up
 * by the database).
 */
async function coveredGroups(store: HubStore, group: string, since: number | undefined): Promise<string[]> {
  const { ids, open } = await subtreeGroups(store, group);
  if (!open) return [...ids];
  const named = since === undefined
    ? await store.table('contextSpendDaily').totals({ sum: [], by: 'group' })
    : await store.table('modelCallShares').totals({ where: { at: { gt: since } }, sum: [], by: 'group' });
  const seen = named.map((one) => String(one.group ?? '')).filter((id) => id !== '');
  const groupOf = await groupReader(store, seen);
  const memo = new Map<string, boolean>();
  return seen.filter((id) => ids.has(id) || underGroup(id, group, groupOf, memo));
}
