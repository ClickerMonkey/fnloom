/**
 * Context owners in memory for the web tests: a small group tree (Shared with a
 * Family group under it, the person's own group), proposals of each shape (an edit, a merge with a combined text, a
 * split), an item's history, and every call recorded, so a test checks what deciding, moving or sweeping sent.
 */
import {
  ActorId, ContextChangeId, ContextProposalId, QualifiedName,
  type ContextBulkResult, type ContextDecideArgs, type ContextDecideResult, type ContextGroupView, type ContextHistoryPage, type ContextProposalsPage, type ContextProposalView,
  type ShareRule, type SweepSummary,
} from '@fnloom/core';

const ADA = ActorId.parse('act_ada');
const BEN = ActorId.parse('act_ben');
const PUBLIC: ShareRule = { visibility: 'public', with: [] };
const PRIVATE: ShareRule = { visibility: 'private', with: [] };

/** The sample tree: Shared (managed), Family under it, the person's own group, and People. */
export function sampleGroups(me: ActorId = ADA): ContextGroupView[] {
  return [
    { id: 'shared', name: 'Shared', owner: ADA, level: 'manage', path: ['Shared'], items: 4, proposals: 2, rules: { view: PUBLIC, add: PUBLIC, manage: PRIVATE }, wellKnown: true },
    { id: 'people', name: 'People', owner: ADA, level: 'view', path: ['People'], items: 0, proposals: 0, wellKnown: true },
    { id: `people/${me}`, name: 'Ada', parent: 'people', owner: me, level: 'manage', path: ['People', 'Ada'], items: 3, proposals: 1, rules: { view: PRIVATE, add: PRIVATE, manage: PRIVATE }, wellKnown: true },
    {
      id: 'grp_family', name: 'Family', parent: 'shared', about: 'What the family keeps together.', owner: ADA, level: 'manage', path: ['Shared', 'Family'], items: 2, proposals: 0,
      rules: { view: { visibility: 'shared', with: [BEN] }, add: PUBLIC, manage: PRIVATE }, sweep: { every: 7, options: { since: 'all' } }, wellKnown: false,
    },
    { id: 'systems/fs', name: 'fs', parent: 'systems', owner: ADA, level: 'view', path: ['Systems', 'fs'], items: 6, proposals: 0, wellKnown: true },
  ];
}

const A = QualifiedName.parse('memory/lunch-1a2b3c4d');
const B = QualifiedName.parse('memory/lunch-time-5e6f7a8b');
const C = QualifiedName.parse('memory/gym-car-9a8b7c6d');

/** Proposals of each shape: an edit (title and text, only the text allowed), a merge with its combined text, a split. */
export function sampleProposals(at = Date.UTC(2026, 11, 1)): ContextProposalView[] {
  const base = { status: 'open' as const, group: 'shared', by: BEN, createdAt: at, mayDecide: true };
  return [
    {
      ...base, id: ContextProposalId.parse('cpr_edit1'), kind: 'edit', items: [A], reason: 'Lunch moved.',
      changes: [{ name: A, patch: { title: 'Lunch time', text: 'Lunch is at one.' }, before: { title: 'Lunch', text: 'Lunch is at noon.' } }],
      details: [{ name: A, title: 'Lunch', text: 'Lunch is at noon.', status: 'active', owner: ADA, group: 'shared', groupPath: ['Shared'] }],
      allowed: [{ name: A, fields: ['text'] }],
    },
    {
      ...base, id: ContextProposalId.parse('cpr_merge1'), kind: 'merge', items: [B, A], sweep: true, reason: 'Both answer when lunch is.', merge: { keep: B, drop: A },
      evidence: { similarity: 0.91, answers: { same: 0.93, disagree: 0.1 }, model: 'decide-model' },
      changes: [{ name: B, patch: { text: 'Lunch is at one, in the kitchen.' }, before: { text: 'Lunch: 1pm.' } }, { name: A, patch: { status: 'hidden' }, before: { status: 'active' } }],
      details: [
        { name: B, title: 'Lunch time', text: 'Lunch: 1pm.', status: 'active', owner: ADA, group: 'shared', groupPath: ['Shared'] },
        { name: A, title: 'Lunch', text: 'Lunch is at noon in the kitchen.', status: 'active', owner: ADA, group: 'shared', groupPath: ['Shared'] },
      ],
      allowed: [{ name: B, fields: ['text'] }, { name: A, fields: ['status'] }],
    },
    {
      ...base, id: ContextProposalId.parse('cpr_split1'), kind: 'split', items: [C], group: `people/${ADA}`, decider: ADA, reason: 'It answers 2 separate questions.',
      changes: [{ name: C, patch: { status: 'hidden' }, before: { status: 'active' } }],
      parts: [{ title: 'Gym day', text: 'Gym on Tuesdays.' }, { title: 'Car', text: 'The car is a blue hatchback.' }],
      details: [{ name: C, title: 'Gym and car', text: 'Gym on Tuesdays. The car is a blue hatchback.', status: 'active', owner: ADA, group: `people/${ADA}`, groupPath: ['People', 'Ada'] }],
      allowed: [{ name: C, fields: ['status'] }],
    },
  ];
}

