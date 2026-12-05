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

// ─── What the license place shows, revocation lists and extension releases ─────────────────────────────────────────

/**
 * Fields a license may carry beside its payload: the issuer's name for its edition, a people limit, the last day of its
 * updates and the issuer's id for it. fnloom checks none of them; Settings › License shows them, and an extension acts
 * on what it knows. A field that doesn't read is left out.
 */
export const LicenseDetails = z.object({
  edition: z.string().min(1).max(40).optional().catch(undefined),
  people: z.number().int().min(1).optional().catch(undefined),
  updatesUntil: z.iso.datetime({ offset: true }).optional().catch(undefined),
  licenseId: z.string().min(1).max(80).optional().catch(undefined),
});
export type LicenseDetails = z.infer<typeof LicenseDetails>;

/** A license's payload and details without checking its signature (to show it, never to trust it), or undefined. */
export function peekLicense(token: string): (LicensePayload & LicenseDetails) | undefined {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) return undefined;
  const bytes = fromBase64(parts[1] ?? '');
  if (bytes === undefined) return undefined;
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const payload = LicensePayload.safeParse(json);
    return payload.success ? { ...payload.data, ...LicenseDetails.parse(json) } : undefined;
  } catch {
    return undefined;
  }
}

/** The prefix of a revocation list: `rv1.<payload>.<signature>`, signed like a license so one can't pass for the other. */
export const REVOCATION_PREFIX = 'rv1';

/**
 * The licenses an issuer took back (refunded, or revoked by hand): by the id it gave each (`licenseId`), and by the
 * SHA-256 of a license's text (hex), for licenses without an id and for one renewal's license among several.
 */
export const RevocationList = z.object({
  issued: z.iso.datetime({ offset: true }),
  ids: z.array(z.string().min(1).max(80)),
  hashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
});
export type RevocationList = z.infer<typeof RevocationList>;

/** Check a revocation list against an issuer's public key: the list, or why not. */
export async function verifyRevocationList(token: string, publicKey: string | CryptoKey): Promise<{ readonly ok: true; readonly list: RevocationList } | { readonly ok: false; readonly problem: string }> {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== REVOCATION_PREFIX) return { ok: false, problem: `a revocation list is ${REVOCATION_PREFIX}.<payload>.<signature>` };
  const [prefix = '', body = '', signed = ''] = parts;
  const signature = fromBase64(signed);
  const bytes = fromBase64(body);
  if (signature === undefined || bytes === undefined) return { ok: false, problem: 'the list is not base64url' };
  let key: CryptoKey;
  try {
    key = typeof publicKey === 'string' ? await importLicenseKey(publicKey) : publicKey;
  } catch (error) {
    return { ok: false, problem: error instanceof Error ? error.message : String(error) };
  }
  const good = await crypto.subtle.verify(ED25519, key, signature, new TextEncoder().encode(`${prefix}.${body}`)).catch(() => false);
  if (!good) return { ok: false, problem: 'the list was not signed by this key' };
  try {
    return { ok: true, list: RevocationList.parse(JSON.parse(new TextDecoder().decode(bytes))) };
  } catch {
    return { ok: false, problem: 'the list doesn\'t read' };
  }
}

/** Sign a revocation list (an issuer's service and tests; the hub never signs). */
export async function signRevocationList(list: RevocationList, privateKey: CryptoKey): Promise<string> {
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(RevocationList.parse(list))));
  const signature = new Uint8Array(await crypto.subtle.sign(ED25519, privateKey, new TextEncoder().encode(`${REVOCATION_PREFIX}.${body}`)));
  return `${REVOCATION_PREFIX}.${body}.${toBase64Url(signature)}`;
}

/**
 * One release of an extension package, as its issuer lists it: the version, the day it came out, the package file, the
 * SHA-256 of the file (hex), the fnloom versions it runs on (a range: `>=0.9.0 <0.10.0`), and the issuer's signature
 * over all of them (`releaseMessage`). `covered` is the issuer's answer for one license: whether its updates cover it.
 */
export const ExtensionRelease = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/),
  released: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  file: z.string().regex(/^[\w.@+-]+\.tgz$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  fnloom: z.string().min(1).max(100).optional(),
  signature: z.string().min(1).optional(),
  covered: z.boolean().optional(),
});
export type ExtensionRelease = z.infer<typeof ExtensionRelease>;

/** What an issuer signs for a release: one line per field, under a heading no license or list starts with. */
export function releaseMessage(release: Pick<ExtensionRelease, 'version' | 'released' | 'file'> & { readonly sha256: string; readonly fnloom: string }): string {
  return ['fnloom-extension-release', 'v1', release.file, release.version, release.released, release.sha256, release.fnloom].join('\n');
}

/** Sign a release with the issuer's key (the issuer's release script and tests): base64url. */
export async function signRelease(release: Parameters<typeof releaseMessage>[0], privateKey: CryptoKey): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.sign(ED25519, privateKey, new TextEncoder().encode(releaseMessage(release)))));
}

/** Whether a release's signature is the key's. */
export async function verifyRelease(release: ExtensionRelease, publicKey: string | CryptoKey): Promise<boolean> {
  if (release.signature === undefined || release.sha256 === undefined || release.fnloom === undefined) return false;
  const signature = fromBase64(release.signature);
  if (signature === undefined) return false;
  try {
    const key = typeof publicKey === 'string' ? await importLicenseKey(publicKey) : publicKey;
    return await crypto.subtle.verify(ED25519, key, signature, new TextEncoder().encode(releaseMessage({ ...release, sha256: release.sha256, fnloom: release.fnloom })));
  } catch {
    return false;
  }
}

/**
 * Whether a version is in a range: comparators joined by spaces (`>=0.9.0 <0.10.0`, `=1.2.3`, `1.2.3`), `^x.y.z`, or
 * `*`. A pre-release counts as its release. A development build (`0.0.0`) is in every range.
 */
export function versionInRange(version: string, range: string): boolean {
  const parse = (v: string): [number, number, number] | undefined => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
    return m === null ? undefined : [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const have = parse(version);
  if (have === undefined) return false;
  if (have[0] === 0 && have[1] === 0 && have[2] === 0) return true;
  const cmp = (a: readonly [number, number, number], b: readonly [number, number, number]): number => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
  const terms = range.trim().split(/\s+/).filter((t) => t !== '');
  if (terms.length === 0) return false;
  return terms.every((term) => {
    if (term === '*') return true;
    const m = /^(\^|>=|<=|>|<|=)?(.+)$/.exec(term);
    const want = parse(m?.[2] ?? '');
    if (m === null || want === undefined) return false;
    const c = cmp(have, want);
    switch (m[1] ?? '=') {
      case '^': return c >= 0 && (want[0] > 0 ? have[0] === want[0] : want[1] > 0 ? have[0] === 0 && have[1] === want[1] : cmp(have, want) === 0);
      case '>=': return c >= 0;
      case '<=': return c <= 0;
      case '>': return c > 0;
      case '<': return c < 0;
      default: return c === 0;
    }
  });
}
