/**
 * For the schedule system's tests: its store in each placement a test runs it in. "With the system" is a real SQLite
 * file in the test's folder; "on the hub" is the hub's own store host on a file in that folder, its statements going
 * over the fake hub's link. Both run the system's real migrations. An external database (Postgres, SQL Server) is the
 * live test's (`store.live.test.ts`).
 *
 * ```ts
 * const where = storePlacement(placement, dir);
 * const kit = await testHub(schedule, impl, { ...where.options, config: {} });
 * // ...
 * await where.close();
 * ```
 */
import { join } from 'node:path';
import { InstanceName, SystemName, type InstanceRef } from '@fnloom/core';
import { hubStores } from '@fnloom/hub/stores/testing';
import { localStoreConnect } from '@fnloom/sdk/server/testing';
import type { TestHubOptions } from '@fnloom/sdk/testing';
import { scheduleMigrations } from './store.ts';

/** Where a test keeps the store. */
export type StorePlacement = 'system' | 'hub';

/** Every placement the tests run in. */
export const PLACEMENTS: readonly StorePlacement[] = ['system', 'hub'];

/** The schedule instance, as the hub's store host names its file. */
const REF: InstanceRef = { system: SystemName.parse('schedule'), instance: InstanceName.parse('main') };

/** `testHub` options that put the store where the test says, in `dir`, and how to let it go afterwards. */
export function storePlacement(placement: StorePlacement, dir: string): { readonly options: TestHubOptions; close(): Promise<void> } {
  const serve = { store: { migrations: scheduleMigrations } };
  if (placement === 'system') {
    return { options: { serve, host: { storeConnect: localStoreConnect(dir) } }, close: () => Promise.resolve() };
  }
  const stores = hubStores(join(dir, 'stores'));
  return {
    options: { serve, hub: { store: { placement: 'hub' } }, stores: stores.endpoints(REF) },
    close: () => stores.host.closeAll(),
  };
}
