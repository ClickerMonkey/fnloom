/**
 * Worker tasks on the hub (`tasks.run()`): the hub's heavy work, queued on `@ayepi/work` on its own named queue
 * (`worker.cpu`) in the same store as the run and model-call queues, leased by a hub and handed to one of its workers
 * (`broker.ts`). Workers never lease from the database themselves.
 *
 * - **Priority and tags** are the run queue's: a person waiting on a conversion (`interactive`) goes ahead of indexing
 *   (`background`); every item carries `type:worker`, `task:<name>`, `kind:cpu`, `pool:local` and the tags its caller
 *   gives (a run's `run:`, `root:`, `session:`), so queued tasks are counted and cancelled by them, on every hub.
 * - **Falls back to the hub.** With workers off (the admin's switch, or `FNLOOM_WORKERS=off`), for work smaller than
 *   `FNLOOM_WORKER_MIN_BYTES`, or when no worker is connected, the task runs in the hub as it always did. A person
 *   waiting gives a busy pool `FNLOOM_WORKER_INLINE_AFTER` before the hub runs it itself; background work waits.
 * - **Retries.** A worker that goes away mid-task, or runs past `FNLOOM_WORKER_TASK_TIMEOUT`, has its lease ended (a
 *   later result from it is refused) and the task is tried again; a task that ends its worker twice is poison and isn't
 *   tried a third time. A task that can't be done with its input (a damaged zip) answers with why, at once.
 * - **Cancelling** by signal or by run (`cancelRun`, when a run is cancelled): queued tasks leave the queue; a running
 *   one is cancelled on its worker, which is ended after a grace period if it can't stop.
 * - **Inputs** are content in the store by hash (any hub on the data can run the task, and its result is kept by key,
 *   so a task a stopped hub had queued still completes and the next asker gets it), or bytes in memory, which only the
 *   hub that has them can run (another hub defers it while that hub is alive).
 */
import { randomUUID } from 'node:crypto';
import type { Logger } from '@ayepi/log';
import { createWork, defineWork, priorityDoer, WorkDelayError, type PubSub, type Queue, type Store, type WorkContext } from '@ayepi/work';
import type { Json, Priority, WorkerTasksView } from '@fnloom/core';
import { z } from 'zod';
import { priorityRank } from '../execution/limits.ts';
import { during } from '../metrics/loop.ts';
import { WorkerCancelled, WorkerLost, WorkerTaskFailed, type WorkerBroker } from './broker.ts';
import type { WorkersTuning } from './env.ts';
import type { Blob } from './protocol.ts';
import { HUB_TASKS, TaskRefused, type HubTaskName } from './tasks.ts';

/** The named queue the hub's CPU tasks wait on. */
export const WORKER_QUEUE = 'worker.cpu';
/** How long a kept result can be found by its key. */
const RESULT_TTL = 24 * 60 * 60_000;
/** How long a result waiting in memory for its caller is kept (a caller that went away never takes it). */
const OUTPUT_TTL = 60_000;
/** How often a task whose bytes are in another hub's memory is looked at again while that hub runs. */
const ELSEWHERE_DELAY = 1_000;
/** A task that ended its worker this many times is poison. */
const POISON_LOSSES = 2;

/** A task failed: `kind` is the task's error name (`ZipError`), or `Poison`, `WorkerTaskFailed`. */
export class TaskFailed extends Error {
  override readonly name = 'TaskFailed';
  readonly kind: string;

  constructor(message: string, kind: string) {
    super(message);
    this.kind = kind;
  }
}

/** How to run a task. */
export interface TaskRequest {
  /** How urgent: a person waiting (`interactive`) or the index's background work. Default `normal`. */
  readonly priority?: Priority;
  /** Queue tags (a run's `runTags`), so the task is cancelled with its run. */
  readonly tags?: readonly string[];
  readonly signal?: AbortSignal;
  /** The input bytes as content in the store, by hash: any hub can run the task, and its result is kept by `key`. */
  readonly hashes?: readonly string[];
  /** The input bytes in memory (in the order of `hashes`, when both are given): the hub uses them instead of reading. */
  readonly bytes?: readonly Uint8Array[];
  /** How many bytes the input is, when only `hashes` are given (the threshold for handing it to a worker). */
  readonly size?: number;
  /** A key for the result (task, version and input), so the same work isn't done twice. Needs `hashes`. */
  readonly key?: string;
}

