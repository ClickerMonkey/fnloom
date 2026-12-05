/**
 * The Context page's insight services (`HubServices.resources.insight`): context traces and the tester
 * (`trace.ts`), usage counters (`usage.ts`), costs (`costs.ts`), activity (`activity.ts`), and feedback, health, test
 * questions, contributor measures and the dataset export (`views.ts`). Built with the resources module, since they
 * read the group tree through context owners.
 */
import type { Logger } from '@ayepi/log';
import type { IdRandom } from '@fnloom/core';
import { ContextActivity } from './activity.ts';
import { ContextBudgets } from './budgets.ts';
import { ContextCosts } from './costs.ts';
import { ContextTracer, type TracerDeps } from './trace.ts';
import { ContextUsageCounter } from './usage.ts';
import { ContextViews } from './views.ts';
import type { SpendReader } from '../execution/spend.ts';

export { ContextTracer, TraceBuilder, TRACE_PURPOSE, subtreeOf } from './trace.ts';
export { ContextUsageCounter, useCount } from './usage.ts';

/** What the insight services are built from. */
export type InsightDeps = TracerDeps & {
  readonly log: Logger;
  readonly random?: IdRandom | undefined;
  readonly spend: () => SpendReader;
  /** Whether a capability is on (the edition's parts); absent: every one is. */
  readonly has?: ((capability: string) => boolean) | undefined;
};

/** Every insight service, built once. */
export class ContextInsight {
  readonly tracer: ContextTracer;
  readonly usage: ContextUsageCounter;
  readonly costs: ContextCosts;
  readonly activity: ContextActivity;
  readonly views: ContextViews;
  /** Groups' budgets by their managers, and people's Context page choices. */
  readonly budgets: ContextBudgets;

  constructor(deps: InsightDeps) {
    const { store, clock, owners } = deps;
    this.tracer = new ContextTracer(deps);
    this.usage = new ContextUsageCounter({ store, clock, log: deps.log });
    this.costs = new ContextCosts({ store, clock, owners, spend: deps.spend, usage: this.usage });
    this.activity = new ContextActivity({ store, clock, owners });
    this.views = new ContextViews({ store, clock, random: deps.random, owners, usage: this.usage, tracer: this.tracer, has: deps.has });
    this.budgets = new ContextBudgets({ store, clock, log: deps.log, random: deps.random, bus: deps.bus, owners });
  }
}
