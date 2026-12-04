/**
 * Hybrid search: the vector index and the text index asked for candidates, merged by reciprocal rank fusion. RRF
 * needs no score calibration between the two (cosine similarity and BM25 aren't on one scale): an item ranks by
 * `Σ 1 / (k + rank)` over the lists it appears in, so items both indexes rank well come first.
 *
 * The order is the fusion's; the score is not. A fused rank only says where an item came, never how well it fits: the
 * first of any search would score 1 and the twelfth still 0.85 (k = 60), whatever was asked, so no threshold could
 * ever tell a fit from noise (the "You there?" chat, 2026-11-17, offered the web fns at 0.94 to 1 for every message).
 * So a hit carries one field per meaning: `rank`, the fused rank as a share of the best possible (first in the list),
 * for ordering only, always; and `similarity`, its similarity of meaning to the query (cosine, 0 to 1, read from the
 * database for every hit returned, including those only the words found), when the query's vector was searched and the
 * item has a vector. With words alone, or for an item with no vector yet, there is no measure of fit and no `similarity`.
 * Works on any `VectorIndex` and `TextIndex`, so a Postgres store gets it too.
 *
 * Context items have two vectors: their `context` rows' vectors are of their questions, their
 * `contextContent` rows' of their content. A query with `semanticOver: 'content'` compares meaning with the second, and
 * those hits come back as the `context` items they stand for, so they fuse with the words' hits of the same items.
 */
import type { IndexedKind, QualifiedName } from '@fnloom/core';
import { compositeKey } from '@fnloom/core';
import type { StoreTuning } from './env.ts';
import type { TextIndex, VectorIndex } from './index.ts';

/** An item found by search. */
export interface Ranked {
  readonly kind: IndexedKind;
  readonly key: string;
}

/** A merged hit: its fused rank and similarity (see the file's notes), and its rank in each list it came from (1 = best). */
export interface FusedHit extends Ranked {
  /** Its fused rank as a share of the best possible (1 = first): for ordering only, never a measure of fit. */
  readonly rank: number;
  /** Its similarity of meaning to the query (0 to 1), when the query's vector was searched and the item has a vector. */
  readonly similarity?: number;
  readonly ranks: { readonly vector?: number; readonly text?: number };
  /** Its score in the text index (BM25 flipped, higher is better: `TextIndex.search`), when the words found it. */
  readonly textScore?: number;
}

/** What to search for. Without `vector` (no embedder connected) it is words alone. */
export interface HybridQuery {
  readonly text: string;
  readonly kinds: readonly IndexedKind[];
  readonly limit: number;
  /** The query's embedding and the embedder whose vectors to compare it with. */
  readonly vector?: { readonly embedder: QualifiedName; readonly values: readonly number[] };
  /** Only these items (filters the database applied first); absent searches everything of `kinds`. */
  readonly within?: readonly Ranked[];
  /** Only items whose key starts with this (the database applies it in both indexes). */
  readonly prefix?: string;
  /** Never these keys, of any kind (the database leaves them out in both indexes, so `limit` hits still come). */
  readonly excludeKeys?: readonly string[];
  /** Leave out the words (`semantic`), or the vectors (`text`); both by default. */
  readonly match?: 'text' | 'semantic' | 'hybrid';
  /**
   * What the vectors compare for context items: their `embedding` (the `context` rows; the default) or their
   * `contentEmbedding` (the `contextContent` rows, which come back as their `context` items, so the two lists fuse).
   */
  readonly semanticOver?: 'question' | 'content';
}

/** The kind whose vectors stand for a kind when meaning is compared with content: a context item's `contextContent` row. */
function vectorKind(kind: IndexedKind, over: HybridQuery['semanticOver']): IndexedKind {
  return over === 'content' && kind === 'context' ? 'contextContent' : kind;
}

/** A vector hit as the item it stands for: a `contextContent` row is its context item. */
function asItem<H extends Ranked>(hit: H): H {
  return hit.kind === 'contextContent' ? { ...hit, kind: 'context' } : hit;
}

/**
 * Merge ranked lists by reciprocal rank, `Σ 1 / (k + rank)` divided by the best possible (`lists / (k + 1)`), best
 * first; ties keep first-seen order. `rank` is a share of the best rank, not a measure of fit. Each hit keeps its place
 * in every list it came from (`ranks`, 1 = best) and, when a list's items carry one, its score there (`scores`).
 */
