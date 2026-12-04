/**
 * The extensions slice: the extensions the hub loaded, for the app to load their web bundles (`GET /api/extensions`,
 * anyone), and what this hub may do with the notices an admin's banner shows (`GET /api/hubCapabilities`, signed in):
 * the licenses', and the hub's own when it is for one person but has other people (`access/people.ts`).
 */
import { plugin } from '@ayepi/plugin';
import { extensionsSlice, type ExtensionView } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import type { FullHandlers } from './access.ts';
import type { authPlugin } from './auth.ts';
import { PeopleRules } from '../../access/people.ts';

/** The extensions plugin. Requires the auth plugin, which binds `hubAuth`. */
export function extensionsPlugin(hub: HubServices, auth: ReturnType<typeof authPlugin>, extensions: () => readonly ExtensionView[]) {
  return plugin({ name: 'web.extensions', spec: extensionsSlice, requires: [auth] })
    .handlers((): FullHandlers<typeof extensionsSlice> => ({
      extensions: () => [...extensions()],
      // the hub's own notice beside the licenses': a one-person hub that has other people keeps them, and says so
      hubCapabilities: async () => {
        const view = hub.capabilities.view();
        const people = await new PeopleRules({ store: hub.store, capabilities: hub.capabilities }).notice();
        return people === undefined ? view : { ...view, notices: [people, ...view.notices] };
      },
    }));
}
