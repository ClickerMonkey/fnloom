/**
 * Scheduled jobs: named work the hub runs every so often while it is serving (from the moment it listens until it
 * stops taking requests). The hub's own (`content.uploads.sweep`: expired uploads; `license.check`: licenses that
 * expired while it ran) are registered here, and an extension adds its own (`HubExtension.jobs`): retention, a
 * connector's sync. A job's runs never overlap: a run still going when the next is due skips that turn. A job that
 * throws is logged and runs again next time.
 */
import type { Logger } from '@ayepi/log';

/** A named job and how often it runs. */
export interface ScheduledJob {
  /** Its name, dotted like a log key (`content.uploads.sweep`); unique. */
  readonly name: string;
  /** How often it runs, in ms (at least 1000). */
  readonly every: number;
  /** Also run it once as soon as the scheduler starts (default: first after `every`). */
  readonly runAtStart?: boolean;
  /** Its work; the signal is aborted when the hub stops. */
  run(signal: AbortSignal): Promise<void>;
}

/** The scheduler: jobs by name, started and stopped with the hub's port. */
export class JobScheduler {
  readonly #jobs = new Map<string, ScheduledJob>();
  readonly #log: Logger;
  readonly #timers: NodeJS.Timeout[] = [];
  #stop: AbortController | undefined;

  constructor(log: Logger) {
    this.#log = log;
  }

  /** Add a job; refused for a taken name or an interval under a second. Added after `start`, it starts at once. */
  add(job: ScheduledJob): void {
    if (this.#jobs.has(job.name)) throw new Error(`a scheduled job named ${job.name} is already registered`);
    if (!Number.isFinite(job.every) || job.every < 1_000) throw new Error(`scheduled job ${job.name}: every must be at least 1000 ms`);
    this.#jobs.set(job.name, job);
    if (this.#stop !== undefined) this.#schedule(job, this.#stop.signal);
  }

  /** The jobs' names. */
  names(): readonly string[] {
    return [...this.#jobs.keys()];
  }

  /** Start every job's timer. */
  start(): void {
    if (this.#stop !== undefined) return;
    this.#stop = new AbortController();
    for (const job of this.#jobs.values()) this.#schedule(job, this.#stop.signal);
  }

  /** Stop the timers and tell running jobs to stop. */
  stop(): void {
    for (const timer of this.#timers.splice(0)) clearInterval(timer);
    this.#stop?.abort();
    this.#stop = undefined;
  }

  /** Run one job now (tests, an admin's "run now"); false when it was already running. */
  async runNow(name: string): Promise<boolean> {
    const job = this.#jobs.get(name);
    if (job === undefined) throw new Error(`no scheduled job named ${name}`);
    return this.#run(job, this.#stop?.signal ?? new AbortController().signal);
  }

  readonly #running = new Set<string>();

  async #run(job: ScheduledJob, signal: AbortSignal): Promise<boolean> {
    if (this.#running.has(job.name) || signal.aborted) return false;
    this.#running.add(job.name);
    try {
      await job.run(signal);
    } catch (error) {
      this.#log.warn('job.failed', { job: job.name }, error);
    } finally {
      this.#running.delete(job.name);
    }
    return true;
  }

  #schedule(job: ScheduledJob, signal: AbortSignal): void {
    const timer = setInterval(() => { void this.#run(job, signal); }, job.every);
    timer.unref();
    this.#timers.push(timer);
    if (job.runAtStart === true) void this.#run(job, signal);
  }
}
