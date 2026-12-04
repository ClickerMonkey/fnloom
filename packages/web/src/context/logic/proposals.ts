/**
 * Proposals as Review shows them: each kind in words, each
 * change as rows of before and after per field (only the fields this person may apply can be ticked), a merge's two
 * texts and the combined one, a split's parts, and what deciding sends: the fields ticked (`only`), values changed
 * first (`edits`), and the parts chosen (`parts`, `partEdits`). Pure, so it is tested alone.
 */
import {
  CONTEXT_PATCH_FIELDS, CONTEXT_PROPOSAL_KINDS, type ContextDecideArgs, type ContextPatch, type ContextPatchField, type ContextProposalKind, type ContextProposalPart,
  type ContextProposalView, type QualifiedName,
} from '@fnloom/core';

/** What each kind of proposal is, in words. */
export const KIND_WORDS = {
  edit: { label: 'Edits', one: 'Edit', about: 'New words for an item.' },
  merge: { label: 'Merges', one: 'Merge', about: 'Two items that answer the same question: one combined text, the other hidden.' },
  split: { label: 'Splits', one: 'Split', about: 'One item that answers several questions, as several items.' },
  link: { label: 'Links', one: 'Link', about: 'Related items, linked so one brings the other.' },
  move: { label: 'Moves', one: 'Move', about: 'An item that fits another group better.' },
  owner: { label: 'Owners', one: 'New owner', about: 'Someone else to own an item.' },
  contradiction: { label: 'Contradictions', one: 'Contradiction', about: 'Answers that can\'t both be true: keep one.' },
  supersede: { label: 'Replaced facts', one: 'Replaced fact', about: 'A newer fact of yours that says otherwise than an older one.' },
  recheck: { label: 'Due again', one: 'Recheck', about: 'An answer past the date it should be checked by.' },
} as const satisfies Record<ContextProposalKind, { label: string; one: string; about: string }>;

/** Each field in words. */
export const FIELD_WORDS = {
  title: 'Title', text: 'Text', question: 'Question', when: 'When', tags: 'Tags', group: 'Group', owner: 'Owner', status: 'Status', link: 'Link', validUntil: 'Check again by',
} as const satisfies Record<ContextPatchField, string>;

/** Proposals by kind, in the kinds' order, kinds with none left out. */
export function byKind(items: readonly ContextProposalView[]): Array<{ readonly kind: ContextProposalKind; readonly items: readonly ContextProposalView[] }> {
  return CONTEXT_PROPOSAL_KINDS.map((kind) => ({ kind, items: items.filter((one) => one.kind === kind) })).filter((group) => group.items.length > 0);
}

/** A patch value in words. */
export function valueText(field: ContextPatchField, patch: ContextPatch, nameOf: (id: string) => string = (id) => id): string {
  switch (field) {
    case 'tags': return (patch.tags ?? []).join(', ') || '(none)';
    case 'owner': return patch.owner === undefined ? '' : nameOf(patch.owner);
    case 'status': return patch.status === 'hidden' ? 'Hidden' : patch.status === 'active' ? 'In use' : '';
    case 'link': return patch.link === undefined ? '' : `${patch.link.relation} → ${patch.link.to}`;
    case 'validUntil': return patch.validUntil === null ? 'No date (confirmed)' : patch.validUntil === undefined ? '' : new Date(patch.validUntil).toISOString().slice(0, 10);
    case 'title': case 'text': case 'question': case 'when': case 'group': return patch[field] ?? '';
  }
}

/** One field of one change: before and after, and whether this person may apply it. */
export interface FieldRow {
  readonly name: QualifiedName;
  readonly field: ContextPatchField;
  readonly before: string;
  readonly after: string;
  readonly allowed: boolean;
}

/** Every field a proposal changes, item by item. */
export function fieldRows(proposal: Pick<ContextProposalView, 'changes' | 'allowed'>, nameOf?: (id: string) => string): FieldRow[] {
  return proposal.changes.flatMap((change) => {
    const allowed = new Set(proposal.allowed.find((one) => one.name === change.name)?.fields ?? []);
    return CONTEXT_PATCH_FIELDS.filter((field) => change.patch[field] !== undefined).map((field) => ({
      name: change.name, field, before: valueText(field, change.before, nameOf), after: valueText(field, change.patch, nameOf), allowed: allowed.has(field),
    }));
  });
}

/** The key of one field of one item (for the ticked set). */
export const fieldKey = (name: string, field: ContextPatchField): string => `${name}\u0000${field}`;

