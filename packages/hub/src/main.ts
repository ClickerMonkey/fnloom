#!/usr/bin/env node
/**
 * The hub process (`npm run dev` starts it with `tsx watch`). Values in `.env` (in the working folder) fill in what
 * the environment doesn't set; the extensions `FNLOOM_EXTENSIONS` names are loaded from the hub's node_modules (none
 * when it is empty); then the hub starts with every module from `boot/modules.ts` and stops on Ctrl+C (SIGINT),
 * SIGTERM or Ctrl+Break (SIGBREAK). A failed start is logged and exits with status 1. Started with an IPC channel, it
 * holds and resumes taking work when its parent asks (`updates/intake.ts`).
 *
 * Started with `worker` (`main.ts worker`), the same entry runs a local worker instead (`workers/worker-main.ts`):
 * the hub's task code without its web server or store, which the launcher keeps beside the hub.
 */
import { loadEnv } from '@ayepi/env/load';

/** The settings a worker reads (`workers/worker-main.ts`); nothing else reaches it. */
const WORKER_KEYS = /^FNLOOM_(DATA|PORT|WORKER_[A-Z_]+)$/;

if (process.argv[2] === 'worker') {
  const { runWorker } = await import('./workers/worker-main.ts');
  // only the worker's own settings: a .env beside it may hold the hub's secrets (a database password), never a worker's
  const values = { ...loadEnv({ files: ['.env'] }), ...process.env };
  runWorker(Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (typeof value === 'string' && WORKER_KEYS.test(key) ? [[key, value]] : []))));
} else {
  await startHubProcess();
}

/** Start the hub (its modules are loaded only here, so a worker never loads them). */
async function startHubProcess(): Promise<void> {
  const { logger } = await import('@ayepi/log');
  const { HUB_SETTINGS, parseHubSettings } = await import('./boot/env.ts');
  const { HUB_INFO, HUB_PACKAGE_DIR } = await import('./boot/info.ts');
  const { HubLicense } = await import('./extensions/hub-license.ts');
  const { hubModules } = await import('./boot/modules.ts');
  const { startHub } = await import('./boot/start.ts');
  const { loadExtensions } = await import('./extensions/load.ts');
  const { listenForIntake } = await import('./updates/intake.ts');
  const values = { ...loadEnv({ files: ['.env'] }), ...process.env };
  HUB_SETTINGS.set(values);
  /** The same values as text, for the extensions' settings. */
  const texts = Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (typeof value === 'string' ? [[key, value]] : [])));
  try {
    const settings = parseHubSettings();
    const hubKeys = new Set(HUB_SETTINGS.describe().flatMap((field) => field.vars));
    // Settings › License: the license entered there, the list of licenses taken back, and the packages installed
    const license = new HubLicense({
      data: settings.hubEnv.FNLOOM_DATA, service: settings.extensionsEnv.FNLOOM_LICENSE_SERVICE, extraKeys: settings.extensionsEnv.FNLOOM_LICENSE_KEYS,
      revocations: settings.extensionsEnv.FNLOOM_LICENSE_REVOCATIONS, version: HUB_INFO.version, log: logger,
    });
    await license.load();
    license.sweep();
    const packages = license.installed().map((one) => ({ name: one.name, version: one.version, ...(one.fnloom === undefined ? {} : { fnloom: one.fnloom }), entry: license.entryOf(one) }));
    const extensions = {
      ...await loadExtensions(settings.extensionsEnv.FNLOOM_EXTENSIONS, HUB_PACKAGE_DIR, { env: texts, hubKeys, now: Date.now(), log: logger, licenses: license }, {
        packages, root: license.home, version: HUB_INFO.version, report: license,
      }),
      license,
    };
    // a parent process (the launcher, an update) may ask this hub to stop taking work, take it again, or take over
    const intake = listenForIntake(process, logger);
    await startHub({ modules: hubModules(), signals: true, settings, extensions, onIntake: (bound) => { intake.bind(bound); } });
  } catch (error) {
    console.error('hub.start.failed', error);
    process.exitCode = 1;
  }
}
