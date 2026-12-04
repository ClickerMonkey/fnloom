/**
 * Building a release's installer and checker: `updater-<version>.mjs` (the default updater from `@fnloom/updater`, with
 * the version built in) and `check-<version>.mjs` (the compatibility checker alone, for the "Check compatibility" button,
 * system authors and CI). Each is one ES module with no imports left, so it runs with Node's permission model reading
 * only itself. The manifest lists both with their hashes (`manifest.ts`); hubs run them only after checking them.
 *
 * `npx tsx scripts/release/updater.ts --out .release [--version <x.y.z>]`
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const SRC = fileURLToPath(new URL('../../packages/updater/src/', import.meta.url));

/** Bundle the updater and the checker for a version into a folder; returns their paths. */
export async function buildUpdater(out: string, version: string): Promise<{ readonly updater: string; readonly checker: string }> {
  mkdirSync(out, { recursive: true });
  const common = { bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: true, legalComments: 'none', logLevel: 'error' } as const;
  const updater = join(out, 'updater.mjs');
  const checker = join(out, 'check.mjs');
  await build({ ...common, entryPoints: [join(SRC, 'main.ts')], outfile: updater, define: { FNLOOM_UPDATER_VERSION: JSON.stringify(version) } });
  await build({ ...common, entryPoints: [join(SRC, 'check-main.ts')], outfile: checker });
  return { updater, checker };
}

if (process.argv[1]?.endsWith('updater.ts') === true) {
  const args = process.argv.slice(2);
  const value = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const { releaseConfig } = await import('./config.ts');
  const built = await buildUpdater(value('--out') ?? '.release', value('--version') ?? releaseConfig().version);
  console.info(`wrote ${built.updater} and ${built.checker}`);
}
