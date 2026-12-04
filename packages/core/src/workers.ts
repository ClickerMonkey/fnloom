/**
 * Workers: the hub's heavy work (converting files people add, the pictures of scanned PDF pages, packing and unpacking
 * system zips) runs in worker processes beside the hub, so one big spreadsheet never holds every chat, page and socket
 * while it converts. The launcher (`fnloom start`, `npm run dev`) keeps a small local pool of them (2, or 1 on a
 * machine with 4 cores or fewer); they lease their work through the hub, never from the database, and work runs in the
 * hub as before whenever no worker answers.
 *
 * The admin's switch (the `workers` hub option) turns the pool's use on or off for the whole hub; off, the hub does
 * the work itself, as it always did. The Workers page also shows how responsive the hub is: the delay of its event
 * loop and the longest times something held it.
 */
import { z } from 'zod';
import { ActorId, Timestamp } from './primitives.ts';

/** The hub option keyed `workers`. */
export const WORKERS_OPTION = 'workers';

/** The admin's switch: whether the hub hands its heavy work to workers. */
export const WorkersSetting = z.object({ enabled: z.boolean() });
export type WorkersSetting = z.infer<typeof WorkersSetting>;

/** Before any admin chose: on (work falls back to the hub when no worker answers, so it can't make things worse). */
export const WORKERS_DEFAULT: WorkersSetting = { enabled: true };

/** How a worker stands: waiting for work, running a task, or told to stop after its task. */
export const WorkerState = z.enum(['idle', 'busy', 'stopping']);
export type WorkerState = z.infer<typeof WorkerState>;

/** One connected worker, as the Workers page lists it. */
export const WorkerView = z.object({
  /** The worker's own name (`local-1`). */
  id: z.string(),
  /** Where it runs: `local` (the launcher's pool on this machine). */
  placement: z.enum(['local']),
  pid: z.number().int(),
  /** The fnloom version it runs; a task runs only on a worker of the hub's version. */
  version: z.string(),
  /** Whether it runs the hub's version (an outdated one is given no work). */
  current: z.boolean(),
  state: WorkerState,
  /** The task it is running, when it is. */
  task: z.string().optional(),
  /** Tasks it finished and failed since it started (it counts them itself, so they outlive a hub restart). */
  done: z.number().int().min(0),
  failed: z.number().int().min(0),
  /** Its memory in use, in megabytes, as it last said. */
  memoryMb: z.number().min(0),
  connectedAt: Timestamp,
  lastSeenAt: Timestamp,
});
export type WorkerView = z.infer<typeof WorkerView>;

/** A time something held the hub's event loop (nothing else ran meanwhile). */
export const LoopHold = z.object({
  at: Timestamp,
  /** How long it held the loop, in milliseconds. */
  ms: z.number().min(0),
  /** What was running then, when the hub knows (`convert xlsx`, `vector search`); empty when it doesn't. */
  during: z.array(z.string()),
});
export type LoopHold = z.infer<typeof LoopHold>;

/** How responsive the hub's event loop has been over a window. */
export const LoopWindow = z.object({
  /** Delay percentiles and the longest delay, in milliseconds. */
  p50: z.number().min(0),
  p99: z.number().min(0),
  max: z.number().min(0),
  /** The window's start and length. */
  from: Timestamp,
  ms: z.number().int().min(0),
});
export type LoopWindow = z.infer<typeof LoopWindow>;

/** The event loop's numbers: the last minute, the last hour, and the longest recent holds. */
export const LoopView = z.object({
  minute: LoopWindow,
  hour: LoopWindow,
  /** The holds over the logged threshold, newest first. */
  held: z.array(LoopHold),
  /** The threshold a hold is logged over, in milliseconds. */
  threshold: z.number().int().min(0),
});
export type LoopView = z.infer<typeof LoopView>;

/** The work queue's numbers on this hub. */
export const WorkerTasksView = z.object({
  /** Tasks waiting on the queue (every hub's). */
  queued: z.number().int().min(0),
  /** Tasks this hub is running now: on a worker, or in the hub. */
  running: z.number().int().min(0),
  /** Since this hub started: tasks done on workers, done in the hub, failed, cancelled, retried, and late results refused. */
  onWorkers: z.number().int().min(0),
  inHub: z.number().int().min(0),
  failed: z.number().int().min(0),
  cancelled: z.number().int().min(0),
  retried: z.number().int().min(0),
  refused: z.number().int().min(0),
});
export type WorkerTasksView = z.infer<typeof WorkerTasksView>;

/** The Workers page: the switch, how the launcher was set up, the workers, the queue and the event loop. */
export const WorkersView = z.object({
  value: WorkersSetting,
  setBy: ActorId.optional(),
  updatedAt: Timestamp.optional(),
  /**
   * How this hub was started (`FNLOOM_WORKERS`): `auto` with a local pool from the launcher; `off` with none, so work
   * always runs in the hub whatever the switch says.
   */
  mode: z.enum(['auto', 'off']),
  /** How many local workers the launcher keeps (`FNLOOM_WORKERS_LOCAL`). */
  local: z.number().int().min(0),
  workers: z.array(WorkerView),
  tasks: WorkerTasksView,
  loop: LoopView,
});
export type WorkersView = z.infer<typeof WorkersView>;
