/**
 * Workers over the web API (admins): the Workers page (the switch, the workers the launcher keeps, the queue and how
 * responsive the hub is) and the switch itself.
 */
import { plugin } from '@ayepi/plugin';
import { workersSlice } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import type { FullHandlers } from './access.ts';
import type { systemsPlugin } from './systems.ts';

/** The workers plugin. Requires the systems plugin, which binds `adminOnly`. */
export function workersPlugin(hub: HubServices, systems: ReturnType<typeof systemsPlugin>) {
  return plugin({ name: 'web.workers', spec: workersSlice, requires: [systems] })
    .handlers((): FullHandlers<typeof workersSlice> => ({
      workers: () => hub.workers.view(),
      setWorkers: ({ data, user }) => hub.workers.set(data, user.id),
    }));
}
