/**
 * The Costs tab (`ContextCostsView`): context spend in a window over a scope, read from the daily rollup
 * (`contextSpendDaily`: totals, spend over time, every breakdown) and the share rows (`modelCallShares`: the costliest
 * items, files and sources, and cost per useful item), with the budgets on the scope's groups and sources and the
 * receipts of its imports. A person who doesn't manage the scope sees only the spend on items they own.
 */
import {
  COST_OP_WORDS, ContextCostOp, ContextCostsQuery, spendDay, type BudgetRule, type ContextBudgetUse, type ContextCostsView, type ContextReceipt, type ContextSpendDay, type CostBucket,
  type CostPerUseful, type CostPoint, type CostSlice, type ModelCallShare,
} from '@fnloom/core';
import type { HubStore } from '../store/index.ts';
import { allRows, rows } from '../store/rows.ts';
import type { SpendReader } from '../execution/spend.ts';
import type { ContextOwnership } from '../context-owners/service.ts';
import { budgetLabel } from '../execution/spend.ts';
import { viewScope, type Viewer, type ViewScope } from './scope.ts';
import type { ContextUsageCounter } from './usage.ts';
import { useCount } from './usage.ts';

const DAY = 86_400_000;
/** How many rows each top list and breakdown keeps. */
const TOP = 12;

/** What the costs reader uses. */
export interface CostsDeps {
  readonly store: HubStore;
  readonly clock: () => number;
  readonly owners: () => Pick<ContextOwnership, 'tree'>;
  readonly spend: () => SpendReader;
  readonly usage: ContextUsageCounter;
}

