/**
 * The context Review slice, for the Context page: an item's metadata and status history,
 * statuses set in bulk, the Review queue, merging, not-duplicate, re-extracting, and the setting for new context. Each
 * endpoint runs the operation its hub fn runs (`hub/ctx_status`, `hub/ctx_review`, `hub/ctx_merge`,
 * `hub/ctx_not_duplicate`, `hub/ctx_reextract`, `hub/ctx_new_status_get` / `_set`), so the page and the chat can never
 * do different things. Setting a status, Review, merging and not-duplicate are open to everyone signed in, and each
 * operation lets them decide only what they may (a manager of an item's group; its owner hides and restores their own);
 * re-extracting and the setting are for admins (`adminOnly`, bound by the systems plugin).
 */
import { reject } from '@ayepi/core';
import { plugin } from '@ayepi/plugin';
import { contextReviewSlice } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import type { AdminOperations } from '../admin-ops.ts';
import { adminReadOperations } from '../person-ops.ts';
import type { FullHandlers } from './access.ts';
import type { systemsPlugin } from './systems.ts';

/** The longest a re-extraction from the page waits for its model calls, in all (ms). */
const REEXTRACT_WAIT = 10 * 60_000;

/** The context Review plugin. Requires the systems plugin, which binds `adminOnly`. */
export function contextReviewPlugin(hub: HubServices, systems: ReturnType<typeof systemsPlugin>, ops: AdminOperations) {
  const adminReads = adminReadOperations(hub);
  return plugin({ name: 'web.contextReview', spec: contextReviewSlice, requires: [systems] })
    .handlers((): FullHandlers<typeof contextReviewSlice> => {
      const { review } = hub.resources.questions;
      return {
        contextMetadata: async ({ data, user }) => {
          const record = await hub.catalog.context(data.name);
          // an item shared away from the person reads as if it weren't there
          if (record !== undefined && !(await hub.access.scope(user.id)).seesContext(record)) { throw reject(404, 'NO_CONTEXT', `there is no context ${data.name}`); }
          return review.metadata(data.name, { actor: user.id });
        },
        setContextStatus: ({ data, user }) => review.setStatus(data, { actor: user.id, admin: user.role === 'admin' }),
        // Review, merging and not-duplicate are for whoever decides the items: a manager of their group, or their owner
        contextReview: ({ data, user }) => review.review(data, { actor: user.id, admin: user.role === 'admin' }),
        mergeContext: ({ data, user }) => review.merge(data, { actor: user.id, admin: user.role === 'admin' }),
        notDuplicate: ({ data, user }) => review.notDuplicate(data, { actor: user.id, admin: user.role === 'admin' }),
        reextractContext: ({ data, user }) => review.reextract(data, { actor: user.id, admin: true }, AbortSignal.timeout(REEXTRACT_WAIT)),
        newContextStatus: ({ data, user }) => adminReads.ctx_new_status_get(data, user),
        setNewContextStatus: ({ data, user }) => ops.ctx_new_status_set(data, user.id),
      };
    });
}