/** An item's history: made, edited (kept versions), and its status changed. */
export function sampleHistory(name: QualifiedName = A, at = Date.UTC(2026, 11, 1)): ContextHistoryPage {
  const decl = { name: name.split('/')[1] ?? 'x', description: 'Lunch', content: 'Lunch is at noon.', imports: [], fns: [], suggestFns: [], suggest: 'both' as const, visible: 'both' as const, tags: [] };
  return {
    items: [
      { id: ContextChangeId.parse('cch_3'), name, action: 'status', by: ADA, number: 3, at: at - 1_000, reason: 'Out of date.', snapshot: { decl, status: 'hidden' } },
      { id: ContextChangeId.parse('cch_2'), name, action: 'edit', by: BEN, number: 2, at: at - 60_000, proposal: ContextProposalId.parse('cpr_edit0'), snapshot: { decl, status: 'active' } },
      { id: ContextChangeId.parse('cch_1'), name, action: 'create', by: ADA, number: 1, at: at - 3_600_000 },
    ],
  };
}

/** Owners in memory: the tree, the proposals, a history; every call kept. */
export class OwnersDouble {
  groups = sampleGroups();
  proposals = sampleProposals();
  readonly decided: ContextDecideArgs[] = [];
  readonly moved: Array<{ names: readonly string[]; group: string }> = [];
  readonly swept: string[][] = [];

  page(query: { readonly mine?: boolean | undefined; readonly name?: string | undefined } = {}): ContextProposalsPage {
    const open = this.proposals.filter((one) => one.status === 'open' && (query.name === undefined || one.items.includes(QualifiedName.parse(query.name))));
    const counts: Record<string, number> = {};
    for (const one of open) counts[one.kind] = (counts[one.kind] ?? 0) + 1;
    return { items: open, counts };
  }

  decide(args: ContextDecideArgs): ContextDecideResult {
    this.decided.push(args);
    const decided = args.ids.map((id) => {
      const status = args.decision === 'reject' ? 'rejected' as const : args.only === undefined && args.parts === undefined ? 'accepted' as const : 'partial' as const;
      this.proposals = this.proposals.map((one) => (one.id === id ? { ...one, status } : one));
      return { id: ContextProposalId.parse(id), status, applied: [], skipped: [] };
    });
    return { decided, skipped: [] };
  }

  move(names: readonly QualifiedName[], group: string): ContextBulkResult {
    this.moved.push({ names, group });
    return { changed: [...names], proposed: [], skipped: [] };
  }

  sweep(groups: readonly string[]): SweepSummary {
    this.swept.push([...groups]);
    return { at: 1, by: ADA, groups: [...groups], items: 5, compared: 8, proposed: { merge: 1, link: 2 }, proposals: [ContextProposalId.parse('cpr_new1')], cost: 0.0042 };
  }
}
