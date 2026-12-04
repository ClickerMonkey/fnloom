/**
 * The hub's side of the local pool's channel: it listens where its launcher's workers look for it (`paths.ts`), checks
 * each worker's token and version, and hands tasks to idle workers, one at a time each. Workers never touch the
 * database: the hub leases work from the queue on their behalf (`hub-tasks.ts`) and gives them only the bytes a task
 * names.
 *
 * Each task a worker runs is under a **lease** (a random token). The hub ends the lease when the task is cancelled,
 * runs past its time, or its worker goes away; a result that comes later on an ended lease is **refused** (counted,
 * logged and told to the worker), so a slow or stale worker can never answer for work that moved on. A cancelled task
 * gets a grace period to stop; a worker still busy after it is ended (the launcher starts a fresh one), since a task
 * deep in a parser can't stop by itself.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import type { Logger } from '@ayepi/log';
import type { Json, WorkerView } from '@fnloom/core';
import { FrameReader, WORKER_PROTOCOL, WorkerMessage, writeFrame, type Blob, type HubMessage } from './protocol.ts';

/** How long a new connection has to say hello. */
const HELLO_TIMEOUT = 5_000;

/** The worker went away while it ran a task (it crashed, ran out of memory, or was ended): try again elsewhere. */
export class WorkerLost extends Error {
  override readonly name = 'WorkerLost';
}

/** The task ran past its time on a worker: its lease ended, and it is tried again. */
export class WorkerTimedOut extends Error {
  override readonly name = 'WorkerTimedOut';
}

/** The task was cancelled while a worker ran it. */
export class WorkerCancelled extends Error {
  override readonly name = 'WorkerCancelled';
}

/** The task failed on the worker: `retry` says whether trying again may help; `kind` is its error's name. */
export class WorkerTaskFailed extends Error {
  override readonly name = 'WorkerTaskFailed';
  readonly retry: boolean;
  readonly kind: string | undefined;

  constructor(message: string, retry: boolean, kind?: string) {
    super(message);
    this.retry = retry;
    this.kind = kind;
  }
}

/** What a task gave back. */
export interface DispatchResult {
  readonly output: Json;
  readonly blobs: readonly Blob[];
  /** The worker that ran it. */
  readonly worker: string;
}

/** A task on a worker, until it settles. */
interface Lease {
  readonly lease: string;
  readonly task: string;
  readonly resolve: (result: DispatchResult) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly unlisten: () => void;
}

/** A connected worker. */
interface Conn {
  readonly socket: Socket;
  id: string;
  pid: number;
  version: string;
  tasks: ReadonlySet<string>;
  state: 'hello' | 'idle' | 'busy' | 'stopping';
  lease: Lease | undefined;
  /** The task it was last given (shown while busy or stopping). */
  task: string | undefined;
  done: number;
  failed: number;
  memoryMb: number;
  connectedAt: number;
  lastSeenAt: number;
  /** Ends it when a cancelled task doesn't stop in time. */
  stopTimer: ReturnType<typeof setTimeout> | undefined;
}

/** What the broker needs. */
export interface BrokerOptions {
  readonly log: Pick<Logger, 'info' | 'warn'>;
  readonly clock: () => number;
  /** The token workers must say (`paths.ts`). */
  readonly token: string;
  /** The hub's version: only workers on it are given work. */
  readonly version: string;
  /** How long a cancelled task has to stop before its worker is ended. */
  readonly grace: number;
  /** End a worker process (default: `process.kill`; its launcher starts a new one). */
  readonly kill?: (pid: number) => void;
}

/** A worker waiting to be handed out, or a caller waiting for one. */
interface Waiter {
  readonly give: (conn: Conn | undefined) => void;
}

/** The hub's end of the local pool's channel. */
export class WorkerBroker {
  readonly #o: BrokerOptions;
  readonly #conns = new Set<Conn>();
  readonly #waiting: Waiter[] = [];
  #server: Server | undefined;
  #refused = 0;
  /** Listeners told when the workers change (one connects, leaves, or finishes a task). */
  readonly #changed = new Set<() => void>();

  constructor(options: BrokerOptions) {
    this.#o = options;
  }

