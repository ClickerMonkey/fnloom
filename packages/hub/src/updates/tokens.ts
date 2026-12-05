/**
 * Capability tokens: what one update's updater may do, signed with the control key every hub on this data shares
 * (`<data>/updates/control-key.pem`, readable by its owner only; its public half beside it for the launcher). A token
 * names the update, the capabilities granted, the instances it may touch and when it expires (the update's hard limit).
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CapabilityClaims, type UpdateCapability } from '@fnloom/core';

/** The control key files in a data folder. */
export function controlKeyFiles(data: string): { readonly key: string; readonly pub: string } {
  return { key: join(data, 'updates', 'control-key.pem'), pub: join(data, 'updates', 'control-key.pub.pem') };
}

/** Load the control key, making it on first use. */
export function loadControlKey(data: string): { readonly privateKey: KeyObject; readonly publicKey: KeyObject } {
  const files = controlKeyFiles(data);
  if (!existsSync(files.key)) {
    mkdirSync(join(data, 'updates'), { recursive: true });
    const pair = generateKeyPairSync('ed25519');
    // written once, never overwritten: a second hub starting at the same moment reads the first one's
    try {
      writeFileSync(files.key, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
      writeFileSync(files.pub, pair.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o644 });
    } catch { /* made by the other */ }
  }
  const privateKey = createPrivateKey(readFileSync(files.key, 'utf8'));
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

/** The public half (the launcher's copy). */
export function loadControlPublicKey(data: string): KeyObject {
  return createPublicKey(readFileSync(controlKeyFiles(data).pub, 'utf8'));
}

/** Mint a token. */
export function mintToken(privateKey: KeyObject, claims: { update: string; caps: readonly UpdateCapability[]; instances?: readonly string[]; iat: number; exp: number; hub?: boolean }): string {
  const body = Buffer.from(JSON.stringify({ v: 1, instances: ['*'], ...claims })).toString('base64url');
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}

/** Whether a token's body carries a signature by this key. */
function signedBy(publicKey: KeyObject, body: string, signature: string): boolean {
  try {
    return verify(null, Buffer.from(body), publicKey, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

/** A token's claims when it is genuine and not expired; else why not. */
export function verifyToken(publicKey: KeyObject, token: string, now: number): { ok: true; claims: CapabilityClaims } | { ok: false; why: string } {
  const [body, signature] = token.split('.');
  if (body === undefined || signature === undefined || body === '' || signature === '') return { ok: false, why: 'not a token' };
  if (!signedBy(publicKey, body, signature)) return { ok: false, why: 'the token is not signed by this hub' };
  let parsed;
  try { parsed = CapabilityClaims.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))); } catch { return { ok: false, why: 'not a token' }; }
  if (!parsed.success) return { ok: false, why: 'not a token' };
  if (parsed.data.exp <= now) return { ok: false, why: 'the token has expired' };
  return { ok: true, claims: parsed.data };
}
