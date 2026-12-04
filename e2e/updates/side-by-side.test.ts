/**
 * Two hubs side by side on one data folder (`npm run test:updates`): the foundations an update that starts the new
 * version beside the old one stands on. Two real hub processes (`hub-process.ts`) share one SQLite file, ports above
 * 4600 and a temporary folder; the test proves:
 *
 * - each occurrence of a scheduled job fires once, on one hub, across both;
 * - each queued run is taken and run once, whichever hub queued it;
 * - live events cross: a window on one hub sees runs the other hub ran;
 * - a hub asked to hold (over IPC, as the launcher will) stops taking work: its runs and job firings go to the other.
 *
 * It needs no model and no network beyond the two local ports.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QualifiedName, type RunId } from '@fnloom/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { signIn, waitFor, settle, type SignedIn } from '../../scripts/hub-client.ts';
import { clientInfo, finished, SessionWatch } from '../../scripts/session.ts';

const SCRIPT = fileURLToPath(new URL('./hub-process.ts', import.meta.url));
const PORTS = { a: 4611, b: 4612 } as const;
const ADMIN = { email: 'side-by-side@example.com', password: 'side-by-side-password' };
const COUNT = QualifiedName.parse('hub/test_count');

/** A hub process and what it said when it was ready. */
interface Hub {
  readonly name: 'a' | 'b';
  readonly child: ChildProcess;
  readonly pid: number;
  readonly url: string;
}

const data = mkdtempSync(join(tmpdir(), 'fnloom-side-by-side-'));
const log = join(data, 'processes.log');
const hubs: Hub[] = [];

/** Start one hub on the shared folder and wait until it says it is ready. */
async function startHubProcess(name: 'a' | 'b'): Promise<Hub> {
  const port = PORTS[name];
  const child = fork(SCRIPT, [], {
    execArgv: ['--import', 'tsx'],
    env: {
      ...process.env,
      FNLOOM_DATA: data, FNLOOM_PORT: String(port), FNLOOM_HOST: '127.0.0.1', FNLOOM_URL: `http://127.0.0.1:${String(port)}`,
      FNLOOM_ADMIN_EMAIL: ADMIN.email, FNLOOM_ADMIN_PASSWORD: ADMIN.password, FNLOOM_HTTPS: 'false', FNLOOM_LOG_FILES: 'false',
      FNLOOM_EXTENSIONS: '', FNLOOM_HUB_LEASE: '6000',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk: Buffer) => { appendFileSync(log, `${name} ${chunk.toString()}`); });
  const ready = await new Promise<{ pid: number }>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`hub ${name} didn't start; see ${log}`)); }, 120_000);
    child.on('message', (message: { type?: string; pid?: number }) => {
      if (message.type === 'ready' && message.pid !== undefined) { clearTimeout(timer); resolve({ pid: message.pid }); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`hub ${name} exited with ${String(code)}; see ${log}`)); });
  });
  const hub = { name, child, pid: ready.pid, url: `http://127.0.0.1:${String(port)}` };
  hubs.push(hub);
  return hub;
}

/** Ask a hub to hold or resume, and wait for its answer. */
function intake(hub: Hub, action: 'hold' | 'resume'): Promise<boolean> {
  return new Promise((resolve) => {
    const listen = (message: { type?: string; held?: boolean }): void => {
      if (message.type !== 'fnloom.intake') return;
      hub.child.off('message', listen);
      resolve(message.held === true);
    };
    hub.child.on('message', listen);
    hub.child.send({ type: 'fnloom.intake', action });
  });
}

/** A trace line: which process, when, and the job's key or the run's id. */
const Trace = z.object({ pid: z.number(), at: z.number(), key: z.string().default(''), run: z.string().default('') });

/** The trace lines one of the logs holds. */
function traces(file: 'jobs.log' | 'runs.log'): Array<z.infer<typeof Trace>> {
  const path = join(data, 'side-by-side', file);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter((line) => line !== '').map((line) => Trace.parse(JSON.parse(line)));
}

let a: Hub;
let b: Hub;
let onA: SignedIn;
let onB: SignedIn;

beforeAll(async () => {
  // a first, so the admin is made once; b opens the same database, keys and files
  a = await startHubProcess('a');
  b = await startHubProcess('b');
  onA = await signIn(a.url, ADMIN);
  onB = await signIn(b.url, ADMIN);
  await settle(onB);
}, 300_000);

