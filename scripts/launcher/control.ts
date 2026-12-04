/**
 * The launcher's side of updates (`fnloom start`): it outlives the hubs it runs, so it is what runs an update's
 * installer and what stops one hub and starts another.
 *
 * - **Its control channel** (a socket or named pipe, local only): the hub asks it to run an installer (`updater.run`)
 *   or to go back to the runtime before (`runtime.rollback`); the installer asks it to start the new version
 *   (`instance.start`) and to make it the one that starts from now on (`runtime.current`). Every request carries a
 *   capability token the hub signed, checked here with the hub's control key.
 * - **Running the installer**: sandboxed (`forkSandboxed`), its file checked against the hash the verified manifest
 *   gives before it starts. Its only way out is its IPC channel: each command it sends goes to the hub with its token
 *   (the hub checks it) or is answered here. If it stops without finishing it is started once more to resume (its steps
 *   are journaled), and after a second stop the update is recorded as interrupted.
 * - **The brief stop** (`instance.start` with `replace`): the old hub stops, the new runtime's hub starts on the same
 *   data, and only once it answers `/readyz` is it kept; otherwise it is stopped and the old runtime started again, by
 *   the launcher itself, whatever the installer does.
 */
import { createHash, type KeyObject } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { commandRule, Json, type ControlRequest, type ControlResponse } from '@fnloom/core';
import { z } from 'zod';
import { forkSandboxed } from '../../packages/hub/src/updates/sandbox.ts';
import { readCurrent, runtimeLaunch, runtimesDir, writeCurrent, type RuntimeLaunch } from '../../packages/hub/src/updates/stage.ts';
import { loadControlPublicKey, verifyToken } from '../../packages/hub/src/updates/tokens.ts';
import { callControl, controlAddress, serveControl } from '../../packages/hub/src/updates/wire.ts';
import { join } from 'node:path';

/** The hub process the launcher runs, and how to replace it. */
export interface HubSlot {
  /** The version running now and its runtime (undefined: the launcher's own). */
  readonly current: { readonly version: string; readonly launch: RuntimeLaunch | undefined };
  /** Where the hub running now serves its control channel. */
  readonly controlPath: string;
  /** Stop the hub (and wait for it). */
  stop(): Promise<void>;
  /** Start a hub from a runtime (undefined: the launcher's own) with a new control address. */
  start(launch: RuntimeLaunch | undefined, version: string): Promise<void>;
  /** Wait until the hub answers `/readyz`, or the time runs out, or it exits. */
  ready(timeout: number): Promise<boolean>;
}

/** What the launcher's control is made with. */
export interface LauncherOptions {
  readonly data: string;
  readonly slot: HubSlot;
  readonly log: (event: string, fields?: Record<string, unknown>) => void;
  readonly clock?: () => number;
  /** The version of this package's own hub (default: the version the slot runs when the launcher starts). */
  readonly ownVersion?: string;
  /** The Node.js to run installers with (default: the launcher's). */
  readonly node?: string;
}

/** How a brief stop went. */
interface Swapped {
  readonly ok: boolean;
  readonly version?: string;
  readonly reason?: string;
  readonly restored?: boolean;
}

/** A running installer. */
interface Running {
  readonly update: string;
  readonly token: string;
  readonly file: string;
  readonly dir: string;
  child: ChildProcess;
  restarts: number;
  done: boolean;
}

/** The launcher's control channel and the installers it runs. */
export class LauncherControl {
  readonly #o: LauncherOptions;
  readonly #clock: () => number;
  #server: { readonly address: string; close(): Promise<void> } | undefined;
  #key: KeyObject | undefined;
  readonly #running = new Map<string, Running>();
  readonly #done = new Map<string, Json>();
  #swapping: Promise<unknown> = Promise.resolve();
  readonly #own: string;

  constructor(options: LauncherOptions) {
    this.#o = options;
    this.#clock = options.clock ?? Date.now;
    this.#own = options.ownVersion ?? options.slot.current.version;
  }

