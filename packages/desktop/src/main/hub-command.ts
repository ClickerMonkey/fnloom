/**
 * The command that runs the hub on this computer, shared by the two ways it runs: started by the app
 * (`local-hub.ts`) and kept running in the background by the service (`service/runner.ts`).
 */

/** How long the hub and each system may take to start (`FNLOOM_DEV_START_TIMEOUT`), in ms. */
export const START_PATIENCE = 240_000;

export interface HubCommandOptions {
  readonly cli: string;
  readonly port: number;
  readonly data: string;
  readonly root: string;
}

/** The arguments after the Node.js executable: `<cli> start --port <p> --data <data> --root <root>`. */
export function hubArgs(options: HubCommandOptions): string[] {
  return [options.cli, 'start', '--port', String(options.port), '--data', options.data, '--root', options.root];
}

/**
 * The hub's environment: this one, with the runtime's folders first on PATH (so `npm` is the runtime's own), never
 * as Electron, no colors, time to compile on a first start, and kept to this computer when `network` is false.
 */
export function hubEnv(base: Readonly<Record<string, string | undefined>>, runtimePath: readonly string[], platform: NodeJS.Platform, network: boolean): Record<string, string> {
  const separator = platform === 'win32' ? ';' : ':';
  const pathKey = Object.keys(base).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) { if (value !== undefined) { env[key] = value; } }
  env[pathKey] = [...runtimePath, base[pathKey] ?? ''].filter((part) => part !== '').join(separator);
  // the hub runs as plain Node.js, never as Electron
  delete env['ELECTRON_RUN_AS_NODE'];
  env['FORCE_COLOR'] = '0';
  // a first start on a busy computer compiles the hub's code before it answers: give it time rather than restart it
  env['FNLOOM_DEV_START_TIMEOUT'] ??= String(START_PATIENCE);
  env['FNLOOM_DEV_CHECK_MISSES'] ??= '24';
  if (network) { delete env['FNLOOM_HOST']; } else { env['FNLOOM_HOST'] = '127.0.0.1'; }
  return env;
}
