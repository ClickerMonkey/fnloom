/**
 * Context traces (`core/context-trace.ts`): the Search tab's tester (`hub/ctx_trace`, a dry run of search and crawl
 * that loads nothing into any chat) and the saved trace of every real `hub/ctx_search` and `hub/ctx_crawl`. The crawl
 * is the one `ContextCrawler` real crawls use, with a step sink (`CrawlPlan.onStep`), so a test walks exactly as a chat
 * would. Steps stream to the person who ran it over the bus (`ctx.trace.step`), so the tree fills live; the whole trace
 * is saved (`contextTraces`) and kept `FNLOOM_CONTEXT_TRACE_DAYS` days.
 *
 * Costs: a judging call's cost is split over its hits, a crawl level's calls over their questions, each by its
 * characters. Explain (opt in) asks the metadata role's model for a one-line reason per decision, recorded as the
 * trace's own extra cost (`op: 'trace'`).
 */
import { a } from '@aeye/schema';
import {
  ContextTraceArgs, mintId, SystemName, modelSeesContext, questionCosts, type ActorId, type ContextAttribution, type ContextRecord, type ContextTrace, type ContextTraceKind, type ContextTraceSummary, type ContextTracesPage, type ContextTracesQuery, type FnSearchHit,
  type FnSearchPage, type FnSearchQuery, type IdRandom, type LlmMessage, type ModelCallId, type QualifiedName, type ResolvedRole, type RunId, type SessionId, type TraceCall, type TraceHit,
  type TraceNode, type TraceStep, type TurnId,
} from '@fnloom/core';
import type { Logger } from '@ayepi/log';
import { reject } from '@ayepi/core';
import type { AccessScope } from '../access/index.ts';
import { seesContextNamed } from '../access/scope.ts';
import type { EventBus } from '../bus.ts';
import type { Catalog } from '../catalog/index.ts';
import type { ContextOwnership } from '../context-owners/service.ts';
import { placed } from '../context-owners/rights.ts';
import { ContextCrawler, type CrawlOutcome, type CrawlStep } from '../contextor/crawl.ts';
import type { LlmGateway } from '../execution/index.ts';
import type { Asker, FnSearch } from '../fns/index.ts';
import type { Decider } from '../models/index.ts';
import { structuredAnswer } from '../models/structured.ts';
import type { HubStore, Where } from '../store/index.ts';

/** What a test's model calls are recorded as. */
export const TRACE_PURPOSE = 'ctx_trace';

/** What the tracer uses. */
export interface TracerDeps {
  readonly store: HubStore;
  readonly clock: () => number;
  readonly log: Logger;
  readonly random?: IdRandom | undefined;
  readonly bus: Pick<EventBus, 'publish'>;
  readonly catalog: () => Pick<Catalog, 'context'>;
  readonly decider: () => Pick<Decider, 'model' | 'ask'>;
  readonly search: () => FnSearch;
  readonly access: (actor: ActorId) => Promise<AccessScope>;
  readonly owners: () => Pick<ContextOwnership, 'tree'>;
  readonly llm: () => Pick<LlmGateway, 'chat'>;
  /** The model Explain writes its reasons with (the metadata role's). */
  readonly explainModel: () => Promise<ResolvedRole | undefined>;
  /** How many days a trace is kept. */
  readonly days: number;
}

/** Who runs a trace: the person, whether they are an admin, and the chat it is for (a real search or crawl). */
export interface TraceWho {
  readonly actor: ActorId;
  readonly admin: boolean;
}

const DAY = 86_400_000;

/** Explain's answer: one reason per decision, by its key. */
const Explained = structuredAnswer(a.object({
  reasons: a.array(a.object({
    key: a.string().describe('The key of the decision, exactly as given.'),
    reason: a.string().describe('One short sentence: why the answer was yes or no for this question.'),
  })).describe('One entry per decision given.'),
}));