  /** Listen for workers at `path`; a stale socket file left by a hub that crashed is removed first. */
  async listen(path: string): Promise<void> {
    const server = createServer((socket) => { this.#accept(socket); });
    const tryListen = (): Promise<void> => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => { server.off('error', reject); resolve(); });
    });
    try {
      await tryListen();
    } catch (error) {
      if (process.platform === 'win32' || !(error instanceof Error) || !('code' in error) || error.code !== 'EADDRINUSE' || await answers(path)) throw error;
      rmSync(path, { force: true });
      await tryListen();
    }
    this.#server = server;
  }

  /** Stop listening and let every worker go (their tasks are tried again; the workers reconnect to the next hub). */
  async close(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    for (const conn of [...this.#conns]) conn.socket.destroy();
    for (const waiter of this.#waiting.splice(0)) waiter.give(undefined);
    if (server !== undefined) await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
  }

  /** Whether any worker that can run `task` on the hub's version is connected (busy or not). */
  serves(task: string): boolean {
    return [...this.#conns].some((conn) => this.#usable(conn, task));
  }

  /** How many results came on an ended lease and were refused. */
  get refused(): number {
    return this.#refused;
  }

  /** Be told when workers come, go or free up. */
  onChange(listener: () => void): () => void {
    this.#changed.add(listener);
    return () => { this.#changed.delete(listener); };
  }

  /** The connected workers, as the Workers page lists them. */
  views(): WorkerView[] {
    return [...this.#conns].filter((conn) => conn.state !== 'hello').map((conn) => ({
      id: conn.id, placement: 'local', pid: conn.pid, version: conn.version, current: conn.version === this.#o.version,
      state: conn.state === 'busy' ? 'busy' : conn.state === 'stopping' ? 'stopping' : 'idle',
      ...(conn.state === 'busy' || conn.state === 'stopping') && conn.task !== undefined ? { task: conn.task } : {},
      done: conn.done, failed: conn.failed, memoryMb: conn.memoryMb, connectedAt: conn.connectedAt, lastSeenAt: conn.lastSeenAt,
    }));
  }

  /**
   * Run a task on a worker: an idle one now, or the next to free up within `wait` ms. Resolves to undefined when no
   * worker can run it (none connected, or none freed up in time): the caller runs it in the hub. Rejects with
   * `WorkerLost`, `WorkerTimedOut`, `WorkerCancelled` or `WorkerTaskFailed`.
   */
  async run(task: string, input: Json, blobs: readonly Uint8Array[], options: { readonly wait: number; readonly timeout: number; readonly signal: AbortSignal }): Promise<DispatchResult | undefined> {
    const conn = await this.#acquire(task, options.wait, options.signal);
    if (conn === undefined) return undefined;
    return this.#dispatch(conn, task, input, blobs, options);
  }

  /** An idle worker for `task`, or the next to free up within `wait` ms; undefined when none is connected or in time. */
  #acquire(task: string, wait: number, signal: AbortSignal): Promise<Conn | undefined> {
    if (signal.aborted) return Promise.reject(new WorkerCancelled('the task was cancelled'));
    const idle = [...this.#conns].find((conn) => conn.state === 'idle' && this.#usable(conn, task));
    if (idle !== undefined) {
      idle.state = 'busy';
      return Promise.resolve(idle);
    }
    if (!this.serves(task) || wait <= 0) return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
      const done = (conn: Conn | undefined, error?: Error): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        const at = this.#waiting.indexOf(waiter);
        if (at >= 0) this.#waiting.splice(at, 1);
        if (error !== undefined) reject(error); else resolve(conn);
      };
      const waiter: Waiter = { give: (conn) => { done(conn); } };
      const aborted = (): void => { done(undefined, new WorkerCancelled('the task was cancelled')); };
      const timer = Number.isFinite(wait) ? setTimeout(() => { done(undefined); }, wait) : undefined;
      signal.addEventListener('abort', aborted, { once: true });
      this.#waiting.push(waiter);
    });
  }

  /** Whether a worker can run a task: past its hello, on the hub's version, and carrying the task. */
  #usable(conn: Conn, task: string): boolean {
    return conn.state !== 'hello' && conn.version === this.#o.version && conn.tasks.has(task);
  }

  /** Hand a free worker to the first caller waiting for one (any worker on the hub's version serves every hub task). */
  #handOut(conn: Conn): void {
    if (conn.state !== 'idle' || conn.version !== this.#o.version) return;
    const waiter = this.#waiting.shift();
    if (waiter === undefined) return;
    conn.state = 'busy';
    waiter.give(conn);
  }

  #dispatch(conn: Conn, task: string, input: Json, blobs: readonly Uint8Array[], options: { readonly timeout: number; readonly signal: AbortSignal }): Promise<DispatchResult> {
    const lease = randomUUID();
    return new Promise<DispatchResult>((resolve, reject) => {
      const aborted = (): void => { this.#endLease(conn, new WorkerCancelled('the task was cancelled'), true); };
      const unlisten = (): void => { options.signal.removeEventListener('abort', aborted); };
      const timer = setTimeout(() => {
        this.#o.log.warn('workers.task.timeout', { worker: conn.id, task, ms: options.timeout });
        this.#endLease(conn, new WorkerTimedOut(`${task} ran past ${options.timeout} ms on worker ${conn.id}`), true);
      }, options.timeout);
      conn.lease = { lease, task, resolve, reject, timer, unlisten };
      conn.task = task;
      conn.state = 'busy';
      options.signal.addEventListener('abort', aborted, { once: true });
      if (options.signal.aborted) { aborted(); return; }
      void writeFrame(conn.socket, { type: 'task', lease, task, input } satisfies HubMessage, blobs).then((sent) => {
        if (!sent && conn.lease?.lease === lease) this.#endLease(conn, new WorkerLost(`worker ${conn.id} went away before it took ${task}`), false);
      });
    });
  }

  /**
   * End a worker's current lease with an error. `stop`: the worker may still be running it (cancelled, timed out), so
   * it is asked to stop and ended if it hasn't within the grace period.
   */
  #endLease(conn: Conn, error: Error, stop: boolean): void {
    const lease = conn.lease;
    if (lease === undefined) return;
    conn.lease = undefined;
    clearTimeout(lease.timer);
    lease.unlisten();
    lease.reject(error);
    if (!stop || conn.socket.destroyed) return;
    conn.state = 'stopping';
    void writeFrame(conn.socket, { type: 'cancel', lease: lease.lease } satisfies HubMessage);
    conn.stopTimer = setTimeout(() => {
      if (conn.state !== 'stopping') return;
      this.#o.log.warn('workers.ended', { worker: conn.id, pid: conn.pid, task: lease.task, why: 'it did not stop a cancelled task in time' });
      try { (this.#o.kill ?? ((pid: number) => { process.kill(pid); }))(conn.pid); } catch (killError) { this.#o.log.warn('workers.end.failed', { worker: conn.id, error: String(killError) }); }
      conn.socket.destroy();
    }, this.#o.grace);
    conn.stopTimer.unref();
  }

  /** A new connection: it must say hello with the token in time. */
  #accept(socket: Socket): void {
    const now = this.#o.clock();
    const conn: Conn = {
      socket, id: '', pid: 0, version: '', tasks: new Set(), state: 'hello', lease: undefined, task: undefined, done: 0, failed: 0, memoryMb: 0,
      connectedAt: now, lastSeenAt: now, stopTimer: undefined,
    };
    this.#conns.add(conn);
    const hello = setTimeout(() => { if (conn.state === 'hello') socket.destroy(); }, HELLO_TIMEOUT);
    const reader = new FrameReader((frame) => { this.#onFrame(conn, frame.message, frame.blobs); });
    socket.on('data', (chunk: Buffer) => {
      try {
        reader.push(chunk);
      } catch (error) {
        this.#o.log.warn('workers.frame.bad', { worker: conn.id, error: String(error) });
        socket.destroy();
      }
    });
    socket.on('error', () => { /* a worker that goes away mid-write; `close` follows */ });
    socket.on('close', () => {
      clearTimeout(hello);
      clearTimeout(conn.stopTimer);
      this.#conns.delete(conn);
      if (conn.lease !== undefined) this.#endLease(conn, new WorkerLost(`worker ${conn.id} went away while it ran ${conn.lease.task}`), false);
      if (conn.state !== 'hello') this.#o.log.info('workers.left', { worker: conn.id, pid: conn.pid });
      // with no worker left, callers waiting for one run their tasks in the hub
      if (![...this.#conns].some((one) => one.state !== 'hello' && one.version === this.#o.version)) {
        for (const waiter of this.#waiting.splice(0)) waiter.give(undefined);
      }
      this.#notify();
    });
  }

  #onFrame(conn: Conn, raw: unknown, blobs: Uint8Array[]): void {
    const parsed = WorkerMessage.safeParse(raw);
    if (!parsed.success) { this.#o.log.warn('workers.message.bad', { worker: conn.id }); conn.socket.destroy(); return; }
    const message = parsed.data;
    conn.lastSeenAt = this.#o.clock();
    if (conn.state === 'hello') {
      if (message.type !== 'hello') { conn.socket.destroy(); return; }
      if (!sameToken(message.token, this.#o.token) || message.protocol !== WORKER_PROTOCOL) {
        void writeFrame(conn.socket, { type: 'refused', reason: message.protocol !== WORKER_PROTOCOL ? `this hub speaks worker protocol ${WORKER_PROTOCOL}` : 'wrong token' } satisfies HubMessage)
          .finally(() => { conn.socket.end(); });
        this.#o.log.warn('workers.refused', { worker: message.id, pid: message.pid, why: message.protocol !== WORKER_PROTOCOL ? 'protocol' : 'token' });
        return;
      }
      Object.assign(conn, { id: message.id, pid: message.pid, version: message.version, tasks: new Set(message.tasks), done: message.done, failed: message.failed, memoryMb: message.memoryMb, state: 'idle' });
      void writeFrame(conn.socket, { type: 'welcome' } satisfies HubMessage);
      this.#o.log.info('workers.joined', { worker: conn.id, pid: conn.pid, version: conn.version, current: conn.version === this.#o.version });
      this.#handOut(conn);
      this.#notify();
      return;
    }
    if (message.type === 'status') {
      Object.assign(conn, { memoryMb: message.memoryMb, done: message.done, failed: message.failed });
      // a worker told to stop that says it waits has stopped
      if (conn.state === 'stopping') { clearTimeout(conn.stopTimer); conn.state = 'idle'; this.#handOut(conn); this.#notify(); }
      return;
    }
    if (message.type === 'hello') return;
    const lease = conn.lease;
    if (lease === undefined || lease.lease !== message.lease) {
      // a result on an ended lease is refused; a failure on one (a cancelled task saying it stopped) just frees the worker
      if (message.type === 'result') {
        this.#refused += 1;
        this.#o.log.warn('workers.result.refused', { worker: conn.id, lease: message.lease, why: 'its lease had ended' });
        void writeFrame(conn.socket, { type: 'late', lease: message.lease } satisfies HubMessage);
      }
      // the worker is free again once it has answered for the task it was told to stop
      if (conn.state === 'stopping' && lease === undefined) { clearTimeout(conn.stopTimer); conn.state = 'idle'; this.#handOut(conn); this.#notify(); }
      return;
    }
    conn.lease = undefined;
    clearTimeout(lease.timer);
    lease.unlisten();
    conn.state = 'idle';
    if (message.type === 'result') {
      conn.done += 1;
      if (message.mimes.length !== blobs.length) {
        lease.reject(new WorkerTaskFailed(`worker ${conn.id} sent ${blobs.length} blobs for ${message.mimes.length} types`, true));
      } else {
        lease.resolve({ output: message.output, blobs: blobs.map((bytes, i) => ({ bytes, mime: message.mimes[i] ?? 'application/octet-stream' })), worker: conn.id });
      }
    } else {
      conn.failed += 1;
      lease.reject(new WorkerTaskFailed(message.error, message.retry, message.kind));
    }
    this.#handOut(conn);
    this.#notify();
  }

  #notify(): void {
    for (const listener of [...this.#changed]) listener();
  }
}

/** Whether two tokens are the same, in constant time. */
function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Whether something answers on a socket path (a live hub), so a stale file is only removed when nothing does. */
function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => { resolve(false); });
  });
}
