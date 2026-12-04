/**
 * The job queue backend: where the hub's run and model-call queues (`execution/queues.ts`, on `@ayepi/work`) keep
 * their jobs, chosen with `FNLOOM_QUEUE`. The public backend, `store`, is the store's own ports (on SQLite, one file
 * holds everything, and work enqueued in a transaction is queued only if it commits). An extension adds another
 * (`HubExtension.queueBackends`): Redis, SQS or Postgres ports, so several hub replicas share one queue. A backend
 * gives the `@ayepi/work` queue, key/value store and pub/sub, and a rate store; it needs its capability on.
 */
import type { CapabilityName } from '@fnloom/core';
import type { Logger } from '@ayepi/log';
import type { HubSettings } from '../boot/env.ts';
import type { AyepiPorts, HubStore } from '../store/index.ts';

/** What a backend is opened with. */
export interface QueueBackendContext {
  readonly store: HubStore;
  readonly settings: HubSettings;
  readonly log: Logger;
}

/** An opened backend: the ports, and how to let go of them when the hub stops. */
export interface OpenQueue {
  readonly ports: AyepiPorts;
  close?(): Promise<void>;
}

/** A job queue backend. */
export interface QueueBackend {
  /** What `FNLOOM_QUEUE` names: `store`, `redis`. */
  readonly name: string;
  /** The capability that must be on to use it (`queue.<name>`; the public `store` backend needs `queue.store`). */
  readonly capability: CapabilityName;
  open(context: QueueBackendContext): OpenQueue | Promise<OpenQueue>;
}

/** The public backend: the store's own ports. */
export const storeQueueBackend: QueueBackend = {
  name: 'store',
  capability: 'queue.store',
  open: ({ store }) => ({ ports: store.ports }),
};
