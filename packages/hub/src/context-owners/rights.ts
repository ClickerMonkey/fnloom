/**
 * What one person may do with context items and groups, worked out once per
 * request from the group rows and their memberships (`OwnerAsker`), then checked without further reads.
 *
 * - **See** an item: its memory scope allows it (`seesOrigin`; a session memory only in its session) and either they
 *   own it or they view its group.
 * - **Change** an item at once: an admin; its owner (a person) or a member of its owning group; or a manager of its
 *   group. A model (a write made in a run) changes at once only in its person's own groups (`ownGroup`): anywhere
 *   else every change a model makes is a proposal.
 * - **Propose** a change: anyone with `add` on the item's group.
 * - **Text**: only an item the hub made from words (a memory, an imported item, a plan question, an item split from
 *   one) has text anyone can edit; a system's item and resource context take theirs from their source.
 */
import {
  contextLevels, contextPlacement, groupLineage, levelReaches, personOfGroup, seesOrigin,
  type ActorId, type ContextGroupId, type ContextGroupRecord, type ContextLevel, type ContextRecord, type RunId, type SessionId,
} from '@fnloom/core';

/** A person, their groups and their level in every context group, for one request. */
export interface OwnerAsker {
  readonly actor: ActorId;
  readonly admin: boolean;
  readonly groups: ReadonlySet<ActorId>;
  /** Set when a model asks (a fn run): its writes outside its person's own groups are proposals. */
  readonly run?: RunId | undefined;
  readonly session?: SessionId | undefined;
  /** Their level in a group. */
  readonly level: (group: ContextGroupId) => ContextLevel | undefined;
  /** A group's row, or its well-known default; undefined for a group that doesn't exist. */
  readonly group: (group: ContextGroupId) => ContextGroupRecord | undefined;
  /** The hub's own actor (the owner of what nobody else owns). */
  readonly hub: ActorId;
}

/** Build an asker from the rows. */
export function ownerAsker(input: {
  readonly actor: ActorId; readonly admin: boolean; readonly groups: ReadonlySet<ActorId>; readonly run?: RunId | undefined; readonly session?: SessionId | undefined;
  readonly rows: ReadonlyMap<ContextGroupId, ContextGroupRecord>; readonly hub: ActorId; readonly defaults: (id: ContextGroupId) => ContextGroupRecord | undefined;
}): OwnerAsker {
  const level = contextLevels(input.rows, { actor: input.actor, admin: input.admin, groups: input.groups }, input.hub);
  return {
    actor: input.actor, admin: input.admin, groups: input.groups, run: input.run, session: input.session, hub: input.hub, level,
    group: (id) => input.rows.get(id) ?? input.defaults(id),
  };
}

/** Where an item lives and who owns it. */
export function placed(record: Pick<ContextRecord, 'name' | 'system' | 'origin' | 'owner' | 'group' | 'createdBy'>, hub: ActorId): { readonly group: ContextGroupId; readonly owner: ActorId } {
  return contextPlacement(record, hub);
}

/** Whether a person owns an item: its owner, or a member of the group that owns it. */
export function owns(record: Pick<ContextRecord, 'name' | 'system' | 'origin' | 'owner' | 'group' | 'createdBy'>, asker: Pick<OwnerAsker, 'actor' | 'groups' | 'hub'>): boolean {
  const { owner } = placed(record, asker.hub);
  return owner !== asker.hub && (owner === asker.actor || asker.groups.has(owner));
}

/** Whether a group is the person's own: it or a group above it is owned by them (their `people/<person>` group). */
export function ownGroup(group: ContextGroupId, asker: Pick<OwnerAsker, 'actor' | 'group'>): boolean {
  if (personOfGroup(group) === asker.actor) return true;
  return groupLineage(group, asker.group).some((id) => asker.group(id)?.owner === asker.actor);
}

/** Whether a person may see an item. */
export function maySee(record: ContextRecord, asker: OwnerAsker): boolean {
  if (!seesOrigin(record.origin, { actor: asker.actor, session: asker.session })) return false;
  if (asker.admin || owns(record, asker)) return true;
  return levelReaches(asker.level(placed(record, asker.hub).group), 'view');
}

/** Whether a person manages the group an item lives in. */
export function manages(record: ContextRecord, asker: OwnerAsker): boolean {
  return asker.admin || levelReaches(asker.level(placed(record, asker.hub).group), 'manage');
}

/** Whether a model's write would land outside its person's own groups (and so must be a proposal). */
export function modelOutside(group: ContextGroupId, asker: OwnerAsker): boolean {
  return asker.run !== undefined && !ownGroup(group, asker);
}

/**
 * How a change to an item goes for this person: `direct` (at once), `propose` (a proposal its deciders accept), or
 * `refused` (with why). `harsh` changes (hide, move out, change owner) need the owner or a manager to go direct; plain
 * edits need the same; `add` on the group lets anyone else propose.
 */
export function changeMode(record: ContextRecord, asker: OwnerAsker): { readonly mode: 'direct' } | { readonly mode: 'propose' } | { readonly mode: 'refused'; readonly why: string } {
  if (!maySee(record, asker)) return { mode: 'refused', why: 'there is no such context item' };
  const { group } = placed(record, asker.hub);
  const mine = owns(record, asker) || manages(record, asker);
  if (mine && !modelOutside(group, asker)) return { mode: 'direct' };
  if (mine || levelReaches(asker.level(group), 'add')) return { mode: 'propose' };
  return { mode: 'refused', why: 'you can only view this group; ask one of its managers' };
}

/** Whether an item's words can be edited at all (it has no source that rewrites them). */
export function textEditable(record: Pick<ContextRecord, 'origin' | 'system'>): boolean {
  if (record.origin?.type === 'memory') return true;
  if (record.origin?.type === 'resource') return false;
  return record.system === 'hub';
}

/**
 * Who decides a proposal about these items: the one person (or people group) who owns them all (`decider`), and always
 * the managers of `group` (the first item's). A change across owners is the managers' alone.
 */
export function decidersOf(records: readonly ContextRecord[], hub: ActorId): { readonly group: ContextGroupId; readonly decider?: ActorId } {
  const [first] = records;
  if (first === undefined) return { group: 'shared' };
  const place = placed(first, hub);
  const owners = new Set(records.map((record) => placed(record, hub).owner));
  const sole = owners.size === 1 && place.owner !== hub ? place.owner : undefined;
  return sole === undefined ? { group: place.group } : { group: place.group, decider: sole };
}
