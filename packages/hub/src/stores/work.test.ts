/**
 * The SDK's work backend on a store on the hub: a system whose store the hub keeps, served over the real link (the
 * fake hub's store endpoints answered by the hub's own store host), runs every shared check (`WORK_BACKEND_CHECKS`)
 * through the link driver. Its claims and counters only use statements the hub's guard lets through, and its
 * transactions are the hub's leases.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InstanceName, SystemName, type InstanceRef } from '@fnloom/core';
import { store, system, type StoreDb, type SystemStore } from '@fnloom/sdk';
import { serve, storeWorkBackend, workMigrations, type RunningSystem } from '@fnloom/sdk/server';
import { FakeHub, WORK_BACKEND_CHECKS } from '@fnloom/sdk/server/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hubStores, type HubStores } from './testing.ts';

const queued = system('queued', { description: 'Keeps a work queue in its store.' }).with({
  store: store({ description: 'Its work queue.' }),
});

const REF: InstanceRef = { system: SystemName.parse('queued'), instance: InstanceName.parse('main') };

let dir: string;
let stores: HubStores;
let running: RunningSystem<'queued'> | undefined;
let kept: SystemStore<StoreDb> | undefined;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'harness-hub-work-'));
  stores = hubStores(join(dir, 'stores'));
  const hub = new FakeHub({ config: {}, store: { placement: 'hub' } });
  hub.stores = stores.endpoints(REF);
  const impl = queued.implement({ lifecycle: { started: (ctx) => { kept = ctx.store; return Promise.resolve(); } } });
  running = await serve(queued, impl, { hub: 'ws://hub/link', state: join(dir, 'state'), store: { migrations: workMigrations() } }, hub.host());
  await running.ready();
});
afterAll(async () => {
  await running?.stop();
  await stores.host.closeAll();
  await rm(dir, { recursive: true, force: true });
});

/** The store the system was started with. */
function opened(): SystemStore<StoreDb> {
  if (kept === undefined) { throw new Error('the system has not started'); }
  return kept;
}

describe('storeWorkBackend on the hub', () => {
  for (const check of WORK_BACKEND_CHECKS) {
    it(check.name, () => check.run((options) => storeWorkBackend(opened(), options)));
  }

  it('keeps its rows in the hub\'s file for the instance', async () => {
    await storeWorkBackend(opened(), { queue: { name: 'seen' } }).queue.push('here');
    const rows = await stores.host.run(REF, { sql: "select body from work_queue where name = 'seen'", params: [] });
    expect(rows.rows).toEqual([{ body: 'here' }]);
  });
});
