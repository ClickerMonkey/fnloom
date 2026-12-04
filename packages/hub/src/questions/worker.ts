/**
 * The background job of context as questions. It works a few items at a time
 * (`FNLOOM_CONTEXT_METADATA_BATCH`), one pass after another while work remains, whenever something may have given it
 * work (context or the catalog changed, a model role was set) and every `FNLOOM_CONTEXT_METADATA_INTERVAL` besides.
 * Its model calls go on the hub's LLM queue as background work, behind anything a person waits for.
 *
 * Each pass:
 * 1. **Metadata**, while the metadata role has a model: hub items (memory, context made from resources, items split out
 *    of others) with no metadata, or whose text changed since it was filled (`metadata.contentHash`), are read by the
 *    metadata model and filled in or split (`apply.ts`). A system's own item is filled only when an admin asks
 *    (`hub/ctx_reextract`; hub items only), except one that was split before: its new version splits again.
 * 2. **Duplicates and contradictions**, while a decision model is set: every item in use or waiting for approval whose
 *    text changed since it was last checked (`checked.contentHash`) is checked (`duplicates.ts`). A hub item waiting
 *    for its metadata is checked after it is filled, so its question is what is compared.
 *
 * Nothing runs while the models it needs aren't set; a failed item is left for the next pass (and logged).
 *
 * A pass never reads the whole context table: whether an item needs either step is a column the store keeps on every
 * write (`store/derived.ts`, from `pending.ts`), so each step reads its batch with one indexed query. (Reading every
 * item in JavaScript each pass held the event loop for as long as the table took to read: better-sqlite3 is
 * synchronous.)
 */
import type { Logger } from '@ayepi/log';
import type { ContextRecord, QualifiedName } from '@fnloom/core';
import type { EventBus } from '../bus.ts';
import { messageOf } from '../catalog/scope.ts';
import { Serial } from '../catalog/serial.ts';
import type { HubStore, Where } from '../store/index.ts';
import type { Applied, ExtractionWriter } from './apply.ts';
import type { DuplicateChecker } from './duplicates.ts';
import type { MetadataExtractor } from './metadata.ts';
import { hubItem, needsCheck, needsMetadata } from './pending.ts';

/** What the job needs. */
export interface QuestionsWorkerDeps {
  readonly store: HubStore;
  readonly bus: EventBus;
  readonly log: Logger;
  readonly extractor: MetadataExtractor;
  readonly writer: ExtractionWriter;
  readonly checker: DuplicateChecker;
  /** Items worked per pass, of each step. */
  readonly batch: number;
  /** How often a pass runs besides the events that start one (ms). */
  readonly interval: number;
  /** How long after an event the pass starts, so a burst of changes is one pass (ms). */
  readonly settle?: number;
}

/** What one pass did. */
export interface PassOutcome {
  readonly extracted: readonly QualifiedName[];
  readonly checked: readonly QualifiedName[];
  readonly failed: readonly QualifiedName[];
  /** Whether items were left for the next pass. */
  readonly more: boolean;
}

export { hubItem, needsCheck, needsMetadata };

/** The job. */
export class QuestionsWorker {
  readonly #deps: QuestionsWorkerDeps;
  readonly #serial = new Serial();
  #timer: NodeJS.Timeout | undefined;
  #soon: NodeJS.Timeout | undefined;
  #abort = new AbortController();

  constructor(deps: QuestionsWorkerDeps) {
    this.#deps = deps;
  }

