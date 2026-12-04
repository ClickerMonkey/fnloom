/**
 * Capabilities in the web app: what this hub may do, as the hub's extension list says (`/api/extensions`). Code asks
 * "is `people.manage` on?", never which build it is. A hub that lists no extensions (or answers 404) has the public
 * build's set: one person on SQLite with local files and the public marketplace. The names and the public defaults
 * (`PERSONAL_CAPABILITIES`, `PERSONAL_SEATS`) are the hub's own, from `@fnloom/core`'s `capabilities.ts`.
 */
import { computed, type ComputedRef } from 'vue';
import { PERSONAL_CAPABILITIES, PERSONAL_SEATS } from '@fnloom/core';
import type { ExtensionsListed } from './schema.ts';

export { PERSONAL_CAPABILITIES, PERSONAL_SEATS };

/** What this hub may do, read-only. */
export interface CapabilityView {
  /** Whether a capability is on. */
  has(name: string): boolean;
  /** Whether every one of `names` is on (true for none). */
  all(...names: readonly string[]): boolean;
  /** Whether at least one of `names` is on (false for none). */
  any(...names: readonly string[]): boolean;
  /** Every capability that is on, sorted. */
  list(): readonly string[];
  /** How many people this hub is for. */
  readonly seats: number;
}

/** A fixed set of capabilities. */
export class CapabilitySet implements CapabilityView {
  readonly seats: number;
  readonly #names: ReadonlySet<string>;

  constructor(names: Iterable<string>, seats: number = PERSONAL_SEATS) {
    this.#names = new Set(names);
    this.seats = Math.max(1, Math.floor(seats));
  }

  has(name: string): boolean {
    return this.#names.has(name);
  }

  all(...names: readonly string[]): boolean {
    return names.every((name) => this.#names.has(name));
  }

  any(...names: readonly string[]): boolean {
    return names.some((name) => this.#names.has(name));
  }

  list(): readonly string[] {
    return [...this.#names].sort();
  }
}

/** The public build's capabilities. */
export function personalCapabilities(): CapabilitySet {
  return new CapabilitySet(PERSONAL_CAPABILITIES, PERSONAL_SEATS);
}

/**
 * The capabilities a listing gives: the hub's whole set when it sent one, else the public defaults with every listed
 * extension's capabilities added.
 */
export function capabilitiesOf(listed: ExtensionsListed): CapabilitySet {
  const names = listed.capabilities ?? [...PERSONAL_CAPABILITIES, ...listed.extensions.flatMap((extension) => extension.capabilities)];
  return new CapabilitySet(names, listed.seats ?? PERSONAL_SEATS);
}

/** What `useCapabilities()` gives a component: the live set, and a computed check for a `v-if`. */
export interface UseCapabilities extends CapabilityView {
  /** The set now; it changes when the extension list is read again (after signing in). */
  readonly current: ComputedRef<CapabilityView>;
  /** A computed that is true while every one of `names` is on: `const canManage = can('people.manage')`, `v-if="canManage"`. */
  can(...names: readonly string[]): ComputedRef<boolean>;
}

/** Wrap a live capability set for components. Reads inside a template or computed follow it. */
export function capabilityComposable(current: ComputedRef<CapabilityView>): UseCapabilities {
  return {
    current,
    has: (name) => current.value.has(name),
    all: (...names) => current.value.all(...names),
    any: (...names) => current.value.any(...names),
    list: () => current.value.list(),
    get seats() { return current.value.seats; },
    can: (...names) => computed(() => current.value.all(...names)),
  };
}
