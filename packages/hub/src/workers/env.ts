/** Workers' tunables (`workers/`), as an `@ayepi/env` slice. Durations are milliseconds. */
import { availableParallelism } from 'node:os';
import { env } from '@ayepi/env';
import { z } from 'zod';

/** The local pool's size when none is set: 2 worker processes, 1 on a machine with 4 cores or fewer. */
export function defaultLocalWorkers(cores: number = availableParallelism()): number {
  return cores <= 4 ? 1 : 2;
}

export const workersEnv = env({
  FNLOOM_WORKERS: z.enum(['auto', 'off']).default('auto').describe('`auto`: the launcher (`fnloom start`, `npm run dev`) keeps a local pool of worker processes that do the hub\'s heavy work (converting files people add, the pictures of scanned PDF pages, packing system zips), so it never holds the hub; work runs in the hub when no worker answers. `off`: no workers; the hub does that work itself. An admin can also switch workers off under Admin › Workers.'),
  FNLOOM_WORKERS_LOCAL: z.number().int().min(0).max(64).default(defaultLocalWorkers()).describe('How many local worker processes the launcher keeps. Unset: 2, or 1 on a machine with 4 cores or fewer.'),
  FNLOOM_WORKER_MIN_BYTES: z.number().int().min(0).default(262_144).describe('Work on less than this many bytes runs in the hub at once: handing it to a worker would cost more than it saves.'),
  FNLOOM_WORKER_TASKS: z.number().int().min(1).default(4).describe('How many worker tasks one hub runs at once (on workers, or in the hub when none answers).'),
  FNLOOM_WORKER_INLINE_AFTER: z.number().int().min(0).default(10_000).describe('How long a task someone is waiting for waits for a busy worker before the hub runs it itself. Background work (indexing) waits for a worker instead.'),
  FNLOOM_WORKER_CANCEL_GRACE: z.number().int().min(100).default(5_000).describe('How long a worker has to stop a cancelled task before it is ended (the launcher starts a new one).'),
  FNLOOM_WORKER_TASK_TIMEOUT: z.number().int().min(1_000).default(600_000).describe('The longest one task may run on a worker; past it the task is tried again elsewhere, and a late result is refused.'),
  FNLOOM_WORKER_ATTEMPTS: z.number().int().min(1).max(10).default(3).describe('How many times a task is tried. A task that ends its worker twice (out of memory, a crash) is not tried again.'),
  FNLOOM_WORKER_RECYCLE: z.number().int().min(1).default(200).describe('A local worker is replaced with a fresh one after this many tasks.'),
  FNLOOM_WORKER_MEMORY: z.number().int().min(128).default(2_048).describe('The most memory one local worker may use, in megabytes; a task that needs more ends the worker, not the hub.'),
  FNLOOM_LOOP_HELD: z.number().int().min(10).default(100).describe('A stretch over this many milliseconds in which the hub\'s event loop ran nothing else is logged (`hub.loop.held`) and listed under Admin › Workers.'),
});

/** The parsed workers tunables. */
export type WorkersTuning = ReturnType<typeof workersEnv.parse>;
