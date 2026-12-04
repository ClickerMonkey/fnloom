/**
 * The vault's guard: every secret value the hub knows, held in memory, and one pass that masks any of them back into
 * its placeholder (`⟦vault:<name>⟧`) wherever it shows up. A secret bank kept to what the vault needs: it matches the **values themselves**, never property names, so a key that comes back under any field, at
 * any depth, inside someone else's sentence or JSON-escaped in a log line is masked all the same.
 *
 * - **Registered at start and on every change.** The vault opens every sealed value when the hub starts
 *   (`VaultService.load`) and registers each again on every set, rotate or remove, so a value is masked before anything
 *   has a chance to leak it, not after it is first used. A claim names the stored value it came from (`<entry>@<scope>`),
 *   so a rotated or cleared value is released (registered-before-released: the guard holds both for an instant, never
 *   neither). A value two claims hold stays until both let go.
 * - **What is held.** Every string leaf of a value (an object's or a list's too) at least `minLength` characters long
 *   (`FNLOOM_VAULT_MIN_NEEDLE`, 8) with at least 4 different characters, in the forms it travels in: as it is,
 *   JSON-escaped, JSON-escaped twice (a JSON string inside a logged JSON string) and URL-encoded. Shorter or plainer
 *   values (`admin`, `00000000`) would black out ordinary text, so they aren't held; the vault reports them as weak.
 * - **One pass.** An Aho-Corasick automaton over every form, rebuilt when the held forms change (rare) and reused for
 *   every scan (often): a scan reads its text once whatever the number of values, and text shorter than the shortest
 *   form, or any text while nothing is held, is returned at once. Overlapping matches mask leftmost-longest.
 * - **Streams.** `StreamMask` holds back only the tail of a chunk that could be the start of a value (the automaton's
 *   state at the chunk's end), so a value split across two chunks is still masked and nothing else waits.
 *
 * It is a backstop, not the boundary: the boundary is that plain text only reaches code that declared the need and the
 * api system's send to an allowed host. A program that reshapes a value on purpose (reverses it, base64s it) gets past
 * any containment check, as product's design says.
 */
import { vaultPlaceholder, type Json } from '@fnloom/core';

/** The fewest characters a value must have to be held, unless the guard is told otherwise. */
export const DEFAULT_MIN_NEEDLE = 8;
/** The fewest different characters a held value must have (`00000000` would rewrite every padded id). */
const MIN_DISTINCT = 4;

/** One trie node: its children by character, its failure link, and the longest form ending here. */
interface Node {
  readonly next: Map<string, number>;
  fail: number;
  depth: number;
  /** The form that ends exactly here, or that the failure chain ends with (the longest). */
  out: string | undefined;
}

/** What masking found: the text with each match replaced, and the entries matched. */
export interface Masked {
  readonly text: string;
  readonly hits: readonly string[];
}

/** A structural mask's answer: the value with every string masked, and the entries matched. */
export interface MaskedValue<T> {
  readonly value: T;
  readonly hits: readonly string[];
}

/** Why a value (or part of one) was not held. */
export interface WeakLeaf {
  readonly length: number;
  readonly reason: 'short' | 'plain';
}

/** Every string leaf of a value (object keys aside), in order. */
function leavesOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) leavesOf(item, out);
  else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) leavesOf(item, out);
  return out;
}

/** The forms a value travels in: as is, JSON-escaped, escaped twice, URL-encoded (each only when it differs). */
export function formsOf(leaf: string): string[] {
  const escaped = JSON.stringify(leaf).slice(1, -1);
  const twice = JSON.stringify(escaped).slice(1, -1);
  let encoded = leaf;
  try { encoded = encodeURIComponent(leaf); } catch { /* a lone surrogate: no URL form */ }
  return [...new Set([leaf, escaped, twice, encoded])];
}

/** The in-memory registry of secret values and the matcher over them. */
export class VaultGuard {
  readonly #minLength: number;
  /** claim → the entry it names and the leaves it holds. */
  readonly #claims = new Map<string, { readonly name: string; readonly leaves: readonly string[] }>();
  /** form → the claims holding it (the first one's entry names the placeholder). */
  readonly #forms = new Map<string, Set<string>>();
  #nodes: Node[] | undefined;
  #shortest = Number.POSITIVE_INFINITY;
  /** How many times a value was masked anywhere, by entry (the `vault.leak` count). */
  readonly #leaks = new Map<string, number>();
  readonly #listeners = new Set<(hits: readonly string[], where: string) => void>();

  constructor(options: { readonly minLength?: number } = {}) {
    this.#minLength = Math.max(4, options.minLength ?? DEFAULT_MIN_NEEDLE);
  }

  /** The shortest value held. */
  get minLength(): number {
    return this.#minLength;
  }

