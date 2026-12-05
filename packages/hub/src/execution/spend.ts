/**
 * Reading spend from the ledger: what has gone against a budget in its current period. A budget's scope decides which
 * ledger lines count: everything (the hub), the hub's own work (lines no run made), one user, the members of a pooled
 * group, one session, system, fn or model.
 */
import type { ActorId, BudgetRule, HubWorkPurpose, HubWorkSpend, LedgerEntry, LimitScope, Usd } from '@fnloom/core';
import type { HubStore, Where } from '../store/index.ts';
import { allRows } from '../store/rows.ts';
import { contextUsed } from '../context-costs/budgets.ts';


/** What a budget has used in its period: the cost, the tokens and the model calls (its ledger lines). */
export interface SpendUse {
  readonly cost: Usd;
  readonly tokens: number;
  readonly calls: number;
}

/** Nothing used. */
export const NO_USE: SpendUse = { cost: 0, tokens: 0, calls: 0 };

/** What has been spent against budgets. */
export interface SpendReader {
  /**
   * The spend counted by a budget in its current period (window or all time). `actor` is whose allowance an
   * each-member group budget counts; without one it counts nothing. Per-turn budgets count a turn's own cost instead.
   */
  spent(rule: BudgetRule, input: { actor?: ActorId | undefined; now: number }): Promise<Usd>;
  /** Like `spent`, with the tokens and calls (ledger lines) counted too, for `maxTokens` and `maxCalls`. */
  used(rule: BudgetRule, input: { actor?: ActorId | undefined; now: number }): Promise<SpendUse>;
}

/** Spend added up from the ledger table, page by page. */
export class LedgerSpend implements SpendReader {
  readonly #store: HubStore;

  constructor(store: HubStore) {
    this.#store = store;
  }

  async spent(rule: BudgetRule, input: { actor?: ActorId | undefined; now: number }): Promise<Usd> {
    return (await this.used(rule, input)).cost;
  }

  async used(rule: BudgetRule, input: { actor?: ActorId | undefined; now: number }): Promise<SpendUse> {
    if (rule.period === 'per-turn') return NO_USE;
    if (rule.target.scope === 'contextGroup' || rule.target.scope === 'source') return contextUsed(this.#store, rule.target, rule.period === 'all-time' ? undefined : input.now - rule.period.window);
    const scope = await this.#where(rule.target, rule.share, input.actor);
    if (scope === undefined) return NO_USE;
    const where: Where<LedgerEntry> = rule.period === 'all-time' ? scope : { ...scope, at: { gt: input.now - rule.period.window } };
    // added up by the database: a budget is checked before every model call, and the ledger grows with each
    const [total] = await this.#store.table('ledger').totals({ where, sum: ['cost', 'tokens'] });
    return total === undefined ? NO_USE : { cost: total.sums['cost'] ?? 0, tokens: total.sums['tokens'] ?? 0, calls: total.count };
  }

  /** The ledger lines a scope counts; undefined when it counts none (a group with no members, a turn-scoped window). */
  async #where(target: LimitScope, share: BudgetRule['share'], actor: ActorId | undefined): Promise<Where<LedgerEntry> | undefined> {
    switch (target.scope) {
      case 'hub': return {};
      case 'work': return { run: { exists: false } };
      case 'user': return { actor: target.user };
      case 'session': return { session: target.session };
      case 'system': return { system: target.system };
      case 'fn': return { fn: target.fn };
      case 'model': return { model: target.model };
      case 'turn': case 'contextGroup': case 'source': return undefined;
      case 'group': {
        if (share === 'each') return actor === undefined ? undefined : { actor };
        const members = await this.#members(target.group);
        return members.length === 0 ? undefined : { actor: { in: members } };
      }
    }
  }

  async #members(group: ActorId): Promise<ActorId[]> {
    return (await allRows(this.#store.table('memberships'), { where: { group } })).map((m) => m.user);
  }
}

/** How the turn's own cap reads ("limited by: this message"). */
export const TURN_LABEL = 'this message';

/** A budget's level, as people read it ("limited by: session total"). */
export function budgetLabel(scope: LimitScope, share?: BudgetRule['share']): string {
  switch (scope.scope) {
    case 'hub': return 'hub budget';
    case 'work': return 'hub work budget';
    case 'group': return share === 'each' ? 'group allowance' : 'group budget';
    case 'user': return 'your budget';
    case 'session': return 'session total';
    case 'turn': return TURN_LABEL;
    case 'system': return `${scope.system} budget`;
    case 'fn': return `${scope.fn} budget`;
    case 'model': return `${scope.model} budget`;
    case 'contextGroup': return 'context group budget';
    case 'source': return 'source budget';
  }
}

const DAY = 86_400_000;

/**
 * The hub's own work's spend (ledger lines no run made) by purpose, most first, over the last day and the last 30 days:
 * the "Hub work" line on Admin › Budgets, shown whether or not a budget is set.
 */
export async function hubWorkSpend(store: HubStore, now: number): Promise<HubWorkSpend> {
  // added up by purpose in the database, never line by line
  const spend = async (since: number): Promise<HubWorkPurpose[]> => {
    const groups = await store.table('ledger').totals({ where: { run: { exists: false }, at: { gt: since } }, sum: ['cost'], by: 'purpose' });
    const byPurpose = new Map<string, HubWorkPurpose>();
    for (const group of groups) {
      // a line with no purpose is the hub's own
      const purpose = group.group === undefined ? 'hub' : String(group.group);
      const was = byPurpose.get(purpose) ?? { purpose, cost: 0, calls: 0 };
      byPurpose.set(purpose, { purpose, cost: was.cost + (group.sums['cost'] ?? 0), calls: was.calls + group.count });
    }
    return [...byPurpose.values()].sort((a, b) => b.cost - a.cost || a.purpose.localeCompare(b.purpose));
  };
  const [day, month] = await Promise.all([spend(now - DAY), spend(now - 30 * DAY)]);
  return { day, month };
}
