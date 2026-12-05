/**
 * The Costs tab (`ContextCostsView`): context spend in a window over a scope, read from the daily rollup
 * (`contextSpendDaily`: totals, spend over time, every breakdown) and the share rows (`modelCallShares`: the costliest
 * items, files and sources, and cost per useful item), with the budgets on the scope's groups and sources and the
 * receipts of its imports. A person who doesn't manage the scope sees only the spend on items they own.
 */
import {
  ActorId, COST_OP_WORDS, ContextCostOp, ContextCostsQuery, spendDay, type BudgetRule, type ContextBudgetUse, type ContextCostsView, type ContextReceipt, type ContextSpendDay, type CostBucket,
  type CostPerUseful, type CostPoint, type CostSlice, type ModelCallShare,
} from '@fnloom/core';
import { selectOf, type HubStore, type Where } from '../store/index.ts';
import { allRows, rows } from '../store/rows.ts';
import type { SpendReader } from '../execution/spend.ts';
import type { ContextOwnership } from '../context-owners/service.ts';
import { budgetLabel } from '../execution/spend.ts';
import { viewScope, type Viewer, type ViewScope } from './scope.ts';
import { groupIn } from './reads.ts';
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
    // the scope's groups, whose spend (theirs alone for someone who doesn't manage it) and the source asked about: all asked of the database
    const kept = { group: groupIn(scope.groups), ...(scope.manages ? {} : { owner: who.actor }), ...(query.source === undefined ? {} : { source: query.source }) };
    const series = buckets(from, to, query.bucket);
    const at = new Map(series.map((point) => [point.bucket, point]));
    const by = { op: new Map<string, CostSlice>(), source: new Map<string, CostSlice>(), owner: new Map<string, CostSlice>(), group: new Map<string, CostSlice>(), model: new Map<string, CostSlice>(), actor: new Map<string, CostSlice>() };
    const stackKeys = new Map<string, number>();
    let total = 0;
    let calls = 0;
    let computeMs = 0;
    const fromDay = spendDay(from);
    const daily = this.#deps.store.table('contextSpendDaily');
    for await (const row of rows(daily, { where: { ...kept, day: { gte: fromDay } } })) {
      total += row.cost;
      calls += row.calls;
      computeMs += row.computeMs;
      for (const kind of ['op', 'source', 'owner', 'group', 'model', 'actor'] as const) addTo(by[kind], row[kind], '', row);
      const point = at.get(bucketOf(row.day, query.bucket).key);
      const stack = row[query.stack];
      if (point !== undefined) {
        point.total += row.cost;
        point.parts[stack] = (point.parts[stack] ?? 0) + row.cost;
      }
      stackKeys.set(stack, (stackKeys.get(stack) ?? 0) + row.cost);
    }
    // the window before, added up per day by the database
    let previous = 0;
    for (const day of await daily.totals({ where: { ...kept, day: { gte: spendDay(from - query.days * DAY) } }, sum: ['cost'], by: 'day' })) {
      if (String(day.group) < fromDay) previous += day.sums['cost'] ?? 0;
    }
    const names = await this.#names([...by.owner.keys(), ...by.actor.keys()]);
    const label = (kind: 'op' | 'source' | 'owner' | 'group' | 'model' | 'actor', key: string): string => {
      switch (kind) {
        case 'op': { const op = ContextCostOp.safeParse(key); return op.success ? COST_OP_WORDS[op.data] : key; }
        case 'group': return scope.label(key);
        case 'owner': case 'actor': return key === '' ? 'Nobody' : names.get(key) ?? key;
        case 'source': return key === '' ? 'No source' : key;
        case 'model': return key === '' ? 'Computer time' : key;
      }
    };
    const labelled = (kind: keyof typeof by): Map<string, CostSlice> => new Map([...by[kind]].map(([key, slice]) => [key, { ...slice, label: label(kind, key) }]));
    const shares: Where<ModelCallShare> = { ...kept, at: { gte: from } };
    const bySource = await this.#slices(shares, 'source', (key) => label('source', key));
    return {
      from, to, total, previous, calls, computeMs, stack: query.stack, series,
      keys: [...stackKeys].sort((a, b) => b[1] - a[1]).map(([key]) => ({ key, label: label(query.stack, key) })),
      by: { op: sorted(labelled('op'), 20), source: sorted(labelled('source')), owner: sorted(labelled('owner')), group: sorted(labelled('group')), model: sorted(labelled('model')), actor: sorted(labelled('actor')) },
      top: await this.#top(shares, bySource),
      perUseful: await this.#perUseful(shares, bySource, from),
      budgets: await this.#budgets(scope, to),
      receipts: await this.#receipts(kept, from, scope.manages ? undefined : who.actor),
    };
  }

  /** Some people's names, by id (each read by key). */
  async #names(ids: readonly string[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids)].filter((id) => id !== '');
    const table = this.#deps.store.table('actors');
    const found = await Promise.all(wanted.map(async (id) => { const parsed = ActorId.safeParse(id); return parsed.success ? table.get(parsed.data) : undefined; }));
    return new Map(found.flatMap((actor) => (actor === undefined ? [] : [[actor.id, actor.name] as const])));
  }

  /**
   * The share rows' spend per value of one column, added up by the database: cost, tokens and computer time, and as
   * calls the shares that were model calls.
   */
  async #slices(where: Where<ModelCallShare>, column: 'item' | 'source' | 'sourceFile', label: (key: string) => string): Promise<Map<string, CostSlice>> {
    const table = this.#deps.store.table('modelCallShares');
    const [spent, called] = await Promise.all([
      table.totals({ where, sum: ['cost', 'tokens', 'computeMs'], by: column }),
      table.totals({ where: { ...where, call: { exists: true } }, sum: [], by: column }),
    ]);
    const calls = new Map(called.map((one) => [String(one.group ?? ''), one.count]));
    const out = new Map<string, CostSlice>();
    for (const one of spent) {
      const key = String(one.group ?? '');
      out.set(key, { key, label: label(key), cost: one.sums['cost'] ?? 0, calls: calls.get(key) ?? 0, tokens: one.sums['tokens'] ?? 0, computeMs: one.sums['computeMs'] ?? 0 });
    }
    return out;
  }

  /** The costliest items, files and sources. */
  async #top(where: Where<ModelCallShare>, bySource: ReadonlyMap<string, CostSlice>): Promise<ContextCostsView['top']> {
    const items = await this.#slices(where, 'item', (key) => key);
    items.delete('');
    const files = new Map<string, CostSlice>();
    // files per source, so two sources' files of one name stay apart
    for (const source of bySource.keys()) {
      for (const [file, slice] of await this.#slices({ ...where, source, sourceFile: { exists: true } }, 'sourceFile', (key) => key)) {
        const key = `${source}\u0000${file}`;
        files.set(key, { ...slice, key });
      }
    }
    const sources = new Map([...bySource].filter(([key]) => key !== ''));
    return { items: sorted(items), files: sorted(files), sources: sorted(sources) };
  }

  /** Per source: what was spent on its items, how many were used at least once in the window, and the cost per used item. */
  async #perUseful(where: Where<ModelCallShare>, bySource: ReadonlyMap<string, CostSlice>, from: number): Promise<CostPerUseful[]> {
    // the uses of the items that had spend here, the items read by the database from the same shares
    const used = await this.#deps.usage.used(from, selectOf('modelCallShares', 'item', where));
    const table = this.#deps.store.table('modelCallShares');
    const out: CostPerUseful[] = [];
    for (const [key, slice] of bySource) {
      const items = (await table.totals({ where: { ...where, source: key }, sum: [], by: 'item' })).map((one) => String(one.group ?? '')).filter((item) => item !== '');
      const count = items.filter((item) => useCount(used.get(item)) > 0).length;
      out.push({ key, label: slice.label, cost: slice.cost, used: count, items: items.length, ...(count === 0 ? {} : { perUsed: slice.cost / count }) });
    }
    return out.sort((a, b) => b.cost - a.cost);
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

  /** The scope's latest receipts (by the same groups, person and source as the spend). */
  async #receipts(kept: { readonly group: { in: string[] }; readonly source?: string }, from: number, by: ActorId | undefined): Promise<ContextReceipt[]> {
    const where: Where<ContextReceipt> = { group: kept.group, startedAt: { gte: from }, ...(by === undefined ? {} : { by }), ...(kept.source === undefined ? {} : { source: kept.source }) };
    return (await this.#deps.store.table('contextReceipts').find({ where, order: [['startedAt', 'desc']], limit: 20 })).items;
  }
}

/** A budget's name on the Costs tab. */
function budgetName(rule: BudgetRule, scope: ViewScope): string {
  if (rule.target.scope === 'contextGroup') return `${scope.label(rule.target.group)} budget`;
  if (rule.target.scope === 'source') return `Source ${rule.target.source} budget`;
  return budgetLabel(rule.target, rule.share);
}