/** Every field this person may apply, ticked: where deciding starts. */
export function allTicked(rows: readonly FieldRow[]): Set<string> {
  return new Set(rows.filter((row) => row.allowed).map((row) => fieldKey(row.name, row.field)));
}

/** A merge's texts: the two items as they are now (older first, the kept one second) and the combined text proposed. */
export function mergeTexts(proposal: Pick<ContextProposalView, 'merge' | 'details' | 'changes'>): { readonly drop: string; readonly keep: string; readonly combined: string } | undefined {
  if (proposal.merge === undefined) return undefined;
  const { keep, drop } = proposal.merge;
  const textOf = (name: QualifiedName): string => proposal.details.find((one) => one.name === name)?.text ?? '';
  const combined = proposal.changes.find((change) => change.name === keep)?.patch.text;
  return { drop: textOf(drop), keep: textOf(keep), combined: combined ?? textOf(keep) };
}

/** What a decider chose for one proposal: ticked fields, a changed combined text (merges), and the parts kept (splits). */
export interface Decision {
  readonly ticked: ReadonlySet<string>;
  /** A merge's combined text as edited; undefined to keep the proposed one. */
  readonly combined?: string | undefined;
  /** The split's parts, as edited, and which are kept. */
  readonly parts?: readonly ContextProposalPart[] | undefined;
  readonly keptParts?: ReadonlySet<number> | undefined;
  readonly note?: string | undefined;
}

/**
 * The accept to send: every field this person may apply when all are ticked, else only those ticked (`only`); a
 * merge's edited text (`edits`); a split's chosen parts, edited ones sent in place (`parts`, `partEdits`).
 */
export function acceptArgs(proposal: ContextProposalView, decision: Decision): ContextDecideArgs {
  const rows = fieldRows(proposal);
  const allowed = rows.filter((row) => row.allowed);
  const every = allowed.every((row) => decision.ticked.has(fieldKey(row.name, row.field)));
  const only = every ? undefined : proposal.changes.map((change) => ({
    name: change.name, fields: allowed.filter((row) => row.name === change.name && decision.ticked.has(fieldKey(row.name, row.field))).map((row) => row.field),
  }));
  const keep = proposal.merge?.keep;
  const proposed = keep === undefined ? undefined : proposal.changes.find((change) => change.name === keep)?.patch.text;
  const edited = keep !== undefined && decision.combined !== undefined && decision.combined.trim() !== '' && decision.combined !== proposed;
  const parts = proposal.parts ?? [];
  const kept = decision.keptParts === undefined ? undefined : [...decision.keptParts].filter((index) => index < parts.length).sort((a, b) => a - b);
  const partEdits = decision.parts !== undefined && JSON.stringify(decision.parts) !== JSON.stringify(parts) ? [...decision.parts] : undefined;
  return {
    ids: [proposal.id], decision: 'accept',
    ...(only === undefined ? {} : { only }),
    ...(edited ? { edits: [{ name: keep, patch: { text: decision.combined ?? '' } }] } : {}),
    ...(kept === undefined || kept.length === parts.length ? {} : { parts: kept }),
    ...(partEdits === undefined ? {} : { partEdits }),
    ...(decision.note === undefined || decision.note.trim() === '' ? {} : { note: decision.note.trim() }),
  };
}

/** The reject to send. */
export function rejectArgs(proposal: Pick<ContextProposalView, 'id'>, note?: string): ContextDecideArgs {
  return { ids: [proposal.id], decision: 'reject', ...(note === undefined || note.trim() === '' ? {} : { note: note.trim() }) };
}

/** The decision model's evidence in words ("same 92% · 0.88 similar"). */
export function evidenceText(proposal: Pick<ContextProposalView, 'evidence'>): string {
  const evidence = proposal.evidence;
  if (evidence === undefined) return '';
  const answers = Object.entries(evidence.answers ?? {}).filter(([, value]) => value >= 0.5).map(([key, value]) => `${key} ${String(Math.round(value * 100))}%`);
  return [...answers, ...(evidence.similarity === undefined ? [] : [`${evidence.similarity.toFixed(2)} similar`]), ...(evidence.model === undefined ? [] : [evidence.model])].join(' · ');
}

/** How many proposals wait in all (the Review tab's count adds them). */
export function proposalTotal(counts: Readonly<Record<string, number>> | undefined): number {
  return Object.values(counts ?? {}).reduce((sum, count) => sum + count, 0);
}
