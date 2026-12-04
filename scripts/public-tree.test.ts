/**
 * The repository is public: what it tracks reads as product code and docs, never as internal notes. No tracked file
 * quotes or credits the maintainer by first name, and none points at the internal plans and design record, which live
 * in a private repository (a checkout may hold ignored copies; `npm run no-enterprise` fails if one is tracked).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

/** Text files git tracks, as forward-slash paths. */
function trackedText(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    .split('\0')
    .filter((path) => /\.(ts|tsx|mts|js|mjs|cjs|vue|json|md|ya?ml|html|css|txt)$|(^|\/)\.env\.example$/.test(path))
    .filter((path) => { try { return statSync(join(root, path)).size < 8 * 1024 * 1024; } catch { return false; } });
}

/** What must not appear, with why. The name is split so this file doesn't match itself. */
const RULES: readonly { readonly pattern: RegExp; readonly why: string }[] = [
  { pattern: new RegExp(['\\bPh', 'il\\b'].join('')), why: 'names the maintainer (say what the code does instead)' },
  { pattern: /docs\/plans\//, why: 'points at an internal plan' },
  { pattern: /\bplan `(context-questions|context-ownership|injected-context|compaction)/, why: 'points at an internal plan' },
];

/** Files allowed to name a rule's pattern: this test, and the check that lists the internal paths to keep out. */
const ALLOWED = new Set(['scripts/public-tree.test.ts', 'scripts/no-enterprise.ts']);

describe('the public tree holds no internal notes', () => {
  it('names no maintainer and points at no internal plan', () => {
    const found: string[] = [];
    for (const path of trackedText()) {
      if (ALLOWED.has(path)) continue;
      const lines = readFileSync(join(root, path), 'utf8').split('\n');
      lines.forEach((line, i) => {
        for (const { pattern, why } of RULES) {
          if (pattern.test(line)) found.push(`${path}:${i + 1}: ${why}: ${line.trim().slice(0, 120)}`);
        }
      });
    }
    expect(found).toEqual([]);
  }, 120_000);
});
