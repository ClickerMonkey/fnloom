/**
 * Scheduled jobs: named work the hub runs every so often while it is serving (from the moment it listens until it
 * stops taking requests). The hub's own (`content.uploads.sweep`: expired uploads; `license.check`: licenses that
 * expired while it ran) are registered here, and an extension adds its own (`HubExtension.jobs`): retention, a
 * connector's sync. A job's runs never overlap: a run still going when the next is due skips that turn. A job that
 * throws is logged and runs again next time.
 *
 * **Once across every hub.** The jobs run on `@ayepi/work` schedules over the store's own ports (the job queue
 * backend's), so when several hubs run on the same data (an update starting the new version beside the old, replicas
 * in a cluster) each occurrence fires on one hub only: its fire times are aligned to the clock (every `every` ms since
 * the epoch), one hub claims each with a `setIfNotExists` lease, and the claim enqueues a work item the hubs share. A
 * hub's own runs of one job never overlap, and across hubs a named lease (`job:<name>`) keeps two from running it at
 * once.
 *
 * **Run keys.** Each firing carries a key (`<job>:<fire time>`), given to the job: a job must be idempotent for its key
 * (a firing a stopping hub handed off is run again elsewhere with the same key); a key that already finished is not
 * run again.
 *
 * **Holds.** Asked to hold (an update moving work to another hub, or shutting down), the scheduler claims no new firings
 * and takes no new items at once. A job running then either finishes (`onHold: 'finish'`, the default) or is stopped
 * through its signal and handed back to the queue (`'handoff'`), where a hub that isn't holding runs it with the same key.
 */
import type { Logger } from '@ayepi/log';
import { createWork, defineWork, memoryBackend, WorkDelayError, type PubSub, type Queue, type Store } from '@ayepi/work';
import type { NamedLeases } from '../updates/ownership.ts';

/** What a job's run is told: the firing's key, and which attempt this is (above 1 after a handoff or a crash). */
export interface JobRunInfo {
  readonly key: string;
  readonly attempt: number;
}

/** A named job and how often it runs. */
export interface ScheduledJob {
  /** Its name, dotted like a log key (`content.uploads.sweep`); unique. */
  readonly name: string;
  /** How often it runs, in ms (at least 1000). */
  readonly every: number;
  /** Also run it once as soon as the scheduler starts (default: first after `every`). Once across hubs per interval. */
  readonly runAtStart?: boolean;
  /**
   * What it does when its hub is asked to hold while it runs: `finish` runs to the end (the default); `handoff` is
   * stopped through its signal and its firing goes back to the queue for another hub, with the same key.
   */
  readonly onHold?: 'finish' | 'handoff';
  /** Its work; the signal is aborted when the hub stops (or, for `handoff`, holds). Idempotent for `info.key`. */
  run(signal: AbortSignal, info: JobRunInfo): Promise<void>;
}

/** The ports the jobs' schedules and queue run on (the job queue backend's: the hubs on the same data share them). */
export interface JobPorts {
  readonly queue: Queue;
  readonly store: Store;
  readonly pubsub: PubSub;
}

/** What the scheduler can be given. */
export interface JobSchedulerOptions {
  /** Shared ports (default: in memory, this process only). */
  readonly ports?: JobPorts;
  /** Named leases, so one job never runs on two hubs at once (default: none, this process only). */
  readonly leases?: NamedLeases;
  /** How often the queue is polled for a firing (ms). */
  readonly poll?: number;
  readonly clock?: () => number;
}

/** A firing on the queue. */
interface Firing {
  readonly job: string;
  readonly key: string;
}

/** Thrown into a handed-off job's work item, so the queue gives it to another hub. */
class HandedOff extends Error {}

/** How long a finished key is remembered (so a firing redelivered after it finished isn't run twice). */
const DONE_TTL = 24 * 3_600_000;

