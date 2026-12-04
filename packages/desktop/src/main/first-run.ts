/**
 * The first start of this computer's hub: before it, the app asks once where the fs system works, with the usual
 * folder (`Documents/fnloom`) filled in. The answer is kept in the settings (`local.root`, `local.rootAsked`), so it is
 * never asked again; the start page's "Change" link changes it later.
 */
import { resolve } from 'node:path';
import type { Settings } from './settings.ts';

/**
 * Whether to ask before starting the hub: not when it was asked before, a folder is already chosen, the hub started
 * before (a version that didn't ask kept its port), or `FNLOOM_DESKTOP_ROOT` names the folder.
 */
export function shouldAskRoot(local: Settings['local'], env: Readonly<Record<string, string | undefined>>): boolean {
  if (local.rootAsked === true || local.root !== undefined || local.port !== undefined) { return false; }
  const forced = env['FNLOOM_DESKTOP_ROOT'];
  return forced === undefined || forced === '';
}

/** The settings with the folder the person chose (or accepted) kept, and the question marked as asked. */
export function rememberRoot(settings: Settings, folder: string): Settings {
  return { ...settings, local: { ...settings.local, root: resolve(folder), rootAsked: true } };
}
