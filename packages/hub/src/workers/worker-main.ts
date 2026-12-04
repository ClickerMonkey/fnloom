/**
 * A local worker process (`fnloom worker --local`; the launcher starts it as the hub's entry with `worker`): the hub's
 * task code without its web server or store. It finds its hub's channel from the data folder and port it was given
 * (`paths.ts`), says hello with the hub's token, and runs one task at a time: the hub sends a task's input and bytes,
 * the worker sends back its output and bytes. It never opens the hub's database.
 *
 * The launcher owns it, not the hub: when the hub restarts (or an update moves to a new one), the worker loses its
 * channel, drops the task it had (the hub tries it again), and reconnects. It replaces itself with a fresh process
 * after `FNLOOM_WORKER_RECYCLE` tasks (exit code `RECYCLE_EXIT`; the launcher starts the next). A launcher that moves
 * its workers to another hub sends `{ type: 'fnloom.worker.hub', channel }` over IPC.
 */
import { connect, type Socket } from 'node:net';
import { z } from 'zod';
import { HUB_INFO } from '../boot/info.ts';
import { readWorkerToken, workerChannel } from './paths.ts';
import { FrameReader, HubMessage, WORKER_PROTOCOL, writeFrame, type WorkerMessage } from './protocol.ts';
import { HUB_TASKS, TaskRefused } from './tasks.ts';

/** The exit code of a worker that replaced itself after its share of tasks (not a crash). */
export const RECYCLE_EXIT = 75;

/** How often a waiting worker says how it is. */
const STATUS_EVERY = 5_000;
/** The longest wait between attempts to reach the hub. */
const RECONNECT_MAX = 2_000;

/** What a worker is started with. */
const WorkerSettings = z.object({
  FNLOOM_DATA: z.string().default('.harness'),
  FNLOOM_PORT: z.coerce.number().int().default(4300),
  FNLOOM_WORKER_ID: z.string().default(`local-${process.pid}`),
  FNLOOM_WORKER_CHANNEL: z.string().optional(),
  FNLOOM_WORKER_RECYCLE: z.coerce.number().int().min(1).default(200),
});

/** A switch of hub, from the launcher. */
const MoveMessage = z.object({ type: z.literal('fnloom.worker.hub'), channel: z.string() });

/** Run a worker until the process ends. */
export function runWorker(env: NodeJS.ProcessEnv = process.env): void {
  const settings = WorkerSettings.parse(env);
  let channel = settings.FNLOOM_WORKER_CHANNEL ?? workerChannel(settings.FNLOOM_DATA, settings.FNLOOM_PORT);
  const counts = { done: 0, failed: 0 };
  let socket: Socket | undefined;
  let current: { readonly lease: string; readonly controller: AbortController } | undefined;
  let status: ReturnType<typeof setInterval> | undefined;
  let backoff = 100;
  const memoryMb = (): number => Math.round(process.memoryUsage().rss / 1_048_576);
  const log = (event: string, data: object = {}): void => { console.info(`worker.${event}`, { worker: settings.FNLOOM_WORKER_ID, ...data }); };
  const say = (to: Socket, message: WorkerMessage, blobs: readonly Uint8Array[] = []): Promise<boolean> => writeFrame(to, message, blobs);

  const reconnect = (): void => {
    const wait = backoff;
    backoff = Math.min(RECONNECT_MAX, backoff * 2);
    setTimeout(open, wait);
  };

  const run = async (to: Socket, message: Extract<HubMessage, { type: 'task' }>, blobs: Uint8Array[]): Promise<void> => {
    const controller = new AbortController();
    current = { lease: message.lease, controller };
    const def = HUB_TASKS.get(message.task);
    try {
      if (def === undefined) throw new TaskRefused(`this worker has no task ${message.task}`, 'NoTask');
      const made = await def.run(message.input, blobs, controller.signal);
      counts.done += 1;
      await say(to, { type: 'result', lease: message.lease, output: made.output, mimes: made.blobs.map((blob) => blob.mime) }, made.blobs.map((blob) => blob.bytes));
    } catch (error) {
      counts.failed += 1;
      const refused = error instanceof TaskRefused;
      await say(to, {
        type: 'fail', lease: message.lease, error: error instanceof Error ? error.message : String(error), retry: !refused && !controller.signal.aborted,
        ...(refused ? { kind: error.kind } : error instanceof Error ? { kind: error.name } : {}),
      });
    } finally {
      current = undefined;
    }
    if (counts.done + counts.failed >= settings.FNLOOM_WORKER_RECYCLE) {
      log('recycled', { tasks: counts.done + counts.failed });
      to.end(() => { process.exit(RECYCLE_EXIT); });
      return;
    }
    await say(to, { type: 'status', memoryMb: memoryMb(), ...counts });
  };

  function open(): void {
    const token = readWorkerToken(settings.FNLOOM_DATA);
    if (token === undefined) { reconnect(); return; }
    const to = connect(channel);
    socket = to;
    const reader = new FrameReader((frame) => {
      const parsed = HubMessage.safeParse(frame.message);
      if (!parsed.success) { to.destroy(); return; }
      const message = parsed.data;
      if (message.type === 'welcome') {
        backoff = 100;
        log('joined', { channel });
        status = setInterval(() => { if (current === undefined) void say(to, { type: 'status', memoryMb: memoryMb(), ...counts }); }, STATUS_EVERY);
      } else if (message.type === 'refused') {
        log('refused', { reason: message.reason });
        to.destroy();
      } else if (message.type === 'task') {
        void run(to, message, frame.blobs);
      } else if (message.type === 'cancel') {
        if (current?.lease === message.lease) current.controller.abort();
        else void say(to, { type: 'status', memoryMb: memoryMb(), ...counts });
      }
    });
    to.on('connect', () => {
      void say(to, { type: 'hello', token, id: settings.FNLOOM_WORKER_ID, protocol: WORKER_PROTOCOL, version: HUB_INFO.version, pid: process.pid, tasks: [...HUB_TASKS.keys()], memoryMb: memoryMb(), ...counts });
    });
    to.on('data', (chunk: Buffer) => {
      try { reader.push(chunk); } catch { to.destroy(); }
    });
    to.on('error', () => { /* the hub isn't there (yet): `close` reconnects */ });
    to.on('close', () => {
      clearInterval(status);
      // the hub went away: the task it gave is tried again by whichever hub leases it next
      current?.controller.abort();
      if (socket === to) reconnect();
    });
  }

  process.on('message', (message: unknown) => {
    const parsed = MoveMessage.safeParse(message);
    if (!parsed.success || parsed.data.channel === channel) return;
    log('moving', { to: parsed.data.channel });
    channel = parsed.data.channel;
    socket?.destroy();
  });
  // the launcher's channel closing means the launcher is gone: so is this worker
  process.on('disconnect', () => { process.exit(0); });
  log('started', { channel, pid: process.pid });
  open();
}