/** What a task gave back, and where it ran. */
export interface TaskResult {
  readonly output: Json;
  readonly blobs: readonly Blob[];
  readonly ranOn: 'worker' | 'hub' | 'kept';
}

/** A queued task. */
interface TaskJob {
  readonly task: string;
  readonly input: Json;
  readonly boot: string;
  readonly interactive: boolean;
  readonly hashes?: string[];
  readonly stash?: string;
  readonly key?: string;
}

/** What a queued task settles with: its output and where its blobs are, or why it failed. */
const JobValue = z.object({
  output: z.json(),
  boot: z.string(),
  ranOn: z.enum(['worker', 'hub']),
  /** The blobs in the memory of hub `boot`, by this id. */
  local: z.string().optional(),
  /** The blobs as content, by hash and type. */
  stored: z.array(z.object({ hash: z.string(), mime: z.string() })).optional(),
  error: z.string().optional(),
  kind: z.string().optional(),
});
type JobValue = z.infer<typeof JobValue>;

/** A kept result. */
const Kept = z.object({ output: z.json(), stored: z.array(z.object({ hash: z.string(), mime: z.string() })) });

/** The content store as tasks use it. */
export interface TaskContent {
  put(bytes: Uint8Array, mime: string): Promise<{ readonly hash: string }>;
  bytes(hash: string): Promise<Uint8Array>;
}

/** What the tasks need. */
export interface HubTasksOptions {
  readonly ports: { readonly queue: Queue; readonly store: Store; readonly pubsub: PubSub };
  readonly content: TaskContent;
  /** The local pool's channel; absent when this hub has no workers (`FNLOOM_WORKERS=off`). */
  readonly broker?: WorkerBroker | undefined;
  readonly settings: WorkersTuning & { readonly poll: number };
  /** Whether the admin's switch lets the hub hand work to workers now. */
  readonly enabled: () => boolean;
  readonly log: Logger;
  /** This hub process's boot id. */
  readonly boot: string;
  /** Whether another hub process on the same data is still running (absent: one hub). */
  readonly alive?: (boot: string) => Promise<boolean>;
}

/** The hub's worker tasks. */
export class HubTasks {
  readonly #o: HubTasksOptions;
  readonly #work;
  readonly #def;
  /** Input bytes of this hub's tasks, by stash id, until the task settles. */
  readonly #inputs = new Map<string, readonly Uint8Array[]>();
  /** Outputs waiting for their caller on this hub, by id. */
  readonly #outputs = new Map<string, { readonly blobs: readonly Blob[]; readonly timer: ReturnType<typeof setTimeout> }>();
  /** This hub's queued and running tasks: their tags, for cancelling by run. */
  readonly #mine = new Map<string, readonly string[]>();
  /** Workers lost per task, on this hub. */
  readonly #lost = new Map<string, number>();
  readonly #counts = { onWorkers: 0, inHub: 0, failed: 0, cancelled: 0, retried: 0 };
  #running = 0;
  #held = false;

