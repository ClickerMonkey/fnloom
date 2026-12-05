/** The release's secret scan (`secrets.ts`): files that must not ship, credential-like content, `.env` values. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { secretsIn } from './secrets.ts';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('the secret scan', () => {
  it('finds key files, credential-like text and values from a .env, and passes a clean tree', () => {
    const stage = mkdtempSync(join(tmpdir(), 'fnloom-secrets-'));
    dirs.push(stage);
    mkdirSync(join(stage, 'package', 'lib'), { recursive: true });
    writeFileSync(join(stage, 'package', 'index.js'), 'export const x = 1;\n');
    expect(secretsIn(stage)).toEqual([]);
    writeFileSync(join(stage, 'package', 'lib', 'issuer-private.pem'), 'not even a key');
    writeFileSync(join(stage, 'package', 'lib', 'config.js'), `const key = "ghp_${'a'.repeat(36)}";\n`);
    const env = join(stage, '.env.local-test');
    writeFileSync(env, 'STRIPE_SECRET_KEY=sk_test_0123456789abcdefXYZ\nPUBLIC_URL=https://example.com/a-long-address\n');
    writeFileSync(join(stage, 'package', 'lib', 'settings.js'), 'export const s = "sk_test_0123456789abcdefXYZ";\n');
    const found = secretsIn(join(stage, 'package'), [env]);
    expect(found).toEqual(expect.arrayContaining([
      'lib/issuer-private.pem: a file that must not ship',
      expect.stringMatching(/^lib\/config\.js: looks like a credential/),
      'lib/settings.js: holds a value from .env',
    ]));
    expect(found).toHaveLength(3);
  });
});
