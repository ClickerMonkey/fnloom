/**
 * Draft pictures' cleanup. A system that shows a run's in-progress pictures keeps each as a hub resource named
 * `draft-<run>-<n>.<ext>` (`draftResourceName`; the images system's drafts). They are only worth seeing while the run
 * works, so the hub removes them in the background: a draft whose run has ended (or is gone) and that is older than
 * `FNLOOM_DRAFT_HOURS` goes. This is the hub's own housekeeping, so it never asks anyone and no approval rule applies.
 *
 * What is never removed: anything not named as a draft (finished pictures, people's uploads and chat attachments,
 * which live under `uploads/`), a draft whose run still works, and a draft that context or a link still points at
 * (`ResourceLibrary.remove` refuses those).
 */
import type { Logger } from '@ayepi/log';
import { draftRunOf, isSettled, type ActorId, type RunId, type ResourceUri } from '@fnloom/core';
import { HUB_SYSTEM } from '../catalog/availability.ts';
import { rows } from '../store/rows.ts';
import type { HubStore } from '../store/index.ts';
import type { ResourceLibrary } from './index.ts';

/** How often the cleanup looks for old drafts. */
export const DRAFT_SWEEP_EVERY = 60 * 60_000;
/** How long after the hub starts the first look is. */
const FIRST_SWEEP = 5 * 60_000;
const HOUR = 60 * 60_000;

/** What the cleanup needs. */
export interface DraftSweeperOptions {
  readonly store: HubStore;
  readonly library: () => Pick<ResourceLibrary, 'remove'>;
  readonly log: Logger;
  readonly clock: () => number;
  /** The hub's own actor: who removes drafts. */
  readonly hubActor: ActorId;
  /** Hours a draft is kept once its run has ended; 0 keeps drafts. */
  readonly hours: number;
  /** Whether a run has ended (settled, or no longer known); the runs table when absent. */
  readonly runEnded?: (run: RunId) => Promise<boolean>;
}

/** Removes old draft pictures in the background. */
export class DraftSweeper {
  readonly #o: DraftSweeperOptions;
  #running = false;

  constructor(options: DraftSweeperOptions) {
    this.#o = options;
  }

  /** Look now and then, from a while after the hub starts. Returns how to stop. */
  start(): () => void {
    if (this.#o.hours <= 0) return () => undefined;
    const tick = (): void => { void this.sweep().catch((error: unknown) => { this.#o.log.warn('resources.drafts.failed', { problem: error instanceof Error ? error.message : String(error) }); }); };
    const first = setTimeout(tick, FIRST_SWEEP);
    first.unref();
    const timer = setInterval(tick, DRAFT_SWEEP_EVERY);
    timer.unref();
    return () => { clearTimeout(first); clearInterval(timer); };
  }

  /** Remove every draft old enough whose run has ended. Returns how many were removed. */
  async sweep(): Promise<number> {
    const { store, log, clock, hours } = this.#o;
    if (hours <= 0 || this.#running) return 0;
    this.#running = true;
    try {
      const cutoff = clock() - hours * HOUR;
      const due: Array<{ uri: ResourceUri; run: RunId }> = [];
      for await (const record of rows(store.table('resources'), { where: { system: HUB_SYSTEM } })) {
        const run = draftRunOf(record.uri);
        if (run === undefined) continue;
        if ((record.stat.modifiedAt ?? record.seenAt) > cutoff) continue;
        due.push({ uri: record.uri, run });
      }
      const ended = new Map<RunId, boolean>();
      let removed = 0;
      for (const { uri, run } of due) {
        if (!ended.has(run)) ended.set(run, await this.#runEnded(run));
        if (ended.get(run) !== true) continue;
        try {
          const outcome = await this.#o.library().remove(uri, { actor: this.#o.hubActor });
          if (outcome.deleted) removed += 1;
        } catch (error) {
          log.warn('resources.drafts.unremoved', { uri, problem: error instanceof Error ? error.message : String(error) });
        }
      }
      if (removed > 0) log.info('resources.drafts.removed', { removed });
      return removed;
    } finally {
      this.#running = false;
    }
  }

  /** Whether a run has ended: settled, or no longer known. */
  async #runEnded(run: RunId): Promise<boolean> {
    if (this.#o.runEnded !== undefined) return this.#o.runEnded(run);
    const row = await this.#o.store.table('runs').get(run);
    return row === undefined || isSettled(row.status);
  }
}