afterAll(async () => {
  onA.close();
  onB.close();
  await Promise.all(hubs.map((hub) => new Promise<void>((resolve) => {
    if (hub.child.exitCode !== null) { resolve(); return; }
    const timer = setTimeout(() => { hub.child.kill(); resolve(); }, 30_000);
    hub.child.once('exit', () => { clearTimeout(timer); resolve(); });
    hub.child.send({ type: 'stop' });
  })));
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 60_000);

/** Run `test_count` `n` times through one hub's API in a session, and wait until a window on `watcher` saw each finish. */
async function countRuns(through: SignedIn, watch: SessionWatch, n: number): Promise<RunId[]> {
  const runs: RunId[] = [];
  for (let i = 0; i < n; i += 1) {
    const started = await through.hub.call('invoke', { session: watch.session, fn: COUNT, args: {}, client: clientInfo() }, { transport: 'http' });
    runs.push(started.run);
  }
  for (const run of runs) await watch.next('run', (event) => event.run === run && finished(event.update), 60_000);
  return runs;
}

describe('two hubs on one data folder', { timeout: 180_000 }, () => {
  it('fire each scheduled job occurrence once, across both hubs', async () => {
    await waitFor('six job firings', async () => (traces('jobs.log').length >= 6 ? true : undefined), { timeout: 60_000, every: 500 });
    const fired = traces('jobs.log');
    const keys = fired.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    // every two seconds, aligned to the clock
    for (const key of keys) expect(Number(key.split(':').at(-1)) % 2_000).toBe(0);
    console.info('side-by-side: job firings by process', countBy(fired.map((entry) => (entry.pid === a.pid ? 'a' : 'b'))));
  });

  it('take each queued run once, and a window on one hub sees the runs the other ran', async () => {
    const session = await onA.hub.call('createSession', { title: 'side by side' });
    // the window is on hub b; the runs are queued through hub a
    const watch = new SessionWatch(onB, session.id);
    await settle(onB);
    const runs = await countRuns(onA, watch, 12);
    const ran = traces('runs.log');
    const ids = ran.map((entry) => entry.run);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...runs].sort());
    const byHub = countBy(ran.map((entry) => (entry.pid === a.pid ? 'a' : 'b')));
    console.info('side-by-side: runs by process', byHub);
    // b's window saw every run finish, including those hub a ran (their events crossed)
    for (const run of runs) expect(watch.of('run').some((event) => event.run === run && finished(event.update))).toBe(true);
    watch.stop();
  });

  it('stop taking work on a hub asked to hold: its runs and job firings go to the other', async () => {
    expect(await intake(b, 'hold')).toBe(true);
    const heldAt = Date.now();
    const session = await onB.hub.call('createSession', { title: 'held' });
    const watch = new SessionWatch(onB, session.id);
    await settle(onB);
    // queued through the holding hub: hub a takes every one, and b's window sees them finish
    const before = traces('runs.log').length;
    const runs = await countRuns(onB, watch, 6);
    const ran = traces('runs.log').slice(before);
    expect(ran.map((entry) => entry.run).sort()).toEqual([...runs].sort());
    expect(ran.every((entry) => entry.pid === a.pid)).toBe(true);
    // job firings after the hold (and the one that may have been running at it) are all hub a's
    await waitFor('three job firings after the hold', async () => (traces('jobs.log').filter((entry) => entry.at > heldAt + 2_500).length >= 3 ? true : undefined), { timeout: 30_000, every: 500 });
    const after = traces('jobs.log').filter((entry) => entry.at > heldAt + 2_500);
    expect(after.every((entry) => entry.pid === a.pid)).toBe(true);
    const keys = traces('jobs.log').map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    console.info('side-by-side: after the hold', { runs: countBy(ran.map((entry) => (entry.pid === a.pid ? 'a' : 'b'))), jobs: countBy(after.map((entry) => (entry.pid === a.pid ? 'a' : 'b'))) });
    expect(await intake(b, 'resume')).toBe(false);
    watch.stop();
  });

  it('the other way round: hub a holds, hub b takes the runs queued through a, and a\'s window sees them', async () => {
    expect(await intake(a, 'hold')).toBe(true);
    const session = await onA.hub.call('createSession', { title: 'held the other way' });
    const watch = new SessionWatch(onA, session.id);
    await settle(onA);
    const before = traces('runs.log').length;
    const runs = await countRuns(onA, watch, 6);
    const ran = traces('runs.log').slice(before);
    expect(ran.map((entry) => entry.run).sort()).toEqual([...runs].sort());
    expect(ran.every((entry) => entry.pid === b.pid)).toBe(true);
    const ids = traces('runs.log').map((entry) => entry.run);
    expect(new Set(ids).size).toBe(ids.length);
    console.info('side-by-side: hub a holding', { runs: countBy(ran.map((entry) => (entry.pid === a.pid ? 'a' : 'b'))) });
    expect(await intake(a, 'resume')).toBe(false);
    watch.stop();
  });
});

/** How many of each. */
function countBy(values: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const value of values) out[value] = (out[value] ?? 0) + 1;
  return out;
}
