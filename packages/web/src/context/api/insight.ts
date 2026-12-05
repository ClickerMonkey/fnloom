/**
 * The Context page's insight callers (`contextInsightSlice`): the context search and crawl tester and saved traces,
 * costs, activity, health (freshness and the coverage map), usage counts, answer feedback, test questions, contributor
 * measures and the dataset export. Live trace steps come through `TraceEvents`.
 */
import type { ContextTraceId, TraceStep } from '@fnloom/core';
import type { Hub } from '../../api/client.ts';
import type { UserEvents } from '../../api/notifications.ts';

/** Make the insight callers. */
export function insightApi(hub: Hub) {
  return {
    trace: hub.caller('traceContext'),
    traces: hub.caller('contextTraces', { lastOnly: true }),
    traceOne: hub.caller('contextTrace', { dedupe: true }),
    costs: hub.caller('contextCosts', { lastOnly: true }),
    activity: hub.caller('contextActivity', { lastOnly: true }),
    health: hub.caller('contextHealth', { lastOnly: true }),
    usage: hub.caller('contextUsage', { lastOnly: true }),
    vote: hub.caller('voteAnswer'),
    feedback: hub.caller('contextFeedback', { lastOnly: true }),
    feedbackReviewed: hub.caller('feedbackReviewed'),
    tests: hub.caller('contextTests', { lastOnly: true }),
    saveTest: hub.caller('saveContextTest'),
    removeTest: hub.caller('removeContextTest'),
    runTests: hub.caller('runContextTests'),
    contributors: hub.caller('contextContributors', { lastOnly: true }),
    dataset: hub.caller('exportContextDataset'),
    setBudget: hub.caller('setContextBudget'),
    clearBudget: hub.caller('clearContextBudget'),
    prefs: hub.caller('contextPrefs', { dedupe: true }),
    setPrefs: hub.caller('setContextPrefs'),
  };
}

/** The insight callers. */
export type InsightApi = ReturnType<typeof insightApi>;

/** Listen to the steps of traces this person runs; returns the function that stops listening. */
export type TraceEvents = (listener: (trace: ContextTraceId, step: TraceStep) => void) => () => void;

/** Trace steps from the user's live events. */
export function traceEvents(events: UserEvents): TraceEvents {
  return (listener) => events((event) => { if (event.type === 'trace') { listener(event.trace, event.step); } });
}
