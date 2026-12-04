#!/usr/bin/env node
/**
 * The `harness` binary. It starts the CLI under tsx, as the hub and systems run: the CLI loads systems' TypeScript
 * (their contracts, when building) and aeye's dist, which plain Node can't load. In the published package it first
 * makes sure `node_modules/@fnloom/*` link to the package's own folders (`scripts/release/link.cjs`; nothing to do in
 * the repository, where npm workspaces make them).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';


/** The runtime an update installed, when it differs from this one and is verified: its node and fnloom script. */
function installedRuntime() {
  if (process.env.FNLOOM_RUNTIME_REEXEC === '1') return undefined;
  const at = process.argv.indexOf('--data');
  const given = at >= 0 ? process.argv[at + 1] : process.env.FNLOOM_DATA;
  const home = homedir();
  const data = given !== undefined && given !== '' ? resolve(given) : existsSync(join(home, '.fnloom')) || !existsSync(join(home, '.harness')) ? join(home, '.fnloom') : join(home, '.harness');
  try {
    const current = JSON.parse(readFileSync(join(data, 'runtimes', 'current.json'), 'utf8'));
    if (typeof current.path !== 'string' || current.path === '') return undefined;
    const own = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version;
    if (current.version === own) return undefined;
    const verified = JSON.parse(readFileSync(join(current.path, '.verified'), 'utf8'));
    if (verified.manifestSha256 !== current.manifestSha256) return undefined;
    const descriptor = JSON.parse(readFileSync(join(current.path, 'runtime.json'), 'utf8'));
    const cli = resolve(current.path, descriptor.cli ?? join('fnloom', 'packages', 'cli', 'bin', 'harness.mjs'));
    const bundled = process.platform === 'win32' ? join(current.path, 'node', 'node.exe') : join(current.path, 'node', 'bin', 'node');
    const node = descriptor.node !== undefined ? resolve(current.path, descriptor.node) : existsSync(bundled) ? bundled : process.execPath;
    return existsSync(cli) ? { node, cli } : undefined;
  } catch {
    return undefined;
  }
}

const installed = installedRuntime();
if (installed !== undefined) {
  const result = spawnSync(installed.node, [installed.cli, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, FNLOOM_RUNTIME_REEXEC: '1' } });
  process.exit(result.status ?? 1);
}

const links = fileURLToPath(new URL('../../../scripts/release/link.cjs', import.meta.url));
if (existsSync(links)) { createRequire(import.meta.url)(links).ensureLinks(); }

const { register } = await import('tsx/esm/api');
register();
await import('../src/main.ts');
