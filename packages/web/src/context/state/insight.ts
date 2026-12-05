/**
 * The Context page's insight state: the tester's live trace (its steps as they stream, then the whole trace), the
 * saved traces, costs, activity, health, test questions, answer feedback and items' usage counts, each for the scope
 * the page shows (a group and those under it, the group alone, or every group).
 */
import { ContextTraceId } from '@fnloom/core';
import type {
  ContextActivityView, ContextBudgetResult, ContextBudgetSetArgs, ContextCostsQuery, ContextPagePrefs, ContextCostsView, ContextFeedbackPage, ContextHealthView, ContextScopeQuery, ContextTestSaveArgs, ContextTestsRunArgs, ContextTestsView, ContextTrace,
  ContextTraceArgs, ContextTracesPage, ContextUsage, QualifiedName, TraceCall, TraceHit, TraceNode, TurnId,
} from '@fnloom/core';
import { getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue';
import { Loaded, Task, type Outcome } from '../../state/loaded.ts';
import type { InsightApi, TraceEvents } from '../api/insight.ts';

/** What a trace shows while it runs: what has streamed so far. */
export interface LiveTrace {
  readonly id: ContextTraceId | undefined;
  readonly hits: readonly TraceHit[];
  readonly nodes: readonly TraceNode[];
  readonly calls: readonly TraceCall[];
  readonly reasons: ReadonlyMap<string, string>;
}

const EMPTY_LIVE: LiveTrace = { id: undefined, hits: [], nodes: [], calls: [], reasons: new Map() };

/** What the insight store needs. */
export interface InsightDeps {
  readonly api: InsightApi;
  readonly events: TraceEvents;
}

/** The insight state. */
export class ContextInsightStore {
  readonly #api: InsightApi;
  readonly #events: TraceEvents;
  /** The test running now: what streamed so far. */
  readonly live = shallowRef<LiveTrace>(EMPTY_LIVE);
  /** The last test's whole trace. */
  readonly trace = shallowRef<ContextTrace | undefined>(undefined);
  readonly tracing = new Task();
  readonly traces = new Loaded<ContextTracesPage>();
  /** Traces opened from the list or a chat answer, by id. */
  readonly opened = new Loaded<ContextTrace>();
  readonly costs = new Loaded<ContextCostsView>();
  readonly activity = new Loaded<ContextActivityView>();
  readonly health = new Loaded<ContextHealthView>();
  readonly tests = new Loaded<ContextTestsView>();
  readonly testing = new Task();
  readonly feedback = new Loaded<ContextFeedbackPage>();
  readonly voting = new Task();
  /** Items' usage over the last 90 days, by name, as rows asked for them. */
  readonly usage = ref<ReadonlyMap<string, ContextUsage>>(new Map());
  readonly exporting = new Task();
  readonly budgeting = new Task();
  /** The person's Context page choices as the hub keeps them (undefined until read). */
  readonly prefs = shallowRef<ContextPagePrefs | undefined>(undefined);

  constructor(deps: InsightDeps) {
    this.#api = deps.api;
    this.#events = deps.events;
  }

  /** Listen for live trace steps while the calling component lives. */
  follow(): void {
    const stop = this.#events((id, step) => {
      if (!this.tracing.busy.value) { return; }
      const live = this.live.value;
      if (live.id !== undefined && live.id !== id) { return; }
      switch (step.kind) {
        case 'hit': this.live.value = { ...live, id, hits: [...live.hits, step.hit] }; return;
        case 'node': this.live.value = { ...live, id, nodes: [...live.nodes, step.node] }; return;
        case 'call': this.live.value = { ...live, id, calls: [...live.calls, step.call] }; return;
        case 'reason': this.live.value = { ...live, id, reasons: new Map([...live.reasons, [step.node, step.reason]]) }; return;
        case 'done': this.trace.value = step.trace; return;
      }
    });
    if (getCurrentScope() !== undefined) { onScopeDispose(stop); }
  }

  /** Run a test; its steps fill `live` as they come, then `trace` holds the whole of it. */
  async test(args: ContextTraceArgs): Promise<Outcome<ContextTrace>> {
    this.live.value = EMPTY_LIVE;
    this.trace.value = undefined;
    const result = await this.tracing.run(() => this.#api.trace.call(args), "Couldn't run the test.");
    if (result.ok) { this.trace.value = result.value; }
    return result;
  }

  async loadTraces(scope: ContextScopeQuery & { readonly turn?: TurnId }, quiet = false): Promise<void> {
    await this.traces.load(() => this.#api.traces.call({ ...scope, limit: 50 }), "Couldn't load the saved traces.", quiet);
  }

  /** Open a saved trace by its id (from the list, or a chat answer's link); an id that isn't one opens nothing. */
  async open(given: string): Promise<void> {
    const id = ContextTraceId.safeParse(given);
    if (!id.success) { return; }
    await this.opened.load(() => this.#api.traceOne.call({ id: id.data }), "Couldn't load that trace.");
  }

  async loadCosts(query: ContextCostsQuery, quiet = false): Promise<void> {
    await this.costs.load(() => this.#api.costs.call(query), "Couldn't load the costs.", quiet);
  }

  async loadActivity(scope: ContextScopeQuery, quiet = false): Promise<void> {
    await this.activity.load(() => this.#api.activity.call({ ...scope, days: 30, limit: 200 }), "Couldn't load the activity.", quiet);
  }

  async loadHealth(scope: ContextScopeQuery, quiet = false): Promise<void> {
    await this.health.load(() => this.#api.health.call(scope), "Couldn't load how fresh the context is.", quiet);
  }

  async loadTests(scope: ContextScopeQuery, quiet = false): Promise<void> {
    await this.tests.load(() => this.#api.tests.call(scope), "Couldn't load the test questions.", quiet);
  }

  async saveTest(args: ContextTestSaveArgs, scope: ContextScopeQuery): Promise<Outcome<unknown>> {
    const result = await this.testing.run(() => this.#api.saveTest.call(args), "Couldn't save the test question.");
    if (result.ok) { await this.loadTests(scope, true); }
    return result;
  }

  async removeTest(id: Parameters<InsightApi['removeTest']['call']>[0]['id'], scope: ContextScopeQuery): Promise<Outcome<unknown>> {
    const result = await this.testing.run(() => this.#api.removeTest.call({ id }), "Couldn't remove the test question.");
    if (result.ok) { await this.loadTests(scope, true); }
    return result;
  }

  /** Run a scope's test questions (or some); the list then shows each result against the run before. */
  async runTests(scope: ContextScopeQuery, ids?: ContextTestsRunArgs['ids']): Promise<Outcome<ContextTestsView>> {
    const result = await this.testing.run(() => this.#api.runTests.call({ ...scope, ...(ids === undefined ? {} : { ids }) }), "Couldn't run the test questions.");
    if (result.ok) { await this.loadTests(scope, true); }
    return result;
  }

  async loadFeedback(scope: ContextScopeQuery, quiet = false): Promise<void> {
    await this.feedback.load(() => this.#api.feedback.call({ ...scope, open: true, limit: 50 }), "Couldn't load the answer feedback.", quiet);
  }

  async reviewed(id: Parameters<InsightApi['feedbackReviewed']['call']>[0]['id'], scope: ContextScopeQuery): Promise<Outcome<unknown>> {
    const result = await this.voting.run(() => this.#api.feedbackReviewed.call({ id }), "Couldn't clear that.");
    if (result.ok) { await this.loadFeedback(scope, true); }
    return result;
  }

  /** A thumbs up or down on a chat answer. */
  async vote(turn: TurnId, vote: 'up' | 'down'): Promise<Outcome<{ items: readonly QualifiedName[] }>> {
    return this.voting.run(() => this.#api.vote.call({ turn, vote }), "Couldn't save that.");
  }

  /** The usage of the items a list shows (quietly; a row without one shows none). */
  async loadUsage(names: readonly QualifiedName[]): Promise<void> {
    const wanted = [...new Set(names)].slice(0, 200);
    if (wanted.length === 0) { return; }
    try {
      const { items } = await this.#api.usage.call({ names: wanted, days: 90 });
      this.usage.value = new Map([...this.usage.value, ...items.map((item) => [item.item, item] as const)]);
    } catch { /* the rows show without their usage */ }
  }

  /** Read the person's Context page choices from the hub (quietly: the page keeps its cached choice when this fails). */
  async loadPrefs(): Promise<ContextPagePrefs | undefined> {
    try { this.prefs.value = await this.#api.prefs.call({}); } catch { /* the cached choice stands */ }
    return this.prefs.value;
  }

  /** Keep a choice on the hub, so it follows the person to every device. */
  async savePrefs(prefs: ContextPagePrefs): Promise<void> {
    this.prefs.value = prefs;
    try { await this.#api.setPrefs.call(prefs); } catch { /* kept on this device; the next change tries again */ }
  }

  /** Set or replace a group's budget (its managers); the costs reload. */
  async setBudget(args: ContextBudgetSetArgs, reload: ContextCostsQuery): Promise<Outcome<ContextBudgetResult>> {
    const result = await this.budgeting.run(() => this.#api.setBudget.call(args), "Couldn't set the budget.");
    if (result.ok) { await this.loadCosts(reload, true); }
    return result;
  }

  async clearBudget(group: string, reload: ContextCostsQuery): Promise<Outcome<unknown>> {
    const result = await this.budgeting.run(() => this.#api.clearBudget.call({ group }), "Couldn't clear the budget.");
    if (result.ok) { await this.loadCosts(reload, true); }
    return result;
  }

  /** A scope's items as JSON lines. */
  async dataset(scope: ContextScopeQuery & { readonly group: string }): Promise<Outcome<{ jsonl: string; items: number }>> {
    return this.exporting.run(() => this.#api.dataset.call(scope), "Couldn't export them.");
  }
}
