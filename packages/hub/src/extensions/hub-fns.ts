/**
 * Hub fns an extension adds (`HubExtension.hubFns`): fns of the built-in `hub` system that chat calls, declared with the
 * SDK's `fn()` (or `adminEndpointFn`, as the hub's own admin fns are) and implemented with the extension's context.
 *
 * They join the hub's own contract where it is imported (`boot/hub-manifest.ts`), so they are listed, searched, grouped
 * and described like the built-in ones, and they run on the hub's own executor (`HubFns`), so every run goes through
 * the same policies, approvals, budgets, run records and audit events. On top of that the hub keeps two rules the
 * extension can't forget:
 *
 * - **Admins only:** a fn tagged `admin` runs only for an admin (the person whose turn it is), as the hub's admin fns do.
 * - **Capabilities:** a fn that names capabilities (`capability`, one or several, all needed) is left out of the hub's
 *   contract, and never implemented, while any is off when the hub starts; a run while one is off (a license that
 *   expired since) is refused with the reason in words, before anyone is asked to approve it.
 *
 * Both rules are checked before the policies (`RunExecutor.refusal`), so a refused run never asks anyone, and again as
 * the run starts.
 *
 * A contributed fn can never replace or shadow another: a name the hub already has, or one two extensions both add,
 * fails the load (`hubFnProblems`, called by `prepareExtensions`), with every problem listed.
 */
import {
  ADMIN_TAG, CapabilityName, fnLocalNameProblem, QualifiedName, type Capabilities, type FnDecl, type FnError, type ProgressReport, type RunId, type SessionId, type UserInfo,
} from '@fnloom/core';
import { fnDecl, fnsMissingExamples, type FnDef, type FnRef, type FnTypes } from '@fnloom/sdk';
import type { HubServices } from '../boot/index.ts';
import { HUB_GROUP_NAMES } from '../boot/hub-groups.ts';
import { fnError, RunRefused } from '../execution/errors.ts';
import type { HubFnCtx, HubFns } from '../execution/executors.ts';
import { contextOf } from './host.ts';
import type { ExtensionContext, HubExtension, LoadedExtension } from './index.ts';

/** What a contributed hub fn's implementation is given with its args: who the run is for, and the run. */
export interface HubFnCall {
  /** The person whose turn it is: permissions and settings are theirs. For a fn tagged `admin`, always an admin. */
  readonly user: UserInfo;
  readonly run: RunId;
  /** The chat the run is in, when it is in one. */
  readonly session: SessionId | undefined;
  /** Aborted when the run is stopped or cancelled. */
  readonly signal: AbortSignal;
  /** Report how far the run is (the chat's run card shows it). */
  progress(report: ProgressReport): void;
}

/** A contributed hub fn's implementation: its args arrive checked against the fn's args type, in their plain form. */
export interface HubFnImplementation<T extends FnTypes = FnTypes> {
  run(args: T['args'], call: HubFnCall): Promise<T['result']>;
}

/** A hub fn an extension adds. */
export interface ExtensionHubFn<T extends FnTypes = FnTypes> {
  /**
   * Its local name: it runs as `hub/<name>`. A name the hub's own contract has, or another extension's, fails the load:
   * nothing replaces or shadows a fn.
   */
  readonly name: string;
  /**
   * Its declaration, as the hub's own fns are declared: `fn({ description, instructions, args, returns, examples, tags,
   * group })` or `adminEndpointFn(...)`. A native fn with at least one example; `group` is one of the hub's API groups
   * (`HUB_GROUP_NAMES`) or none. Tag it `admin` for an admin-only fn, `read` for one that only reads (it runs without
   * asking).
   */
  readonly def: FnDef<T>;
  /**
   * The capability it needs (`people.manage`), or several, all needed (`['people.manage', 'groups.manage']`): left out
   * of the hub while any is off at start, refused while any is off.
   */
  readonly capability?: CapabilityName | readonly CapabilityName[];
  /** Its implementation, made once with the extension's context on its first run (read hub services inside `run`). */
  implement(context: ExtensionContext): HubFnImplementation<T>;
}

/** Every problem with the hub fns these extensions add, given the hub's own fn names (local); none when all is well. */
export function hubFnProblems(extensions: readonly HubExtension[], builtIn: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const added = new Map<string, string>();
  for (const extension of extensions) {
    for (const one of extension.hubFns ?? []) {
      const who = `${extension.name}'s hub fn ${one.name}`;
      const nameProblem = fnLocalNameProblem(one.name);
      if (nameProblem !== undefined) { problems.push(`${who}: ${nameProblem}`); continue; }
      if (builtIn.has(one.name)) { problems.push(`${who} is already the hub's own hub/${one.name}: an extension can't replace or shadow a built-in fn, so give it another name`); continue; }
      const earlier = added.get(one.name);
      if (earlier !== undefined) { problems.push(`${who} is already ${earlier}'s hub/${one.name}: two extensions can't add one fn`); continue; }
      added.set(one.name, extension.name);
      if (one.def.kind !== 'native') problems.push(`${who} must be a native fn (declared with fn() or adminEndpointFn), not a fn of a kind`);
      for (const capability of needs(one)) {
        if (!CapabilityName.safeParse(capability).success) problems.push(`${who} needs ${capability}, which is not a capability name (<area>.<feature>)`);
      }
      const group = one.def.group;
      if (group !== undefined && !HUB_GROUP_NAMES.includes(group)) problems.push(`${who} is in API group ${group}, which the hub doesn't have (${HUB_GROUP_NAMES.join(', ')})`);
      if (fnsMissingExamples([fnDecl(one.name, one.def)]).length > 0) problems.push(`${who} has no example: add \`examples: [{ args: {...}, note: '...' }]\``);
    }
  }
  return problems;
}

