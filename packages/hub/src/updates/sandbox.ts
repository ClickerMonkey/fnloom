/**
 * Running release code (an updater, a checker) in its own Node.js process with Node's permission model: it may read
 * only its own file (and its update folder), write only that folder, and start no processes, workers or addons. Its
 * one way out is the IPC channel to whoever started it. The permission model is a seatbelt, not the boundary: the
 * signature on the code and the capability token on every command are.
 */
import { fork, type ChildProcess } from 'node:child_process';
import type { CheckFacts, CheckReport, ProbeAnswer, Probe, SystemFacts } from '@fnloom/core';

/** Node's flags for a sandboxed script. */
export function sandboxFlags(file: string, dir?: string): string[] {
  return ['--permission', `--allow-fs-read=${file}`, ...(dir === undefined ? [] : [`--allow-fs-read=${dir}`, `--allow-fs-write=${dir}`])];
}

/** Start a sandboxed script with an IPC channel. */
export function forkSandboxed(file: string, options: { readonly dir?: string; readonly node?: string; readonly cwd?: string } = {}): ChildProcess {
  return fork(file, [], {
    execArgv: sandboxFlags(file, options.dir), ...(options.node === undefined ? {} : { execPath: options.node }), ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    // nothing of the hub's environment (its secrets) reaches release code
    env: { NODE_OPTIONS: '' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json',
  });
}

/** What a checker run is given. */
export interface CheckerInput {
  readonly facts: CheckFacts;
  readonly target: unknown;
  /** Answers the probes it asks for (the hub runs them, never the checker). */
  readonly answer: (probes: readonly Probe[]) => Promise<ProbeAnswer[]>;
  readonly timeout?: number;
}

/** Run a verified checker on this hub's facts; a crash or a timeout is itself the report's answer. */
export function runChecker(file: string, input: CheckerInput): Promise<CheckReport> {
  return new Promise((resolve, reject) => {
    const child = forkSandboxed(file);
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => { child.kill(); reject(new Error("The check didn't finish in time.")); }, input.timeout ?? 30_000);
    child.on('message', (message: { type?: string; probes?: Probe[]; report?: CheckReport }) => {
      if (message.type === 'probes') {
        input.answer(message.probes ?? []).then((answers) => child.send({ type: 'answers', answers }), (error: unknown) => { child.kill(); reject(error instanceof Error ? error : new Error(String(error))); });
      } else if (message.type === 'report' && message.report !== undefined) {
        clearTimeout(timer);
        resolve(message.report);
      }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`The check didn't finish (it stopped with ${String(code)}${stderr === '' ? '' : `: ${stderr.trim().split('\n').slice(-3).join(' ')}`}).`)); });
    child.send({ type: 'facts', facts: input.facts, target: input.target });
  });
}

/** Run a verified checker on one system (no hub). */
export function runSystemCheck(file: string, system: SystemFacts, target: unknown, timeout = 30_000): Promise<CheckReport> {
  return new Promise((resolve, reject) => {
    const child = forkSandboxed(file);
    const timer = setTimeout(() => { child.kill(); reject(new Error("The check didn't finish in time.")); }, timeout);
    child.on('message', (message: { type?: string; report?: CheckReport }) => {
      if (message.type === 'report' && message.report !== undefined) { clearTimeout(timer); resolve(message.report); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`The check didn't finish (it stopped with ${String(code)}).`)); });
    child.send({ type: 'system', system, target });
  });
}
