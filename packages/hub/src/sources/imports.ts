/**
 * Where a context source's imports run: each import (keep the file as a hub resource, convert it, check it for
 * personal data, make its context) is heavy work, queued with tags (`source:`, `group:`, `op:import`) so a paused or
 * removed source's work can be cancelled by tag.
 *
 * `ImportQueue` is the seam the worker pools take over (a `hub/source-import` task per file on `worker.cpu`, the
 * worker-pools plan's §2.2): until they land, `InlineImportQueue` runs imports on this hub, a few at a time
 * (`FNLOOM_SOURCE_IMPORTS`). Nothing is lost when the hub stops: the ledger keeps each file's import state, and the
 * source's schedule tick queues again what was uploaded but never imported.
 */
import type { Logger } from '@ayepi/log';
import type { ContextGroupId, ContextSourceId } from '@fnloom/core';

/** One import to run: which file of which source, the tags it is queued with, and the work. */
export interface ImportTask {
  /** `(source, path, content hash)`: the same file with the same bytes is queued once. */
  readonly key: string;
  readonly source: ContextSourceId;
  readonly group: ContextGroupId;
  readonly path: string;
  readonly tags: readonly string[];
  /** Background (0) for scheduled syncs, normal (1) for one a person started. */
  readonly priority: 0 | 1;
  run(signal: AbortSignal): Promise<void>;
}

/** Where imports run. */
export interface ImportQueue {
  /** Queue an import; a task whose key is queued or running already is not queued twice. */
  enqueue(task: ImportTask): void;
  /** Cancel a source's queued imports (and stop its running ones); returns how many. */
  cancel(source: ContextSourceId): number;
  /** Resolves when nothing of a source (or of any) is queued or running. */
  idle(source?: ContextSourceId): Promise<void>;
}

/** The tags an import is queued with. */
export function importTags(source: ContextSourceId, group: ContextGroupId): string[] {
  return [`source:${source}`, `group:${group}`, 'op:import'];
}

/** Imports run on this hub, `concurrency` at a time, person-started ones first. */
export class InlineImportQueue implements ImportQueue {
  readonly #log: Logger;
  readonly #concurrency: number;
  readonly #waiting: ImportTask[] = [];
  readonly #running = new Map<string, { task: ImportTask; controller: AbortController }>();
  #waiters: Array<() => void> = [];

  constructor(log: Logger, concurrency = 2) {
    this.#log = log;
    this.#concurrency = Math.max(1, concurrency);
  }

  enqueue(task: ImportTask): void {
    // one cancelled a moment ago is still winding down: this one waits for it, rather than being dropped
    const running = this.#running.get(task.key);
    if ((running !== undefined && !running.controller.signal.aborted) || this.#waiting.some((one) => one.key === task.key)) return;
    // person-started work goes before background work, otherwise first come first served
    const at = task.priority === 1 ? this.#waiting.findIndex((one) => one.priority === 0) : -1;
    if (at === -1) this.#waiting.push(task); else this.#waiting.splice(at, 0, task);
    this.#pump();
  }

  cancel(source: ContextSourceId): number {
    let cancelled = 0;
    for (let i = this.#waiting.length - 1; i >= 0; i--) {
      if (this.#waiting[i]?.source === source) { this.#waiting.splice(i, 1); cancelled += 1; }
    }
    for (const { task, controller } of this.#running.values()) {
      if (task.source === source) { controller.abort(new Error('The source was paused or removed.')); cancelled += 1; }
    }
    this.#settle();
    return cancelled;
  }

  idle(source?: ContextSourceId): Promise<void> {
    if (this.#busy(source)) {
      return new Promise((resolve) => {
        const check = (): void => { if (this.#busy(source)) this.#waiters.push(check); else resolve(); };
        this.#waiters.push(check);
      });
    }
    return Promise.resolve();
  }

  #busy(source?: ContextSourceId): boolean {
    const mine = (task: ImportTask): boolean => source === undefined || task.source === source;
    return this.#waiting.some(mine) || [...this.#running.values()].some((one) => mine(one.task));
  }

  #pump(): void {
    while (this.#running.size < this.#concurrency) {
      // the first that isn't waiting for a cancelled run of the same file to end
      const at = this.#waiting.findIndex((one) => !this.#running.has(one.key));
      if (at === -1) break;
      const [task] = this.#waiting.splice(at, 1);
      if (task === undefined) break;
      const controller = new AbortController();
      const entry = { task, controller };
      this.#running.set(task.key, entry);
      void task.run(controller.signal)
        .catch((error: unknown) => { this.#log.warn('sources.import.failed', { source: task.source, path: task.path, error: error instanceof Error ? error.message : String(error) }); })
        .finally(() => { if (this.#running.get(task.key) === entry) this.#running.delete(task.key); this.#pump(); this.#settle(); });
    }
  }

  #settle(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const check of waiters) check();
  }
}
