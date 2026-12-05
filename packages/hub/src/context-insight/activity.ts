/**
 * The Activity tab: what happened in a scope, newest first. Item changes (`contextChanges`: added, edited, moved,
 * hidden, merged, split, reverted, imported), proposals made and decided, tests and real searches and crawls (saved
 * traces), imports and syncs (receipts), and answer feedback. A person who doesn't manage the scope sees their own.
 */
import {
  CONTEXT_CHANGE_ACTIONS, ContextActivityQuery, type ContextActivityEntry, type ContextActivityView, type ContextChangeAction, type ContextChangeRecord, type ContextFeedbackRecord,
  type ContextProposalRecord, type ContextTrace,
} from '@fnloom/core';
import type { HubStore, Where } from '../store/index.ts';
import type { ContextOwnership } from '../context-owners/service.ts';
import { viewScope, type Viewer } from './scope.ts';
import { groupIn, homeGroups, newestKept } from './reads.ts';

const DAY = 86_400_000;

/** A change in words. */
const CHANGE_WORDS: Record<ContextChangeAction, string> = {
  baseline: 'recorded as it was', create: 'added', edit: 'edited', status: 'changed the status of', move: 'moved', owner: 'handed over', merge: 'merged',
  split: 'split', link: 'linked', revert: 'reverted', undo: 'undid a change to', import: 'imported',
};

/** What the activity reader uses. */
export interface ActivityDeps {
  readonly store: HubStore;
  readonly clock: () => number;
  readonly owners: () => Pick<ContextOwnership, 'tree'>;
}

/** Reads a scope's activity. */
export class ContextActivity {
  readonly #deps: ActivityDeps;

  constructor(deps: ActivityDeps) {
    this.#deps = deps;
  }

  async view(input: ContextActivityQuery, who: Viewer): Promise<ContextActivityView> {
    const query = ContextActivityQuery.parse(input);
    const scope = await viewScope(this.#deps.owners(), query, who);
    const since = this.#deps.clock() - query.days * DAY;
    const wants = (kind: ContextActivityEntry['kind']): boolean => query.kinds === undefined || query.kinds.includes(kind);
    // someone who doesn't manage the scope sees their own: asked of the database, like the scope's groups
    const mine = scope.manages ? {} : { by: who.actor };
    const groups = groupIn(scope.groups);
    const want = query.limit;
    const { store } = this.#deps;
    // each kind reads its newest entries, only as many as the page can show; the kinds are then merged by time
    const kinds = await Promise.all([
      wants('change') ? this.#changes(scope.groups, { ...mine, at: { gte: since }, action: { in: CHANGE_ACTIONS } }, want) : NONE,
      wants('proposal') ? this.#proposals({ ...mine, group: groups, createdAt: { gte: since } }, want) : NONE,
      wants('trace') ? this.#traces(query.group === undefined, { ...mine, at: { gte: since } }, groups, want) : NONE,
      wants('receipt') ? newestKept(store.table('contextReceipts'), { where: { ...mine, group: groups, startedAt: { gte: since } }, order: [['startedAt', 'desc']] }, want, (page) => page)
        .then(({ rows: found, more }) => ({ more, entries: found.map((receipt): ContextActivityEntry => ({
          id: receipt.id, kind: 'receipt', at: receipt.startedAt, by: receipt.by, group: receipt.group, what: receipt.kind === 'sync' ? 'synced a source' : `ran an ${receipt.kind}`,
          detail: `${String(receipt.files.imported)} imported, ${String(receipt.files.removed)} removed of ${String(receipt.files.seen)} seen${receipt.note === undefined ? '' : ` · ${receipt.note}`}`, cost: receipt.cost,
        })) })) : NONE,
      wants('feedback') ? this.#feedback(scope.groups, { ...mine, at: { gte: since } }, want) : NONE,
    ]);
    const entries = kinds.flatMap((kind) => kind.entries).sort((a, b) => b.at - a.at);
    return { entries: entries.slice(0, want), more: entries.length > want || kinds.some((kind) => kind.more) };
  }

  /** Item changes, in the scope by the group the item was in then (its snapshot's), else the one it is in now. */
  async #changes(groups: ReadonlySet<string>, where: Where<ContextChangeRecord>, want: number): Promise<Kind> {
    const { store } = this.#deps;
    const memo = new Map<string, string | undefined>();
    const groupOfChange = (change: ContextChangeRecord, now: (name: string) => string | undefined): string | undefined => change.snapshot?.group ?? now(change.name);
    const found = await newestKept(store.table('contextChanges'), { where, order: [['at', 'desc']] }, want, async (page) => {
      const now = await homeGroups(store, page.filter((change) => change.snapshot?.group === undefined).map((change) => change.name), memo);
      return page.filter((change) => { const group = groupOfChange(change, now); return group !== undefined && groups.has(group); });
    });
    const now = (name: string): string | undefined => memo.get(name);
    return {
      more: found.more,
      entries: found.rows.map((change): ContextActivityEntry => ({
        id: change.id, kind: 'change', at: change.at, by: change.by, ...(change.run === undefined ? {} : { run: change.run }), item: change.name, group: groupOfChange(change, now) ?? '',
        what: CHANGE_WORDS[change.action], ...(change.reason === undefined ? {} : { detail: change.reason }),
      })),
    };
  }

