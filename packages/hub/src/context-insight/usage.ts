/**
 * Usage counters (`contextUsageDaily`): how often each context item is found by a model's search, loaded into a chat,
 * taken by a crawl, injected into an agent's instructions, cited in an answer, and voted up or down through the
 * answers that used it, per day, in the group it was in that day. They feed the Items rows, cost per useful item, the
 * contributor measures and the `unused` count.
 */
import { contextHomeGroup, spendDay, type ContextRecord, type ContextUsage, type ContextUsageDay, type QualifiedName, type UsageKind } from '@fnloom/core';
import type { Logger } from '@ayepi/log';
import type { HubStore } from '../store/index.ts';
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

  /** Some items' uses over the last `days`, each item once (none for an item never used). */
  async of(names: readonly QualifiedName[], days: number): Promise<ContextUsage[]> {
    const since = spendDay(this.#deps.clock() - days * DAY);
    const totals = new Map<string, ContextUsage>();
    for (const name of new Set(names)) {
      let sum: ContextUsage = none(name);
      for await (const row of rows(this.#deps.store.table('contextUsageDaily'), { where: { item: name, day: { gte: since } } })) {
        sum = add(sum, row);
      }
      totals.set(name, sum);
    }
    return [...totals.values()];
  }

  /** Every item used in a window, with its uses, by name (for cost per useful item and the contributor measures). */
  async used(since: number): Promise<Map<string, ContextUsage>> {
    const out = new Map<string, ContextUsage>();
    for await (const row of rows(this.#deps.store.table('contextUsageDaily'), { where: { day: { gte: spendDay(since) } } })) {
      out.set(row.item, add(out.get(row.item) ?? none(row.item), row));
    }
    return out;
  }
}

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
