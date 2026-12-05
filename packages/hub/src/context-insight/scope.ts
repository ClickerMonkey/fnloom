/**
 * Which groups a Context page view covers for one person: a group and the groups under it (or the group alone, "Just
 * this group"), or every group they see; with the group names for labels and whether they manage the scope.
 */
import { levelReaches, type ActorId, type ContextGroupView, type ContextScopeQuery } from '@fnloom/core';
import type { ContextOwnership } from '../context-owners/service.ts';
import { reject } from '@ayepi/core';
import { subtreeOf } from './trace.ts';

/** Who asks. */
export interface Viewer {
  readonly actor: ActorId;
  readonly admin: boolean;
}

/** A view's groups, the person's standing in them, and the tree's names. */
export interface ViewScope {
  /** The group ids it covers; '' (spend no group was named for) only for an admin's every-group view. */
  readonly groups: ReadonlySet<string>;
  /** The group asked about, if one. */
  readonly group?: ContextGroupView | undefined;
  /** The person manages the group (or is an admin): they see everyone's spend and activity, else only their own. */
  readonly manages: boolean;
  readonly admin: boolean;
  readonly tree: readonly ContextGroupView[];
  /** A group's name path for labels ("Shared › Team"). */
  readonly label: (id: string) => string;
}

/** Work out a view's scope; refused (404) for a group the person can't see. */
export async function viewScope(owners: Pick<ContextOwnership, 'tree'>, query: ContextScopeQuery, who: Viewer): Promise<ViewScope> {
  const tree = (await owners.tree({ actor: who.actor, admin: who.admin })).groups;
  const byId = new Map(tree.map((group) => [group.id, group]));
  const label = (id: string): string => (id === '' ? 'No group' : byId.get(id)?.path.join(' › ') ?? id);
  if (query.group === undefined) {
    const groups = new Set<string>(tree.map((group) => group.id));
    if (who.admin) groups.add('');
    return { groups, manages: who.admin, admin: who.admin, tree, label };
  }
  const group = byId.get(query.group);
  if (group === undefined) throw reject(404, 'NO_GROUP', `there is no context group ${query.group}`);
  const groups = query.justThisGroup === true ? new Set([group.id]) : subtreeOf(group.id, tree);
  return { groups, group, manages: who.admin || levelReaches(group.level, 'manage'), admin: who.admin, tree, label };
}
