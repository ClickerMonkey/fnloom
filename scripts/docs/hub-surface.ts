/**
 * Writes `docs/reference/hub-surface.md` from the code (`surface-doc.ts`): the system link, the hub's own fns and the
 * web API. With `--check` it writes nothing and fails when the file is stale, so `npm run check` breaks until a change
 * to the hub's surface is in the reference.
 *
 * Run: npm run docs:hub-surface   (check: npm run docs:hub-surface -- --check)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { GuideProblems } from './compose.ts';
import { isCurrent } from './guide.ts';
import { buildHubSurface, HUB_SURFACE_FILE } from './surface-doc.ts';

/** Build the reference, or list what stops it and exit. */
async function build(): Promise<string> {
  try {
    return await buildHubSurface();
  } catch (error) {
    if (!(error instanceof GuideProblems)) { throw error; }
    console.error('docs.hubSurface.problems', { problems: error.problems });
    process.exit(1);
  }
}

const text = await build();
const current = isCurrent(HUB_SURFACE_FILE, text);
if (process.argv.includes('--check')) {
  if (!current) {
    console.error('docs.hubSurface.stale', { file: HUB_SURFACE_FILE, fix: 'npm run docs:hub-surface' });
    process.exit(1);
  }
} else if (!current) {
  mkdirSync(dirname(HUB_SURFACE_FILE), { recursive: true });
  writeFileSync(HUB_SURFACE_FILE, text);
  console.info('docs.hubSurface.written', { file: HUB_SURFACE_FILE, characters: text.length });
}
