/**
 * The hub's data steps: changes to stored rows the migrator can't derive from the schemas, each with its header
 * (core's `DataStepHeader`). Each runs once and is recorded in `_hub` (`hub-meta.ts`), so starts stop rescanning
 * whole tables for work that was done long ago. A store that keeps no bookkeeping (a test double) runs them all.
 *
 * Adding one: give it a new, stable id (never reuse one), its kind (`expand` adds and never changes what an older hub
 * reads; `data` rewrites rows; `contract` removes, only in a release after its expand) and the version it ships in, and
 * add it where it runs. A step must be idempotent: a crash before it is recorded runs it again.
 */
import { createHash } from 'node:crypto';
import type { Logger } from '@ayepi/log';
import type { DataStepHeader } from '@fnloom/core';
import { HubMeta, type DataStep } from './hub-meta.ts';
import type { HubStore } from './index.ts';
import { FN_NAME_MIGRATION_STEPS, FN_RENAMES, migrateFnNames } from './migrate-fn-names.ts';

/**
 * The headers of the hub's data steps, the one list (the release tooling snapshots it, `scripts/release/flags.ts`).
 * Where each runs: `boot/modules.ts`.
 */
export const HUB_DATA_STEPS = {
  /** Build 5's fn versions and build 7's type versions into the one history table. */
  fnVersions: { id: 'catalog.fn-versions-history', kind: 'data', since: '0.0.0' },
  /** Build 8's hub widgets become the widgets system's. */
  widgets: { id: 'tables.widgets-to-widgets-system', kind: 'data', since: '0.0.0' },
  /** Build 1's single-instance system rows onto instances; per-service api instances onto services. */
  legacyInstances: { id: 'link.legacy-instances', kind: 'data', since: '0.0.0' },
} as const satisfies Record<string, DataStepHeader>;

/** Every data step header the hub has, the fn-names migration's with its current id. */
export function hubDataStepHeaders(): DataStepHeader[] {
  return [HUB_DATA_STEPS.fnVersions, HUB_DATA_STEPS.widgets, fnNamesHeader(), HUB_DATA_STEPS.legacyInstances];
}

/** Run data steps against a store: recorded in its `_hub` when it keeps one, else all of them. */
export async function runDataSteps(store: Pick<HubStore, 'meta'>, log: Logger, steps: readonly DataStep[], options: { readonly version: string; readonly clock: () => number }): Promise<Record<string, number>> {
  if (store.meta === undefined) {
    const ran: Record<string, number> = {};
    for (const step of steps) ran[step.header.id] = await step.run();
    return ran;
  }
  return new HubMeta(store.meta, { ...options, log }).runSteps(steps);
}

/** A step from a header and its work. */
export function dataStep(header: DataStepHeader, run: () => Promise<number>): DataStep {
  return { header, run };
}

/**
 * The id of the one fn-names migration (`migrate-fn-names.ts`): it names the renames and the steps it holds, so adding
 * a rename or a step there makes a new id, and the migration runs once more over the stored names.
 */
export function fnNamesStepId(renames: ReadonlyMap<string, string> = FN_RENAMES, steps: readonly { readonly name: string }[] = FN_NAME_MIGRATION_STEPS): string {
  const digest = createHash('sha256').update(JSON.stringify({ renames: [...renames].sort(), steps: steps.map((step) => step.name) })).digest('hex').slice(0, 12);
  return `store.fn-names.${digest}`;
}

/** The fn-names migration as a data step (its id changes whenever its renames or steps do). */
/** The fn-names migration's header. */
export function fnNamesHeader(): DataStepHeader {
  return { id: fnNamesStepId(), kind: 'data', since: '0.0.0' };
}

export function fnNamesStep(store: HubStore, log: Logger): DataStep {
  return dataStep(fnNamesHeader(), async () => {
    const report = await migrateFnNames(store, log);
    return Object.values(report).reduce((sum, n) => sum + n, 0);
  });
}