  /** Proposals, at when they were decided (else made): the open ones by when made, the decided by when decided. */
  async #proposals(where: Where<ContextProposalRecord>, want: number): Promise<Kind> {
    const table = this.#deps.store.table('contextProposals');
    const [open, decided] = await Promise.all([
      newestKept(table, { where: { ...where, decidedAt: { exists: false } }, order: [['createdAt', 'desc']] }, want, (page) => page),
      newestKept(table, { where: { ...where, decidedAt: { exists: true } }, order: [['decidedAt', 'desc']] }, want, (page) => page),
    ]);
    return {
      more: open.more || decided.more,
      entries: [...open.rows, ...decided.rows].map((proposal): ContextActivityEntry => ({
        id: proposal.id, kind: 'proposal', at: proposal.decidedAt ?? proposal.createdAt, by: proposal.decidedBy ?? proposal.by, ...(proposal.run === undefined ? {} : { run: proposal.run }),
        ...(proposal.items[0] === undefined ? {} : { item: proposal.items[0] }), group: proposal.group,
        what: proposal.status === 'open' ? `proposed a ${proposal.kind}` : `${proposal.status === 'partial' ? 'partly accepted' : proposal.status} a ${proposal.kind}`, detail: proposal.reason,
      })),
    };
  }

  /** Saved searches and crawls in the scope's groups; on the every-group view, those for no group too. */
  async #traces(everyGroup: boolean, where: Where<ContextTrace>, groups: { in: string[] }, want: number): Promise<Kind> {
    const table = this.#deps.store.table('contextTraces');
    const read = (group: NonNullable<Where<ContextTrace>['group']>) => newestKept(table, { where: { ...where, group }, order: [['at', 'desc']], unread: TRACE_UNREAD }, want, (page) => page);
    const reads = await Promise.all([read(groups), ...(everyGroup ? [read({ exists: false })] : [])]);
    return {
      more: reads.some((one) => one.more),
      entries: reads.flatMap((one) => one.rows).map((trace): ContextActivityEntry => ({
        id: trace.id, kind: 'trace', at: trace.at, by: trace.by, ...(trace.run === undefined ? {} : { run: trace.run }), ...(trace.group === undefined ? {} : { group: trace.group }),
        what: trace.kind === 'test' ? 'tested a search' : trace.kind === 'crawl' ? 'an agent crawled' : 'an agent searched', ...(trace.text === undefined ? {} : { detail: trace.text }), trace: trace.id, cost: trace.cost,
      })),
    };
  }

  /** Answer feedback that used an item in the scope's groups. */
  async #feedback(groups: ReadonlySet<string>, where: Where<ContextFeedbackRecord>, want: number): Promise<Kind> {
    const { store } = this.#deps;
    const memo = new Map<string, string | undefined>();
    const found = await newestKept(store.table('contextFeedback'), { where, order: [['at', 'desc']] }, want, async (page) => {
      const groupOf = await homeGroups(store, page.flatMap((vote) => vote.items), memo);
      return page.filter((vote) => vote.items.some((item) => { const group = groupOf(item); return group !== undefined && groups.has(group); }));
    });
    return {
      more: found.more,
      entries: found.rows.map((vote): ContextActivityEntry => ({
        id: vote.id, kind: 'feedback', at: vote.at, by: vote.by, ...(vote.items[0] === undefined ? {} : { item: vote.items[0] }),
        what: vote.vote === 'up' ? 'found an answer helpful' : 'found an answer unhelpful', detail: `${String(vote.items.length)} items used${vote.note === undefined ? '' : ` · ${vote.note}`}`,
      })),
    };
  }
}

/** One kind's newest entries, and whether it has more. */
interface Kind {
  readonly entries: readonly ContextActivityEntry[];
  readonly more: boolean;
}

const NONE: Kind = { entries: [], more: false };

/** Every change but the baseline (an item recorded as it was, not something someone did). */
const CHANGE_ACTIONS = CONTEXT_CHANGE_ACTIONS.filter((action) => action !== 'baseline');

/** What Activity never shows of a trace: its steps, hits and calls. */
const TRACE_UNREAD = { nodes: [], calls: [], search: undefined, crawl: undefined, args: undefined };
