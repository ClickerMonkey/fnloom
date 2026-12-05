/**
 * The hub's version and release day, read from its package.json so they have one source. The name people see is the
 * hub's display name (`boot/identity.ts`), never a constant.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const Package = z.object({ version: z.string(), released: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined) });

/** The hub's version and release day. */
export interface HubInfo {
  readonly version: string;
  readonly released?: string;
}

/** Read them from a package.json's contents (a `released` that isn't a day is left out). */
export function hubInfoOf(manifest: unknown): HubInfo {
  const read = Package.parse(manifest);
  return { version: read.version, ...(read.released === undefined ? {} : { released: read.released }) };
}

/** The hub package's folder. */
export const HUB_PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));

/**
 * The hub's version, and the day it was released (`YYYY-MM-DD`, written by `scripts/release/pack.ts`; absent in a
 * checkout). An extension whose license covers releases until a day reads `released`: absent counts as covered.
 */
export const HUB_INFO: HubInfo = hubInfoOf(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')));

/** Build 9: the bundled systems folder (`FNLOOM_BUNDLED_SYSTEMS`), or, when it is empty, the repository's `systems/`. */
export function bundledSystemsDir(setting: string): string {
  return setting === '' ? fileURLToPath(new URL('../../../../systems/', import.meta.url)) : setting;
}