  /** Where it listens (once started). */
  get address(): string {
    if (this.#server === undefined) throw new Error('the launcher control is not started');
    return this.#server.address;
  }

  /** A new address for it, to give the hub before the hub starts. */
  static address(data: string): string {
    return controlAddress(data, 'launcher');
  }

  async start(address: string = LauncherControl.address(this.#o.data)): Promise<void> {
    this.#server = await serveControl(address, (request) => this.handle(request));
  }

  async stop(): Promise<void> {
    for (const running of this.#running.values()) { running.done = true; running.child.kill(); }
    await this.#server?.close();
  }

  /** Whether an installer for this update is still running. */
  running(update: string): boolean {
    const running = this.#running.get(update);
    return running !== undefined && !running.done;
  }

  #publicKey(): KeyObject {
    this.#key ??= loadControlPublicKey(this.#o.data);
    return this.#key;
  }

  /** Answer one request on the launcher's channel. */
  async handle(request: ControlRequest): Promise<ControlResponse> {
    const fail = (code: string, message: string): ControlResponse => ({ id: request.id, ok: false, error: { code, message } });
    const rule = commandRule(request.command);
    if (rule?.endpoint !== 'launcher') return fail('UNKNOWN_COMMAND', `the launcher has no command ${request.command}`);
    let key: KeyObject;
    try { key = this.#publicKey(); } catch { return fail('NOT_READY', 'no hub has made its control key yet'); }
    const verified = verifyToken(key, request.token, this.#clock());
    if (!verified.ok) return fail('FORBIDDEN', verified.why);
    if (!verified.claims.caps.includes(rule.capability)) return fail('FORBIDDEN', `this installer may not ${request.command}`);
    const doneKey = request.key === undefined ? undefined : `${verified.claims.update}|${request.key}`;
    if (doneKey !== undefined && this.#done.has(doneKey)) return { id: request.id, ok: true, result: this.#done.get(doneKey) ?? null };
    if (request.dryRun && rule.mutates) return { id: request.id, ok: true, result: { dryRun: true, would: request.command, args: request.args } };
    try {
      const result = Json.parse(JSON.parse(JSON.stringify(await this.#run(request.command, request.args, verified.claims.update, request.token) ?? null)));
      if (doneKey !== undefined) this.#done.set(doneKey, result);
      this.#o.log('launcher.control', { command: request.command, update: verified.claims.update });
      return { id: request.id, ok: true, result };
    } catch (error) {
      return fail('FAILED', error instanceof Error ? error.message : String(error));
    }
  }

  async #run(command: string, args: Readonly<Record<string, Json>>, update: string, token: string): Promise<unknown> {
    const slot = this.#o.slot;
    switch (command) {
      case 'launcher.instances': return [{ id: 'active', version: slot.current.version, control: slot.controlPath }];
      case 'instance.ready': return { ready: await slot.ready(Number(args['timeout'] ?? 1_000)) };
      case 'updater.run': {
        if (args['update'] !== update) throw new Error('the token is for another update');
        const file = typeof args['file'] === 'string' ? args['file'] : '';
        const sha512 = createHash('sha512').update(readFileSync(file)).digest('base64');
        if (sha512 !== args['sha512']) throw new Error('the installer is not the one the release notes name');
        this.#launch({ update, token, file, dir: typeof args['dir'] === 'string' ? args['dir'] : '', restarts: 0, done: false });
        return { started: true };
      }
      case 'instance.start': {
        const runtime = typeof args['runtime'] === 'string' ? args['runtime'] : '';
        const version = typeof args['version'] === 'string' ? args['version'] : '';
        const launch = runtime === '' ? undefined : runtimeLaunch(runtime, this.#o.node);
        if (launch !== undefined && launch.version !== version) throw new Error(`the runtime at ${runtime} is ${launch.version}, not ${version}`);
        return this.#swap(launch, version, Number(args['start'] ?? 600_000) + Number(args['ready'] ?? 120_000));
      }
      case 'instance.stop': await slot.stop(); return { stopped: true };
      case 'runtime.current': {
        const version = typeof args['version'] === 'string' ? args['version'] : '';
        if (slot.current.version !== version || slot.current.launch === undefined) throw new Error(`${version} isn't the version running`);
        const before = readCurrent(this.#o.data);
        const path = join(runtimesDir(this.#o.data), version);
        const { manifestSha256 } = z.object({ manifestSha256: z.string() }).parse(JSON.parse(readFileSync(join(path, '.verified'), 'utf8')));
        writeCurrent(this.#o.data, {
          version, path, manifestSha256, since: this.#clock(),
          previous: before === undefined ? { version: this.#own, path: '' } : { version: before.version, path: before.path },
        });
        return { version };
      }
      case 'runtime.rollback': {
        const current = readCurrent(this.#o.data);
        if (current?.previous === undefined) throw new Error('there is no earlier version to go back to');
        const { previous } = current;
        const launch = previous.path === '' ? undefined : runtimeLaunch(previous.path, this.#o.node);
        const swapped = await this.#swap(launch, previous.version, 600_000);
        if (swapped.ok) writeCurrent(this.#o.data, { version: previous.version, path: previous.path, manifestSha256: '', since: this.#clock(), previous: { version: current.version, path: current.path } });
        const finish = swapped.ok ? { state: 'done', outcome: `Went back to ${previous.version}.` } : { state: 'failed', outcome: `Couldn't go back to ${previous.version}: ${swapped.reason ?? ''}` };
        await callControl(slot.controlPath, { id: 'rollback', token, command: 'update.finish', args: finish }).catch(() => undefined);
        return swapped;
      }
      default: throw new Error(`${command} isn't served here yet`);
    }
  }

  /** The brief stop: stop the hub, start the other runtime, keep it only once it is ready; else start the old one again. */
  #swap(launch: RuntimeLaunch | undefined, version: string, timeout: number): Promise<Swapped> {
    const swap = async (): Promise<Swapped> => {
      const slot = this.#o.slot;
      const before = slot.current;
      this.#o.log('launcher.swap', { from: before.version, to: version });
      await slot.stop();
      let reason: string;
      try {
        await slot.start(launch, version);
        if (await slot.ready(timeout)) return { ok: true, version };
        reason = `it wasn't ready within ${String(Math.round(timeout / 1000))} seconds or it stopped`;
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error);
      }
      this.#o.log('launcher.swap.failed', { to: version, reason });
      await slot.stop();
      await slot.start(before.launch, before.version);
      const back = await slot.ready(timeout);
      return { ok: false, reason, restored: back };
    };
    const next = this.#swapping.then(swap, swap);
    this.#swapping = next.catch(() => undefined);
    return next;
  }

  /** Start (or restart, to resume) an installer. */
  #launch(running: Omit<Running, 'child'>, resume = false): void {
    const child = forkSandboxed(running.file, { dir: running.dir, ...(this.#o.node === undefined ? {} : { node: this.#o.node }) });
    const entry: Running = { ...running, child };
    this.#running.set(running.update, entry);
    child.stderr?.on('data', (chunk: Buffer) => { this.#o.log('launcher.updater.output', { update: running.update, line: chunk.toString().trim().slice(0, 500) }); });
    child.on('message', (message: { type?: string; id?: string; to?: string; command?: string; args?: Record<string, Json>; key?: string; dryRun?: boolean; token?: string; state?: string }) => {
      if (message.type === 'fnloom.updater.done') { entry.done = true; this.#o.log('launcher.updater.done', { update: running.update, state: message.state }); return; }
      if (message.type !== 'fnloom.control' || message.id === undefined || message.command === undefined) return;
      const request = { id: message.id, token: message.token ?? '', command: message.command, args: message.args ?? {}, dryRun: message.dryRun === true, ...(message.key === undefined ? {} : { key: message.key }) };
      const answer = message.to === 'launcher'
        ? this.handle(request)
        : callControl(this.#o.slot.controlPath, request, 120_000).then((result): ControlResponse => ({ id: request.id, ok: true, result }), (error: unknown): ControlResponse => ({
          id: request.id, ok: false, error: { code: typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'FAILED', message: error instanceof Error ? error.message : String(error) },
        }));
      void answer.then((response) => { if (child.connected) child.send({ type: 'fnloom.control.result', ...response }); });
    });
    child.on('exit', (code) => {
      if (entry.done) return;
      this.#o.log('launcher.updater.stopped', { update: running.update, code, restarts: entry.restarts });
      if (entry.restarts < 1) {
        this.#launch({ ...running, restarts: entry.restarts + 1 }, true);
        return;
      }
      entry.done = true;
      void callControl(this.#o.slot.controlPath, { id: 'gone', token: running.token, command: 'update.finish', args: { state: 'interrupted', outcome: 'The installer stopped twice, so the update was stopped. fnloom carries on as it was.' } }).catch(() => undefined);
    });
    child.send({ type: 'fnloom.updater.start', token: running.token, dir: running.dir, resume });
  }
}
