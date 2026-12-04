/**
 * One hub process for the side-by-side test (`side-by-side.test.ts`): a real hub (every module, the settings from the
 * environment, its data folder shared with the other hub) with a test extension that leaves a trace of what this
 * process did, one JSON line per event, in `<FNLOOM_DATA>/side-by-side/`:
 *
 * - `jobs.log`: each firing of the scheduled job `test.tick` (every 2 s) this process ran, with its key;
 * - `runs.log`: each run of the hub fn `hub/test_count` (a read, so it runs without asking) this process ran.
 *
 * - `slow.log`: the start and end of each run of `hub/test_slow` (it waits `ms`) this process ran.
 *
 * Its parent holds, resumes and activates it over IPC (`updates/intake.ts`), and stops it with `{ type: 'stop' }`.
 * `SIDE_BY_SIDE_PRE_HOST=1` makes it behave as a hub from before hosts (0.8.2): its runs carry no boot and it never
 * says it is alive.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv } from '@ayepi/env/load';
import { READ_TAG } from '@fnloom/core';
import { fn, g } from '@fnloom/sdk';
import { HUB_SETTINGS, hubModules, prepareExtensions, startHub } from '../../packages/hub/src/extend-testing.ts';
import type { HubExtension } from '../../packages/hub/src/extend.ts';
import { listenForIntake } from '../../packages/hub/src/updates/intake.ts';

HUB_SETTINGS.set({ ...loadEnv({ files: [] }), ...process.env });
const settings = (await import('../../packages/hub/src/boot/env.ts')).parseHubSettings();
const traces = join(settings.hubEnv.FNLOOM_DATA, 'side-by-side');
mkdirSync(traces, { recursive: true });
const trace = (file: string, entry: object): void => { appendFileSync(join(traces, file), `${JSON.stringify({ pid: process.pid, at: Date.now(), ...entry })}\n`); };

const count = fn({
  description: 'Count one run for the side-by-side test: it records which hub process ran it.',
  args: g.obj({}), returns: g.obj({ pid: g.num() }),
  examples: [{ args: {}, note: 'Count one.' }],
  tags: [READ_TAG],
});

const slow = fn({
  description: 'A slow run for the side-by-side test: it records when it starts and ends, and which hub process ran it.',
  args: g.obj({ ms: g.num() }), returns: g.obj({ pid: g.num() }),
  examples: [{ args: { ms: 1000 }, note: 'One second.' }],
  tags: [READ_TAG],
});

const sideBySide: HubExtension = {
  name: 'side-by-side', version: '1.0.0',
  jobs: [() => ({ name: 'test.tick', every: 2_000, run: (_signal, info) => { trace('jobs.log', { key: info.key }); return Promise.resolve(); } })],
  hubFns: [{
    name: 'test_count', def: count,
    implement: () => ({ run: (_args, call) => { trace('runs.log', { run: call.run }); return Promise.resolve({ pid: process.pid }); } }),
  }, {
    name: 'test_slow', def: slow,
    implement: () => ({
      run: async ({ ms }, call) => {
        trace('slow.log', { run: call.run, phase: 'start' });
        await new Promise((resolve) => setTimeout(resolve, Number(ms)));
        trace('slow.log', { run: call.run, phase: 'end' });
        return { pid: process.pid };
      },
    }),
  }],
};

const extensions = await prepareExtensions([sideBySide], { env: {}, hubKeys: new Set(), now: Date.now(), log: (await import('@ayepi/log')).logger });
const intake = listenForIntake(process, (await import('@ayepi/log')).logger);
// SIDE_BY_SIDE_PRE_HOST=1: behave as a hub from before hosts (0.8.2): no boot on its runs, never says it is alive
const running = await startHub({
  modules: hubModules(), settings, extensions, signals: true, onIntake: (bound) => { intake.bind(bound); },
  preHost: process.env['SIDE_BY_SIDE_PRE_HOST'] === '1',
});
process.on('message', (message: unknown) => {
  if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'stop') return;
  void running.stop().finally(() => { process.exit(0); });
});
process.send?.({ type: 'ready', boot: running.boot, pid: process.pid, port: running.port });
