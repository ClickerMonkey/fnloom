/**
 * What a context group or source budget has used (`LimitScope` `contextGroup`, `source`): within a window, the share
 * rows since its start (a group's own and every group under it, by the tree as it is now); all time, the daily rollup
 * (which outlives pruned shares). A share row counts as a call when it is the first share of its line.
 */
import type { LimitScope } from '@fnloom/core';
import type { HubStore } from '../store/index.ts';
import { rows } from '../store/rows.ts';
import type { SpendUse } from '../execution/spend.ts';
import { groupReader, underGroup } from './scope.ts';

type ContextTarget = Extract<LimitScope, { scope: 'contextGroup' | 'source' }>;

/** The spend a context budget counts since `since` (all time when absent). */
export async function contextUsed(store: HubStore, target: ContextTarget, since: number | undefined): Promise<SpendUse> {
  const groupOf = target.scope === 'contextGroup' ? await groupReader(store) : undefined;
  const memo = new Map<string, boolean>();
  const counts = (row: { readonly group: string; readonly source: string }): boolean => (target.scope === 'source'
    ? row.source === target.source
    : groupOf !== undefined && underGroup(row.group, target.group, groupOf, memo));
  let cost = 0;
  let tokens = 0;
  let calls = 0;
  if (since === undefined) {
    const where = target.scope === 'source' ? { source: target.source } : {};
    for await (const day of rows(store.table('contextSpendDaily'), { where })) {
      if (!counts(day)) continue;
      cost += day.cost;
      tokens += day.tokens;
      calls += day.calls;
    }
    return { cost, tokens, calls };
  }
  const where = target.scope === 'source' ? { source: target.source, at: { gt: since } } : { at: { gt: since } };
  const lines = new Set<string>();
  for await (const share of rows(store.table('modelCallShares'), { where })) {
    if (!counts(share)) continue;
    cost += share.cost;
    tokens += share.tokens;
    if (share.call !== undefined && !lines.has(share.ledger)) { lines.add(share.ledger); calls += 1; }
  }
  return { cost, tokens, calls };
}
