/**
 * The release keys this hub trusts. A manifest or channel index is trusted only when its signature (`<file>.sig`,
 * base64 Ed25519 over the file's exact bytes) is one of these keys' and the key is neither revoked (the signed channel
 * index lists revoked key ids) nor past its `notAfter`.
 *
 * Rotation: a new key is added here in a release signed with the old one, and later manifests use the new `keyId`.
 * A mirror that re-signs after its own review adds its keys with `FNLOOM_UPDATES_KEYS` (a JSON file of the same
 * shape); anyone who can set the hub's environment can already change what it runs.
 */
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** A trusted release key. */
export const TrustedKey = z.object({
  keyId: z.string().min(1),
  /** SPKI PEM. */
  publicKey: z.string().min(1),
  /** Not trusted after this time (ms since 1970). */
  notAfter: z.number().int().optional(),
});
export type TrustedKey = z.infer<typeof TrustedKey>;

/**
 * fnloom's release keys. The private half of each lives only in the release environment's protected secret
 * (`FNLOOM_RELEASE_KEY`, environment `release-sign`, a required approver on every use); the public half is here.
 */
export const TRUSTED_RELEASE_KEYS: readonly TrustedKey[] = [
  {
    keyId: 'fnloom-release-2026',
    publicKey: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAGEjiQEIYpE84cK2L9blnA2yRq10yCeIpTZ/54sLO0uM=\n-----END PUBLIC KEY-----\n',
  },
];

/** The keys this hub trusts: fnloom's and those `FNLOOM_UPDATES_KEYS` names. */
export function trustedKeys(extraFile: string): TrustedKey[] {
  if (extraFile === '') return [...TRUSTED_RELEASE_KEYS];
  const extra = z.array(TrustedKey).parse(JSON.parse(readFileSync(extraFile, 'utf8')));
  return [...TRUSTED_RELEASE_KEYS, ...extra];
}

/** Why a signature isn't trusted, or undefined when it is. */
export function signatureProblem(bytes: Uint8Array, signature: string, keyId: string, keys: readonly TrustedKey[], options: { readonly revoked?: readonly string[]; readonly now: number }): string | undefined {
  if (options.revoked?.includes(keyId) === true) return `the key ${keyId} was revoked`;
  const key = keys.find((k) => k.keyId === keyId);
  if (key === undefined) return `the key ${keyId} isn't one this hub trusts`;
  if (key.notAfter !== undefined && options.now > key.notAfter) return `the key ${keyId} is no longer trusted`;
  try {
    return verify(null, bytes, createPublicKey(key.publicKey), Buffer.from(signature.trim(), 'base64')) ? undefined : 'the signature is wrong';
  } catch {
    return 'the signature is wrong';
  }
}

/** Whether any trusted key signed these bytes (the channel index names no key): its id, or undefined. */
export function signedByAny(bytes: Uint8Array, signature: string, keys: readonly TrustedKey[], options: { readonly revoked?: readonly string[]; readonly now: number }): string | undefined {
  return keys.find((key) => signatureProblem(bytes, signature, key.keyId, keys, options) === undefined)?.keyId;
}
