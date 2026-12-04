/**
 * `npm run desktop:dist` (`node scripts/dist.mjs [--win|--mac|--linux] [--dir] [--skip-runtime]`): builds the
 * desktop app's installers into `release/`, for this computer's platform unless one is named. Each platform builds
 * on its own kind of machine (a Windows installer on Windows, and so on).
 *
 * 1. the code (`build-code.mjs`) and `dist/build-info.json` (signed or not; where updates come from);
 * 2. the hub's runtime for each architecture (`prepare-runtime.mjs`), from the newest `.release/fnloom-*.tgz`
 *    (`npm run release:pack` makes it) unless `--skip-runtime` reuses the staged one;
 * 3. electron-builder with `electron-builder.config.cjs`, the root package.json's version, and signing switched on
 *    by whatever secrets the environment has (`signing.cjs`). Nothing is published from here: the release workflow
 *    attaches the files to the GitHub release.
 *
 * On macOS it builds two apps, one for Apple silicon (arm64) and one for Intel (x64), each a dmg and a zip.
 *
 * `--dir` makes the unpacked app only, for a quick try or the smoke test: `release/<platform>-unpacked/`, or on macOS
 * `release/mac-arm64/` or `release/mac/` (Intel), for this computer's architecture only.
 * `FNLOOM_DESKTOP_RELEASES=<owner/repo>` changes where installed apps look for updates (fnloom/fnloom).
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(root, '..', '..');
const { values } = parseArgs({ options: {
  win: { type: 'boolean', default: false }, mac: { type: 'boolean', default: false }, linux: { type: 'boolean', default: false },
  dir: { type: 'boolean', default: false }, 'skip-runtime': { type: 'boolean', default: false }, tarball: { type: 'string' },
} });
const platform = values.win ? 'win32' : values.mac ? 'darwin' : values.linux ? 'linux' : process.platform;
const releases = process.env.FNLOOM_DESKTOP_RELEASES ?? 'fnloom/fnloom';
const [owner, repoName] = releases.split('/');
const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;

const { signingFor } = require('./signing.cjs');
const signing = signingFor(platform, process.env);
console.info('desktop.dist', { platform, version, signing: signing.method, releases, dir: values.dir });

execFileSync(process.execPath, [join(root, 'scripts', 'build-code.mjs')], { stdio: 'inherit' });
writeFileSync(join(root, 'dist', 'build-info.json'), `${JSON.stringify({ signed: signing.signed, releases, version, method: signing.method }, null, 2)}\n`);

const hostArch = process.arch === 'arm64' ? 'arm64' : 'x64';
const arches = platform !== 'darwin' ? ['x64'] : values.dir ? [hostArch] : ['arm64', 'x64'];
if (!values['skip-runtime']) {
  for (const arch of arches) {
    execFileSync(process.execPath, [join(root, 'scripts', 'prepare-runtime.mjs'), '--platform', platform, '--arch', arch, ...(values.tarball === undefined ? [] : ['--tarball', values.tarball])], { stdio: 'inherit' });
  }
}

// a workflow passes a secret that isn't set as an empty variable; electron-builder takes an empty CSC_LINK as a
// certificate to import (and fails), so blank ones go, and so does a Mac certificate the build doesn't sign with
for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) {
  if (typeof process.env[name] === 'string' && process.env[name].trim() === '') { delete process.env[name]; }
}
if (platform === 'darwin' && !signing.signed) { delete process.env.CSC_LINK; delete process.env.CSC_KEY_PASSWORD; }
Object.assign(process.env, signing.env);
const builder = require('electron-builder');
const base = require('../electron-builder.config.cjs');
const section = { win32: 'win', darwin: 'mac', linux: 'linux' }[platform];
const config = {
  ...base,
  extraMetadata: { version },
  publish: [{ provider: 'github', owner, repo: repoName, releaseType: 'release' }],
  [section]: { ...base[section], ...(signing[section] ?? {}) },
};
const targets = { win32: builder.Platform.WINDOWS, darwin: builder.Platform.MAC, linux: builder.Platform.LINUX }[platform];
const made = await builder.build({
  targets: values.dir ? targets.createTarget('dir', ...(platform === 'darwin' ? [builder.Arch[hostArch]] : [builder.Arch.x64])) : targets.createTarget(),
  config,
  publish: 'never',
  projectDir: root,
});
console.info('desktop.dist.made', made);