  /** How many values (leaves) are held. */
  get size(): number {
    let count = 0;
    for (const claim of this.#claims.values()) count += claim.leaves.length;
    return count;
  }

  /** Whether a leaf is long and varied enough to hold, or why not. */
  weakness(leaf: string): WeakLeaf | undefined {
    if (leaf.length < this.#minLength) return { length: leaf.length, reason: 'short' };
    if (new Set(leaf).size < MIN_DISTINCT) return { length: leaf.length, reason: 'plain' };
    return undefined;
  }

  /**
   * Hold a value under a claim (replacing what the claim held before: the new forms are added before the old ones go).
   * Gives back the leaves too weak to hold, so the caller can say so.
   */
  register(claim: string, name: string, value: Json): WeakLeaf[] {
    const weak: WeakLeaf[] = [];
    const leaves = [...new Set(leavesOf(value))].filter((leaf) => {
      const problem = this.weakness(leaf);
      if (problem !== undefined) weak.push(problem);
      return problem === undefined;
    });
    const before = this.#claims.get(claim);
    this.#claims.set(claim, { name, leaves });
    for (const leaf of leaves) for (const form of formsOf(leaf)) {
      let holders = this.#forms.get(form);
      if (holders === undefined) { holders = new Set(); this.#forms.set(form, holders); }
      holders.add(claim);
    }
    if (before !== undefined) this.#drop(claim, before.leaves.filter((leaf) => !leaves.includes(leaf)));
    this.#nodes = undefined;
    return weak;
  }

  /** Let go of what a claim holds; a value another claim holds stays. */
  release(claim: string): void {
    const held = this.#claims.get(claim);
    if (held === undefined) return;
    this.#claims.delete(claim);
    this.#drop(claim, held.leaves);
    this.#nodes = undefined;
  }

  /** Whether a claim is held. */
  holds(claim: string): boolean {
    return this.#claims.has(claim);
  }

  #drop(claim: string, leaves: readonly string[]): void {
    for (const leaf of leaves) for (const form of formsOf(leaf)) {
      const holders = this.#forms.get(form);
      if (holders === undefined) continue;
      holders.delete(claim);
      if (holders.size === 0) this.#forms.delete(form);
    }
  }

  /** Hear of every mask (`where` says what was scanned: `log`, `run`, `store`, `event`, `model`…). */
  onMask(listener: (hits: readonly string[], where: string) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  /** How many times each entry was masked since the hub started. */
  leaks(): ReadonlyMap<string, number> {
    return this.#leaks;
  }

  /** The automaton over every held form, built when first needed after a change. */
  #automaton(): Node[] {
    if (this.#nodes !== undefined) return this.#nodes;
    const nodes: Node[] = [{ next: new Map(), fail: 0, depth: 0, out: undefined }];
    this.#shortest = Number.POSITIVE_INFINITY;
    for (const form of this.#forms.keys()) {
      this.#shortest = Math.min(this.#shortest, form.length);
      let at = 0;
      for (let index = 0; index < form.length; index++) {
        const char = form[index] ?? '';
        const node = nodes[at];
        if (node === undefined) break;
        let next = node.next.get(char);
        if (next === undefined) {
          next = nodes.length;
          nodes.push({ next: new Map(), fail: 0, depth: node.depth + 1, out: undefined });
          node.next.set(char, next);
        }
        at = next;
      }
      const end = nodes[at];
      if (end !== undefined) end.out = form;
    }
    // failure links breadth first; a node's output is its own form, else the longest its failure chain ends with
    const queue: number[] = [];
    for (const child of nodes[0]?.next.values() ?? []) { queue.push(child); }
    for (let head = 0; head < queue.length; head++) {
      const index = queue[head] ?? 0;
      const node = nodes[index];
      if (node === undefined) continue;
      for (const [char, child] of node.next) {
        let fail = node.fail;
        while (fail !== 0 && !(nodes[fail]?.next.has(char) ?? false)) fail = nodes[fail]?.fail ?? 0;
        const target = nodes[fail]?.next.get(char);
        const childNode = nodes[child];
        if (childNode === undefined) continue;
        childNode.fail = target !== undefined && target !== child ? target : 0;
        if (childNode.out === undefined) childNode.out = nodes[childNode.fail]?.out;
        queue.push(child);
      }
    }
    this.#nodes = nodes;
    return nodes;
  }

  /** Step the automaton by one character. */
  #step(nodes: readonly Node[], at: number, char: string): number {
    let state = at;
    for (;;) {
      const next = nodes[state]?.next.get(char);
      if (next !== undefined) return next;
      if (state === 0) return 0;
      state = nodes[state]?.fail ?? 0;
    }
  }

  /** The entry a form names (the first claim holding it). */
  #nameOf(form: string): string {
    const claim = this.#forms.get(form)?.values().next().value;
    return (claim === undefined ? undefined : this.#claims.get(claim)?.name) ?? 'secret';
  }

  /** Every match in a text, as [start, end) ranges with the entries, overlapping matches merged into one range. */
  #matches(text: string): Array<{ start: number; end: number; names: string[] }> {
    const nodes = this.#automaton();
    const found: Array<{ start: number; end: number; name: string }> = [];
    let state = 0;
    // positions are in UTF-16 units; a form is matched by code units, so astral characters are two steps
    for (let index = 0; index < text.length; index++) {
      state = this.#step(nodes, state, text[index] ?? '');
      // every form ending here: the output chain (its longest first)
      let probe = state;
      while (probe !== 0) {
        const node = nodes[probe];
        const form = node?.out;
        if (node === undefined || form === undefined) break;
        found.push({ start: index + 1 - form.length, end: index + 1, name: this.#nameOf(form) });
        // shorter forms ending here come from the failure chain of the node whose form this is
        let next = nodes[probe]?.fail ?? 0;
        while (next !== 0 && nodes[next]?.out === form) next = nodes[next]?.fail ?? 0;
        probe = next;
      }
    }
    found.sort((a, b) => a.start - b.start || b.end - a.end);
    // two values that overlap (or one inside another) are masked as one range: none of either is left showing
    const merged: Array<{ start: number; end: number; names: string[] }> = [];
    for (const match of found) {
      const last = merged.at(-1);
      if (last !== undefined && match.start < last.end) {
        last.end = Math.max(last.end, match.end);
        if (!last.names.includes(match.name)) last.names.push(match.name);
        continue;
      }
      merged.push({ start: match.start, end: match.end, names: [match.name] });
    }
    return merged;
  }

  /** A text with every held value replaced by its placeholder. */
  mask(text: string, where = 'text'): Masked {
    if (this.#forms.size === 0) return { text, hits: [] };
    this.#automaton();
    if (text.length < this.#shortest) return { text, hits: [] };
    const matches = this.#matches(text);
    if (matches.length === 0) return { text, hits: [] };
    let out = '';
    let at = 0;
    for (const match of matches) {
      out += text.slice(at, match.start) + match.names.map((name) => vaultPlaceholder(name)).join('');
      at = match.end;
    }
    out += text.slice(at);
    const hits = [...new Set(matches.flatMap((match) => match.names))];
    this.#counted(hits, where);
    return { text: out, hits };
  }

  /** A text masked, without the hits. */
  maskText(text: string, where = 'text'): string {
    return this.mask(text, where).text;
  }

  /**
   * A value with every string in it (object keys too) masked, its shape kept. Anything that isn't a string, a list or a
   * plain object (a number, a Date, a Buffer) is left as it is. A value with nothing to mask is given back unchanged
   * (the same object).
   */
  maskValue<T>(value: T, where = 'value'): MaskedValue<T> {
    if (this.#forms.size === 0) return { value, hits: [] };
    const hits = new Set<string>();
    const visit = (node: unknown): unknown => {
      if (typeof node === 'string') {
        const masked = this.mask(node, where);
        for (const hit of masked.hits) hits.add(hit);
        return masked.text;
      }
      if (Array.isArray(node)) {
        const out = node.map((item: unknown) => visit(item));
        return out.some((next, index) => next !== node[index]) ? out : node;
      }
      if (node !== null && typeof node === 'object' && Object.getPrototypeOf(node) === Object.prototype) {
        let changed = false;
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(node)) {
          const nextKey = visit(key);
          const next = visit(item);
          if (next !== item || nextKey !== key) changed = true;
          out[typeof nextKey === 'string' ? nextKey : key] = next;
        }
        return changed ? out : node;
      }
      return node;
    };
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the walk keeps the shape: strings stay strings
    const masked = visit(value) as T;
    return { value: masked, hits: [...hits] };
  }

  /** A mask for one stream of text chunks (a model's streamed answer, a log stream). */
  stream(where = 'stream'): StreamMask {
    return new StreamMask(this, where);
  }

  /**
   * How much of a text's end could be the start of a held form: the automaton's depth after reading it (bounded by
   * the longest form), which a stream holds back until the next chunk says whether it is one.
   */
  pendingTail(text: string): number {
    if (this.#forms.size === 0) return 0;
    const nodes = this.#automaton();
    let state = 0;
    for (let index = 0; index < text.length; index++) state = this.#step(nodes, state, text[index] ?? '');
    return nodes[state]?.depth ?? 0;
  }

  #counted(hits: readonly string[], where: string): void {
    for (const hit of hits) this.#leaks.set(hit, (this.#leaks.get(hit) ?? 0) + 1);
    for (const listener of this.#listeners) {
      try { listener(hits, where); } catch { /* a listener never stops a mask */ }
    }
  }
}

/**
 * Masks a stream of chunks: what `push` gives back is safe to send now; the tail that could still become a value is
 * kept until the next chunk (or `end`) says.
 */
export class StreamMask {
  readonly #guard: VaultGuard;
  readonly #where: string;
  #held = '';

  constructor(guard: VaultGuard, where: string) {
    this.#guard = guard;
    this.#where = where;
  }

  /** The next chunk; the masked text safe to send now (maybe empty). */
  push(chunk: string): string {
    const text = this.#held + chunk;
    const masked = this.#guard.maskText(text, this.#where);
    const tail = this.#guard.pendingTail(masked);
    // a placeholder at the end is finished text; only a tail that could still grow into a value waits
    const keep = Math.min(tail, masked.length);
    this.#held = masked.slice(masked.length - keep);
    return masked.slice(0, masked.length - keep);
  }

  /** The rest, masked. */
  end(): string {
    const rest = this.#guard.maskText(this.#held, this.#where);
    this.#held = '';
    return rest;
  }
}
