/**
 * Model-call hooks: an ordered chain of before and after hooks around every model call of every modality (the hub
 * makes them all through its one AI, `execution/ai.ts`). The hub's own promises are built-in hooks with fixed places
 * in the chain:
 *
 *   100 `vault.mask`  a secret's value becomes its placeholder in a chat call's messages
 *   200 `budget`      the call's estimate is held against its budgets (refused or delayed when one would go over),
 *                     and settled into the ledger after it
 *   300 `records`     its `ModelCall` record (and, for a run's chat call, the whole interaction) is opened, and closed
 *                     with what it used and cost
 *
 * An extension adds hooks (`HubExtension.modelCallHooks`). A hook's `before` sees the call (and may change its request
 * in place: redact a message, add a system line), and may refuse it with a reason (`{ refuse }`): the call fails with
 * `ModelCallRefused` and nothing is sent. Its `after` sees how the call ended (to record it). A hook runs before the
 * budget hold (`order` between 100 and 200, the default 150: a refused call holds nothing) or after the records are
 * open (above 300: a refused call is recorded as failed, with the reason). Nothing runs before the Vault's mask, so no
 * hook ever sees a secret's value. Hooks with the same order run in the order they were
 * added. After hooks run once the built-ins have settled and closed the call, in the same order; one that throws is
 * logged and never fails the call.
 */
import type { BaseRequest } from '@aeye/core';
import type { ActorId, ModelCallId, Modality, QualifiedName, RunId, SessionId, SystemName, Usd } from '@fnloom/core';

/** The built-in hooks, by name, with their place in the chain. */
export const BUILT_IN_MODEL_HOOKS = { 'vault.mask': 100, budget: 200, records: 300 } as const;

/** A built-in hook's name. */
export type BuiltInModelHook = keyof typeof BUILT_IN_MODEL_HOOKS;

/** The built-in hooks in their order. */
const BUILT_IN_ORDER: readonly BuiltInModelHook[] = ['vault.mask', 'budget', 'records'];

/** Where an extension's hook runs when it doesn't say: after the Vault's mask, before the budget hold. */
export const DEFAULT_MODEL_HOOK_ORDER = 150;

/** A model call as the hooks see it. */
export interface ModelCallView {
  readonly modality: Modality;
  /** The request. A `before` hook may change it in place (a chat request's `messages`). */
  readonly request: BaseRequest;
  /** The model it goes to. */
  readonly model: { readonly id: string; readonly provider: string };
  /** What it is estimated to cost, before the budget margin. */
  readonly estimate: Usd;
  /** The run that pays for it; absent for the hub's own work. */
  readonly run?: RunId | undefined;
  /** The person it is for: the run's, or the person the hub's own work serves. */
  readonly actor?: ActorId | undefined;
  readonly system?: SystemName | undefined;
  readonly fn?: QualifiedName | undefined;
  readonly session?: SessionId | undefined;
  /** What the hub's own work is for (`hub` when not said); a run's call may say too. */
  readonly purpose?: string | undefined;
}

/** How a model call ended. */
export interface ModelCallEnd {
  readonly status: 'done' | 'failed' | 'aborted';
  readonly cost: Usd;
  readonly tokens: number;
  readonly error?: string | undefined;
  /** Its `ModelCall` record. */
  readonly call?: ModelCallId | undefined;
}

/** What a `before` hook answers: nothing to let the call go on, or a refusal with the reason a person reads. */
export type ModelCallVerdict = undefined | { readonly refuse: string };

/** One hook in the chain. */
export interface ModelCallHook {
  /** Its name, for logs and the chain's listing; unique in the chain. */
  readonly name: string;
  /** Its place: between 100 and 200 (after the Vault's mask, before the budget hold; default 150) or above 300 (after the records open). */
  readonly order?: number;
  /** Before the call is sent. Change the request in place, or refuse. */
  before?(call: ModelCallView): ModelCallVerdict | Promise<ModelCallVerdict>;
  /** After the call ended and the built-ins settled and closed it. */
  after?(call: ModelCallView, end: ModelCallEnd): void | Promise<void>;
}

/** A hook refused a model call. */
export class ModelCallRefused extends Error {
  readonly hook: string;
  readonly reason: string;

  constructor(hook: string, reason: string) {
    super(`The model call was refused: ${reason}`);
    this.name = 'ModelCallRefused';
    this.hook = hook;
    this.reason = reason;
  }
}

/** A place in the chain: a built-in hook, or an added one. */
export type ModelHookStep = { readonly builtIn: BuiltInModelHook; readonly order: number } | { readonly hook: ModelCallHook; readonly order: number };

/** The chain's added hooks, in order with the built-ins. */
export class ModelCallHooks {
  readonly #added: Array<{ readonly hook: ModelCallHook; readonly order: number; readonly seq: number }> = [];

  /** Add a hook. Refused for a taken name, a place before the Vault's mask (100 or less), or one from the budget hold to the records (200–300). */
  add(hook: ModelCallHook): void {
    const order = hook.order ?? DEFAULT_MODEL_HOOK_ORDER;
    // the Vault's mask always runs first, so no hook ever sees a secret's value
    const between = order > BUILT_IN_MODEL_HOOKS['vault.mask'] && order < BUILT_IN_MODEL_HOOKS.budget;
    if (!Number.isFinite(order) || !(between || order > BUILT_IN_MODEL_HOOKS.records)) {
      throw new Error(`model call hook ${hook.name}: its order must be between ${BUILT_IN_MODEL_HOOKS['vault.mask']} and ${BUILT_IN_MODEL_HOOKS.budget} or above ${BUILT_IN_MODEL_HOOKS.records}, not ${order}`);
    }
    if (hook.name in BUILT_IN_MODEL_HOOKS || this.#added.some((one) => one.hook.name === hook.name)) {
      throw new Error(`model call hook ${hook.name}: the name is taken`);
    }
    this.#added.push({ hook, order, seq: this.#added.length });
  }

  /** Every step, built-ins included, in the order they run. */
  steps(): readonly ModelHookStep[] {
    const builtIns = BUILT_IN_ORDER.map((name) => ({ builtIn: name, order: BUILT_IN_MODEL_HOOKS[name], seq: -1 }));
    return [...builtIns, ...this.#added].sort((a, b) => a.order - b.order || a.seq - b.seq).map((step) => ('builtIn' in step ? { builtIn: step.builtIn, order: step.order } : { hook: step.hook, order: step.order }));
  }

  /** The chain's names in order. */
  names(): readonly string[] {
    return this.steps().map((step) => ('builtIn' in step ? step.builtIn : step.hook.name));
  }
}