/** Builds one trace as its steps come: hits, nodes and calls, streamed to `by` as they are added. */
export class TraceBuilder {
  readonly trace: { -readonly [K in keyof ContextTrace]: ContextTrace[K] };
  readonly #bus: Pick<EventBus, 'publish'> | undefined;
  readonly #started: number;
  readonly #clock: () => number;
  /** The questions of the crawl level being asked, by key. */
  readonly #asked = new Map<string, { readonly depth: number; readonly from: QualifiedName; readonly target: ContextRecord; readonly choice?: string | undefined; readonly question: string }>();
  readonly #answers = new Map<string, number>();
  readonly #costs = new Map<string, { readonly cost: number; readonly call: ModelCallId }>();

  constructor(input: { readonly id: ContextTrace['id']; readonly kind: ContextTraceKind; readonly by: ActorId; readonly clock: () => number; readonly days: number; readonly bus?: Pick<EventBus, 'publish'> | undefined }) {
    this.#clock = input.clock;
    this.#bus = input.bus;
    this.#started = input.clock();
    this.trace = {
      id: input.id, kind: input.kind, status: 'running', by: input.by, nodes: [], calls: [], cost: 0, tokens: 0, ms: 0, at: this.#started, until: this.#started + input.days * DAY,
    };
  }

  #emit(step: TraceStep): void {
    this.#bus?.publish('ctx.trace.step', { trace: this.trace.id, by: this.trace.by, step });
  }

  /** Every hit of a search, kept and dropped, with what the judging calls cost per hit. */
  hits(hits: readonly TraceHit[]): void {
    for (const hit of hits) this.#emit({ kind: 'hit', hit });
  }

  call(call: TraceCall): void {
    this.trace.calls.push(call);
    this.trace.cost += call.cost;
    this.#emit({ kind: 'call', call });
  }

  /** The step sink a crawl is given. */
  readonly onStep = (step: CrawlStep): void => {
    switch (step.type) {
      case 'asked':
        for (const link of step.links) this.#asked.set(link.key, { depth: step.depth, from: link.from, target: link.target, choice: link.choice, question: link.question });
        return;
      case 'answered': {
        for (const [key, probability] of step.probabilities) this.#answers.set(key, probability);
        for (const one of step.calls) {
          const split = questionCosts(one.cost, one.questions.map((key) => ({ key, chars: this.#asked.get(key)?.question.length ?? 1 })));
          for (const [key, cost] of split) this.#costs.set(key, { cost, call: one.call });
          this.call({ call: one.call, part: 'crawl', questions: one.questions.length, cost: one.cost, depth: step.depth });
        }
        return;
      }
      case 'taken': {
        const asked = step.key === undefined ? undefined : this.#asked.get(step.key);
        const paid = step.key === undefined ? undefined : this.#costs.get(step.key);
        this.#node({
          id: nodeId(step.item.depth, step.item.from, step.item.name), name: step.item.name, ...optional({ title: step.item.title, from: step.item.from }), description: step.item.description,
          group: placed(step.item.record, step.item.record.createdBy ?? this.trace.by).group, depth: step.item.depth, via: step.item.via, tokens: step.item.tokens, loaded: true,
          ...this.#asking(asked, step.key, paid),
        });
        this.trace.tokens += step.item.tokens;
        return;
      }
      case 'skipped': {
        const asked = step.key === undefined ? undefined : this.#asked.get(step.key);
        const paid = step.key === undefined ? undefined : this.#costs.get(step.key);
        const target = asked?.target ?? step.target;
        this.#node({
          id: nodeId(step.skip.depth, step.skip.from, step.skip.context), name: step.skip.context, depth: step.skip.depth, via: step.skip.from === undefined ? 'start' : 'choice',
          ...optional({ from: step.skip.from, title: target?.decl.title, description: target?.decl.description, left: step.left }),
          ...(target === undefined ? {} : { group: placed(target, target.createdBy ?? this.trace.by).group }), loaded: false, skipped: step.skip.reason,
          ...this.#asking(asked, step.key, paid), ...(step.skip.probability === undefined ? {} : { probability: step.skip.probability }),
        });
      }
    }
  };

  #asking(asked: { readonly choice?: string | undefined; readonly question: string } | undefined, key: string | undefined, paid: { readonly cost: number; readonly call: ModelCallId } | undefined): Partial<TraceNode> {
    if (asked === undefined || key === undefined) return {};
    const probability = this.#answers.get(key);
    return {
      question: asked.question, ...optional({ choice: asked.choice, probability, threshold: this.trace.crawl?.threshold }),
      ...(paid === undefined ? {} : { cost: paid.cost, call: paid.call }),
    };
  }

  #node(node: TraceNode): void {
    this.trace.nodes.push(node);
    this.#emit({ kind: 'node', node });
  }

  reason(id: string, reason: string): void {
    const node = this.trace.nodes.find((one) => one.id === id);
    if (node !== undefined) node.reason = reason;
    const hit = this.trace.search?.hits.find((one) => hitKey(one.hit) === id);
    if (hit !== undefined) hit.reason = reason;
    this.#emit({ kind: 'reason', node: id, reason });
  }

  finish(error?: string): ContextTrace {
    this.trace.status = error === undefined ? 'done' : 'failed';
    if (error !== undefined) this.trace.error = error;
    this.trace.ms = Math.max(0, this.#clock() - this.#started);
    const done = { ...this.trace, nodes: [...this.trace.nodes], calls: [...this.trace.calls] };
    this.#emit({ kind: 'done', trace: done });
    return done;
  }
}

