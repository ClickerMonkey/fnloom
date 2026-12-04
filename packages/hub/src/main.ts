#!/usr/bin/env node
/**
 * The hub process (`npm run dev` starts it with `tsx watch`). Values in `.env` (in the working folder) fill in what
 * the environment doesn't set; the extensions `FNLOOM_EXTENSIONS` names are loaded from the hub's node_modules (none
 * when it is empty); then the hub starts with every module from `boot/modules.ts` and stops on Ctrl+C (SIGINT),
 * SIGTERM or Ctrl+Break (SIGBREAK). A failed start is logged and exits with status 1. Started with an IPC channel, it
 * holds and resumes taking work when its parent asks (`updates/intake.ts`).
 */
import { loadEnv } from '@ayepi/env/load';
import { logger } from '@ayepi/log';
import { HUB_SETTINGS, parseHubSettings } from './boot/env.ts';
import { HUB_PACKAGE_DIR } from './boot/info.ts';
import { hubModules } from './boot/modules.ts';
import { startHub } from './boot/start.ts';
import { loadExtensions } from './extensions/load.ts';
import { listenForIntake } from './updates/intake.ts';

const values = { ...loadEnv({ files: ['.env'] }), ...process.env };
HUB_SETTINGS.set(values);
/** The same values as text, for the extensions' settings. */
const texts = Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (typeof value === 'string' ? [[key, value]] : [])));

try {
  const settings = parseHubSettings();
  const hubKeys = new Set(HUB_SETTINGS.describe().flatMap((field) => field.vars));
  const extensions = await loadExtensions(settings.extensionsEnv.FNLOOM_EXTENSIONS, HUB_PACKAGE_DIR, { env: texts, hubKeys, now: Date.now(), log: logger });
  // a parent process (the launcher, an update) may ask this hub to stop taking work, take it again, or take over
  const intake = listenForIntake(process, logger);
  await startHub({ modules: hubModules(), signals: true, settings, extensions, onIntake: (bound) => { intake.bind(bound); } });
} catch (error) {
  console.error('hub.start.failed', error);
  process.exitCode = 1;
}
