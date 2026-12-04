/**
 * The hub's own contract as the catalog imports it at boot: the SDK's `hub` contract as a manifest, with the hub fns
 * extensions add (`extensions/hub-fns.ts`), the hub's context files (`hub-context.ts`) and its fns in their API groups
 * (`hub-groups.ts`). The hub's boot imports it, and `scripts/docs/hub-surface.ts` reads it (with no extensions) to list
 * the hub's fns, so the reference shows what the registry holds.
 */
import type { FnDecl, Manifest } from '@fnloom/core';
import { hub, manifestOf } from '@fnloom/sdk';
import { withHubContext } from './hub-context.ts';
import { withHubGroups } from './hub-groups.ts';
import { HUB_INFO } from './info.ts';

/** The hub's manifest as its catalog holds it, with the fns extensions add (`ExtensionHubFns.decls`) after its own. */
export async function hubManifest(added: readonly FnDecl[] = []): Promise<Manifest> {
  const own = await manifestOf(hub, { version: HUB_INFO.version });
  return withHubGroups(await withHubContext({ ...own, fns: [...own.fns, ...added] }));
}

/** The local names of the hub's own fns (its contract's, never an extension's): what a contributed fn may not reuse. */
export async function hubFnNames(): Promise<ReadonlySet<string>> {
  return new Set((await hubManifest()).fns.map((fn) => fn.name));
}
