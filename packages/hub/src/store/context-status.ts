/**
 * The store migration's `context-status` step: context items got a status, and the old
 * switch (`disabled`) became `status: 'hidden'`. Each row with `disabled` loses it: switched off becomes hidden (with a
 * reason a person reads), switched on keeps its status. Every row is written with its status and a `lastModified` (its
 * `updatedAt` when it has none), so the database's `status` column is set on old rows too and filters on it find them.
 * Rows from before count as checked for duplicates against their current text, so the check covers what comes in and
 * changes from now on (`migratedStatus`).
 * Idempotent: a row that has a stored status, no `disabled` and a `lastModified` is left alone. This is the one reader of
 * the legacy field (`ContextRecord.disabled`). It runs as a step of the one store migration (`migrate-fn-names.ts`).
 */
import type { Logger } from '@ayepi/log';
import type { ContextRecord } from '@fnloom/core';
import { metadataHash } from '../questions/metadata.ts';
import type { HubStore } from './index.ts';
import type { FnNameMigrationStep } from './migrate-fn-names.ts';
import { rows } from './rows.ts';

/** Why a migrated item is hidden. */
export const MIGRATED_HIDDEN_REASON = 'Switched off before context had statuses.';

/**
 * One record as it is after the step, or undefined when it needs nothing. `stored` says whether its row had a status
 * column value. An item that was there before statuses counts as checked for duplicates against its current text
 * (`checked`, at `at`): the check runs on what comes in and changes from now on, not on everything the hub ever had.
 */
export function migratedStatus(record: ContextRecord, stored: boolean, at = record.updatedAt): ContextRecord | undefined {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- the migration is the one reader of the legacy field it moves
  const { disabled, ...rest } = record;
  if (disabled === undefined && stored && record.lastModified !== undefined) return undefined;
  const hidden = disabled === true && record.status === 'active';
  return {
    ...rest, lastModified: record.lastModified ?? record.updatedAt,
    ...(hidden ? { status: 'hidden' as const, statusReason: MIGRATED_HIDDEN_REASON } : {}),
    ...(record.checked === undefined ? { checked: { contentHash: metadataHash(record), at } } : {}),
  };
}

/**
 * Run the step over the context rows it changes. Returns how many changed. It runs at every start, so it reads only the
 * rows that need it, each found by its column: no stored status, the old switch still there, or no `lastModified`.
 */
export async function migrateContextStatus(store: HubStore, log: Logger): Promise<number> {
  // rows whose status column is NULL were stored before statuses (they read as `active` through the schema's default)
  const unset = new Set<string>();
  for await (const record of rows(store.table('context'), { where: { status: { exists: false } } })) unset.add(record.name);
  const changed = new Map<string, ContextRecord>();
  const now = Date.now();
  // the old switch is read only here, the one reader of the legacy field the step moves
  for (const where of [{ status: { exists: false } }, { disabled: { exists: true } }, { lastModified: { exists: false } }] as const) {
    for await (const record of rows(store.table('context'), { where })) {
      if (changed.has(record.name)) continue;
      const next = migratedStatus(record, !unset.has(record.name), now);
      if (next !== undefined) changed.set(record.name, next);
    }
  }
  if (changed.size === 0) return 0;
  await store.tx(async (tx) => { for (const record of changed.values()) await tx.table('context').put(record); });
  log.info('store.context-status.migrated', { records: changed.size, hidden: [...changed.values()].filter((record) => record.statusReason === MIGRATED_HIDDEN_REASON).length });
  return changed.size;
}

/** The step in the one store migration's list (`FN_NAME_MIGRATION_STEPS`). */
export const CONTEXT_STATUS_STEP: FnNameMigrationStep = { name: 'context-status', run: ({ store, log }) => migrateContextStatus(store, log) };
