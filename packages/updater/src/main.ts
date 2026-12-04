/**
 * The entry `scripts/release/updater.ts` bundles into `updater-<version>.mjs`: the default updater for the version the
 * bundle is built for (`FNLOOM_UPDATER_VERSION`, set at build time), run as a process under the launcher.
 */
import { defaultUpdater } from './index.ts';
import { runUpdaterProcess } from './runner.ts';

declare const FNLOOM_UPDATER_VERSION: string;

runUpdaterProcess(defaultUpdater(FNLOOM_UPDATER_VERSION));
