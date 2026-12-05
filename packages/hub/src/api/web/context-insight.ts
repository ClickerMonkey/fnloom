/**
 * The context insight slice, for the Context page's Search, Costs, Activity, Review and Contributors tabs and a chat
 * answer's "Show the crawl" and thumbs: each runs the insight service (`context-insight/`) as the signed-in person.
 * A test (`traceContext`) streams its steps to them as `trace` events while it runs.
 */
import { plugin } from '@ayepi/plugin';
import { reject } from '@ayepi/core';
import { contextInsightSlice, levelReaches, type ContextTrace } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import type { FullHandlers } from './access.ts';
import type { authPlugin } from './auth.ts';
import { viewScope, type Viewer } from '../../context-insight/scope.ts';

/** The longest a test from the page runs, in all (ms). */
const TRACE_WAIT = 10 * 60_000;

/** The context insight plugin. */
export function contextInsightPlugin(hub: HubServices, auth: ReturnType<typeof authPlugin>) {
  return plugin({ name: 'web.contextInsight', spec: contextInsightSlice, requires: [auth] })
    .handlers((): FullHandlers<typeof contextInsightSlice> => {
      const as = (user: { readonly id: Viewer['actor']; readonly role: string }): Viewer => ({ actor: user.id, admin: user.role === 'admin' });
      const insight = () => hub.resources.insight;
      /** A saved trace this person may read: theirs, one about a chat they are in, or any for an admin. */
      const readable = async (trace: ContextTrace | undefined, who: Viewer): Promise<ContextTrace> => {
        if (trace === undefined) throw reject(404, 'NO_TRACE', 'there is no such trace');
        if (who.admin || trace.by === who.actor) return trace;
        if (trace.session !== undefined) {
          const chat = await hub.store.table('sessions').get(trace.session);
          if (chat !== undefined && (chat.owner === who.actor || chat.participants.some((one) => one.actor === who.actor))) return trace;
        }
        if (trace.group !== undefined) {
          const scope = await viewScope(hub.resources.owners, { group: trace.group }, who).catch(() => undefined);
          if (scope?.manages === true) return trace;
        }
        throw reject(404, 'NO_TRACE', 'there is no such trace');
      };
      /**
       * `readable` for a list of traces: the same rules, with each chat read once and the groups the person manages
       * worked out once from the tree, not once per trace.
       */
      const listReadable = (who: Viewer): ((trace: ContextTrace) => Promise<boolean>) => {
        const chats = new Map<string, Promise<boolean>>();
        let managed: Promise<ReadonlySet<string>> | undefined;
        return async (trace) => {
          if (who.admin || trace.by === who.actor) return true;
          if (trace.session !== undefined) {
            const session = trace.session;
            let inChat = chats.get(session);
            if (inChat === undefined) {
              inChat = hub.store.table('sessions').get(session).then((chat) => chat !== undefined && (chat.owner === who.actor || chat.participants.some((one) => one.actor === who.actor)));
              chats.set(session, inChat);
            }
            if (await inChat) return true;
          }
          if (trace.group === undefined) return false;
          managed ??= hub.resources.owners.tree({ actor: who.actor, admin: who.admin })
            .then(({ groups }) => new Set(groups.filter((group) => levelReaches(group.level, 'manage')).map((group) => group.id)));
          return (await managed).has(trace.group);
        };
      };
      return {
        traceContext: ({ data, user }) => insight().tracer.test(data, as(user), AbortSignal.timeout(TRACE_WAIT)),
        contextTraces: async ({ data, user }) => {
          const who = as(user);
          return insight().tracer.list(data, who, listReadable(who));
        },
        contextTrace: async ({ data, user }) => readable(await hub.store.table('contextTraces').get(data.id), as(user)),
        contextCosts: ({ data, user }) => insight().costs.view(data, as(user)),
        contextActivity: ({ data, user }) => insight().activity.view(data, as(user)),
        contextHealth: ({ data, user }) => insight().views.health(data, as(user)),
        contextUsage: async ({ data }) => ({ items: await insight().usage.of(data.names, data.days) }),
        voteAnswer: ({ data, user }) => insight().views.vote(data, as(user)),
        contextFeedback: ({ data, user }) => insight().views.feedback(data, as(user)),
        feedbackReviewed: ({ data, user }) => insight().views.reviewed(data.id, as(user)),
        contextTests: ({ data, user }) => insight().views.tests(data, as(user)),
        saveContextTest: ({ data, user }) => insight().views.saveTest(data, as(user)),
        removeContextTest: ({ data, user }) => insight().views.removeTest(data.id, as(user)),
        runContextTests: ({ data, user }) => insight().views.runTests(data, as(user), AbortSignal.timeout(TRACE_WAIT)),
        contextContributors: ({ data, user }) => insight().views.contributors(data, as(user)),
        exportContextDataset: ({ data, user }) => insight().views.dataset(data, as(user)),
        setContextBudget: ({ data, user }) => insight().budgets.set(data, as(user)),
        clearContextBudget: ({ data, user }) => insight().budgets.clear(data, as(user)),
        contextPrefs: ({ user }) => insight().budgets.prefs(user.id),
        setContextPrefs: ({ data, user }) => insight().budgets.setPrefs(data, user.id),
      };
    });
}