/** A bucket's key and label for a day (`2026-12-04`). */
export function bucketOf(day: string, bucket: CostBucket): { key: string; label: string } {
  if (bucket === 'month') return { key: day.slice(0, 7), label: new Date(`${day.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) };
  if (bucket === 'week') {
    const date = new Date(`${day}T00:00:00Z`);
    // weeks start on Monday
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    const key = date.toISOString().slice(0, 10);
    return { key, label: `Week of ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}` };
  }
  return { key: day, label: new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) };
}

/** Every bucket from `from` to `to`, in order, empty. */
export function buckets(from: number, to: number, bucket: CostBucket): CostPoint[] {
  const out = new Map<string, CostPoint>();
  for (let at = from; at <= to + DAY - 1; at += DAY) {
    const { key, label } = bucketOf(spendDay(Math.min(at, to)), bucket);
    if (!out.has(key)) out.set(key, { bucket: key, label, total: 0, parts: {} });
  }
  return [...out.values()];
}

/** Add a row's numbers to a slice map. */
function addTo(into: Map<string, CostSlice>, key: string, label: string, row: Pick<ContextSpendDay, 'cost' | 'calls' | 'tokens' | 'computeMs'>): void {
  const was = into.get(key) ?? { key, label, cost: 0, calls: 0, tokens: 0, computeMs: 0 };
  into.set(key, { key, label, cost: was.cost + row.cost, calls: was.calls + row.calls, tokens: was.tokens + row.tokens, computeMs: was.computeMs + row.computeMs });
}

/** A slice map's slices, most first. */
function sorted(slices: Map<string, CostSlice>, keep = TOP): CostSlice[] {
  return [...slices.values()].sort((a, b) => b.cost - a.cost || a.label.localeCompare(b.label)).slice(0, keep);
}

/** Reads context spend for the Costs tab. */
export class ContextCosts {
  readonly #deps: CostsDeps;

  constructor(deps: CostsDeps) {
    this.#deps = deps;
  }

  async view(input: ContextCostsQuery, who: Viewer): Promise<ContextCostsView> {
    const query = ContextCostsQuery.parse(input);
    const scope = await viewScope(this.#deps.owners(), query, who);
    const to = this.#deps.clock();
    const from = to - query.days * DAY;
    const names = await this.#names();
    const label = (kind: 'op' | 'source' | 'owner' | 'group' | 'model' | 'actor', key: string): string => {
      switch (kind) {
        case 'op': { const op = ContextCostOp.safeParse(key); return op.success ? COST_OP_WORDS[op.data] : key; }
        case 'group': return scope.label(key);
        case 'owner': case 'actor': return key === '' ? 'Nobody' : names.get(key) ?? key;
        case 'source': return key === '' ? 'No source' : key;
        case 'model': return key === '' ? 'Computer time' : key;
      }
    };
    const keep = (row: { readonly group: string; readonly owner: string; readonly source: string }): boolean => scope.groups.has(row.group)
      && (scope.manages || row.owner === who.actor)
      && (query.source === undefined || row.source === query.source);
    const series = buckets(from, to, query.bucket);
    const at = new Map(series.map((point) => [point.bucket, point]));
    const by = { op: new Map<string, CostSlice>(), source: new Map<string, CostSlice>(), owner: new Map<string, CostSlice>(), group: new Map<string, CostSlice>(), model: new Map<string, CostSlice>(), actor: new Map<string, CostSlice>() };
    const stackKeys = new Map<string, number>();
    let total = 0;
    let previous = 0;
    let calls = 0;
    let computeMs = 0;
    const fromDay = spendDay(from);
    for await (const row of rows(this.#deps.store.table('contextSpendDaily'), { where: { day: { gte: spendDay(from - query.days * DAY) } } })) {
      if (!keep(row)) continue;
      if (row.day < fromDay) { previous += row.cost; continue; }
      total += row.cost;
      calls += row.calls;
      computeMs += row.computeMs;
      for (const kind of ['op', 'source', 'owner', 'group', 'model', 'actor'] as const) addTo(by[kind], row[kind], label(kind, row[kind]), row);
      const point = at.get(bucketOf(row.day, query.bucket).key);
      const stack = row[query.stack];
      if (point !== undefined) {
        point.total += row.cost;
        point.parts[stack] = (point.parts[stack] ?? 0) + row.cost;
      }
      stackKeys.set(stack, (stackKeys.get(stack) ?? 0) + row.cost);
    }
    const shares = await this.#shares(from, scope, keep);
    return {
      from, to, total, previous, calls, computeMs, stack: query.stack, series,
      keys: [...stackKeys].sort((a, b) => b[1] - a[1]).map(([key]) => ({ key, label: label(query.stack, key) })),
      by: { op: sorted(by.op, 20), source: sorted(by.source), owner: sorted(by.owner), group: sorted(by.group), model: sorted(by.model), actor: sorted(by.actor) },
      top: this.#top(shares, label),
      perUseful: await this.#perUseful(shares, from, label),
      budgets: await this.#budgets(scope, to),
      receipts: await this.#receipts(scope, from, who.actor, query.source),
    };
  }

  /** People's names, by id. */
  async #names(): Promise<Map<string, string>> {
    return new Map((await allRows(this.#deps.store.table('actors'))).map((actor) => [actor.id, actor.name]));
  }

  /** The share rows in the window the scope keeps. */
  async #shares(from: number, scope: ViewScope, keep: (row: ModelCallShare) => boolean): Promise<ModelCallShare[]> {
    const out: ModelCallShare[] = [];
    const where = scope.group !== undefined && scope.groups.size === 1 ? { group: scope.group.id, at: { gte: from } } : { at: { gte: from } };
    for await (const share of rows(this.#deps.store.table('modelCallShares'), { where })) {
      if (keep(share)) out.push(share);
    }
    return out;
  }

  /** The costliest items, files and sources. */
  #top(shares: readonly ModelCallShare[], label: (kind: 'source', key: string) => string): ContextCostsView['top'] {
    const items = new Map<string, CostSlice>();
    const files = new Map<string, CostSlice>();
    const sources = new Map<string, CostSlice>();
    for (const share of shares) {
      const row = { cost: share.cost, calls: share.call === undefined ? 0 : 1, tokens: share.tokens, computeMs: share.computeMs ?? 0 };
      if (share.item !== '') addTo(items, share.item, share.item, row);
      if (share.sourceFile !== undefined) addTo(files, `${share.source}\u0000${share.sourceFile}`, share.sourceFile, row);
      if (share.source !== '') addTo(sources, share.source, label('source', share.source), row);
    }
    return { items: sorted(items), files: sorted(files), sources: sorted(sources) };
  }

  /** Per source: what was spent on its items, how many were used at least once in the window, and the cost per used item. */
  async #perUseful(shares: readonly ModelCallShare[], from: number, label: (kind: 'source', key: string) => string): Promise<CostPerUseful[]> {
    const used = await this.#deps.usage.used(from);
    const per = new Map<string, { cost: number; items: Set<string> }>();
    for (const share of shares) {
      const was = per.get(share.source) ?? { cost: 0, items: new Set<string>() };
      was.cost += share.cost;
      if (share.item !== '') was.items.add(share.item);
      per.set(share.source, was);
    }
    return [...per].map(([key, { cost, items }]) => {
      const count = [...items].filter((item) => useCount(used.get(item)) > 0).length;
      return { key, label: label('source', key), cost, used: count, items: items.size, ...(count === 0 ? {} : { perUsed: cost / count }) };
    }).sort((a, b) => b.cost - a.cost);
  }

  /** The budgets on the scope's groups (and the groups above the one asked about) and on sources, with their use and forecast. */
  async #budgets(scope: ViewScope, now: number): Promise<ContextBudgetUse[]> {
    const above = new Set<string>();
    if (scope.group !== undefined) {
      for (let id: string | undefined = scope.group.id; id !== undefined; id = scope.tree.find((group) => group.id === id)?.parent) above.add(id);
    }
    const rules = (await allRows(this.#deps.store.table('budgets'))).filter((rule) => (rule.target.scope === 'contextGroup' && (scope.groups.has(rule.target.group) || above.has(rule.target.group)))
      || (rule.target.scope === 'source' && scope.group === undefined));
    return Promise.all(rules.map(async (rule): Promise<ContextBudgetUse> => {
      const spent = (await this.#deps.spend().used(rule, { now })).cost;
      return { rule, label: budgetName(rule, scope), spent, forecast: await this.#forecast(rule, spent, now) };
    }));
  }

  /** What a budget would reach at the pace of the last week (all time: the last 30 days' pace over 30 more). */
  async #forecast(rule: BudgetRule, spent: number, now: number): Promise<number> {
    if (rule.period === 'per-turn') return spent;
    const span = rule.period === 'all-time' ? 30 * DAY : Math.min(7 * DAY, rule.period.window);
    const recent = (await this.#deps.spend().used({ ...rule, period: { window: span } }, { now })).cost;
    if (rule.period === 'all-time') return spent + recent;
    return Math.max(spent, (recent / span) * rule.period.window);
  }

  /** The scope's latest receipts. */
  async #receipts(scope: ViewScope, from: number, who: string, source: string | undefined): Promise<ContextReceipt[]> {
    const out: ContextReceipt[] = [];
    for await (const receipt of rows(this.#deps.store.table('contextReceipts'), { where: { startedAt: { gte: from } }, order: [['startedAt', 'desc']] })) {
      if (scope.groups.has(receipt.group) && (scope.manages || receipt.by === who) && (source === undefined || receipt.source === source)) out.push(receipt);
      if (out.length >= 20) break;
    }
    return out;
  }
}

/** A budget's name on the Costs tab. */
function budgetName(rule: BudgetRule, scope: ViewScope): string {
  if (rule.target.scope === 'contextGroup') return `${scope.label(rule.target.group)} budget`;
  if (rule.target.scope === 'source') return `Source ${rule.target.source} budget`;
  return budgetLabel(rule.target, rule.share);
}
