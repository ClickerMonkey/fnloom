/**
 * `npm run desktop:dev`: the desktop app from this repository, with the hub run from the repository's own source
 * (the web app must be built: `npm run build -w @fnloom/web`). It never touches your real hub's data: unless you set
 * them, the app's settings go to `packages/desktop/.dev/profile`, the hub's data to `packages/desktop/.dev/data`,
 * and the folder the fs system serves to `packages/desktop/.dev/files`. Extra arguments go to Electron.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dev = join(root, '.dev');
const env = { ...process.env };
env.FNLOOM_DESKTOP_PROFILE ??= join(dev, 'profile');
env.FNLOOM_DATA ??= join(dev, 'data');
env.FNLOOM_DESKTOP_ROOT ??= join(dev, 'files');
env.FNLOOM_DESKTOP_UPDATES ??= 'off';
delete env.ELECTRON_RUN_AS_NODE;
for (const dir of [env.FNLOOM_DESKTOP_PROFILE, env.FNLOOM_DATA, env.FNLOOM_DESKTOP_ROOT]) { mkdirSync(dir, { recursive: true }); }

if (!existsSync(join(root, '..', 'web', 'dist', 'index.html'))) {
  console.warn('desktop.dev: packages/web/dist is missing; build the web app first (npm run build -w @fnloom/web)');
}

const electron = require('electron');
const child = spawn(electron, [root, ...process.argv.slice(2)], { stdio: 'inherit', env });
child.on('exit', (code) => { process.exit(code ?? 0); });
