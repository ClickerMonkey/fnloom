/**
 * The secret scan a release runs over what it is about to ship (`pack.ts`), shared with other packaging scripts (the
 * Pro extension's package in fnloom-enterprise imports it from the fnloom checkout): files that must never ship, by
 * name; content that looks like a real credential; and the values of secret-named settings in a `.env`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Files that must never be in a package, by name. */
export const SECRET_NAMES = [/^\.env(\..*)?$/, /\.pem$/, /\.key$/, /^id_(rsa|ed25519|ecdsa)/, /^keys\.json$/, /\.sqlite(-wal|-shm)?$/, /^\.npmrc$/];
/** Content that looks like a real credential. */
export const SECRET_CONTENT = [
  /sk-or-v1-[0-9a-f]{40,}/, /sk-ant-[A-Za-z0-9_-]{60,}/, /sk-proj-[A-Za-z0-9_-]{40,}/, /AKIA[0-9A-Z]{16}/, /ghp_[A-Za-z0-9]{36}/, /github_pat_[A-Za-z0-9_]{40,}/,
  /npm_[A-Za-z0-9]{36}/, /tvly-[A-Za-z0-9-]{20,}/, /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/]/,
];

/** Every file under `dir`, as a path relative to it with `/`. */
function filesIn(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesIn(path, base) : [relative(base, path).split('\\').join('/')];
  });
}

/**
 * The values of settings named like secrets (keys, tokens, passwords) in a `.env` file, not addresses or emails; 16+
 * characters, so a short development password such as "password" is not mistaken for one.
 */
export function envSecretValues(envFile: string): string[] {
  if (!existsSync(envFile)) return [];
  return readFileSync(envFile, 'utf8').split(/\r?\n/)
    .map((line) => /^\s*[A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD)[A-Z0-9_]*\s*=\s*"?([^"#\s]{16,})"?/.exec(line)?.[2])
    .filter((v): v is string => v !== undefined);
}

/**
 * Secrets in a staged tree: files that must not ship, content that looks like a credential, and the secret values of
 * the `.env` files given. Each finding is `<path>: <why>`; none means it is clean.
 */
export function secretsIn(stage: string, envFiles: readonly string[] = []): string[] {
  const envValues = envFiles.flatMap(envSecretValues);
  const found: string[] = [];
  for (const path of filesIn(stage)) {
    const name = path.split('/').pop() ?? path;
    if (SECRET_NAMES.some((pattern) => pattern.test(name))) { found.push(`${path}: a file that must not ship`); continue; }
    if (statSync(join(stage, path)).size > 4 * 1024 * 1024) { continue; }
    const text = readFileSync(join(stage, path), 'utf8');
    for (const pattern of SECRET_CONTENT) { if (pattern.test(text)) { found.push(`${path}: looks like a credential (${pattern.source.slice(0, 20)}…)`); } }
    if (envValues.some((value) => text.includes(value))) { found.push(`${path}: holds a value from .env`); }
  }
  return found;
}
