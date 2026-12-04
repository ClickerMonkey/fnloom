#!/usr/bin/env node
/**
 * `node scripts/rename-scope.mjs`: rename the workspace packages from the old `@harness/*` scope to `@fnloom/*` (the
 * npm organization fnloom publishes under) in every file git tracks: package names, imports, docs, the lockfile.
 *
 * It is idempotent (a second run changes nothing) and has no dependencies, so it can be run on any branch that still
 * says `@harness/` (`git merge main` first, or run it on the branch and merge after). Then run `npm install` so
 * `node_modules/@fnloom/*` link to the workspaces, and `npm run docs:authoring` (the generated authoring docs).
 *
 * A line that holds `rename-scope: keep` is left alone: what still has to read the old names (the shared-modules key
 * that client bundles built before the rename look up, the links the npm package makes for them).
 *
 *   node scripts/rename-scope.mjs            rename, listing each file changed
 *   node scripts/rename-scope.mjs --check    change nothing; exit 1 if any file still says @harness/
 *   node scripts/rename-scope.mjs <dir>      run on another checkout (an extension's repository, a worktree)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const FROM = '@harness/';
const TO = '@fnloom/';
const KEEP = 'rename-scope: keep';
/** Text files, by extension or name. */
const TEXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|vue|json|jsonc|md|ya?ml|html|css|svg|txt|sh|ps1|toml)$|(^|\/)(Dockerfile|\.env\.example|\.gitignore)$/;
/** This script names the old scope on purpose. */
const SELF = 'scripts/rename-scope.mjs';

const args = process.argv.slice(2);
const check = args.includes('--check');
const root = resolve(args.find((arg) => !arg.startsWith('--')) ?? join(import.meta.dirname, '..'));

const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  .split('\0').filter((path) => path !== '' && path !== SELF && TEXT.test(path) && existsSync(join(root, path)));

/** The text with the old scope renamed, except on kept lines. */
function renamed(text) {
  if (!text.includes(FROM)) return text;
  return text.split('\n').map((line) => (line.includes(KEEP) ? line : line.replaceAll(FROM, TO))).join('\n');
}

const left = [];
let changed = 0;
for (const path of files) {
  const full = join(root, path);
  if (statSync(full).size > 32 * 1024 * 1024) continue;
  const text = readFileSync(full, 'utf8');
  const next = renamed(text);
  if (next === text) continue;
  if (check) { left.push(path); continue; }
  writeFileSync(full, next);
  changed++;
  console.log(`renamed ${path}`);
}
if (check) {
  if (left.length > 0) {
    console.error(`rename-scope: ${left.length} files still say ${FROM}\n${left.map((path) => `  ${path}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`rename-scope: no ${FROM} left (${files.length} files)`);
} else {
  console.log(`rename-scope: ${changed} files changed${changed > 0 ? '; now run npm install and npm run docs:authoring' : ''}`);
}