export function fuseRanks<L extends string>(
  lists: Readonly<Record<L, ReadonlyArray<Ranked & { readonly score?: number }>>>,
  k: number,
): Array<Ranked & { rank: number; ranks: Partial<Record<L, number>>; scores: Partial<Record<L, number>> }> {
  type Hit = Ranked & { rank: number; ranks: Partial<Record<L, number>>; scores: Partial<Record<L, number>> };
  const merged = new Map<string, Hit>();
  for (const [name, list] of entries(lists)) {
    list.forEach((item, index) => {
      const id = compositeKey(item.kind, item.key);
      const fresh: Hit = { kind: item.kind, key: item.key, rank: 0, ranks: {}, scores: {} };
      const hit = merged.get(id) ?? fresh;
      // an item listed twice in one list counts at its best rank only
      if (hit.ranks[name] !== undefined) return;
      hit.ranks[name] = index + 1;
      if (item.score !== undefined) hit.scores[name] = item.score;
      hit.rank += 1 / (k + index + 1);
      merged.set(id, hit);
    });
  }
  const best = entries(lists).length / (k + 1);
  return [...merged.values()].map((hit) => ({ ...hit, rank: hit.rank / best })).sort((a, b) => b.rank - a.rank);
}

/** A fused hit as the search answers it: its rank, its similarity, its place in each list, and the text index's score. */
function fusedHit(hit: Ranked & { rank: number; ranks: Partial<Record<'vector' | 'text', number>>; scores: Partial<Record<'vector' | 'text', number>> }, similarity: number | undefined): FusedHit {
  return {
    kind: hit.kind, key: hit.key, rank: hit.rank, ...(similarity === undefined ? {} : { similarity }), ranks: hit.ranks,
    ...(hit.scores.text === undefined ? {} : { textScore: hit.scores.text }),
  };
}

function entries<L extends string, V>(record: Readonly<Record<L, V>>): Array<[L, V]> {
  const out: Array<[L, V]> = [];
  for (const name in record) out.push([name, record[name]]);
  return out;
}

/** Hybrid search over a store's indexes. */
export class HybridSearch {
  readonly #vectors: VectorIndex;
  readonly #text: TextIndex;
  readonly #tuning: Pick<StoreTuning, 'FNLOOM_SEARCH_RRF_K' | 'FNLOOM_SEARCH_DEPTH'>;

  constructor(indexes: { readonly vectors: VectorIndex; readonly text: TextIndex }, tuning: Pick<StoreTuning, 'FNLOOM_SEARCH_RRF_K' | 'FNLOOM_SEARCH_DEPTH'>) {
    this.#vectors = indexes.vectors;
    this.#text = indexes.text;
    this.#tuning = tuning;
  }

  /** The best `limit` items for the query, from both indexes. */
  async search(query: HybridQuery): Promise<FusedHit[]> {
    if (query.limit < 1 || query.kinds.length === 0) return [];
    const limit = Math.floor(query.limit);
    const depth = limit * this.#tuning.FNLOOM_SEARCH_DEPTH;
    const vector = query.match === 'text' ? undefined : query.vector;
    const useText = query.match !== 'semantic' || vector === undefined;
    const over = query.semanticOver;
    const vectorKinds = query.kinds.map((kind) => vectorKind(kind, over));
    const vectorWithin = query.within?.map((item) => ({ kind: vectorKind(item.kind, over), key: item.key }));
    const [nearRows, text] = await Promise.all([
      vector === undefined ? Promise.resolve([]) : this.#vectors.nearest(vector.embedder, vector.values, depth, { kinds: vectorKinds, within: vectorWithin, prefix: query.prefix, excludeKeys: query.excludeKeys }),
      useText ? this.#text.search({ text: query.text, kinds: query.kinds, limit: depth, within: query.within, prefix: query.prefix, excludeKeys: query.excludeKeys }) : Promise.resolve([]),
    ]);
    const near = nearRows.map(asItem);
    const k = this.#tuning.FNLOOM_SEARCH_RRF_K;
    if (vector === undefined) return fuseRanks({ text }, k).slice(0, limit).map((hit) => fusedHit(hit, undefined));
    const merged = (useText ? fuseRanks({ vector: near, text }, k) : fuseRanks({ vector: near }, k)).slice(0, limit);
    const similar = await this.#similarities(vector, near, merged, query.kinds, over);
    return merged.map((hit) => fusedHit(hit, similar.get(compositeKey(hit.kind, hit.key))));
  }

  /**
   * Every hit's similarity to the query: from the vector list, and for hits only the words found, from the database
   * (a nearest search kept to them, so no vector leaves it). An item with no vector has none.
   */
  async #similarities(
    vector: NonNullable<HybridQuery['vector']>, near: ReadonlyArray<Ranked & { score: number }>, hits: readonly Ranked[], kinds: readonly IndexedKind[], over: HybridQuery['semanticOver'],
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>(near.map((hit) => [compositeKey(hit.kind, hit.key), hit.score]));
    const missing = hits.filter((hit) => !out.has(compositeKey(hit.kind, hit.key)));
    if (missing.length === 0) return out;
    const within = missing.map((hit) => ({ kind: vectorKind(hit.kind, over), key: hit.key }));
    for (const hit of await this.#vectors.nearest(vector.embedder, vector.values, missing.length, { kinds: kinds.map((kind) => vectorKind(kind, over)), within })) {
      const item = asItem(hit);
      out.set(compositeKey(item.kind, item.key), item.score);
    }
    return out;
  }
}