  constructor(options: HubTasksOptions) {
    this.#o = options;
    const { settings } = options;
    this.#def = defineWork('worker', (job: TaskJob, ctx) => this.#handle(job, ctx), {
      retry: { attempts: settings.FNLOOM_WORKER_ATTEMPTS, base: 500, max: 10_000 },
      doer: priorityDoer({ max: settings.FNLOOM_WORKER_TASKS }),
      logContext: (job) => ({ task: job.task }),
    });
    this.#work = createWork({
      work: [this.#def] as const,
      queue: options.ports.queue,
      store: options.ports.store,
      pubsub: options.ports.pubsub,
      tags: (info) => [`type:${info.type}`],
      autoStart: false,
      pollInterval: settings.poll,
      // a hub asked to hold (an update's handover, a stop) leases no tasks; other hubs on the queue take them
      backpressure: () => (this.#held ? settings.poll : 0),
      logWith: (add, inner) => options.log.logWith(add, inner),
      onError: (error, phase) => { options.log.warn('workers.engine', { phase, error: error instanceof Error ? error.message : String(error) }); },
      onEvent: (event) => {
        if (event.kind === 'failed' && event.willRetry) this.#counts.retried += 1;
        if (event.kind === 'failed' && !event.willRetry) this.#counts.failed += 1;
        if (event.kind === 'cancelled') this.#counts.cancelled += 1;
      },
    });
  }

  /** Run a task: on a worker when one answers, else in the hub. Rejects with `TaskFailed` when it can't be done. */
  async run(task: HubTaskName, input: Json, request: TaskRequest = {}): Promise<TaskResult> {
    const { settings } = this.#o;
    const size = request.size ?? (request.bytes ?? []).reduce((sum, bytes) => sum + bytes.length, 0);
    if (request.signal?.aborted === true) throw new TaskFailed('the task was cancelled', 'Cancelled');
    if (!this.#handsOut() || size < settings.FNLOOM_WORKER_MIN_BYTES) {
      const bytes = request.bytes ?? await Promise.all((request.hashes ?? []).map((hash) => this.#o.content.bytes(hash)));
      return { ...await this.#inline(task, input, bytes, request.signal ?? new AbortController().signal), ranOn: 'hub' };
    }
    if (request.key !== undefined) {
      const kept = await this.#kept(request.key);
      if (kept !== undefined) return kept;
    }
    const stash = request.bytes === undefined ? undefined : randomUUID();
    if (stash !== undefined && request.bytes !== undefined) this.#inputs.set(stash, request.bytes);
    const tags = [`task:${task}`, 'kind:cpu', 'pool:local', ...(request.tags ?? [])];
    const job: TaskJob = {
      task, input, boot: this.#o.boot, interactive: priorityRank(request.priority ?? 'normal') >= priorityRank('interactive'),
      ...(request.hashes === undefined ? {} : { hashes: [...request.hashes] }), ...(stash === undefined ? {} : { stash }),
      ...(request.key === undefined || request.hashes === undefined ? {} : { key: request.key }),
    };
    const handle = this.#work.enqueue(this.#def(job), { priority: priorityRank(request.priority ?? 'normal'), tags });
    this.#mine.set(handle.id, tags);
    const abort = (): void => { void handle.cancel('cancelled by its caller'); };
    request.signal?.addEventListener('abort', abort, { once: true });
    try {
      const value = JobValue.parse(await handle.result());
      if (value.error !== undefined) throw new TaskFailed(value.error, value.kind ?? 'WorkerTaskFailed');
      return { output: value.output, blobs: await this.#blobsOf(value), ranOn: value.ranOn };
    } catch (error) {
      if (error instanceof TaskFailed) throw error;
      if (aborted(request.signal) || (error instanceof Error && error.name === 'WorkCancelledError')) throw new TaskFailed('the task was cancelled', 'Cancelled');
      throw new TaskFailed(error instanceof Error ? error.message : String(error), 'WorkerTaskFailed');
    } finally {
      request.signal?.removeEventListener('abort', abort);
      this.#mine.delete(handle.id);
      if (stash !== undefined) this.#inputs.delete(stash);
    }
  }

  /** Whether tasks go to the queue for workers now: the pool exists and the admin's switch is on. */
  #handsOut(): boolean {
    return this.#o.broker !== undefined && this.#o.settings.FNLOOM_WORKERS !== 'off' && this.#o.enabled();
  }

  /**
   * Cancel a run's tasks: those queued on any hub (by its `run:` tag) and those this hub runs. Resolves to how many it
   * cancelled.
   */
  async cancelRun(run: string, reason = 'its run was cancelled'): Promise<number> {
    const tag = `run:${run}`;
    let cancelled = 0;
    try {
      cancelled += await this.#work.cancelQueued({ tags: [tag] }, reason);
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith('no queue of this work system supports'))) throw error;
    }
    for (const [id, tags] of this.#mine) {
      if (tags.includes(tag) && await this.#work.cancel(id, reason)) cancelled += 1;
    }
    if (cancelled > 0) this.#o.log.info('workers.run-cancelled', { run, cancelled });
    return cancelled;
  }

  /** The queue's and this hub's numbers. */
  async view(): Promise<WorkerTasksView> {
    const queue = this.#o.ports.queue;
    const queued = await Promise.resolve(queue.count?.({ visible: true }) ?? 0).catch(() => 0);
    return { queued, running: this.#running, ...this.#counts, refused: this.#o.broker?.refused ?? 0 };
  }

  start(): void {
    this.#work.start();
  }

  /** Lease no new tasks (another hub on the data takes them); what runs carries on. */
  hold(): void {
    this.#held = true;
  }

  resume(): void {
    this.#held = false;
  }

  get held(): boolean {
    return this.#held;
  }

  async stop(): Promise<void> {
    await this.#work.stop();
    for (const kept of this.#outputs.values()) clearTimeout(kept.timer);
    this.#outputs.clear();
  }

  /** Run a leased task: on a worker, or in the hub when none answers. */
  async #handle(job: TaskJob, ctx: WorkContext) {
    const o = this.#o;
    const mine = job.boot === o.boot;
    // bytes only another hub has: wait while it runs, drop the task once it has stopped (nobody waits for it any more)
    if (job.stash !== undefined && (!mine || !this.#inputs.has(job.stash)) && job.hashes === undefined) {
      if (!mine && o.alive !== undefined && await o.alive(job.boot)) throw new WorkDelayError({ delay: ELSEWHERE_DELAY });
      return ctx.result<JobValue>({ output: null, boot: job.boot, ranOn: 'hub', error: 'the hub that asked for this task has stopped', kind: 'Gone' });
    }
    if (job.key !== undefined) {
      const kept = await this.#keptValue(job.key);
      if (kept !== undefined) return ctx.result<JobValue>({ output: kept.output, boot: job.boot, ranOn: 'hub', stored: kept.stored });
    }
    const local = job.stash === undefined ? undefined : this.#inputs.get(job.stash);
    const bytes = mine && local !== undefined ? local : await Promise.all((job.hashes ?? []).map((hash) => o.content.bytes(hash)));
    const size = bytes.reduce((sum, one) => sum + one.length, 0);
    this.#running += 1;
    try {
      let made: { readonly output: Json; readonly blobs: readonly Blob[] } | undefined;
      let ranOn: 'worker' | 'hub' = 'worker';
      try {
        made = this.#handsOut() ? await o.broker?.run(job.task, job.input, bytes, {
          wait: job.interactive ? o.settings.FNLOOM_WORKER_INLINE_AFTER : Infinity, timeout: o.settings.FNLOOM_WORKER_TASK_TIMEOUT, signal: ctx.signal,
        }) : undefined;
      } catch (error) {
        if (error instanceof WorkerLost) {
          const lost = (this.#lost.get(ctx.id) ?? 0) + 1;
          this.#lost.set(ctx.id, lost);
          o.log.warn('workers.task.lost', { task: job.task, item: ctx.id, lost, size });
          if (lost >= POISON_LOSSES) {
            this.#lost.delete(ctx.id);
            return ctx.result<JobValue>({
              output: null, boot: job.boot, ranOn: 'worker', kind: 'Poison',
              error: `This couldn't be done: running ${job.task} ended its worker ${lost} times (it may need more memory than a worker has, or the file is damaged).`,
            });
          }
          throw error;
        }
        if (error instanceof WorkerTaskFailed && !error.retry) {
          return ctx.result<JobValue>({ output: null, boot: job.boot, ranOn: 'worker', error: error.message, kind: error.kind ?? 'WorkerTaskFailed' });
        }
        if (error instanceof WorkerCancelled) throw error;
        throw error;
      }
      if (made === undefined) {
        ranOn = 'hub';
        try {
          made = await this.#inline(job.task, job.input, bytes, ctx.signal);
        } catch (error) {
          if (error instanceof TaskFailed) return ctx.result<JobValue>({ output: null, boot: job.boot, ranOn, error: error.message, kind: error.kind });
          throw error;
        }
      } else {
        this.#counts.onWorkers += 1;
      }
      this.#lost.delete(ctx.id);
      return ctx.result<JobValue>(await this.#settle(job, made, ranOn));
    } finally {
      this.#running -= 1;
    }
  }

  /** Hand a task's output to its caller: in memory when it waits on this hub, else as content (kept by key). */
  async #settle(job: TaskJob, made: { readonly output: Json; readonly blobs: readonly Blob[] }, ranOn: 'worker' | 'hub'): Promise<JobValue> {
    if (job.boot === this.#o.boot) {
      const id = randomUUID();
      const timer = setTimeout(() => { this.#outputs.delete(id); }, OUTPUT_TTL);
      timer.unref();
      this.#outputs.set(id, { blobs: made.blobs, timer });
      return { output: made.output, boot: job.boot, ranOn, local: id };
    }
    const stored = await Promise.all(made.blobs.map(async (blob) => ({ hash: (await this.#o.content.put(blob.bytes, blob.mime)).hash, mime: blob.mime })));
    if (job.key !== undefined) await this.#o.ports.store.set(keptKey(job.key), JSON.stringify({ output: made.output, stored }), RESULT_TTL);
    return { output: made.output, boot: job.boot, ranOn, stored };
  }

  /** A task's blobs, from this hub's memory or the content store. */
  async #blobsOf(value: JobValue): Promise<Blob[]> {
    if (value.local !== undefined && value.boot === this.#o.boot) {
      const kept = this.#outputs.get(value.local);
      if (kept === undefined) throw new TaskFailed('the task finished, but its output was no longer kept', 'Gone');
      clearTimeout(kept.timer);
      this.#outputs.delete(value.local);
      return [...kept.blobs];
    }
    return Promise.all((value.stored ?? []).map(async (one) => ({ bytes: await this.#o.content.bytes(one.hash), mime: one.mime })));
  }

  /** A kept result by key, with its blobs. */
  async #kept(key: string): Promise<TaskResult | undefined> {
    const kept = await this.#keptValue(key);
    if (kept === undefined) return undefined;
    try {
      return { output: kept.output, blobs: await Promise.all(kept.stored.map(async (one) => ({ bytes: await this.#o.content.bytes(one.hash), mime: one.mime }))), ranOn: 'kept' };
    } catch {
      return undefined;
    }
  }

  async #keptValue(key: string): Promise<z.infer<typeof Kept> | undefined> {
    const raw = await this.#o.ports.store.get(keptKey(key));
    if (raw === undefined) return undefined;
    const parsed = Kept.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  }

  /** Run a task in the hub, under its name (so a hold it causes says what it was). */
  async #inline(task: string, input: Json, bytes: readonly Uint8Array[], signal: AbortSignal): Promise<{ readonly output: Json; readonly blobs: readonly Blob[] }> {
    const def = HUB_TASKS.get(task);
    if (def === undefined) throw new TaskFailed(`there is no task ${task}`, 'NoTask');
    this.#counts.inHub += 1;
    try {
      return await during(task, () => def.run(input, bytes, signal));
    } catch (error) {
      if (error instanceof TaskRefused) throw new TaskFailed(error.message, error.kind);
      throw error;
    }
  }
}

/** Whether a signal (if any) has aborted, read now (not narrowed by an earlier check). */
function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted ?? false;
}

/** The key a result is kept under. */
function keptKey(key: string): string {
  return `fnloom:worker:result:${key}`;
}
