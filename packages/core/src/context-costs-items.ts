/**
 * Attributing work on one context item (`context-costs.ts`): its home group and owner, read from where it lives. Kept
 * apart from the cost schemas, which model calls and ledger lines import, so those never load the group code.
 */
import { contextHomeGroup, type PlacedItem } from './context-owners.ts';
import type { AttributionShare, ContextAttribution, ContextCostOp } from './context-costs.ts';
import type { ActorId, QualifiedName } from './primitives.ts';

/** An item as attribution reads it: its name and where it lives. */
export type AttributedItem = PlacedItem & { readonly name: QualifiedName };

/** Who owns an item, when it says (its owner, a memory's author, whoever made it); never the hub's stand-in. */
function ownerOf(item: AttributedItem): ActorId | undefined {
  return item.owner ?? (item.origin?.type === 'memory' ? item.origin.author : item.createdBy);
}

/** The attribution of work on one item: its home group and owner, with `extra` (the person, the receipt) on top. */
export function itemAttribution(item: AttributedItem, op: ContextCostOp, extra: Omit<Partial<ContextAttribution>, 'op'> = {}): ContextAttribution {
  const owner = ownerOf(item);
  return { op, group: contextHomeGroup(item), ...(owner === undefined ? {} : { owner }), item: item.name, ...dropUndefined(extra) };
}

/** One item's share of a call that spans many: its group, owner and weight (the characters of its question). */
export function itemShare(item: AttributedItem, weight: number, question?: string): AttributionShare {
  const owner = ownerOf(item);
  return { item: item.name, group: contextHomeGroup(item), ...(owner === undefined ? {} : { owner }), weight: Math.max(0, weight), ...(question === undefined ? {} : { question }) };
}

function dropUndefined<T extends object>(value: T): T {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the same object without its undefined fields
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