/** A trace in a list. */
export function summaryOf(trace: ContextTrace): ContextTraceSummary {
  return {
    id: trace.id, kind: trace.kind, status: trace.status, by: trace.by, ...optional({ asPerson: trace.asPerson, group: trace.group, text: trace.text, label: trace.label, run: trace.run, session: trace.session, turn: trace.turn, stop: trace.crawl?.stop.reason }),
    cost: trace.cost, tokens: trace.tokens, ms: trace.ms, at: trace.at,
    hits: trace.search?.hits.length ?? 0, kept: trace.search?.hits.filter((hit) => hit.kept).length ?? 0, loaded: trace.nodes.filter((node) => node.loaded).length,
  };
}

/** A node's id: its level, where it came from and what it is. */
export function nodeId(depth: number, from: string | undefined, name: string): string {
  return `${String(depth)}:${from ?? ''}>${name}`;
}

/** A hit's key in Explain. */
function hitKey(hit: Pick<FnSearchHit, 'name'>): string {
  return `hit:${hit.name}`;
}

/** The fields that are set. */
function optional<T extends Record<string, unknown>>(fields: T): Partial<{ [K in keyof T]: Exclude<T[K], undefined> }> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the same fields, without the absent ones
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<{ [K in keyof T]: Exclude<T[K], undefined> }>;
}

/** Runs tests and saves real searches' and crawls' traces. */
export class ContextTracer {
  readonly #deps: TracerDeps;

  constructor(deps: TracerDeps) {
    this.#deps = deps;
  }

  /** A new builder for a trace, streamed to `by`. */
  builder(kind: ContextTraceKind, by: ActorId): TraceBuilder {
    const { clock, days, bus, random } = this.#deps;
    return new TraceBuilder({ id: mintId('contextTrace', random), kind, by, clock, days, bus });
  }

  /** Save a trace. */
  async save(trace: ContextTrace): Promise<void> {
    await this.#deps.store.table('contextTraces').put(trace);
  }

