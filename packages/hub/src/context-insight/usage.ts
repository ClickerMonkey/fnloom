/**
 * Usage counters (`contextUsageDaily`): how often each context item is found by a model's search, loaded into a chat,
 * taken by a crawl, injected into an agent's instructions, cited in an answer, and voted up or down through the
 * answers that used it, per day, in the group it was in that day. They feed the Items rows, cost per useful item, the
 * contributor measures and the `unused` count.
 */
import { contextHomeGroup, spendDay, type ContextRecord, type ContextUsage, type ContextUsageDay, QualifiedName, type UsageKind } from '@fnloom/core';
import type { Logger } from '@ayepi/log';
import type { HubStore, Where } from '../store/index.ts';
import { rows } from '../store/rows.ts';

const DAY = 86_400_000;

/** No uses yet. */
function none(item: QualifiedName): Omit<ContextUsage, 'lastAt'> {
  return { item, searched: 0, loaded: 0, crawled: 0, injected: 0, cited: 0, liked: 0, disliked: 0 };
}

/** What the counters use. */
export interface UsageDeps {
  readonly store: HubStore;
  readonly clock: () => number;
  readonly log: Logger;
}

/** Counts and reads items' uses. */
export class ContextUsageCounter {
  readonly #deps: UsageDeps;

  constructor(deps: UsageDeps) {
    this.#deps = deps;
  }

  /** Count one use of each item (by name, each once); never fails its caller. */
  async bump(kind: UsageKind, names: readonly QualifiedName[]): Promise<void> {
    const unique = [...new Set(names)];
    if (unique.length === 0) return;
    const { store, clock } = this.#deps;
    const at = clock();
    const day = spendDay(at);
    try {
      const records = await Promise.all(unique.map((name) => store.table('context').get(name)));
      await store.tx(async (tx) => {
        const table = tx.table('contextUsageDaily');
        for (const [index, name] of unique.entries()) {
          const record: ContextRecord | undefined = records[index];
          const was = await table.get({ item: name, day });
          const row: ContextUsageDay = was ?? { ...none(name), day, group: record === undefined ? '' : contextHomeGroup(record), lastAt: at };
          await table.put({ ...row, [kind]: row[kind] + 1, lastAt: at });
        }
      });
    } catch (error) {
      this.#deps.log.warn('context.usage.failed', { kind, items: unique.length, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Some items' uses over the last `days`, each item once (none for an item never used): one read of their days' rows. */
  async of(names: readonly QualifiedName[], days: number): Promise<ContextUsage[]> {
    const since = spendDay(this.#deps.clock() - days * DAY);
    const unique = [...new Set(names)];
    const totals = new Map<string, ContextUsage>(unique.map((name) => [name, none(name)]));
    for (let at = 0; at < unique.length; at += CHUNK) {
      for await (const row of rows(this.#deps.store.table('contextUsageDaily'), { where: { item: { in: unique.slice(at, at + CHUNK) }, day: { gte: since } } })) {
        totals.set(row.item, add(totals.get(row.item) ?? none(row.item), row));
      }
    }
    return [...totals.values()];
  }

  /**
   * Every item used in a window, with its uses, by name (for cost per useful item, health and the contributor
   * measures), added up per item by the database; `items` narrows it (a scope's items, as a semi-join). No `lastAt`.
   */
  async used(since: number, items?: Where<ContextUsageDay>['item']): Promise<Map<string, ContextUsage>> {
    const totals = await this.#deps.store.table('contextUsageDaily').totals({
      where: { day: { gte: spendDay(since) }, ...(items === undefined ? {} : { item: items }) }, sum: USAGE_KINDS, by: 'item',
    });
    const out = new Map<string, ContextUsage>();
    for (const total of totals) {
      const item = QualifiedName.safeParse(total.group);
      if (!item.success) continue;
      const sum = (kind: (typeof USAGE_KINDS)[number]): number => total.sums[kind] ?? 0;
      out.set(item.data, { item: item.data, searched: sum('searched'), loaded: sum('loaded'), crawled: sum('crawled'), injected: sum('injected'), cited: sum('cited'), liked: sum('liked'), disliked: sum('disliked') });
    }
    return out;
  }
}

/** The counted kinds of use, as `contextUsageDaily` columns. */
const USAGE_KINDS = ['searched', 'loaded', 'crawled', 'injected', 'cited', 'liked', 'disliked'] as const;

/** How many names one `in` filter binds. */
const CHUNK = 500;

/** Two counts added. */
function add(sum: ContextUsage, row: Omit<ContextUsageDay, 'day' | 'group'>): ContextUsage {
  return {
    item: sum.item, searched: sum.searched + row.searched, loaded: sum.loaded + row.loaded, crawled: sum.crawled + row.crawled, injected: sum.injected + row.injected,
    cited: sum.cited + row.cited, liked: sum.liked + row.liked, disliked: sum.disliked + row.disliked, lastAt: Math.max(sum.lastAt ?? 0, row.lastAt),
  };
}

/** How many times an item was used (every kind but votes). */
export function useCount(usage: Pick<ContextUsage, 'searched' | 'loaded' | 'crawled' | 'injected' | 'cited'> | undefined): number {
  return usage === undefined ? 0 : usage.searched + usage.loaded + usage.crawled + usage.injected + usage.cited;
}
