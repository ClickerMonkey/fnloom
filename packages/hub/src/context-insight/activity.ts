/**
 * The Activity tab: what happened in a scope, newest first. Item changes (`contextChanges`: added, edited, moved,
 * hidden, merged, split, reverted, imported), proposals made and decided, tests and real searches and crawls (saved
 * traces), imports and syncs (receipts), and answer feedback. A person who doesn't manage the scope sees their own.
 */
import { ContextActivityQuery, contextHomeGroup, type ContextActivityEntry, type ContextActivityView, type ContextChangeAction, type ContextRecord, type QualifiedName } from '@fnloom/core';
import type { HubStore } from '../store/index.ts';
import { rows } from '../store/rows.ts';
import type { ContextOwnership } from '../context-owners/service.ts';
import { viewScope, type Viewer } from './scope.ts';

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
    const mine = (by: string | undefined): boolean => scope.manages || by === who.actor;
    const { store } = this.#deps;
    const entries: ContextActivityEntry[] = [];
    const records = new Map<string, ContextRecord | undefined>();
    const groupOf = async (name: QualifiedName): Promise<string | undefined> => {
      if (!records.has(name)) records.set(name, await store.table('context').get(name));
      const record = records.get(name);
      return record === undefined ? undefined : contextHomeGroup(record);
    };
    if (wants('change')) {
      for await (const change of rows(store.table('contextChanges'), { where: { at: { gte: since } } })) {
        if (change.action === 'baseline' || !mine(change.by)) continue;
        const group = change.snapshot?.group ?? await groupOf(change.name);
        if (group === undefined || !scope.groups.has(group)) continue;
        entries.push({
          id: change.id, kind: 'change', at: change.at, by: change.by, ...(change.run === undefined ? {} : { run: change.run }), item: change.name, group,
          what: CHANGE_WORDS[change.action], ...(change.reason === undefined ? {} : { detail: change.reason }),
        });
      }
    }
    if (wants('proposal')) {
      for await (const proposal of rows(store.table('contextProposals'), { where: { createdAt: { gte: since } } })) {
        if (!scope.groups.has(proposal.group) || !mine(proposal.by)) continue;
        entries.push({
          id: proposal.id, kind: 'proposal', at: proposal.decidedAt ?? proposal.createdAt, by: proposal.decidedBy ?? proposal.by, ...(proposal.run === undefined ? {} : { run: proposal.run }),
          ...(proposal.items[0] === undefined ? {} : { item: proposal.items[0] }), group: proposal.group,
          what: proposal.status === 'open' ? `proposed a ${proposal.kind}` : `${proposal.status === 'partial' ? 'partly accepted' : proposal.status} a ${proposal.kind}`, detail: proposal.reason,
        });
      }
    }
    if (wants('trace')) {
      for await (const trace of rows(store.table('contextTraces'), { where: { at: { gte: since } } })) {
        if (!mine(trace.by)) continue;
        if (trace.group === undefined ? query.group !== undefined : !scope.groups.has(trace.group)) continue;
        entries.push({
          id: trace.id, kind: 'trace', at: trace.at, by: trace.by, ...(trace.run === undefined ? {} : { run: trace.run }), ...(trace.group === undefined ? {} : { group: trace.group }),
          what: trace.kind === 'test' ? 'tested a search' : trace.kind === 'crawl' ? 'an agent crawled' : 'an agent searched', ...(trace.text === undefined ? {} : { detail: trace.text }), trace: trace.id, cost: trace.cost,
        });
      }
    }
    if (wants('receipt')) {
      for await (const receipt of rows(store.table('contextReceipts'), { where: { startedAt: { gte: since } } })) {
        if (!scope.groups.has(receipt.group) || !mine(receipt.by)) continue;
        entries.push({
          id: receipt.id, kind: 'receipt', at: receipt.startedAt, by: receipt.by, group: receipt.group, what: receipt.kind === 'sync' ? 'synced a source' : `ran an ${receipt.kind}`,
          detail: `${String(receipt.files.imported)} imported, ${String(receipt.files.removed)} removed of ${String(receipt.files.seen)} seen${receipt.note === undefined ? '' : ` · ${receipt.note}`}`, cost: receipt.cost,
        });
      }
    }
    if (wants('feedback')) {
      for await (const vote of rows(store.table('contextFeedback'), { where: { at: { gte: since } } })) {
        const groups = await Promise.all(vote.items.map((item) => groupOf(item)));
        if (!groups.some((group) => group !== undefined && scope.groups.has(group)) || !mine(vote.by)) continue;
        entries.push({
          id: vote.id, kind: 'feedback', at: vote.at, by: vote.by, ...(vote.items[0] === undefined ? {} : { item: vote.items[0] }),
          what: vote.vote === 'up' ? 'found an answer helpful' : 'found an answer unhelpful', detail: `${String(vote.items.length)} items used${vote.note === undefined ? '' : ` · ${vote.note}`}`,
        });
      }
    }
    entries.sort((a, b) => b.at - a.at);
    return { entries: entries.slice(0, query.limit), more: entries.length > query.limit };
  }
}
