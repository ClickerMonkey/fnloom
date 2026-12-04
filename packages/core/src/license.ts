/**
 * Signed licenses: how an extension proves which capabilities it may turn on. A license is checked offline (no call
 * home, so it works air-gapped) against the public key the extension carries; fnloom's public code carries no key of
 * its own.
 *
 * The format is one line, `fl1.<payload>.<signature>`:
 * - `payload`: base64url of the JSON `LicensePayload` (customer, seats, capabilities, issued, expires);
 * - `signature`: base64url of the Ed25519 signature of the UTF-8 bytes of `fl1.<payload>`.
 *
 * A public key is the 32 raw Ed25519 bytes in base64 or base64url, or an SPKI PEM block. Signing and checking use
 * WebCrypto, so they work the same in Node and in a browser.
 */
import { z } from 'zod';
import { CapabilityName } from './capabilities.ts';

/** How far ahead of this machine's clock a license's `issued` may be (clocks drift): 5 minutes. */
export const LICENSE_CLOCK_SKEW = 5 * 60_000;

/** The prefix of every license of this format. */
export const LICENSE_PREFIX = 'fl1';

/** What a license grants. */
export const LicensePayload = z.object({
  /** Who it is for. */
  customer: z.string().min(1),
  /** How many people. */
  seats: z.number().int().min(1),
  /** The capabilities it grants. */
  capabilities: z.array(CapabilityName),
  /** When it was issued and when it stops (ISO 8601). */
  issued: z.iso.datetime({ offset: true }),
  expires: z.iso.datetime({ offset: true }),
});
export type LicensePayload = z.infer<typeof LicensePayload>;

/** A license's check: good (with what it grants), or why not. An expired license still says what it granted. */
export type LicenseCheck =
  | { readonly ok: true; readonly license: LicensePayload }
  | { readonly ok: false; readonly reason: 'malformed' | 'bad-key' | 'bad-signature' | 'not-yet-issued'; readonly problem: string }
  | { readonly ok: false; readonly reason: 'expired'; readonly problem: string; readonly license: LicensePayload };

const ED25519 = { name: 'Ed25519' } as const;

/** base64url (or base64) text as bytes; undefined when it isn't. */
function fromBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  const plain = text.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(plain)) return undefined;
  try {
    const binary = atob(plain + '='.repeat((4 - (plain.length % 4)) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return undefined;
  }
}

/** Bytes as base64url, unpadded. */
function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Import a public key: 32 raw bytes in base64 or base64url, or an SPKI PEM block. */
export async function importLicenseKey(publicKey: string): Promise<CryptoKey> {
  const pem = /-----BEGIN PUBLIC KEY-----([\s\S]+?)-----END PUBLIC KEY-----/.exec(publicKey);
  if (pem !== null) {
    const der = fromBase64((pem[1] ?? '').replace(/\s+/g, ''));
    if (der === undefined) throw new Error('the license key is not a PEM public key');
    return crypto.subtle.importKey('spki', der, ED25519, false, ['verify']);
  }
  const raw = fromBase64(publicKey);
  if (raw?.length !== 32) throw new Error('the license key is not 32 bytes of base64 (an Ed25519 public key)');
  return crypto.subtle.importKey('raw', raw, ED25519, false, ['verify']);
}

/** Check a license against a public key, offline. `now` is in milliseconds since the epoch. */
export async function verifyLicense(token: string, publicKey: string | CryptoKey, now: number): Promise<LicenseCheck> {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) return { ok: false, reason: 'malformed', problem: `a license is ${LICENSE_PREFIX}.<payload>.<signature>` };
  const [prefix = '', body = '', signed = ''] = parts;
  const signature = fromBase64(signed);
  const payloadBytes = fromBase64(body);
  if (signature === undefined || payloadBytes === undefined) return { ok: false, reason: 'malformed', problem: 'the license is not base64url' };
  let key: CryptoKey;
  try {
    key = typeof publicKey === 'string' ? await importLicenseKey(publicKey) : publicKey;
  } catch (error) {
    return { ok: false, reason: 'bad-key', problem: error instanceof Error ? error.message : String(error) };
  }
  const good = await crypto.subtle.verify(ED25519, key, signature, new TextEncoder().encode(`${prefix}.${body}`)).catch(() => false);
  if (!good) return { ok: false, reason: 'bad-signature', problem: 'the license was not signed by this key' };
  let license: LicensePayload;
  try {
    license = LicensePayload.parse(JSON.parse(new TextDecoder().decode(payloadBytes)));
  } catch (error) {
    return { ok: false, reason: 'malformed', problem: `the license's payload doesn't read: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (Date.parse(license.issued) > now + LICENSE_CLOCK_SKEW) return { ok: false, reason: 'not-yet-issued', problem: `the license is issued on ${license.issued}, later than now` };
  if (Date.parse(license.expires) <= now) return { ok: false, reason: 'expired', problem: `the license expired on ${license.expires}`, license };
  return { ok: true, license };
}

/** Sign a license with an Ed25519 private key (for an issuer's tooling and tests; the hub never signs). */
export async function signLicense(payload: LicensePayload, privateKey: CryptoKey): Promise<string> {
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(LicensePayload.parse(payload))));
  const signature = new Uint8Array(await crypto.subtle.sign(ED25519, privateKey, new TextEncoder().encode(`${LICENSE_PREFIX}.${body}`)));
  return `${LICENSE_PREFIX}.${body}.${toBase64Url(signature)}`;
}

/** Export a public key as base64url of its 32 raw bytes, the form `importLicenseKey` reads. */
export async function exportLicenseKey(publicKey: CryptoKey): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)));
}