/** The scheduler: jobs by name, started and stopped with the hub's port. */
export class JobScheduler {
  readonly #jobs = new Map<string, ScheduledJob>();
  readonly #log: Logger;
  readonly #clock: () => number;
  readonly #ports: JobPorts;
  readonly #leases: NamedLeases | undefined;
  readonly #running = new Map<string, { controller: AbortController; handoff: boolean }>();
  readonly #cancels = new Map<string, () => void>();
  readonly #work;
  readonly #firing;
  #stop: AbortController | undefined;
  #held = false;
  #engineStarted = false;

  constructor(log: Logger, options: JobSchedulerOptions = {}) {
    this.#log = log;
    this.#clock = options.clock ?? Date.now;
    this.#ports = options.ports ?? memoryBackend();
    this.#leases = options.leases;
    const poll = options.poll ?? 1_000;
    this.#firing = defineWork('hub.job', async (firing: Firing, ctx) => {
      await this.#fire(firing, ctx.attempt);
      return ctx.void();
    }, { retry: { attempts: 5 }, logContext: (firing) => ({ job: firing.job, key: firing.key }) });
    this.#work = createWork({
      work: [this.#firing] as const,
      queue: this.#ports.queue,
      store: this.#ports.store,
      pubsub: this.#ports.pubsub,
      autoStart: false,
      pollInterval: poll,
      prefix: 'jobs:',
      // a holding hub takes nothing new; what it holds keeps its lease and heartbeat until it finishes or hands off
      backpressure: () => (this.#held ? poll : 0),
      logWith: (add, inner) => log.logWith(add, inner),
      onError: (error, phase) => { log.warn('jobs.engine', { phase, error: error instanceof Error ? error.message : String(error) }); },
    });
  }

  /** Add a job; refused for a taken name or an interval under a second. Added after `start`, it starts at once. */
  add(job: ScheduledJob): void {
    if (this.#jobs.has(job.name)) throw new Error(`a scheduled job named ${job.name} is already registered`);
    if (!Number.isFinite(job.every) || job.every < 1_000) throw new Error(`scheduled job ${job.name}: every must be at least 1000 ms`);
    this.#jobs.set(job.name, job);
    if (this.#stop !== undefined && !this.#held) this.#schedule(job);
  }

  /** The jobs' names. */
  names(): readonly string[] {
    return [...this.#jobs.keys()];
  }

  /** Whether the scheduler is holding (claims no firings, takes no items). */
  get held(): boolean {
    return this.#held;
  }

  /** Start every job's schedule. */
  start(): void {
    if (this.#stop !== undefined) return;
    this.#stop = new AbortController();
    this.#held = false;
    if (!this.#engineStarted) { this.#work.start(); this.#engineStarted = true; }
    for (const job of this.#jobs.values()) this.#schedule(job);
  }

  /**
   * Hold: claim no new firings and take no new items, at once. Jobs running now finish, or (`onHold: 'handoff'`) are
   * stopped and their firings go back to the queue for another hub.
   */
  hold(): void {
    if (this.#held) return;
    this.#held = true;
    this.#cancelSchedules();
    for (const [name, running] of this.#running) {
      const job = this.#jobs.get(name);
      if (job?.onHold !== 'handoff') continue;
      running.handoff = true;
      running.controller.abort(new HandedOff(`${name} handed off: its hub is holding`));
    }
    this.#log.info('jobs.held', { running: [...this.#running.keys()] });
  }

  /** Take firings and items again after a hold. */
  resume(): void {
    if (!this.#held) return;
    this.#held = false;
    if (this.#stop !== undefined) for (const job of this.#jobs.values()) this.#schedule(job);
    this.#log.info('jobs.resumed', {});
  }

  /** Stop the schedules, tell running jobs to stop, and stop taking items (in-flight items go back to the queue). */
  async stop(): Promise<void> {
    this.#held = true;
    this.#cancelSchedules();
    this.#stop?.abort();
    this.#stop = undefined;
    if (this.#engineStarted) { this.#engineStarted = false; await this.#work.stop(); }
    await this.#leases?.releaseAll();
  }

  /** Run one job now (tests, an admin's "run now"); false when it was already running here. */
  async runNow(name: string): Promise<boolean> {
    const job = this.#jobs.get(name);
    if (job === undefined) throw new Error(`no scheduled job named ${name}`);
    return (await this.#run(job, { key: `${name}:now:${String(this.#clock())}`, attempt: 1 })) !== false;
  }

  /** A firing taken from the queue: run its job, once per key. */
  async #fire(firing: Firing, attempt: number): Promise<void> {
    const job = this.#jobs.get(firing.job);
    // a job only another hub has (an extension this one lacks): the firing goes back for it
    if (job === undefined) throw new WorkDelayError({ delay: 5_000 });
    const doneKey = `jobs:done:${firing.key}`;
    if (await this.#ports.store.get(doneKey) !== undefined) return;
    if (this.#held) throw new HandedOff(`${job.name}: this hub is holding`);
    // one hub at a time per job: another hub running it now means this turn is skipped
    if (this.#leases !== undefined && await this.#leases.keep(`job:${job.name}`) === undefined) {
      this.#log.info('job.skipped', { job: job.name, key: firing.key, reason: 'running on another hub' });
      return;
    }
    try {
      const handed = await this.#run(job, { key: firing.key, attempt });
      if (handed === 'handoff') throw new HandedOff(`${job.name} handed off`);
      if (handed) await this.#ports.store.set(doneKey, '1', DONE_TTL);
    } finally {
      await this.#leases?.release(`job:${job.name}`);
    }
  }

  /** Run a job here unless it is running here already; `handoff` when a hold stopped it to hand it to another hub. */
  async #run(job: ScheduledJob, info: JobRunInfo): Promise<boolean | 'handoff'> {
    if (this.#running.has(job.name)) return false;
    const controller = new AbortController();
    const stopped = this.#stop?.signal;
    const onStop = (): void => { controller.abort(stopped?.reason); };
    stopped?.addEventListener('abort', onStop, { once: true });
    const running = { controller, handoff: false };
    this.#running.set(job.name, running);
    try {
      await job.run(controller.signal, info);
    } catch (error) {
      if (!running.handoff) this.#log.warn('job.failed', { job: job.name, key: info.key }, error);
    } finally {
      this.#running.delete(job.name);
      stopped?.removeEventListener('abort', onStop);
    }
    return running.handoff ? 'handoff' : true;
  }

  /** The next fire time after `now`, aligned to the clock so every hub computes the same occurrences. */
  #next(job: ScheduledJob, now: number): number {
    return (Math.floor(now / job.every) + 1) * job.every;
  }

  #schedule(job: ScheduledJob): void {
    if (this.#cancels.has(job.name)) return;
    const cancel = this.#work.schedule({
      name: `hub.job.${job.name}`,
      next: (now) => this.#next(job, now),
      // the occurrence this firing is (the schedule fires within a tick of it)
      run: () => this.#firing({ job: job.name, key: `${job.name}:${String(Math.floor(this.#clock() / job.every) * job.every)}` }),
    });
    this.#cancels.set(job.name, cancel);
    if (job.runAtStart === true) void this.#atStart(job);
  }

  /** A job that runs at start: once across hubs per interval (the first hub to start in it). */
  async #atStart(job: ScheduledJob): Promise<void> {
    try {
      const slot = Math.floor(this.#clock() / job.every);
      if (!await this.#ports.store.setIfNotExists(`jobs:start:${job.name}:${String(slot)}`, '1', job.every)) return;
      this.#work.enqueue(this.#firing({ job: job.name, key: `${job.name}:start:${String(slot)}` }));
    } catch (error) {
      this.#log.warn('job.start.failed', { job: job.name }, error);
    }
  }

  #cancelSchedules(): void {
    for (const cancel of this.#cancels.values()) cancel();
    this.#cancels.clear();
  }
}
