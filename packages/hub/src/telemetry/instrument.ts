/**
 * Feeding the hub's metrics (`HUB_METRICS`) from what happens: runs and model calls from the bus, queue depth read
 * when the metrics are read, systems connected from their status events, HTTP from the front's `observe`.
 */
import { isSettled, type RunId } from '@fnloom/core';
import type { EventBus } from '../bus.ts';
import type { HubQueue } from '../store/index.ts';
import { routeClass, type Telemetry } from './index.ts';

/** What the instrumentation reads. */
export interface InstrumentDeps {
  readonly bus: Pick<EventBus, 'subscribe'>;
  /** The job queue the hub's runs and model calls wait in. */
  readonly queue: () => Pick<HubQueue, 'size' | 'dead'>;
  readonly clock: () => number;
  readonly version: string;
  /**
   * The hub's own fns (`hub/<name>`, from its contract). Any other `hub/` fn is one a person saved (an llm fn), so its
   * runs share the one label `fn="llm:saved"`: labels stay bounded.
   */
  readonly hubFns: ReadonlySet<string>;
}

/** The `fn` label every saved llm fn's runs share. */
export const SAVED_FN_LABEL = 'llm:saved';

/** A run's `fn` label: the fn, unless a person authored it (a saved llm fn on the hub). */
export function fnLabel(fn: string, hubFns: ReadonlySet<string>): string {
  return fn.startsWith('hub/') && !hubFns.has(fn) ? SAVED_FN_LABEL : fn;
}

/** The most dead letters counted. */
const DEAD_COUNTED = 1000;

/** Start recording; returns the stop. */
export function instrumentHub(telemetry: Telemetry, deps: InstrumentDeps): () => void {
  const { metrics, registry } = telemetry;
  metrics.info.set({ version: deps.version }, 1);
  const started = new Map<RunId, number>();
  const connected = new Set<string>();
  registry.collect(async () => {
    const queue = deps.queue();
    metrics.queueDepth.set({ queue: 'work' }, await queue.size());
    metrics.queueDead.set({ queue: 'work' }, (await queue.dead(DEAD_COUNTED)).length);
    metrics.systemsConnected.set({}, connected.size);
  });
  const stops = [
    deps.bus.subscribe('run.update', ({ run, fn, update }) => {
      if (update.type !== 'status') return;
      if (update.status === 'running' && !started.has(run)) started.set(run, deps.clock());
      if (!isSettled(update.status)) return;
      const system = fn.split('/')[0] ?? fn;
      metrics.runs.inc({ system, fn: fnLabel(fn, deps.hubFns), status: update.status });
      const at = started.get(run);
      started.delete(run);
      if (at !== undefined) metrics.runSeconds.observe({ system, status: update.status }, (deps.clock() - at) / 1000);
    }),
    deps.bus.subscribe('model.call', (call) => {
      metrics.modelCalls.inc({ provider: call.provider, model: call.model, modality: call.modality, status: call.status });
      if (call.cost > 0) metrics.modelCost.inc({ provider: call.provider, model: call.model }, call.cost);
      if (call.tokens > 0) metrics.modelTokens.inc({ provider: call.provider, model: call.model }, call.tokens);
    }),
    deps.bus.subscribe('system.status', ({ system, status }) => {
      if (status === 'connected') connected.add(system); else connected.delete(system);
    }),
  ];
  return () => { for (const stop of stops) stop(); };
}

/** The HTTP front's `observe`, recording each request. */
export function observeHttp(telemetry: Telemetry): (request: { readonly method: string; readonly path: string; readonly status: number; readonly ms: number }) => void {
  return ({ method, path, status, ms }) => {
    const route = routeClass(path);
    const verb = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method) ? method : 'OTHER';
    telemetry.metrics.httpRequests.inc({ route, method: verb, status: `${Math.floor(status / 100)}xx` });
    telemetry.metrics.httpSeconds.observe({ route, method: verb }, ms / 1000);
  };
}
