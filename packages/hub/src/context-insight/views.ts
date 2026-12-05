/**
 * More views into context, each over a scope (a group and those under it, or every group the person sees):
 *
 * - **Answer feedback** (`contextFeedback`): a person's thumbs up or down on a chat answer passes to the context items
 *   the answer used (what its turn's searches and crawls kept and loaded, and what it loaded by name). A down vote waits
 *   in Review until someone looks at it; both count on the items (`liked`, `disliked`).
 * - **Health**: freshness (items past their `validUntil`, unchanged for half a year, unused for 90 days) and the coverage
 *   map: questions searched or crawled for that found nothing kept, grouped by their main words.
 * - **Test questions** (`contextTests`): saved questions with the items a good search finds, run as tests (the same dry
 *   run as the Search tab), each run compared with the one before.
 * - **Contributors**: per person and per their agent, the measures the Contributors tab shows (no blended score).
 * - **A dataset export**: a scope's items as JSON lines.
 */
import {
  ActorId, contextHomeGroup, ContextTestRecord, type ContextChangeAction, type ContextChangeRecord, mintId, QualifiedName, type ContextDatasetResult, type ContextFeedbackArgs, type ContextFeedbackPage, type ContextFeedbackQuery,
  type ContextFeedbackRecord, type ContextFeedbackResult, type ContextHealthView, type ContextRecord, type ContextScopeQuery, type ContextTestRun, type ContextTestSaveArgs,
  type ContextTestsRunArgs, type ContextTestsView, type ContributorRow, type ContributorsQuery, type ContributorsView, type IdRandom,
} from '@fnloom/core';
import { z } from 'zod';
import { reject } from '@ayepi/core';
import type { HubStore, Where } from '../store/index.ts';
import { allRows, rows } from '../store/rows.ts';
import type { ContextOwnership } from '../context-owners/service.ts';
import { viewScope, type Viewer } from './scope.ts';
import type { ContextTracer } from './trace.ts';
import { useCount, type ContextUsageCounter } from './usage.ts';
import { chunks, countItems, groupIn, homeGroups, scopeItems, scopeNames, scopeVotes, unplaced } from './reads.ts';

const DAY = 86_400_000;

/** What a `hub/ctx_load` run's result says it loaded. */
const Loaded = z.object({ loaded: z.array(QualifiedName) });

/** What the views use. */
export interface ViewsDeps {
  readonly store: HubStore;
  readonly clock: () => number;
  readonly random?: IdRandom | undefined;
  readonly owners: () => Pick<ContextOwnership, 'tree'>;
  readonly usage: ContextUsageCounter;
  readonly tracer: ContextTracer;
  /** Whether a capability is on (the edition's parts: Contributors); absent: every one is. */
  readonly has?: ((capability: string) => boolean) | undefined;
}

/**
 * What the Contributors tab needs on: it is fnloom Pro's and Enterprise's, whose licenses turn on more than one person
 * (the free hub is for one person, who would be the only contributor).
 */
export const CONTRIBUTORS_CAPABILITY = 'people.manage';

/** Words too common to name a gap by. */
const STOP = new Set('a an and are as at be but by can do does for from how i if in is it me my of on or our should so that the their there this to was we what when where which who why will with you your'.split(' '));

/** A question's main words, for grouping gaps. */
export function topicOf(text: string): string {
  const words = text.toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) ?? [];
  const main = words.filter((word) => !STOP.has(word));
  return [...new Set(main)].slice(0, 2).sort().join(' ') || text.slice(0, 40);
}

/** Several reads, one after the other. */
async function* chained<Row>(reads: ReadonlyArray<AsyncIterable<Row>>): AsyncGenerator<Row> {
  for (const read of reads) yield* read;
}

/** The context views. */
export class ContextViews {
  readonly #deps: ViewsDeps;

  constructor(deps: ViewsDeps) {
    this.#deps = deps;
  }

  // ─── Feedback ───

