/**
 * The hub's own bookkeeping about its data (`_hub`, a key/value bookkeeping table beside `_tables`): which generation
 * of stored data this is (`epoch`) and the oldest hub code that may still read it (`minReader`), every hub version
 * that ran on it and when, and every data step that ran, with the version that ran it.
 *
 * - **Epochs.** The hub's code has a schema epoch (`HUB_SCHEMA.epoch`): the stored-data generation it writes, bumped
 *   by a release whose data an older hub can't read correctly. A hub whose code epoch is below the data's `minReader`
 *   refuses to start instead of reading data it would misunderstand (`assertReadable`). Epochs only grow.
 * - **Data steps.** A data step (`DataStep`) is a change to stored rows the migrator can't derive from the schemas (a
 *   rename across tables, a record moved to a new shape). Each has a header (core's `DataStepHeader`: its id, kind and
 *   the version it shipped in) and runs once: once it has run, it is recorded and later starts skip it, so a start no
 *   longer rescans whole tables. A step whose work depends on more than the data says `everyStart`; one
 *   that an older hub's writes could undo says `onVersionChange` (it runs again after any other version started).
 *
 * The meta rows are plain JSON text by key (`epoch`, `version:<v>`, `step:<id>`), so a later release adds keys
 * without a migration, and an older hub ignores keys it doesn't know.
 */
import type { Logger } from '@ayepi/log';
import { compareVersions, DataStepHeader, type DataStepHeaderInput } from '@fnloom/core';
import { z } from 'zod';

/** The code's schema epoch and the oldest code epoch that can read what it writes. Bumped only by a release that must. */
export const HUB_SCHEMA = {
  /** The stored-data generation this code writes. 1: the first with `_hub` bookkeeping. */
  epoch: 1,
  /** The oldest code epoch that reads data this code wrote correctly (a release raises it when old code can't). */
  minReader: 1,
} as const;

/** Read and write `_hub` rows: JSON text by key. The store implements it on its bookkeeping table. */
export interface HubMetaPort {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  /** Every row whose key starts with `prefix`, by key. */
  list(prefix: string): Promise<ReadonlyArray<{ readonly key: string; readonly value: string }>>;
}

/** The data's generation, as `_hub` records it. */
export const SchemaRecord = z.object({ epoch: z.number().int().min(0), minReader: z.number().int().min(0), at: z.number(), by: z.string() });
export type SchemaRecord = z.infer<typeof SchemaRecord>;

/** A hub version that ran on this data: when first and last. */
export const VersionRecord = z.object({ version: z.string(), firstAt: z.number(), lastAt: z.number(), starts: z.number().int().min(1) });
export type VersionRecord = z.infer<typeof VersionRecord>;

/** A data step that ran: its header's kind, the version that ran it, when, and how many rows it changed. */
export const StepRecord = z.object({
  id: z.string(), rev: z.number().int().min(1).default(1), kind: z.string(), version: z.string(), at: z.number(), changed: z.number().int().min(0),
  /** How many starts each version had when it ran (a step run on a version change, `onVersionChange`). */
  starts: z.record(z.string(), z.number().int().min(0)).optional(),
});
export type StepRecord = z.infer<typeof StepRecord>;

/** A data step: its header and its work, which returns how many rows it changed. Idempotent: it may run again after a crash. */
export interface DataStep {
  readonly header: DataStepHeaderInput;
  run(): Promise<number>;
}

/** A start refused because the data is from a newer hub this code can't read. */
export class DataTooNewError extends Error {
  readonly data: SchemaRecord;
  readonly code: { readonly epoch: number };

  constructor(data: SchemaRecord, code: { readonly epoch: number }) {
    super(`This data was updated by a newer fnloom (${data.by}, data generation ${String(data.epoch)}), and this version (generation ${String(code.epoch)}) can't read it safely. Start ${data.by} or later, or restore a backup from before that update (in the data folder's backups).`);
    this.name = 'DataTooNewError';
    this.data = data;
    this.code = code;
  }
}

const EPOCH_KEY = 'epoch';
const LAST_VERSION_KEY = 'lastVersion';
const VERSION_PREFIX = 'version:';
const STEP_PREFIX = 'step:';

/** What `_hub` says about this data. */
export interface HubMetaFacts {
  readonly schema: SchemaRecord | undefined;
  readonly lastVersion: string | undefined;
  readonly versions: readonly VersionRecord[];
  readonly steps: readonly StepRecord[];
}

/** The `_hub` bookkeeping for one store. */
export class HubMeta {
  readonly #port: HubMetaPort;
  readonly #version: string;
  readonly #clock: () => number;
  readonly #log: Logger;

  constructor(port: HubMetaPort, options: { readonly version: string; readonly clock: () => number; readonly log: Logger }) {
    this.#port = port;
    this.#version = options.version;
    this.#clock = options.clock;
    this.#log = options.log;
  }

  /** The data's generation, or undefined for data from before bookkeeping. */
  async schema(): Promise<SchemaRecord | undefined> {
    const text = await this.#port.get(EPOCH_KEY);
    return text === undefined ? undefined : SchemaRecord.parse(JSON.parse(text));
  }