/** The capabilities a fn needs, every one of them. */
function needs(fn: Pick<ExtensionHubFn, 'capability'>): readonly CapabilityName[] {
  const { capability } = fn;
  if (capability === undefined) return [];
  return typeof capability === 'string' ? [capability] : capability;
}

/** One contributed fn, with the extension that added it. */
interface Contributed {
  readonly from: LoadedExtension;
  readonly fn: ExtensionHubFn;
  readonly name: QualifiedName;
}

/**
 * The hub fns the loaded extensions add: their declarations for the hub's contract, and their implementations on the
 * hub's executor. Made once at start (`boot/start.ts`), checked again as the loader checks them. Which are offered is
 * settled then: a fn whose capabilities aren't all on is neither declared nor implemented until the next start.
 */
export class ExtensionHubFns {
  readonly #offered: readonly Contributed[];
  readonly #off: readonly Contributed[];
  readonly #capabilities: Pick<Capabilities, 'has'>;

  constructor(loaded: readonly LoadedExtension[], capabilities: Pick<Capabilities, 'has'>, builtIn: ReadonlySet<string>) {
    const problems = hubFnProblems(loaded.map((one) => one.extension), builtIn);
    if (problems.length > 0) throw new Error(`the extensions' hub fns can't be added:\n- ${problems.join('\n- ')}`);
    const all = loaded.flatMap((from) => (from.extension.hubFns ?? []).map((fn) => ({ from, fn, name: QualifiedName.parse(`hub/${fn.name}`) })));
    this.#capabilities = capabilities;
    this.#offered = all.filter(({ fn }) => this.#missing(fn) === undefined);
    this.#off = all.filter(({ fn }) => this.#missing(fn) !== undefined);
  }

  /** The first capability a fn needs that is off now, or undefined when all are on. */
  #missing(fn: ExtensionHubFn): CapabilityName | undefined {
    return needs(fn).find((capability) => !this.#capabilities.has(capability));
  }

  /** The declarations to add to the hub's contract: every contributed fn offered (its capabilities were on at start). */
  decls(): FnDecl[] {
    return this.#offered.map(({ fn }) => fnDecl(fn.name, fn.def));
  }

  /** The contributed fns left out because a capability they need was off at start, as `hub/<name>`, with it. */
  off(): Array<{ readonly fn: QualifiedName; readonly capability: CapabilityName }> {
    return this.#off.flatMap(({ fn, name }) => { const capability = this.#missing(fn) ?? needs(fn)[0]; return capability === undefined ? [] : [{ fn: name, capability }]; });
  }

  /** Why a run of an offered fn is refused for this person now: a capability off, or not an admin's. */
  #refusal(one: Contributed, user: UserInfo): FnError | undefined {
    const capability = this.#missing(one.fn);
    if (capability !== undefined) {
      return fnError('caller', `${one.name} can't run: it needs the capability ${capability}, which is off on this hub now (${one.from.extension.name}'s license doesn't turn it on). Tell the person; an admin can renew the license.`, 'capability-off');
    }
    // the same rule and words as the hub's own admin fns (`boot/admin-fns.ts`)
    if (one.fn.def.tags.includes(ADMIN_TAG) && user.role !== 'admin') return fnError('caller', 'only an admin can change this');
    return undefined;
  }

  /**
   * Implement every offered fn on the hub's executor, each made with its extension's context on its first run. Its
   * refusals are checked before anyone is asked (`HubFns.registerRefusal`) and again as it runs.
   */
  register(fns: HubFns, hub: HubServices): void {
    for (const one of this.#offered) {
      const { from, fn, name } = one;
      const ref: FnRef<QualifiedName, unknown, unknown> = { ref: 'fn', name, args: fn.def.args, returns: fn.def.returns, handlers: {}, toString: () => `fn:${name}` };
      let made: HubFnImplementation | undefined;
      fns.registerRefusal(ref, (user) => this.#refusal(one, user));
      fns.register(ref, async (args, ctx: HubFnCtx) => {
        const { user } = ctx.request.run;
        const refused = this.#refusal(one, user);
        if (refused !== undefined) throw new RunRefused(refused);
        made ??= fn.implement(contextOf(from, hub));
        return made.run(args, { user, run: ctx.request.run.id, session: ctx.request.run.session, signal: ctx.signal, progress: (report) => { ctx.progress(report); } });
      });
    }
  }
}

/** No contributed hub fns. */
export const NO_EXTENSION_HUB_FNS: Pick<ExtensionHubFns, 'decls' | 'off' | 'register'> = { decls: () => [], off: () => [], register: () => undefined };
