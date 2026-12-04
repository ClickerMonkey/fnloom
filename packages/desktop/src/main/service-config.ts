/**
 * The background service's config file (`<profile>/service/config.json`): what the app writes and the service's
 * program (`service/runner.ts`) reads at each start of the hub. The operating system's definition of the service
 * (`background.ts`) only names the program and this file, so changing a folder or the port never re-registers it.
 */
import type { Runtime } from './local-hub.ts';

/**
 * How recently the service's program must have written its pid file to count as running, in ms. It writes it every
 * 5 seconds; a pid file older than this is left from a run that ended without cleaning up (a crash, a power cut), and
 * its pid may be another process's by now.
 */
export const PID_FRESH = 20_000;

export interface ServiceConfig {
  /** The app's version, so an update changes the file and the service restarts on the new hub. */
  readonly version: string;
  /**
   * The Node.js and CLI to run; `beside-executable` when they move with each start (a Linux AppImage, mounted at a
   * new folder every time): then they are in the `resources` folder beside the program's own executable.
   */
  readonly runtime: Runtime | 'beside-executable';
  readonly port: number;
  /** The hub's data folder. */
  readonly data: string;
  /** The folder the fs system serves. */
  readonly root: string;
  /** Whether phones and other computers on this network may reach it. */
  readonly network: boolean;
  /** The hub's log: the same file the app's log view shows. */
  readonly log: string;
  /** The file whose appearance asks the service to stop. */
  readonly stopFile: string;
  /** The file that holds the service's process id while it runs. */
  readonly pidFile: string;
}

/** Check a config file's contents; throws when something is missing. */
export function parseServiceConfig(value: unknown): ServiceConfig {
  const v = (value ?? {}) as Record<string, unknown>;
  const text = (key: string): string => {
    const found = v[key];
    if (typeof found !== 'string' || found === '') { throw new Error(`the service config has no ${key}`); }
    return found;
  };
  const runtime = v['runtime'];
  let parsedRuntime: ServiceConfig['runtime'];
  if (runtime === 'beside-executable') {
    parsedRuntime = runtime;
  } else {
    const r = (runtime ?? {}) as Record<string, unknown>;
    if (typeof r['node'] !== 'string' || typeof r['cli'] !== 'string' || !Array.isArray(r['path'])) { throw new Error('the service config has no runtime'); }
    parsedRuntime = { node: r['node'], cli: r['cli'], path: r['path'].filter((part): part is string => typeof part === 'string') };
  }
  const port = v['port'];
  if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port >= 65536) { throw new Error('the service config has no port'); }
  return {
    version: text('version'), runtime: parsedRuntime, port, data: text('data'), root: text('root'),
    network: v['network'] !== false, log: text('log'), stopFile: text('stopFile'), pidFile: text('pidFile'),
  };
}
