/**
 * Holding the hub's calls while a system starts: from the handshake until its `started` lifecycle has finished, calls
 * that run the system's own code wait, so nothing is answered from state `started` hasn't set up yet. The store gate
 * (`StoreKeeper.whenReady`) comes first; this one follows it. A system without `started` has no gate.
 *
 * - Every wait is bounded by the hold (`FNLOOM_STORE_HOLD`): once it runs out the call is refused, "<system> is still
 *   starting" (`SYSTEM_STARTING`), as a store that isn't ready refuses.
 * - A `started` that throws refuses what waits and what comes after with why (`SYSTEM_START_FAILED`), until a later
 *   start (a reconnect, or a new config) succeeds.
 * - `started` may call the hub, and the hub may ask the system something on the way to answering it (a kind's check,
 *   a fn's args check before a run it starts, a model of its own provider). So while the system has a call to the hub
 *   in flight, those answering calls (`answering`) go ahead; runs, events, actions and the rest still wait.
 */
import { reject } from '@ayepi/core';
import type { HubLink } from './link.ts';

/** The code a call held for a system's start is refused with once its wait runs out. */
export const SYSTEM_STARTING = 'SYSTEM_STARTING';

/** The code calls are refused with when the system's `started` lifecycle failed. */
export const SYSTEM_START_FAILED = 'SYSTEM_START_FAILED';

/** Where a start is: open (started, or nothing to start), starting, or failed with why. */
type StartState =
  | { readonly kind: 'open' }
  | { readonly kind: 'starting' }
  | { readonly kind: 'failed'; readonly error: string };

/** What a waiting call does now. */
type Verdict = 'go' | 'refuse' | 'wait';

/** What the gate is built from. */
export interface StartGateParts {
  readonly system: string;
  /** How long a call waits for the start before it is refused (`FNLOOM_STORE_HOLD`). */
  readonly hold: number;
}

/** Holds calls while the system starts; see the module comment. */
export class StartGate {
  readonly #parts: StartGateParts;
  #state: StartState = { kind: 'open' };
  /** Which start settles the gate: a later `arm` makes an earlier start's settle a no-op. */
  #generation = 0;
  /** The system's calls to the hub in flight. */
  #busy = 0;
  readonly #waiters = new Set<() => void>();

  constructor(parts: StartGateParts) {
    this.#parts = parts;
  }

  /** A start begins (or begins again): calls wait from now on. Returns the start's token for `open` and `fail`. */
  arm(): number {
    this.#generation += 1;
    if (this.#state.kind !== 'starting') { this.#state = { kind: 'starting' }; }
    return this.#generation;
  }

  /** The start finished (or there was nothing to start): what waits goes ahead. */
  open(token: number): void {
    this.#settle(token, { kind: 'open' });
  }

  /** `started` failed: what waits, and what comes after, is refused with why. */
  fail(token: number, error: string): void {
    this.#settle(token, { kind: 'failed', error });
  }

  /**
   * Wait until the system has started, for a call that runs its code: at once when it has, refused when `started`
   * failed or once the hold runs out (or `signal` aborts). An `answering` call also goes ahead while the system has a
   * call to the hub in flight.
   */
  async wait(answering: boolean, signal?: AbortSignal): Promise<void> {
    const now = this.#verdict(answering);
    if (now === 'go') { return; }
    if (now === 'refuse') { throw this.#refusal(); }
    const went = await new Promise<boolean>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.#waiters.delete(check);
        signal?.removeEventListener('abort', aborted);
      };
      const check = (): void => {
        if (this.#verdict(answering) === 'wait') { return; }
        done();
        resolve(true);
      };
      const aborted = (): void => { done(); resolve(false); };
      const timer = setTimeout(aborted, this.#parts.hold);
      this.#waiters.add(check);
      signal?.addEventListener('abort', aborted, { once: true });
    });
    // read again: the start may have failed while the call waited
    if (went && this.#verdict(answering) === 'go') { return; }
    throw this.#refusal();
  }

  /**
   * The hub link with its calls counted while they are in flight (`log` lines aside), so answering calls the hub makes
   * on the way to answering one of them aren't held. A stream counts until it ends.
   */
  track(link: HubLink): HubLink {
    return new Proxy(link, {
      get: (target, key, receiver): unknown => {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== 'function') { return value; }
        if (key !== 'call') { return value.bind(target); }
        return (...args: unknown[]): unknown => (args[0] === 'log' ? Reflect.apply(value, target, args) : this.#during(() => Reflect.apply(value, target, args)));
      },
    });
  }

  /** Count a call to the hub while it is in flight: until its promise settles, or its stream ends. */
  #during(call: () => unknown): unknown {
    this.#busy += 1;
    this.#changed();
    let left = false;
    const leave = (): void => {
      if (left) { return; }
      left = true;
      this.#busy -= 1;
    };
    try {
      const result = call();
      if (result instanceof Promise) { return result.finally(leave); }
      if (isAsyncIterable(result)) { return followed(result, leave); }
      leave();
      return result;
    } catch (error) {
      leave();
      throw error;
    }
  }

  #verdict(answering: boolean): Verdict {
    switch (this.#state.kind) {
      case 'open': return 'go';
      case 'failed': return 'refuse';
      case 'starting': return answering && this.#busy > 0 ? 'go' : 'wait';
    }
  }

  #refusal(): Error {
    const { system } = this.#parts;
    if (this.#state.kind === 'failed') { return reject(503, SYSTEM_START_FAILED, `${system} could not start: ${this.#state.error}`); }
    return reject(503, SYSTEM_STARTING, `${system} is still starting`);
  }

  #settle(token: number, next: StartState): void {
    if (token !== this.#generation) { return; }
    this.#state = next;
    this.#changed();
  }

  #changed(): void {
    for (const check of [...this.#waiters]) { check(); }
  }
}

/** Whether a call's result is a stream. */
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

/** A stream that calls `leave` once it ends, however it ends. */
async function* followed(items: AsyncIterable<unknown>, leave: () => void): AsyncGenerator {
  try {
    yield* items;
  } finally {
    leave();
  }
}
