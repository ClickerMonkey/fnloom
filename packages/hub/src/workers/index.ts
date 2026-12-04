/**
 * The workers module: the hub's heavy work off its event loop (`docs/architecture.md` › Workers).
 *
 * - `HubTasks` (`tasks.run()`): converting files, the pictures of scanned PDF pages, packing and unpacking zips, queued
 *   on `@ayepi/work` (`worker.cpu`) and run by the launcher's local workers, or in the hub when none answers.
 * - `WorkerBroker`: the local pool's channel; workers lease their work through it, never from the database.
 * - `LoopWatch`: how responsive the hub is (event-loop delay, and every stretch that held it, with what ran).
 * - The admin's switch (the `workers` hub option): off, the hub does the work itself.
 */
import type { ActorId, WorkersSetting, WorkersView } from '@fnloom/core';
import type { LoopWatch } from '../metrics/loop.ts';
import type { HubTasks } from './hub-tasks.ts';

/** The workers module's services. */
export interface WorkersServices {
  readonly tasks: HubTasks;
  readonly loop: LoopWatch;
  /** Taking tasks off the queue: a hub asked to hold (a stop, an update's handover) leases none. */
  readonly intake: { hold(): void; resume(): void; held(): boolean };
  /** The Workers page. */
  view(): Promise<WorkersView>;
  /** Switch handing work to workers on or off. */
  set(value: WorkersSetting, by: ActorId): Promise<WorkersView>;
}

export { HubTasks, TaskFailed, type TaskRequest, type TaskResult } from './hub-tasks.ts';
export { during } from '../metrics/loop.ts';
