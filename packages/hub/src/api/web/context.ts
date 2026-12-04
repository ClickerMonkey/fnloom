/**
 * The context slice (resources lane): every context item and its links both ways, memory written and forgotten, and
 * links drawn and removed by people, through `hub.resources.context` (`ContextLibrary`, over the contextor's
 * `ContextGraph`), as the signed-in person. `remember` is `hub/remember`'s operation with the scope as given: the browser
 * has no chat session, so a `session` memory (the schema's default) is refused here as it is outside a chat.
 */
import { reject } from '@ayepi/core';
import { plugin } from '@ayepi/plugin';
import { contextSlice } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import type { FullHandlers } from './access.ts';
import type { authPlugin } from './auth.ts';
import type { HubReads } from '../reads.ts';
import { personOperations } from '../person-ops.ts';

/** The context plugin. */
export function contextPlugin(hub: HubServices, auth: ReturnType<typeof authPlugin>, reads: HubReads) {
  const person = personOperations(hub);
  return plugin({ name: 'web.context', spec: contextSlice, requires: [auth] })
    .handlers((): FullHandlers<typeof contextSlice> => {
      const { context } = hub.resources;
      return {
        contexts: async ({ data, user }) => {
          if (data.query !== undefined) { return reads.lists.contexts(data.query, user, data.search); }
          const [access, page] = await Promise.all([hub.access.scope(user.id), context.list(data, { actor: user.id })]);
          return { ...page, items: page.items.filter((item) => access.seesContext(item)) };
        },
        contextItem: async ({ data, user }) => {
          const record = await hub.catalog.context(data.name);
          // an item shared with other people reads as if it weren't there
          if (record !== undefined && !(await hub.access.scope(user.id)).seesContext(record)) { throw reject(404, 'NO_CONTEXT', `there is no context ${data.name}`); }
          return context.item(data.name, { actor: user.id });
        },
        remember: ({ data, user }) => context.remember(data, { actor: user.id, admin: user.role === 'admin' }),
        updateMemory: ({ data, user }) => context.update(data, { actor: user.id, admin: user.role === 'admin' }),
        forget: ({ data, user }) => context.forget(data.name, { actor: user.id, admin: user.role === 'admin' }),
        linkContext: ({ data, user }) => person.ctx_link(data, user),
        unlinkContext: ({ data, user }) => person.ctx_unlink(data, user),
      };
    });
}
