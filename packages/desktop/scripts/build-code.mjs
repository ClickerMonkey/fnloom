/**
 * Builds the app's code into `dist/` with esbuild:
 *
 *   dist/main.js          the main process (CommonJS; electron and electron-updater stay outside the bundle)
 *   dist/service-runner.js  the background service's program (`src/service/runner.ts`), run on the hub's Node.js
 *   dist/preload.js       the window's bridge (sandboxed, so one file with only electron outside)
 *   dist/launcher/        the start page: index.html, launcher.css, launcher.js and the mark
 *   dist/assets/          the window, notification and tray icons
 *   dist/build-info.json  only when FNLOOM_DESKTOP_BUILD_INFO names one (the packaging script writes it)
 */
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'launcher'), { recursive: true });

const common = { bundle: true, sourcemap: 'linked', logLevel: 'warning', target: 'node22' };
await build({ ...common, entryPoints: [join(root, 'src', 'main', 'main.ts')], outfile: join(dist, 'main.js'), platform: 'node', format: 'cjs', external: ['electron', 'electron-updater'] });
// the background service's program runs on the hub's own Node.js, outside Electron: nothing outside the bundle
await build({ ...common, sourcemap: false, entryPoints: [join(root, 'src', 'service', 'runner.ts')], outfile: join(dist, 'service-runner.js'), platform: 'node', format: 'cjs' });
await build({ ...common, entryPoints: [join(root, 'src', 'preload', 'preload.ts')], outfile: join(dist, 'preload.js'), platform: 'node', format: 'cjs', external: ['electron'] });
await build({ ...common, entryPoints: [join(root, 'src', 'launcher', 'launcher.ts')], outfile: join(dist, 'launcher', 'launcher.js'), platform: 'browser', format: 'iife', target: 'chrome130' });

cpSync(join(root, 'src', 'launcher', 'index.html'), join(dist, 'launcher', 'index.html'));
cpSync(join(root, 'src', 'launcher', 'launcher.css'), join(dist, 'launcher', 'launcher.css'));
cpSync(join(root, 'build', 'mark.svg'), join(dist, 'launcher', 'mark.svg'));
cpSync(join(root, 'build', 'assets'), join(dist, 'assets'), { recursive: true });
console.info('desktop.code.built', { dist });
