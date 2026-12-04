/**
 * The Vault pages' words and the set form's reading: what an entry's value stands at for the person looking (never a
 * secret's value: only set or not, its last four characters, when and by whom), whose value it takes, who may use it,
 * and the text typed into the set form read as a value of the entry's type (a secret text as it is; anything else as
 * JSON, checked before it goes to the hub, which checks it again against the gin type).
 */
import { Json, type GinTypeDef, type ShareRule, type VaultEntryView, type VaultPer, type VaultUseAction, type VaultValueState } from '@fnloom/core';

/** Whose value an entry takes, in words. */
export const PER_WORDS = {
  shared: 'One shared value',
  person: 'Each person sets their own',
  either: 'Shared, each person may set their own',
} as const satisfies Record<VaultPer, string>;

/** What each audit action reads as. */
export const ACTION_WORDS = {
  use: 'Used', reveal: 'Revealed', set: 'Set', rotate: 'Replaced', clear: 'Cleared', refused: 'Refused', declare: 'Declared', share: 'Rules changed', remove: 'Removed', 'host-allowed': 'Host allowed', 'host-refused': 'Host refused',
} as const satisfies Record<VaultUseAction, string>;

/** A value's state in words: "Not set", "Set · ends in 3f9a", or a plain value as it is. */
export function valueWords(state: VaultValueState | undefined, secret: boolean): string {
  if (state === undefined || !state.set) return 'Not set';
  if (!secret && state.value !== undefined) return typeof state.value === 'string' ? state.value : JSON.stringify(state.value);
  return state.last4 === undefined ? 'Set' : `Set · ends in ${state.last4}`;
}

/** Where a person's runs take the value from, in words. */
export function resolvesWords(entry: Pick<VaultEntryView, 'resolves' | 'per'>): string {
  switch (entry.resolves) {
    case 'person': return 'Your runs use your own value.';
    case 'group': return 'Your runs use your group\'s value.';
    case 'hub': return 'Your runs use the shared value.';
    case 'none': return entry.per === 'person' ? 'Waiting for your own value.' : 'Waiting for a value.';
  }
}

/** Who may use it, in words. */
export function ruleWords(rule: ShareRule, owner: string): string {
  switch (rule.visibility) {
    case 'public': return 'Everyone';
    case 'private': return `Only ${owner}`;
    case 'shared': return `${owner} and ${String(rule.with.length)} chosen`;
  }
}

/** An entry's type in a few words ("text", "object { user, password }"). */
export function typeWords(type: GinTypeDef): string {
  if (type.name === 'obj') {
    const props: unknown = Reflect.get(type, 'props');
    return `object { ${(props !== null && typeof props === 'object' ? Object.keys(props) : []).join(', ')} }`;
  }
  return type.name;
}

/** Whether a value is typed as plain text (a secret text in a masked field) rather than JSON. */
export function isTextType(type: GinTypeDef): boolean {
  return type.name === 'text';
}

/** What the set form's text reads as: the value to send, or what is wrong with it. */
export type ReadValue = { readonly ok: true; readonly value: Json } | { readonly ok: false; readonly problem: string };

/** The set form's text as a value of the entry's type: text as it is, anything else as JSON. */
export function readValue(type: GinTypeDef, text: string): ReadValue {
  if (text.trim() === '') return { ok: false, problem: 'Type the value first.' };
  if (isTextType(type)) return { ok: true, value: text };
  try {
    return { ok: true, value: Json.parse(JSON.parse(text)) };
  } catch {
    return { ok: false, problem: `Write it as JSON (${typeWords(type)}).` };
  }
}

/** The values a person may set on an entry: the shared one (when they may), and their own (when `per` allows). */
export function settable(entry: Pick<VaultEntryView, 'per' | 'mayChange'>): Array<'shared' | 'mine'> {
  return [...(entry.per !== 'person' && entry.mayChange ? ['shared' as const] : []), ...(entry.per !== 'shared' ? ['mine' as const] : [])];
}

/** The entries that wait for this person: no value their runs would use, and they are one who can give it. */
export function waiting(entry: Pick<VaultEntryView, 'pending' | 'mayChange' | 'per'>): boolean {
  return entry.pending && (entry.mayChange || entry.per !== 'shared');
}