  /** The last hub version that started on this data (undefined before bookkeeping). */
  async lastVersion(): Promise<string | undefined> {
    return this.#port.get(LAST_VERSION_KEY);
  }

  /** Everything `_hub` says, for the update check's facts and the admin pages. */
  async facts(): Promise<HubMetaFacts> {
    const versions = (await this.#port.list(VERSION_PREFIX)).map((row) => VersionRecord.parse(JSON.parse(row.value)));
    const steps = (await this.#port.list(STEP_PREFIX)).map((row) => StepRecord.parse(JSON.parse(row.value)));
    return { schema: await this.schema(), lastVersion: await this.lastVersion(), versions: versions.sort((a, b) => compareVersions(a.version, b.version)), steps };
  }

  /** Refuse data a newer hub wrote that this code can't read (its `minReader` is above this code's epoch). */
  async assertReadable(code: { readonly epoch: number } = HUB_SCHEMA): Promise<void> {
    const data = await this.schema();
    if (data !== undefined && code.epoch < data.minReader) throw new DataTooNewError(data, code);
  }

  /**
   * Record this start: the version (first and last seen, how many starts), `lastVersion`, and the data's generation
   * raised to this code's (never lowered: an older hub that may still read it leaves it as it is).
   */
  async recordStart(code: { readonly epoch: number; readonly minReader: number } = HUB_SCHEMA): Promise<void> {
    const now = this.#clock();
    const data = await this.schema();
    // the generation and the oldest reader only ever rise: a newer epoch, or this code needing newer readers
    if (data === undefined || code.epoch > data.epoch || code.minReader > data.minReader) {
      const next: SchemaRecord = { epoch: Math.max(code.epoch, data?.epoch ?? 0), minReader: Math.max(code.minReader, data?.minReader ?? 0), at: now, by: this.#version };
      await this.#port.set(EPOCH_KEY, JSON.stringify(next));
      this.#log.info('store.epoch.raised', { from: data?.epoch ?? null, to: next.epoch, minReader: next.minReader });
    }
    const key = `${VERSION_PREFIX}${this.#version}`;
    const known = await this.#port.get(key);
    const was = known === undefined ? undefined : VersionRecord.parse(JSON.parse(known));
    const record: VersionRecord = { version: this.#version, firstAt: was?.firstAt ?? now, lastAt: now, starts: (was?.starts ?? 0) + 1 };
    await this.#port.set(key, JSON.stringify(record));
    await this.#port.set(LAST_VERSION_KEY, this.#version);
  }

  /** Whether a step (at this revision) has run and is recorded. */
  async ran(id: string, rev = 1): Promise<StepRecord | undefined> {
    const text = await this.#port.get(`${STEP_PREFIX}${id}@${String(rev)}`);
    return text === undefined ? undefined : StepRecord.parse(JSON.parse(text));
  }

  /**
   * Whether a step needs no run now: recorded at its revision and, for one that runs on a version change
   * (`onVersionChange`), last run by this version with no other version started on the data since.
   */
  async #done(header: DataStepHeader): Promise<boolean> {
    const record = await this.ran(header.id, header.rev);
    if (record === undefined) return false;
    if (header.onVersionChange !== true) return true;
    if (record.version !== this.#version) return false;
    // another version started since it ran: its starts went up (or it is new)
    const starts = record.starts ?? {};
    return (await this.#starts()).every(([version, count]) => version === this.#version || starts[version] === count);
  }

  /** Each version's starts on this data. */
  async #starts(): Promise<Array<[string, number]>> {
    return (await this.#port.list(VERSION_PREFIX)).map((row) => VersionRecord.parse(JSON.parse(row.value))).map((seen) => [seen.version, seen.starts]);
  }

  /**
   * Run the steps in order: each one recorded skips (unless it runs at every start), each one that runs is recorded
   * once it succeeds. A step that throws stops the start, unrecorded, so the next start runs it again. Returns what
   * ran, by id, with the rows each changed.
   */
  async runSteps(steps: readonly DataStep[]): Promise<Record<string, number>> {
    const ran: Record<string, number> = {};
    const seen = new Set<string>();
    for (const step of steps) {
      const header = DataStepHeader.parse(step.header);
      if (seen.has(header.id)) throw new Error(`two data steps are named ${header.id}`);
      seen.add(header.id);
      if (header.everyStart !== true && await this.#done(header)) continue;
      const started = this.#clock();
      const changed = await step.run();
      ran[header.id] = changed;
      const record: StepRecord = {
        id: header.id, rev: header.rev, kind: header.kind, version: this.#version, at: this.#clock(), changed,
        ...(header.onVersionChange === true ? { starts: Object.fromEntries(await this.#starts()) } : {}),
      };
      await this.#port.set(`${STEP_PREFIX}${header.id}@${String(header.rev)}`, JSON.stringify(record));
      if (changed > 0 || header.everyStart !== true) this.#log.info('store.step.ran', { step: header.id, kind: header.kind, changed, ms: this.#clock() - started });
    }
    return ran;
  }
}

/**
 * The `_hub` key whose value changes whenever a budget is written (`driver-store.ts` sets it in the write's
 * transaction): the ledger keeps the budgets it read while it stays the same, in any hub process on the database.
 */
export const BUDGETS_GENERATION = 'budgets.generation';