  /**
   * Saved traces, newest first, that `may` lets the person read: of a turn, run or chat, or of a group (and those under
   * it) or every group; a page at a time. The turn, run, chat, kind and groups are asked of the database; `may` (who
   * may read a trace) runs on what that finds, and a read stops after `MAX_TRACE_PAGES` store pages with a cursor to
   * go on from. The cursor is exact: it remembers where in a store page the last page stopped.
   */
  async list(query: ContextTracesQuery, who: TraceWho, may: (trace: ContextTrace) => Promise<boolean>): Promise<ContextTracesPage> {
    const limit = query.limit ?? 50;
    const where: Where<ContextTrace> = query.turn !== undefined ? { turn: query.turn } : query.run !== undefined ? { run: query.run } : query.session !== undefined ? { session: query.session } : {};
    if (query.kind !== undefined) where.kind = query.kind;
    if (query.group !== undefined) {
      const groups = query.justThisGroup === true ? new Set([query.group]) : subtreeOf(query.group, (await this.#deps.owners().tree({ actor: who.actor, admin: who.admin })).groups);
      where.group = { in: [...groups] };
    }
    const table = this.#deps.store.table('contextTraces');
    const items: ContextTraceSummary[] = [];
    let { store, skip } = traceCursor(query.cursor);
    for (let pages = 0; pages < MAX_TRACE_PAGES; pages++) {
      const page = await table.find({ where, order: [['at', 'desc']], limit: Math.min(100, limit + 1), ...(store === undefined ? {} : { cursor: store }) });
      for (let i = skip; i < page.items.length; i++) {
        const trace = page.items[i];
        if (trace === undefined || !await may(trace)) continue;
        items.push(summaryOf(trace));
        if (items.length >= limit) {
          const next = i + 1 < page.items.length ? `${String(i + 1)}:${store ?? ''}` : page.cursor === undefined ? undefined : `0:${page.cursor}`;
          return { items, ...(next === undefined ? {} : { cursor: next }) };
        }
      }
      if (page.cursor === undefined) return { items };
      store = page.cursor;
      skip = 0;
    }
    return { items, cursor: `0:${store ?? ''}` };
  }

  /** Remove the traces past their keeping; how many. */
  async prune(): Promise<number> {
    const table = this.#deps.store.table('contextTraces');
    let removed = 0;
    for (;;) {
      const page = await table.find({ where: { until: { lt: this.#deps.clock() } }, limit: 200 });
      for (const trace of page.items) { if (await table.remove(trace.id)) removed += 1; }
      if (page.items.length < 200) return removed;
    }
  }

  /**
   * A test: search and/or crawl as `who` (or, for an admin, as `asPerson`), loading nothing, its steps streamed. Its
   * model calls are charged to whoever ran it and attributed as context work of kind `trace` in its group.
   */
  async test(input: ContextTraceArgs, who: TraceWho, signal: AbortSignal): Promise<ContextTrace> {
    const args = ContextTraceArgs.parse(input);
    if (args.asPerson !== undefined && args.asPerson !== who.actor && !who.admin) throw new Error('only an admin can test as another person');
    const as = args.asPerson ?? who.actor;
    const built = this.builder('test', who.actor);
    Object.assign(built.trace, optional({ asPerson: args.asPerson, group: args.group, justThisGroup: args.justThisGroup, text: args.text, label: args.label }), { args });
    await this.save(built.trace);
    try {
      const access = await this.#deps.access(as);
      const attribution: ContextAttribution = { op: 'trace', actor: who.actor, ...(args.group === undefined ? {} : { group: args.group }) };
      const groups = await this.#groups(args, as, who);
      let starts = [...(args.start ?? [])];
      const text = args.text?.trim() ?? '';
      if (text !== '') {
        const kept = await this.#search(built, text, args, { actor: as, access }, groups);
        if (starts.length === 0) starts = kept.slice(0, args.fromHits);
      }
      if (args.crawl !== undefined && starts.length > 0) {
        await this.#crawl(built, starts, { ...args.crawl, guidance: args.crawl.guidance?.trim() || text || 'What is relevant here?' }, { site: { purpose: TRACE_PURPOSE, actor: who.actor, attribution }, access, groups }, signal);
      }
      if (args.explain === true) await this.#explain(built, text, who.actor, attribution, signal);
      const done = built.finish();
      await this.save(done);
      return done;
    } catch (error) {
      const failed = built.finish(error instanceof Error ? error.message : String(error));
      await this.save(failed);
      return failed;
    }
  }

  /** The groups a test keeps to: a group and those under it, or the group alone; none: every group. */
  async #groups(args: ContextTraceArgs, as: ActorId, who: TraceWho): Promise<ReadonlySet<string> | undefined> {
    if (args.group === undefined) return undefined;
    if (args.justThisGroup === true) return new Set([args.group]);
    const tree = await this.#deps.owners().tree({ actor: as, admin: as === who.actor ? who.admin : false });
    return subtreeOf(args.group, tree.groups);
  }

  /** The search part: every hit with its scores, judged when asked; the kept ones' names, best first. */
  async #search(built: TraceBuilder, text: string, args: ContextTraceArgs, asker: Pick<Asker, 'actor' | 'access'>, groups: ReadonlySet<string> | undefined): Promise<QualifiedName[]> {
    const started = this.#deps.clock();
    const query: FnSearchQuery = {
      text, items: ['context'], limit: args.hits, ...(groups === undefined ? {} : { filters: [{ field: 'group', op: 'in', values: [...groups] }] }),
    };
    const search = this.#deps.search();
    const all = await search.search(query, { ...asker, decide: false });
    const judged: FnSearchPage | undefined = args.judge === true ? await search.search(query, { ...asker, decide: true }) : undefined;
    const keptNames = new Set((judged ?? all).items.map((hit) => hit.name));
    const dropped = new Map((judged?.filtered ?? []).flatMap((one) => one.dropped.map((drop) => [drop.name, drop.note] as const)));
    const calls = (judged?.filtered ?? []).flatMap((one) => one.calls ?? []);
    const records = await Promise.all(all.items.map((hit) => this.#deps.store.table('context').get(hit.name)));
    const verdicts = new Map((judged?.items ?? []).map((hit) => [hit.name, hit.decision] as const));
    // the judging calls' cost split over the hits they asked about, by each hit's words
    const cost = await this.#callsCost(calls);
    const per = questionCosts(cost.total, all.items.map((hit) => ({ key: hit.name, chars: hit.name.length + hit.description.length })));
    const hits: TraceHit[] = all.items.map((hit, index) => {
      const record = records[index];
      const decision = verdicts.get(hit.name);
      const note = dropped.get(hit.name);
      return {
        hit: decision === undefined ? hit : { ...hit, decision }, kept: keptNames.has(hit.name), ...(record === undefined ? {} : { group: placed(record, record.createdBy ?? asker.actor).group }),
        ...(note === undefined ? {} : { note }), ...(judged === undefined ? {} : { cost: per.get(hit.name) ?? 0 }),
      };
    });
    for (const one of cost.calls) built.call({ ...one, part: 'judge', questions: all.items.length });
    built.trace.search = {
      hits, judged: judged !== undefined, ms: Math.max(0, this.#deps.clock() - started), cost: cost.total,
      ...(judged?.filtered?.find((one) => one.failed !== undefined)?.failed === undefined ? {} : { failed: judged.filtered.find((one) => one.failed !== undefined)?.failed }),
    };
    built.hits(hits);
    return all.items.filter((hit) => keptNames.has(hit.name)).map((hit) => hit.name);
  }

  /** What some model calls cost, each with its model and times. */
  async #callsCost(ids: readonly ModelCallId[]): Promise<{ total: number; calls: Array<Omit<TraceCall, 'part' | 'questions'>> }> {
    const calls = await Promise.all(ids.map((id) => this.#deps.store.table('modelCalls').get(id)));
    const found = calls.filter((call) => call !== undefined);
    return {
      total: found.reduce((sum, call) => sum + call.cost, 0),
      calls: found.map((call) => ({ call: call.id, model: call.model, cost: call.cost, queued: call.queued, ...(call.total === undefined ? {} : { ms: call.total }) })),
    };
  }

  /** The crawl part: the same walk a chat's crawl takes, its steps into the builder. */
  async #crawl(
    built: TraceBuilder, starts: readonly QualifiedName[], limits: { readonly maxDepth: number; readonly maxDecisions: number; readonly maxTokens: number; readonly guidance: string },
    how: { readonly site: { readonly purpose: string; readonly actor: ActorId; readonly attribution: ContextAttribution }; readonly access: AccessScope; readonly groups: ReadonlySet<string> | undefined }, signal: AbortSignal,
  ): Promise<CrawlOutcome | undefined> {
    const model = await this.#deps.decider().model();
    if ('problem' in model) throw new Error(model.problem);
    const started = this.#deps.clock();
    const catalog = this.#deps.catalog();
    const usable = async (record: ContextRecord): Promise<boolean> => modelSeesContext(record) && await seesContextNamed(how.access, (name) => catalog.context(name), record.name);
    built.trace.crawl = {
      starts: [...starts], stop: { reason: 'complete' }, maxDepth: limits.maxDepth, maxDecisions: limits.maxDecisions, maxTokens: limits.maxTokens, threshold: model.threshold, model: model.model,
      depth: 0, decisions: 0, tokens: 0, ms: 0, cost: 0,
    };
    const outcome = await new ContextCrawler({ catalog, decider: this.#deps.decider(), usable }).crawl({
      start: starts, guidance: limits.guidance, maxDepth: limits.maxDepth, maxDecisions: limits.maxDecisions, maxTokens: limits.maxTokens, model, site: how.site, signal, onStep: built.onStep,
    });
    const crawl = built.trace.crawl;
    built.trace.crawl = {
      ...crawl, stop: outcome.stop, depth: outcome.depth, decisions: outcome.decisions, tokens: outcome.tokens, ms: Math.max(0, this.#deps.clock() - started),
      cost: built.trace.calls.filter((call) => call.part === 'crawl').reduce((sum, call) => sum + call.cost, 0),
    };
    // each call's model and times from its record
    const timed = await this.#callsCost(outcome.calls);
    for (const call of built.trace.calls) {
      const found = timed.calls.find((one) => one.call === call.call);
      if (found !== undefined) Object.assign(call, optional({ model: found.model, queued: found.queued, ms: found.ms }));
    }
    return outcome;
  }

  /** Explain: one chat call for a reason per decision (judged hits and asked links), an extra cost marked as the trace's. */
  async #explain(built: TraceBuilder, text: string, actor: ActorId, attribution: ContextAttribution, signal: AbortSignal): Promise<void> {
    const model = await this.#deps.explainModel();
    if (model === undefined) throw new Error('Explain needs a model: an admin sets the Context metadata role (or the Decisions or Chat role it falls back to).');
    const decisions = [
      ...(built.trace.search?.judged === true ? built.trace.search.hits.map((one) => ({
        key: hitKey(one.hit), line: `Search hit ${one.hit.name} (${one.hit.description}) was ${one.kept ? 'kept' : 'dropped'} for the search "${text}".`,
      })) : []),
      ...built.trace.nodes.filter((node) => node.question !== undefined).map((node) => ({
        key: node.id, line: `Question: ${node.question ?? ''} Answer: ${node.probability === undefined ? 'unknown' : `yes ${node.probability.toFixed(2)}`} (threshold ${String(node.threshold ?? 0.5)}).`,
      })),
    ];
    if (decisions.length === 0) return;
    const messages: LlmMessage[] = [
      {
        role: 'system', content: 'You explain decisions a small decision model made while finding context (saved notes, guides and documents) for an agent. '
          + 'For each decision you are given its key, the question, and the answer as a probability of yes against the threshold a yes needs. '
          + 'Write one short plain sentence per decision saying why the answer fits the question, as a careful reader would judge it. Use the keys exactly as given.',
      },
      { role: 'user', content: decisions.map((one) => `${one.key}: ${one.line}`).join('\n') },
    ];
    const answer = await this.#deps.llm().chat(
      { request: { messages, responseFormat: Explained.responseFormat }, model: { model: model.model }, provider: model.provider },
      { purpose: TRACE_PURPOSE, actor, attribution }, signal,
    );
    built.call({ call: answer.call, part: 'explain', model: answer.model, questions: decisions.length, cost: answer.cost });
    built.trace.explained = true;
    built.trace.explainCost = answer.cost;
    for (const one of Explained.read(answer.value)?.reasons ?? []) {
      if (decisions.some((decision) => decision.key === one.key) && one.reason.trim() !== '') built.reason(one.key, one.reason.trim().slice(0, 300));
    }
  }

  /** Save a real crawl's trace (a chat's `hub/ctx_crawl`), built from its steps. */
  realCrawl(by: ActorId, where: { readonly run: RunId; readonly session?: SessionId | undefined; readonly turn?: TurnId | undefined; readonly text: string }): TraceBuilder {
    const built = this.builder('crawl', by);
    Object.assign(built.trace, optional({ run: where.run, session: where.session, turn: where.turn, text: where.text }));
    return built;
  }

  /** Save a real search's trace (a chat's `hub/ctx_search`): its kept hits and what the decision dropped. */
  async realSearch(by: ActorId, where: { readonly run: RunId; readonly session?: SessionId | undefined; readonly turn?: TurnId | undefined; readonly text: string }, page: FnSearchPage): Promise<ContextTrace> {
    const built = this.builder('search', by);
    Object.assign(built.trace, optional({ run: where.run, session: where.session, turn: where.turn, text: where.text }));
    const calls = (page.filtered ?? []).flatMap((one) => one.calls ?? []);
    const cost = await this.#callsCost(calls);
    for (const one of cost.calls) built.call({ ...one, part: 'judge', questions: page.items.length });
    const dropped = (page.filtered ?? []).flatMap((one) => one.dropped);
    const hits: TraceHit[] = [
      ...page.items.filter((hit) => hit.item === 'context').map((hit): TraceHit => ({ hit, kept: true })),
      ...dropped.map((drop): TraceHit => ({ hit: { item: 'context', name: drop.name, system: SystemName.parse(drop.name.split('/')[0] ?? 'hub'), description: '', available: true }, kept: false, ...optional({ note: drop.note }) })),
    ];
    built.trace.search = { hits, judged: calls.length > 0, ms: 0, cost: cost.total };
    built.hits(hits);
    const done = built.finish();
    await this.save(done);
    return done;
  }
}

/** The most store pages one page of the traces list reads before it answers with a cursor to go on from. */
const MAX_TRACE_PAGES = 20;

/** The store cursor and the rows of its page already seen, from a traces list cursor (`<skip>:<store cursor>`). */
function traceCursor(cursor: string | undefined): { store: string | undefined; skip: number } {
  if (cursor === undefined) return { store: undefined, skip: 0 };
  const at = cursor.indexOf(':');
  const skip = at < 0 ? Number.NaN : Number.parseInt(cursor.slice(0, at), 10);
  if (!Number.isSafeInteger(skip) || skip < 0) throw reject(400, 'BAD_CURSOR', 'That cursor is not one this list gave out.');
  const store = cursor.slice(at + 1);
  return { store: store === '' ? undefined : store, skip };
}

/** A group and every group under it, from the groups a person sees. */
export function subtreeOf(group: string, groups: ReadonlyArray<{ readonly id: string; readonly parent?: string | undefined }>): Set<string> {
  const out = new Set([group]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const one of groups) {
      if (one.parent !== undefined && out.has(one.parent) && !out.has(one.id)) { out.add(one.id); grew = true; }
    }
  }
  return out;
}
