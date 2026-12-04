/**
 * The check against bleeding: the public repository never names an extension package, and the npm package carries no
 * extension code. With `--check` (as in `npm run check` and the release workflow) it fails, listing every problem;
 * without it, it lists them.
 *
 * - **The repository**: every tracked code, configuration and Markdown file (tests and test fixtures included) is
 *   searched for the private extension packages' names (`FORBIDDEN`), and every one but tests and test fixtures for a
 *   non-empty `FNLOOM_EXTENSIONS` (only the operator sets it; the public build never does). This file names the
 *   patterns it looks for, so it is skipped.
 * - **Internal notes** (the design record, plans, research, the scenario bench: `INTERNAL`) live in the private
 *   fnloom-internal repository. A checkout may hold copies (git ignores them), but none of them may be tracked here.
 * - **The npm package**: the source files `npm run release:pack` copies (`release/contents.ts`) must hold no test
 *   fixtures and nothing that names an extension package; when a staged package is there (`.release/stage`, from
 *   `npm run release:pack`), every file in it is checked too.
 *
 * Run: npm run no-enterprise   (check: npm run no-enterprise -- --check)
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REPO } from './release/config.ts';
import { sourceFiles, tracked } from './release/contents.ts';

/** The private extension packages' names, and the npm scopes they may be published under. */
const FORBIDDEN: readonly RegExp[] = [/fnloom-enterprise/i, /@fnloom\/enterprise/i, /@fnloom-enterprise\//i];
/** An `FNLOOM_EXTENSIONS` given a value (on one line: an assignment, or a key with a quoted value). */
const SETS_EXTENSIONS = /FNLOOM_EXTENSIONS['"]?[ \t]*(?:=[ \t]*['"`]?|:[ \t]*['"`])[@A-Za-z0-9./\\-]/;
/** Code, configuration and docs, by extension. */
const SCANNED = /\.(ts|tsx|js|mjs|cjs|vue|json|ya?ml|sh|ps1|toml|html|css|md)$|(^|\/)Dockerfile$|(^|\/)\.env\.example$/;
/** Where a test or its fixtures may set `FNLOOM_EXTENSIONS` (never name a package). */
const TEST_FILE = /\.test\.ts$|(^|\/)test-fixtures\//;
/** This file: it names the patterns. */
const SELF = 'scripts/no-enterprise.ts';
/** Paths that belong to the private fnloom-internal repository: never tracked here (a checkout may hold ignored copies). */
const INTERNAL: readonly string[] = [
  'docs/harness.md', 'docs/plans/', 'docs/research/', 'docs/site/', 'site/', 'review/', 'shots-archive/', '.hitl/', '.claude/',
  'scripts/scenarios/', 'scripts/live-people.ts', 'scripts/guidance-leaks.test.ts', '.env',
];

/** The package names a text holds. */
function namesIn(text: string): string[] {
  return FORBIDDEN.filter((pattern) => pattern.test(text)).map((pattern) => pattern.source);
}

/** Every file under a folder, relative to it, with forward slashes. */
function walk(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path, base) : [relative(base, path).split('\\').join('/')];
  });
}

const read = (path: string): string => (statSync(path).size > 8 * 1024 * 1024 ? '' : readFileSync(path, 'utf8'));

const problems: string[] = [];
const warnings: string[] = [];
for (const path of tracked('.')) {
  if (INTERNAL.some((internal) => (internal.endsWith('/') ? path.startsWith(internal) : path === internal))) problems.push(`${path}: an internal note or tool (it belongs to fnloom-internal)`);
}
const scanned = tracked('.').filter((path) => SCANNED.test(path) && path !== SELF);
for (const path of scanned) {
  const text = read(join(REPO, path));
  const names = namesIn(text);
  if (names.length > 0) problems.push(`${path}: names an extension package (${names.join(', ')})`);
  if (!TEST_FILE.test(path) && SETS_EXTENSIONS.test(text)) problems.push(`${path}: sets FNLOOM_EXTENSIONS (only the operator does)`);
}
const shipped = sourceFiles();
for (const path of shipped) {
  if (TEST_FILE.test(path)) problems.push(`package: ${path}: a test or test fixture in the npm package`);
  const names = namesIn(read(join(REPO, path)));
  if (names.length > 0) problems.push(`package: ${path}: names an extension package (${names.join(', ')})`);
}
// the staged packages, when `npm run release:pack` made them: the app (`stage`) and the libraries (`packages/<folder>`)
let staged = 0;
for (const folder of ['stage', 'packages']) {
  const dir = join(REPO, '.release', folder);
  for (const path of existsSync(dir) ? walk(dir) : []) {
    staged++;
    const shown = `.release/${folder}/${path}`;
    if (TEST_FILE.test(path)) problems.push(`${shown}: a test or test fixture in an npm package`);
    if (INTERNAL.some((internal) => (internal.endsWith('/') ? `/${path}`.includes(`/${internal}`) : path.endsWith(internal)))) problems.push(`${shown}: an internal note or tool in an npm package`);
    if (path.endsWith('.zip')) continue;
    const names = namesIn(read(join(dir, path)));
    if (names.length > 0) problems.push(`${shown}: names an extension package (${names.join(', ')})`);
  }
}

for (const warning of warnings) console.warn(`no-enterprise.warning: ${warning}`);
const unique = [...new Set(problems)];
if (unique.length > 0) {
  console.error(`no-enterprise.failed: ${unique.length} problems\n${unique.map((problem) => `  ${problem}`).join('\n')}`);
  if (process.argv.includes('--check')) process.exit(1);
} else {
  console.info('no-enterprise.ok', { scanned: scanned.length, packaged: shipped.length, staged, warnings: warnings.length });
}
