/**
 * The code system's shapes, moved here from core (only this system reads them): a code fn is one gin program over its
 * args that may call other fns (`fns.<system>.<name>(…)`), authored by `code/make_code` with the SDK's staged helper
 * and the gin program runtime (`@fnloom/sdk/program`), and tested with the SDK test kit.
 */
import { GinExprDef, GinTypeDef, VaultNeed, type VaultNeedInput } from '@fnloom/core';
import { z } from 'zod';

/** The bundled system of code fns. */
export const CODE_SYSTEM = 'code';
/** The kind of a code fn. */
export const CODE_KIND = 'code/program';

/** The payload of a code fn: its signature and its program. The kind describes the fn's args and result from these. */
export const CodeFnSpec = z.object({
  /** The fn's args, an `obj` type: the program reads them as `args.<name>`. */
  args: GinTypeDef,
  /** What the program gives. */
  returns: GinTypeDef,
  /** The program; `args`, `fns` and `vault` are in its scope. */
  program: GinExprDef,
  /**
   * The vault entries it reads as `vault.<name>`, each its plain value of its own type (code gets the value).
   * A program may read no entry it doesn't declare here; the hub makes a missing one pending when the fn is saved, and
   * the fn is unavailable to anyone whose runs can't use one it needs.
   */
  needs: z.array(VaultNeed).optional(),
});
export type CodeFnSpec = z.infer<typeof CodeFnSpec>;

/** The name a program reads its vault entries by. */
export const VAULT_SCOPE = 'vault';

/** The `vault` local's type: one prop per need, an optional need's optional. */
export function vaultType(needs: readonly VaultNeedInput[]): GinTypeDef {
  return {
    name: 'obj',
    props: Object.fromEntries(needs.map((need) => {
      const type: GinTypeDef = need.type ?? { name: 'text' };
      return [need.name, { type: need.optional === true ? { name: 'optional', generic: { T: type } } : type }];
    })),
  };
}

/** The vault names a stored program reads (`vault.<name>`), before it is checked: what its needs must declare. */
export function vaultReads(def: unknown): string[] {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    if (node === null || typeof node !== 'object') return;
    const step = (at: unknown): unknown => (at !== null && typeof at === 'object' && 'prop' in at ? at.prop : undefined);
    const path: unknown = 'kind' in node && node.kind === 'get' && 'path' in node && Array.isArray(node.path) ? node.path : [];
    const [first, second] = Array.isArray(path) ? path.map(step) : [];
    if (first === VAULT_SCOPE && typeof second === 'string') found.add(second);
    for (const value of Object.values(node)) visit(value);
  };
  visit(def);
  return [...found];
}