  /** Follow the bus and the interval. Returns the function that stops. */
  start(): () => void {
    const { bus, interval } = this.#deps;
    this.#abort = new AbortController();
    const stops = [
      bus.subscribe('context.changed', () => { this.schedule(); }),
      bus.subscribe('catalog.changed', () => { this.schedule(); }),
      bus.subscribe('model.role.changed', ({ role }) => { if (role === 'metadata' || role === 'decide') this.schedule(); }),
    ];
    this.#timer = setInterval(() => { this.schedule(0); }, interval);
    this.#timer.unref();
    this.schedule();
    return () => {
      for (const stop of stops) stop();
      clearInterval(this.#timer);
      clearTimeout(this.#soon);
      this.#abort.abort();
    };
  }

  /** Run a pass soon (one waiting pass stands for any number of asks). */
  schedule(after = this.#deps.settle ?? 2_000): void {
    if (this.#soon !== undefined) return;
    this.#soon = setTimeout(() => {
      this.#soon = undefined;
      this.#serial.run(async () => {
        const outcome = await this.pass(this.#abort.signal);
        // more to do: carry on at once, a batch at a time
        if (outcome.more && !this.#abort.signal.aborted) this.schedule(0);
      }).catch((error: unknown) => { this.#deps.log.warn('context.questions.pass.failed', { error: messageOf(error) }); });
    }, after);
    this.#soon.unref();
  }

  /** Resolves once the pass running (or queued) now is done. */
  idle(): Promise<void> {
    return this.#serial.run(() => Promise.resolve());
  }

  /** One pass: a batch of metadata, then a batch of checks. */
  async pass(signal: AbortSignal): Promise<PassOutcome> {
    const { extractor, checker, batch, log } = this.#deps;
    const extracted: QualifiedName[] = [];
    const checked: QualifiedName[] = [];
    const failed: QualifiedName[] = [];
    const metadataOn = await extractor.ready();
    const checksOn = (await checker.model()) !== undefined;
    let more = false;
    if (metadataOn) {
      const { found, rest } = await this.#select({ wantsMetadata: true }, batch, failed);
      more ||= rest;
      for (const record of found) {
        if (signal.aborted) break;
        try {
          const applied = await this.extractOne(record.name, signal);
          extracted.push(record.name);
          // checked on extraction: the item (or its split items) with the question it now has
          if (checksOn) {
            for (const name of applied.written) {
              await checker.check(name, signal);
              checked.push(name);
            }
          }
        } catch (error) {
          failed.push(record.name);
          log.warn('context.metadata.failed', { name: record.name, error: messageOf(error) });
        }
      }
    }
    if (checksOn) {
      // a hub item waiting for its metadata is checked once it has it
      const { found, rest } = await this.#select({ wantsCheck: true, ...(metadataOn ? { wantsMetadata: false } : {}) }, batch, failed);
      more ||= rest;
      for (const record of found) {
        if (signal.aborted) break;
        try {
          await checker.check(record.name, signal);
          checked.push(record.name);
        } catch (error) {
          failed.push(record.name);
          log.warn('context.duplicates.failed', { name: record.name, error: messageOf(error) });
        }
      }
    }
    if (extracted.length + checked.length > 0) log.info('context.questions.pass', { extracted: extracted.length, checked: checked.length, failed: failed.length, more });
    // an item that failed stays selected: carrying on at once would ask again and again, so the interval retries it
    return { extracted, checked, failed, more: more && failed.length === 0 };
  }

  /** Fill one item's metadata now (read fresh), writing what the model found. Throws when it can't. */
  async extractOne(name: QualifiedName, signal: AbortSignal): Promise<Applied> {
    const record = await this.#deps.store.table('context').get(name);
    if (record === undefined) throw new Error(`there is no context ${name}`);
    const extraction = await this.#deps.extractor.extract(record, signal);
    // the item may have changed while the model read it: write onto the latest
    const latest = await this.#deps.store.table('context').get(name);
    if (latest === undefined) throw new Error(`${name} was removed while its metadata was filled`);
    return this.#deps.writer.apply(latest, extraction);
  }

  /**
   * The first `most` items that match, oldest change first, never one in `skip` (failed this pass), and whether there
   * are more: one indexed query on the columns the store keeps (`store/derived.ts`), never a read of the whole table.
   */
  async #select(where: Where<ContextRecord>, most: number, skip: readonly QualifiedName[]): Promise<{ found: ContextRecord[]; rest: boolean }> {
    const page = await this.#deps.store.table('context').find({ where, order: [['updatedAt', 'asc']], limit: most + skip.length + 1 });
    const kept = page.items.filter((record) => !skip.includes(record.name));
    return { found: kept.slice(0, most), rest: kept.length > most || page.cursor !== undefined };
  }
}
