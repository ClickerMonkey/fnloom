/**
 * The workers module's factory: the local pool's channel (unless `FNLOOM_WORKERS=off`), the worker tasks on the
 * `worker.cpu` queue of the job queue's ports, the event-loop watch, and the admin's switch (the `workers` hub option,
 * read at start and read again every few seconds, so a switch made on another hub on the same data reaches this one). As the hub starts it listens for its workers and starts leasing tasks; a run that is
 * cancelled takes its tasks with it. Stopping holds first, then lets the workers go (they reconnect to the next hub).
 */
import { WORKERS_DEFAULT, WORKERS_OPTION, WorkersSetting, type ActorId, type WorkersView } from '@fnloom/core';
import type { ModuleFactory } from '../boot/index.ts';
import { HUB_INFO } from '../boot/info.ts';
import { contentBytes } from '../link/packages.ts';
import { LoopWatch } from '../metrics/loop.ts';
import { WorkerBroker } from './broker.ts';
import { HubTasks, WORKER_QUEUE } from './hub-tasks.ts';
import type { WorkersServices } from './index.ts';
import { ensureWorkerToken, workerChannel } from './paths.ts';

/** How often the admin's switch is read again (another hub on the same data may have changed it). */
export const WORKERS_OPTION_EVERY = 5_000;

/** Read a setting now and again every `every` ms until stopped; a failed read keeps the value before. */
export function followSetting(load: () => Promise<void>, every: number, onError: (error: unknown) => void): () => void {
  const timer = setInterval(() => { load().catch(onError); }, every);
  timer.unref();
  return () => { clearInterval(timer); };
}

/** Builds the workers module. */
export const workersModule: ModuleFactory<'workers'> = ({ hub, jobQueue, hubHost }) => {
  const { settings, log } = hub;
  const tuning = settings.workersEnv;
  const data = settings.hubEnv.FNLOOM_DATA;
  const ports = jobQueue ?? hub.store.ports;
  const broker = tuning.FNLOOM_WORKERS === 'off' ? undefined : new WorkerBroker({
    log, clock: () => hub.clock(), token: ensureWorkerToken(data), version: HUB_INFO.version, grace: tuning.FNLOOM_WORKER_CANCEL_GRACE,
  });
  let setting: { value: WorkersSetting; setBy?: ActorId; updatedAt?: number } = { value: WORKERS_DEFAULT };
  const loop = new LoopWatch({ log, clock: () => hub.clock(), threshold: tuning.FNLOOM_LOOP_HELD });
  const tasks = new HubTasks({
    ports: { queue: ports.queue(WORKER_QUEUE), store: ports.work.store, pubsub: ports.work.pubsub },
    content: { put: (bytes, mime) => hub.api.content.put(bytes, mime), bytes: (hash) => contentBytes(hub.api.content, hash) },
    broker, settings: { ...tuning, poll: settings.executionEnv.FNLOOM_QUEUE_POLL }, enabled: () => setting.value.enabled, log,
    boot: hubHost?.boot ?? 'this-hub', ...(hubHost === undefined ? {} : { alive: (boot: string) => hubHost.alive(boot) }),
  });
  const load = async (): Promise<void> => {
    const row = await hub.store.table('hubOptions').get(WORKERS_OPTION);
    setting = row?.key === WORKERS_OPTION ? { value: row.value, setBy: row.setBy, updatedAt: row.updatedAt } : { value: WORKERS_DEFAULT };
  };
  const view = async (): Promise<WorkersView> => ({
    ...setting, mode: tuning.FNLOOM_WORKERS, local: tuning.FNLOOM_WORKERS === 'off' ? 0 : tuning.FNLOOM_WORKERS_LOCAL,
    workers: broker?.views() ?? [], tasks: await tasks.view(), loop: loop.view(),
  });
  let stopCancels: (() => void) | undefined;
  let stopFollowing: (() => void) | undefined;
  const services: WorkersServices = {
    tasks, loop,
    intake: { hold: () => { tasks.hold(); }, resume: () => { tasks.resume(); }, held: () => tasks.held },
    view,
    set: async (value, by) => {
      const parsed = WorkersSetting.parse(value);
      const updatedAt = hub.clock();
      await hub.store.table('hubOptions').put({ key: WORKERS_OPTION, value: parsed, setBy: by, updatedAt });
      setting = { value: parsed, setBy: by, updatedAt };
      log.info('workers.set', { enabled: parsed.enabled, by });
      return view();
    },
  };
  return {
    services,
    hooks: {
      work: {
        up: async () => {
          loop.start();
          await load();
          stopFollowing = followSetting(load, WORKERS_OPTION_EVERY, (error) => { log.warn('workers.setting.read.failed', {}, error); });
          if (broker !== undefined) {
            const channel = workerChannel(data, settings.hubEnv.FNLOOM_PORT);
            try {
              await broker.listen(channel);
              log.info('workers.listening', { channel, local: tuning.FNLOOM_WORKERS_LOCAL, enabled: setting.value.enabled });
            } catch (error) {
              // another hub on this data and port has the channel (tests that share a folder): work runs in the hub
              log.warn('workers.channel.failed', { channel, error: error instanceof Error ? error.message : String(error) });
            }
          }
          // a cancelled run takes its queued and running tasks with it, on every hub
          stopCancels = hub.execution.runs.onSettled((run) => {
            if (run.status === 'cancelled') void tasks.cancelRun(run.id).catch((error: unknown) => { log.warn('workers.cancel.failed', { run: run.id }, error); });
          });
          tasks.start();
        },
        pre: () => { tasks.hold(); stopCancels?.(); stopFollowing?.(); return Promise.resolve(); },
        post: async () => {
          await tasks.stop();
          await broker?.close();
          loop.stop();
        },
      },
    },
  };
};