  /** Vote on a turn's answer; the items it used get the vote (a second vote replaces the first). */
  async vote(args: ContextFeedbackArgs, who: Viewer): Promise<ContextFeedbackResult> {
    const { store, clock } = this.#deps;
    const turn = await store.table('turns').get(args.turn);
    if (turn === undefined) throw reject(404, 'NO_TURN', 'there is no such answer');
    const runs = await allRows(store.table('runs'), { where: { turn: args.turn } });
    const session = runs.find((run) => run.session !== undefined)?.session;
    if (session !== undefined) {
      const chat = await store.table('sessions').get(session);
      if (chat !== undefined && chat.owner !== who.actor && !chat.participants.some((one) => one.actor === who.actor) && !who.admin) throw reject(404, 'NO_TURN', 'there is no such answer');
    }
    const items = new Set<QualifiedName>();
    for (const trace of await allRows(store.table('contextTraces'), { where: { turn: args.turn } })) {
      for (const node of trace.nodes) { const name = QualifiedName.safeParse(node.name); if (node.loaded && name.success) items.add(name.data); }
      for (const hit of trace.search?.hits ?? []) if (hit.kept) items.add(hit.hit.name);
    }
    for (const run of runs) {
      const loaded = run.fn === 'hub/ctx_load' ? Loaded.safeParse(run.outcome?.status === 'done' ? run.outcome.result : undefined) : undefined;
      if (loaded?.success === true) for (const name of loaded.data.loaded) items.add(name);
    }
    const earlier = (await allRows(store.table('contextFeedback'), { where: { turn: args.turn, by: who.actor } }))[0];
    const record: ContextFeedbackRecord = {
      id: earlier?.id ?? mintId('contextFeedback', this.#deps.random), turn: args.turn, ...(session === undefined ? {} : { session }), by: who.actor, vote: args.vote,
      ...(args.note === undefined ? {} : { note: args.note }), items: [...items], at: clock(),
    };
    // the vote and a row per item it used, together, so a scope's votes are picked by the database (`scopeVotes`)
    await store.tx(async (tx) => {
      await tx.table('contextFeedback').put(record);
      await tx.table('contextFeedbackItems').removeWhere({ feedback: record.id });
      await tx.table('contextFeedbackItems').putAll(record.items.map((item) => ({ feedback: record.id, item })));
    });
    if (earlier?.vote !== args.vote) await this.#deps.usage.bump(args.vote === 'up' ? 'liked' : 'disliked', [...items]);
    return { id: record.id, items: record.items };
  }

  /**
   * Down votes on answers that used a scope's items, newest first (Review), one page asked of the database: the scope (a
   * semi-join through the votes' items on the items' groups), whether a vote is open, and whose it is (theirs alone for
   * someone who doesn't manage the scope).
   */
  async feedback(query: ContextFeedbackQuery, who: Viewer): Promise<ContextFeedbackPage> {
    const scope = await viewScope(this.#deps.owners(), query, who);
    const { store } = this.#deps;
    // only Review's "looked at" sets `reviewed`, and only to true
    const where: Where<ContextFeedbackRecord> = {
      id: await scopeVotes(store, scope.groups), vote: 'down', ...(query.open === true ? { reviewed: { exists: false } } : {}), ...(scope.manages ? {} : { by: who.actor }),
    };
    const { items } = await store.table('contextFeedback').find({ where, order: [['at', 'desc']], limit: query.limit ?? 50 });
    return { items };
  }

  /** Mark a down vote looked at. */
  async reviewed(id: ContextFeedbackRecord['id'], who: Viewer): Promise<{ ok: boolean }> {
    const table = this.#deps.store.table('contextFeedback');
    const vote = await table.get(id);
    if (vote === undefined) return { ok: false };
    const groupOf = await homeGroups(this.#deps.store, vote.items, new Map());
    const tree = (await this.#deps.owners().tree({ actor: who.actor, admin: who.admin })).groups;
    const managed = new Set(tree.filter((group) => group.level === 'manage').map((group) => group.id));
    if (!who.admin && !vote.items.some((item) => managed.has(groupOf(item) ?? ''))) throw reject(403, 'NO_MANAGE', 'only a manager of a group the answer used can clear it');
    await table.update(id, { reviewed: true });
    return { ok: true };
  }

  // ─── Health ───

  async health(query: ContextScopeQuery, who: Viewer): Promise<ContextHealthView> {
    const scope = await viewScope(this.#deps.owners(), query, who);
    const now = this.#deps.clock();
    const { store } = this.#deps;
    // counted by the database over the scope's groups; only items not yet placed in a group are read
    const live: Where<ContextRecord> = { status: { in: ['active', 'pending_removal'] } };
    const loose = await unplaced(store, scope.groups, live);
    const count = (where: Where<ContextRecord>, also: (record: ContextRecord) => boolean): Promise<number> => countItems(store, scope.groups, { ...live, ...where }, loose, also);
    const used = await this.#deps.usage.used(now - 90 * DAY, loose.length === 0 ? scopeNames(scope.groups) : undefined);
    const usedNames = [...used.values()].filter((usage) => useCount(usage) > 0).map((usage) => usage.item);
    let usedItems = 0;
    for (const names of chunks(usedNames)) usedItems += await count({ name: { in: names } }, () => false);
    usedItems += loose.filter((record) => useCount(used.get(record.name)) > 0).length;
    const [items, due, old, stale] = await Promise.all([
      count({}, () => true),
      count({ validUntil: { lt: now } }, (record) => record.validUntil !== undefined && record.validUntil < now),
      count({ updatedAt: { lt: now - 180 * DAY } }, (record) => record.updatedAt < now - 180 * DAY),
      count({ wantsMetadata: true }, (record) => record.wantsMetadata === true),
    ]);
    const edge = async (direction: 'asc' | 'desc'): Promise<number | undefined> => {
      const [first] = (await store.table('context').find({ where: { ...live, group: groupIn(scope.groups) }, order: [['updatedAt', direction]], limit: 1 })).items;
      const times = [...(first === undefined ? [] : [first.updatedAt]), ...loose.map((record) => record.updatedAt)];
      return times.length === 0 ? undefined : direction === 'desc' ? Math.max(...times) : Math.min(...times);
    };
    const [newest, oldest] = await Promise.all([edge('desc'), edge('asc')]);
    const gaps = new Map<string, ContextHealthView['gaps'][number]>();
    // done searches and crawls in the scope's groups (and, on the every-group view, those for no group)
    const traced = { at: { gte: now - 90 * DAY }, status: 'done' as const };
    const reads = [rows(store.table('contextTraces'), { where: { ...traced, group: groupIn(scope.groups) } }), ...(query.group === undefined ? [rows(store.table('contextTraces'), { where: { ...traced, group: { exists: false } } })] : [])];
    for await (const trace of chained(reads)) {
      const text = trace.text?.trim() ?? '';
      if (text === '') continue;
      const kept = (trace.search?.hits ?? []).filter((hit) => hit.kept).length + trace.nodes.filter((node) => node.loaded).length;
      if (kept > 0) continue;
      const topic = topicOf(text);
      const was = gaps.get(topic) ?? { topic, questions: [], count: 0, lastAt: 0, traces: [] };
      gaps.set(topic, {
        topic, questions: was.questions.includes(text) ? was.questions : [...was.questions, text].slice(0, 5), count: was.count + 1, lastAt: Math.max(was.lastAt, trace.at),
        traces: [...was.traces, trace.id].slice(-5),
      });
    }
    return {
      items, due, old, stale, unused: items - usedItems,
      ...(newest === undefined || oldest === undefined ? {} : { newest, oldest }),
      gaps: [...gaps.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt).slice(0, 20),
      crossSource: [],
    };
  }

  // ─── Test questions ───

  async tests(query: ContextScopeQuery, who: Viewer): Promise<ContextTestsView> {
    const scope = await viewScope(this.#deps.owners(), query, who);
    const tests = await allRows(this.#deps.store.table('contextTests'), { where: { group: groupIn(scope.groups) } });
    return { tests: tests.sort((a, b) => a.createdAt - b.createdAt) };
  }

  async saveTest(args: ContextTestSaveArgs, who: Viewer): Promise<ContextTestRecord> {
    const scope = await viewScope(this.#deps.owners(), { group: args.group }, who);
    if (scope.group === undefined || !(scope.manages || scope.group.level === 'add')) throw reject(403, 'NO_ADD', 'only someone who can add to this group can save its test questions');
    const table = this.#deps.store.table('contextTests');
    const was = args.id === undefined ? undefined : await table.get(args.id);
    const record = ContextTestRecord.parse({
      ...(was ?? {}), id: was?.id ?? mintId('contextTest', this.#deps.random), group: args.group, question: args.question.trim(), expected: [...new Set(args.expected)],
      ...(args.crawl === undefined ? {} : { crawl: args.crawl }), by: was?.by ?? who.actor, createdAt: was?.createdAt ?? this.#deps.clock(),
    });
    await table.put(record);
    return record;
  }

  async removeTest(id: ContextTestRecord['id'], who: Viewer): Promise<{ removed: boolean }> {
    const table = this.#deps.store.table('contextTests');
    const test = await table.get(id);
    if (test === undefined) return { removed: false };
    const scope = await viewScope(this.#deps.owners(), { group: test.group }, who);
    if (!scope.manages && test.by !== who.actor) throw reject(403, 'NO_MANAGE', 'only a manager of the group or whoever saved it can remove a test question');
    return { removed: await table.remove(id) };
  }

  /** Run a scope's tests now: each a dry run, compared with what it expects and with its last run. */
  async runTests(args: ContextTestsRunArgs, who: Viewer, signal: AbortSignal): Promise<ContextTestsView> {
    const { tests } = await this.tests(args, who);
    const chosen = args.ids === undefined ? tests : tests.filter((test) => args.ids?.includes(test.id) === true);
    const table = this.#deps.store.table('contextTests');
    const out: ContextTestRecord[] = [];
    for (const test of chosen) {
      const trace = await this.#deps.tracer.test({
        text: test.question, group: test.group, judge: true, hits: 10, fromHits: 3, label: `Test: ${test.question.slice(0, 120)}`,
        ...(test.crawl === true ? { crawl: { maxDepth: 3, maxDecisions: 256, maxTokens: 4000 } } : {}),
      }, who, signal);
      const found = [...new Set([
        ...(trace.search?.hits ?? []).filter((hit) => hit.kept).map((hit) => hit.hit.name),
        ...trace.nodes.filter((node) => node.loaded).flatMap((node) => { const name = QualifiedName.safeParse(node.name); return name.success ? [name.data] : []; }),
      ])];
      const missing = test.expected.filter((name) => !found.includes(name));
      const run: ContextTestRun = { at: trace.at, trace: trace.id, found, missing, passed: missing.length === 0 && trace.status === 'done', cost: trace.cost };
      const next: ContextTestRecord = { ...test, last: run, ...(test.last === undefined ? {} : { before: test.last }) };
      await table.put(next);
      out.push(next);
    }
    return { tests: out };
  }

  // ─── Contributors ───

  /**
   * The Contributors tab. Everything is asked of the database over the scope's items (a semi-join on their groups):
   * who made each item (its create or import change, never a walk of all history), what each person and agent added
   * and edited in the window (counted per person), proposals in the window, uses, and spend per person.
   */
  async contributors(query: ContributorsQuery, who: Viewer): Promise<ContributorsView> {
    if (this.#deps.has?.(CONTRIBUTORS_CAPABILITY) === false) throw reject(403, 'PRO_ONLY', 'Contributors comes with fnloom Pro and Enterprise (fnloom.com/pro).');
    const scope = await viewScope(this.#deps.owners(), query, who);
    if (!scope.manages) throw reject(403, 'NO_MANAGE', 'only a manager of this group sees its contributors');
    const { store } = this.#deps;
    const to = this.#deps.clock();
    const from = to - query.days * DAY;
    // the scope's items as a filter on another table's name column: a semi-join, and the few items not yet placed by name
    const loose = (await unplaced(store, scope.groups)).map((record) => record.name);
    const nameFilters: Array<NonNullable<Where<ContextChangeRecord>['name']>> = [scopeNames(scope.groups), ...chunks(loose).map((names) => ({ in: names }))];
    const rowsBy = new Map<string, ContributorRow>();
    const row = (actor: ActorId, agent: boolean): ContributorRow => {
      const key = `${actor}\u0000${agent ? 'agent' : 'person'}`;
      const was = rowsBy.get(key) ?? {
        actor, agent, added: 0, edited: 0, proposals: { made: 0, accepted: 0, partial: 0, rejected: 0, expired: 0 }, usage: 0, feedback: { up: 0, down: 0 }, problems: 0, cost: 0,
      };
      rowsBy.set(key, was);
      return was;
    };
    // who made each item, and whether by an agent: its first create or import (the changes' snapshots left unread)
    const madeBy = new Map<QualifiedName, { actor: ActorId; agent: boolean; at: number }>();
    for (const name of nameFilters) {
      for await (const change of rows(store.table('contextChanges'), { where: { action: { in: ['create', 'import'] }, name }, unread: { snapshot: undefined } })) {
        const was = madeBy.get(change.name);
        if (was === undefined || change.at < was.at) madeBy.set(change.name, { actor: change.by, agent: change.run !== undefined, at: change.at });
      }
    }
    // the window's additions and edits, counted per person, by people and by their agents
    const counted = async (actions: readonly ContextChangeAction[], agent: boolean, add: (one: ContributorRow, count: number) => void): Promise<void> => {
      for (const name of nameFilters) {
        for (const total of await store.table('contextChanges').totals({ where: { at: { gte: from }, action: { in: [...actions] }, run: { exists: agent }, name }, sum: [], by: 'by' })) {
          const actor = ActorId.safeParse(total.group);
          if (actor.success) add(row(actor.data, agent), total.count);
        }
      }
    };
    for (const agent of [false, true]) {
      await counted(['create', 'import', 'split'], agent, (one, count) => { one.added += count; });
      await counted(['edit', 'revert', 'merge'], agent, (one, count) => { one.edited += count; });
    }
    for await (const proposal of rows(store.table('contextProposals'), { where: { createdAt: { gte: from }, group: groupIn(scope.groups) } })) {
      const one = row(proposal.by, proposal.run !== undefined);
      one.proposals.made += 1;
      if (proposal.status !== 'open') one.proposals[proposal.status] += 1;
      // a finding about an item counts against whoever made the item
      if (proposal.sweep === true || proposal.kind === 'contradiction' || proposal.kind === 'supersede') {
        for (const name of proposal.items) { const maker = madeBy.get(name); if (maker !== undefined) row(maker.actor, maker.agent).problems += 1; }
      }
    }
    const used = await this.#deps.usage.used(from, loose.length === 0 ? scopeNames(scope.groups) : undefined);
    for (const [name, maker] of madeBy) {
      const usage = used.get(name);
      const one = row(maker.actor, maker.agent);
      one.usage += useCount(usage);
      one.feedback.up += usage?.liked ?? 0;
      one.feedback.down += usage?.disliked ?? 0;
    }
    // survival: of what they made 30 (90) or more days ago, the share still active, counted by the database
    const survival = async (days: number, actor: ActorId, agent: boolean): Promise<number | undefined> => {
      const made = [...madeBy].filter(([, maker]) => maker.actor === actor && maker.agent === agent && maker.at <= to - days * DAY).map(([name]) => name);
      if (made.length === 0) return undefined;
      let active = 0;
      for (const names of chunks(made)) active += await store.table('context').count({ name: { in: names }, status: 'active' });
      return active / made.length;
    };
    for (const total of await store.table('modelCallShares').totals({ where: { at: { gte: from }, group: groupIn(scope.groups) }, sum: ['cost'], by: 'actor' })) {
      const actor = ActorId.safeParse(total.group);
      if (actor.success) row(actor.data, false).cost += total.sums['cost'] ?? 0;
    }
    const out = await Promise.all([...rowsBy.values()].map(async (one): Promise<ContributorRow> => {
      const decided = one.proposals.accepted + one.proposals.partial + one.proposals.rejected + one.proposals.expired;
      const s30 = await survival(30, one.actor, one.agent);
      const s90 = await survival(90, one.actor, one.agent);
      return {
        ...one, ...(decided === 0 ? {} : { acceptance: (one.proposals.accepted + one.proposals.partial) / decided }),
        ...(s30 === undefined ? {} : { survival30: s30 }), ...(s90 === undefined ? {} : { survival90: s90 }),
      };
    }));
    return { rows: out.sort((a, b) => b.added + b.edited - (a.added + a.edited) || b.cost - a.cost), from, to };
  }

  // ─── Export ───

  async dataset(query: ContextScopeQuery, who: Viewer): Promise<ContextDatasetResult> {
    const scope = await viewScope(this.#deps.owners(), query, who);
    const lines: string[] = [];
    for await (const record of scopeItems(this.#deps.store, scope.groups, { status: 'active' })) lines.push(JSON.stringify({
      name: record.name, group: contextHomeGroup(record), title: record.decl.title ?? record.decl.description, question: record.decl.question ?? null,
      when: record.decl.when ?? null, text: record.decl.content ?? record.decl.description, tags: record.decl.tags, updatedAt: record.updatedAt,
    }));
    return { jsonl: lines.join('\n') + (lines.length > 0 ? '\n' : ''), items: lines.length };
  }
}
